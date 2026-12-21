const crypto = require("node:crypto");
const nodeFs = require("node:fs");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");

const PORT = Number(process.env.PORT || 3000);
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_LESSON_IMAGE_BYTES = 1024 * 1024;
const MAX_JSON_BYTES = 15 * 1024 * 1024;
const MAX_BACKUP_BYTES = 100 * 1024 * 1024;
const MAX_BACKUP_FILE_BYTES = 10 * 1024 * 1024;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_ATTEMPT_LIMIT = 8;
const TERMS = new Set(["2", "3"]);
const DOCUMENT_EXTENSIONS = new Set([
  ".pdf", ".doc", ".docx", ".ppt", ".pptx", ".png", ".jpg", ".jpeg", ".webp",
]);
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const MIME_TYPES = {
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".webp": "image/webp",
};
const CATEGORY_VALUES = new Set(["interactive-lessons", "qcm", "tests"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function hash(value) {
  return crypto.createHash("sha256").update(value).digest();
}

function safeEqual(first, second) {
  return crypto.timingSafeEqual(hash(first), hash(second));
}

function parseCookies(header = "") {
  return Object.fromEntries(
    header
      .split(";")
      .map((part) => part.trim().split("="))
      .filter(([name, value]) => name && value)
      .map(([name, ...value]) => [name, value.join("=")]),
  );
}

function getClientAddress(request) {
  const forwarded = request.headers["x-forwarded-for"];
  return forwarded ? forwarded.split(",")[0].trim() : request.socket.remoteAddress;
}

function sendJson(response, status, value, headers = {}) {
  response.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    ...headers,
  });
  response.end(JSON.stringify(value));
}

function readJson(request, maxBytes = MAX_JSON_BYTES) {
  return new Promise((resolve, reject) => {
    let body = "";
    let tooLarge = false;
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      if (tooLarge) return;
      body += chunk;
      if (Buffer.byteLength(body) > maxBytes) {
        tooLarge = true;
        body = "";
      }
    });
    request.on("end", () => {
      if (tooLarge) {
        reject(Object.assign(new Error("Request body is too large"), { status: 413 }));
        return;
      }
      try {
        resolve(JSON.parse(body || "{}"));
      } catch {
        reject(Object.assign(new Error("Invalid JSON"), { status: 400 }));
      }
    });
    request.on("error", reject);
  });
}

function fileExtension(name) {
  return path.extname(name).toLowerCase();
}

function cleanText(value, maxLength = 120) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function cleanStudentName(value) {
  const name = cleanText(value, 80).replace(/\s+/g, " ");
  if (!/^[\p{L}\p{M}][\p{L}\p{M} '’.-]{1,79}$/u.test(name)) return "";
  return name;
}

function normalizedName(value) {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

function isGoogleDriveUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      ["drive.google.com", "docs.google.com"].includes(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function isImageUrl(value) {
  if (!value) return true;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

function decodeBase64(value, maxBytes) {
  if (
    typeof value !== "string" ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
  ) return null;
  const data = Buffer.from(value, "base64");
  return data.length > 0 && data.length <= maxBytes ? data : null;
}

function createServer({
  studentCode = process.env.STUDENT_CODE,
  adminSecretText = process.env.ADMIN_SECRET_TEXT,
  adminCode = process.env.ADMIN_CODE,
  dataDirectory = process.env.DATA_DIR || path.join(__dirname, "data"),
  secureCookies = process.env.NODE_ENV === "production",
} = {}) {
  if (!studentCode || !adminSecretText || !adminCode) {
    throw new Error("STUDENT_CODE, ADMIN_SECRET_TEXT, and ADMIN_CODE must be configured.");
  }

  const uploadsDirectory = path.join(dataDirectory, "uploads");
  const filePaths = {
    documents: path.join(dataDirectory, "documents.json"),
    lessons: path.join(dataDirectory, "lessons.json"),
    students: path.join(dataDirectory, "students.json"),
    settings: path.join(dataDirectory, "settings.json"),
  };
  const sessions = new Map();
  const loginAttempts = new Map();
  const publicDirectory = path.join(__dirname, "public");

  async function loadJson(filePath, fallback) {
    try {
      return JSON.parse(await fs.readFile(filePath, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return fallback;
      throw error;
    }
  }

  async function saveJson(filePath, value) {
    const temporaryPath = `${filePath}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(temporaryPath, JSON.stringify(value, null, 2), { mode: 0o600 });
    await fs.rename(temporaryPath, filePath);
  }

  const loadDocuments = () => loadJson(filePaths.documents, []);
  const loadLessons = () => loadJson(filePaths.lessons, []);
  const loadStudents = () => loadJson(filePaths.students, []);
  const loadSettings = () => loadJson(filePaths.settings, { announcement: { text: "", visible: false } });

  function getSession(request) {
    const sessionId = parseCookies(request.headers.cookie).club_session;
    const session = sessionId && sessions.get(sessionId);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      sessions.delete(sessionId);
      return null;
    }
    return session;
  }

  function setSession(response, role, studentId) {
    for (const [id, session] of sessions) {
      if (session.expiresAt <= Date.now()) sessions.delete(id);
    }
    const sessionId = crypto.randomBytes(32).toString("base64url");
    sessions.set(sessionId, { role, studentId, expiresAt: Date.now() + SESSION_TTL_MS });
    const cookie = [
      `club_session=${encodeURIComponent(sessionId)}`,
      "HttpOnly",
      "SameSite=Lax",
      "Path=/",
      `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
    ];
    if (secureCookies) cookie.push("Secure");
    response.setHeader("Set-Cookie", cookie.join("; "));
  }

  function isRateLimited(address) {
    const attempts = loginAttempts.get(address);
    if (!attempts) return false;
    if (attempts.startedAt + LOGIN_WINDOW_MS <= Date.now()) {
      loginAttempts.delete(address);
      return false;
    }
    return attempts.count >= LOGIN_ATTEMPT_LIMIT;
  }

  function recordFailedLogin(address) {
    const attempts = loginAttempts.get(address);
    if (!attempts || attempts.startedAt + LOGIN_WINDOW_MS <= Date.now()) {
      loginAttempts.set(address, { count: 1, startedAt: Date.now() });
      return;
    }
    attempts.count += 1;
  }

  function adminOnly(response, session) {
    if (session?.role === "admin") return true;
    sendJson(response, session ? 403 : 401, { error: "الدخول للإدارة غير مصرّح." });
    return false;
  }

  async function serveStoredFile(response, filePath, mimeType, downloadName) {
    const stat = await fs.stat(filePath).catch(() => null);
    if (!stat || !stat.isFile()) {
      sendJson(response, 404, { error: "الملف غير موجود." });
      return;
    }
    response.writeHead(200, {
      "Cache-Control": "private, no-store",
      "Content-Length": stat.size,
      "Content-Disposition": `inline; filename="document${fileExtension(downloadName)}"`,
      "Content-Security-Policy": "sandbox",
      "Content-Type": mimeType,
      "X-Content-Type-Options": "nosniff",
    });
    const stream = nodeFs.createReadStream(filePath);
    stream.on("error", (error) => {
      console.error("Document streaming failed:", error);
      response.destroy();
    });
    stream.pipe(response);
  }

  async function createLesson(body, oldLesson = null) {
    const title = cleanText(body.title);
    const term = String(body.term);
    if (!title || !TERMS.has(term) || !Array.isArray(body.steps) || body.steps.length === 0 || body.steps.length > 30) {
      return { error: "تحقق من عنوان الدرس والثلاثي وأضف خطوة واحدة على الأقل." };
    }

    const id = oldLesson?.id || crypto.randomUUID();
    const steps = [];
    const newFiles = [];
    let totalImageBytes = 0;
    try {
      for (let index = 0; index < body.steps.length; index += 1) {
        const input = body.steps[index];
        const text = cleanText(input.text, 5000);
        const nextLabel = cleanText(input.nextLabel, 80) || "الخطوة التالية";
        const imageUrl = cleanText(input.imageUrl, 2048);
        if (!text && !imageUrl && !input.imageData && !input.imageName) {
          throw new Error(`أضف نصاً أو صورة في الخطوة ${index + 1}.`);
        }
        if (!isImageUrl(imageUrl)) throw new Error("رابط الصورة يجب أن يبدأ بـ https.");

        let imageName = "";
        let imageMime = "";
        if (input.imageData) {
          const extension = fileExtension(cleanText(input.imageName, 200));
          if (!IMAGE_EXTENSIONS.has(extension)) throw new Error("صيغة الصورة غير مدعومة.");
          const imageData = decodeBase64(input.imageData, MAX_LESSON_IMAGE_BYTES);
          if (!imageData) throw new Error("حجم الصورة يجب ألا يتجاوز 1 ميغابايت.");
          totalImageBytes += imageData.length;
          if (totalImageBytes > 10 * 1024 * 1024) throw new Error("حجم صور الدرس الإجمالي كبير جداً.");
          imageName = `lesson-${id}-${crypto.randomUUID()}${extension}`;
          imageMime = MIME_TYPES[extension];
          newFiles.push({ name: imageName, data: imageData });
        } else if (input.imageName && oldLesson?.steps.some((step) => step.imageName === input.imageName)) {
          imageName = input.imageName;
          imageMime = oldLesson.steps.find((step) => step.imageName === imageName)?.imageMime || "";
        }

        steps.push({ text, nextLabel, imageUrl, imageName, imageMime });
      }
      await Promise.all(newFiles.map(({ name, data }) =>
        fs.writeFile(path.join(uploadsDirectory, name), data, { mode: 0o600 }),
      ));
      return {
        lesson: {
          id,
          title,
          term,
          steps,
          published: oldLesson?.published || false,
          createdAt: oldLesson?.createdAt || new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        newFiles,
      };
    } catch (error) {
      await Promise.all(newFiles.map(({ name }) => fs.rm(path.join(uploadsDirectory, name), { force: true })));
      return { error: error.message };
    }
  }

  async function handleApi(request, response, url) {
    const session = getSession(request);
    const role = session?.role || null;

    if (
      session?.role === "student" &&
      url.pathname !== "/api/logout" &&
      url.pathname !== "/api/admin/login"
    ) {
      const students = await loadStudents();
      const student = students.find((item) => item.id === session.studentId);
      if (!student || student.banned) {
        return sendJson(response, 403, {
          code: "student_banned",
          error: "تم حظر هذا الحساب. تواصل مع الأستاذ إذا كنت تعتقد أن ذلك حدث بالخطأ.",
        });
      }
    }

    if (request.method === "GET" && url.pathname === "/api/session") {
      return sendJson(response, 200, { role });
    }

    if (request.method === "POST" && url.pathname === "/api/login") {
      const address = getClientAddress(request);
      if (isRateLimited(address)) {
        return sendJson(response, 429, { error: "محاولات كثيرة. حاول لاحقاً." });
      }
      const body = await readJson(request);
      if (typeof body.code !== "string" || !safeEqual(body.code, studentCode)) {
        recordFailedLogin(address);
        return sendJson(response, 401, { error: "الرمز السري غير صحيح.", fieldErrors: { code: "الرمز السري غير صحيح." } });
      }
      const name = cleanStudentName(body.fullName);
      if (!name) {
        return sendJson(response, 400, { error: "أدخل الاسم واللقب بشكل صحيح.", fieldErrors: { fullName: "أدخل الاسم واللقب بشكل صحيح." } });
      }
      const normalized = normalizedName(name);
      const students = await loadStudents();
      let student = students.find((item) => item.normalizedName === normalized);
      if (student?.banned) {
        return sendJson(response, 403, {
          code: "student_banned",
          error: "تم حظرك من دخول الموقع. تواصل مع الأستاذ.",
        });
      }
      if (!student) {
        student = {
          id: crypto.randomUUID(),
          name,
          normalizedName: normalized,
          visits: 0,
          banned: false,
          createdAt: new Date().toISOString(),
        };
        students.push(student);
      } else {
        student.name = name;
      }
      student.visits += 1;
      student.lastLoginAt = new Date().toISOString();
      await saveJson(filePaths.students, students);
      loginAttempts.delete(address);
      setSession(response, "student", student.id);
      return sendJson(response, 200, { role: "student" });
    }

    if (request.method === "POST" && url.pathname === "/api/admin/login") {
      const address = getClientAddress(request);
      if (isRateLimited(address)) {
        return sendJson(response, 429, { error: "محاولات كثيرة. حاول لاحقاً." });
      }
      const body = await readJson(request);
      const validText = typeof body.secretText === "string" && safeEqual(body.secretText.trim(), adminSecretText);
      const validCode = typeof body.numericCode === "string" && safeEqual(body.numericCode, adminCode);
      if (!validText || !validCode) {
        recordFailedLogin(address);
        const fieldErrors = {};
        if (!validText) fieldErrors.secretText = "الرمز الكتابي السري غير صحيح.";
        if (!validCode) fieldErrors.numericCode = "الرمز الرقمي غير صحيح.";
        return sendJson(response, 401, { error: "تحقق من حقلي دخول الأستاذ.", fieldErrors });
      }
      loginAttempts.delete(address);
      setSession(response, "admin");
      return sendJson(response, 200, { role: "admin" });
    }

    if (request.method === "POST" && url.pathname === "/api/logout") {
      const sessionId = parseCookies(request.headers.cookie).club_session;
      if (sessionId) sessions.delete(sessionId);
      return sendJson(response, 200, { ok: true }, {
        "Set-Cookie": "club_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0",
      });
    }

    if (request.method === "GET" && url.pathname === "/api/site") {
      if (!role) return sendJson(response, 401, { error: "يلزم تسجيل الدخول أولاً." });
      const settings = await loadSettings();
      return sendJson(response, 200, {
        announcement: role === "admin" || settings.announcement?.visible
          ? settings.announcement
          : { text: "", visible: false },
      });
    }

    if (request.method === "POST" && url.pathname === "/api/admin/announcement") {
      if (!adminOnly(response, session)) return;
      const body = await readJson(request);
      const settings = await loadSettings();
      settings.announcement = {
        text: cleanText(body.text, 300),
        visible: Boolean(body.visible && cleanText(body.text, 300)),
      };
      await saveJson(filePaths.settings, settings);
      return sendJson(response, 200, settings.announcement);
    }

    if (request.method === "GET" && url.pathname === "/api/documents") {
      if (!role) return sendJson(response, 401, { error: "يلزم إدخال الرمز أولاً." });
      const documents = await loadDocuments();
      return sendJson(response, 200, documents.filter((item) => item.published || role === "admin"));
    }

    if (request.method === "POST" && url.pathname === "/api/admin/documents") {
      if (!adminOnly(response, session)) return;
      const body = await readJson(request);
      const title = cleanText(body.title);
      const term = String(body.term);
      const category = body.category;
      const fileName = typeof body.fileName === "string" ? path.basename(body.fileName) : "";
      const extension = fileExtension(fileName);
      const driveUrl = cleanText(body.driveUrl, 2048);
      if (!title || !TERMS.has(term) || !CATEGORY_VALUES.has(category)) {
        return sendJson(response, 400, { error: "تحقق من العنوان والثلاثي ونوع المورد." });
      }

      let sourceType;
      let storageName = "";
      let mimeType = "";
      if (body.fileData) {
        if (!DOCUMENT_EXTENSIONS.has(extension)) return sendJson(response, 400, { error: "صيغة الملف غير مدعومة." });
        const file = decodeBase64(body.fileData, MAX_UPLOAD_BYTES);
        if (!file) return sendJson(response, 413, { error: "حجم الملف يجب ألا يتجاوز 10 ميغابايت." });
        const id = crypto.randomUUID();
        storageName = `${id}${extension}`;
        mimeType = MIME_TYPES[extension];
        await fs.writeFile(path.join(uploadsDirectory, storageName), file, { mode: 0o600 });
        sourceType = "file";
      } else if (isGoogleDriveUrl(driveUrl)) {
        sourceType = "drive";
      } else {
        return sendJson(response, 400, { error: "اختر ملفاً من جهازك أو أضف رابط Google Drive صالحاً." });
      }

      const documents = await loadDocuments();
      const document = {
        id: crypto.randomUUID(),
        title,
        term,
        category,
        fileName: sourceType === "file" ? fileName : "",
        mimeType,
        sourceType,
        linkUrl: sourceType === "drive" ? driveUrl : "",
        storageName,
        published: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      documents.unshift(document);
      await saveJson(filePaths.documents, documents);
      return sendJson(response, 201, document);
    }

    const documentAction = url.pathname.match(/^\/api\/admin\/documents\/([0-9a-f-]+)\/(publish|delete)$/);
    if (documentAction) {
      if (!adminOnly(response, session)) return;
      const documents = await loadDocuments();
      const index = documents.findIndex((item) => item.id === documentAction[1]);
      if (index < 0) return sendJson(response, 404, { error: "العنصر غير موجود." });
      const document = documents[index];
      if (request.method === "POST" && documentAction[2] === "publish") {
        const body = await readJson(request);
        if (typeof body.published !== "boolean") return sendJson(response, 400, { error: "حالة النشر غير صالحة." });
        document.published = body.published;
        document.updatedAt = new Date().toISOString();
        await saveJson(filePaths.documents, documents);
        return sendJson(response, 200, { published: document.published });
      }
      if (request.method === "POST" && documentAction[2] === "delete") {
        documents.splice(index, 1);
        if (document.storageName) await fs.rm(path.join(uploadsDirectory, document.storageName), { force: true });
        await saveJson(filePaths.documents, documents);
        return sendJson(response, 200, { ok: true });
      }
      return sendJson(response, 405, { error: "طريقة الطلب غير مدعومة." });
    }

    const editDocumentMatch = url.pathname.match(/^\/api\/admin\/documents\/([0-9a-f-]+)$/);
    if (editDocumentMatch) {
      if (!adminOnly(response, session)) return;
      if (request.method !== "PUT") return sendJson(response, 405, { error: "طريقة الطلب غير مدعومة." });
      const body = await readJson(request);
      const documents = await loadDocuments();
      const document = documents.find((item) => item.id === editDocumentMatch[1]);
      if (!document) return sendJson(response, 404, { error: "العنصر غير موجود." });
      const title = cleanText(body.title);
      const term = String(body.term);
      if (!title || !TERMS.has(term) || !CATEGORY_VALUES.has(body.category)) {
        return sendJson(response, 400, { error: "تحقق من العنوان والثلاثي ونوع المورد." });
      }
      let newStorageName = document.storageName;
      let newFileName = document.fileName;
      let newMimeType = document.mimeType;
      let sourceType = document.sourceType || "file";
      let linkUrl = document.linkUrl || "";
      const fileName = typeof body.fileName === "string" ? path.basename(body.fileName) : "";
      const extension = fileExtension(fileName);
      if (body.fileData) {
        if (!DOCUMENT_EXTENSIONS.has(extension)) return sendJson(response, 400, { error: "صيغة الملف غير مدعومة." });
        const file = decodeBase64(body.fileData, MAX_UPLOAD_BYTES);
        if (!file) return sendJson(response, 413, { error: "حجم الملف يجب ألا يتجاوز 10 ميغابايت." });
        newStorageName = `${crypto.randomUUID()}${extension}`;
        await fs.writeFile(path.join(uploadsDirectory, newStorageName), file, { mode: 0o600 });
        newFileName = fileName;
        newMimeType = MIME_TYPES[extension];
        sourceType = "file";
        linkUrl = "";
      } else if (cleanText(body.driveUrl)) {
        if (!isGoogleDriveUrl(body.driveUrl)) return sendJson(response, 400, { error: "رابط Google Drive غير صالح." });
        if (document.storageName) await fs.rm(path.join(uploadsDirectory, document.storageName), { force: true });
        newStorageName = "";
        newFileName = "";
        newMimeType = "";
        sourceType = "drive";
        linkUrl = cleanText(body.driveUrl, 2048);
      }
      Object.assign(document, {
        title,
        term,
        category: body.category,
        fileName: newFileName,
        mimeType: newMimeType,
        sourceType,
        linkUrl,
        storageName: newStorageName,
        updatedAt: new Date().toISOString(),
      });
      await saveJson(filePaths.documents, documents);
      return sendJson(response, 200, document);
    }

    if (request.method === "GET" && url.pathname === "/api/lessons") {
      if (!role) return sendJson(response, 401, { error: "يلزم تسجيل الدخول أولاً." });
      const lessons = await loadLessons();
      return sendJson(response, 200, lessons.filter((item) => item.published || role === "admin"));
    }

    if (request.method === "POST" && url.pathname === "/api/admin/lessons") {
      if (!adminOnly(response, session)) return;
      const body = await readJson(request);
      const lessons = await loadLessons();
      const oldLesson = body.id ? lessons.find((item) => item.id === body.id) : null;
      if (body.id && !oldLesson) return sendJson(response, 404, { error: "الدرس غير موجود." });
      const result = await createLesson(body, oldLesson);
      if (result.error) return sendJson(response, 400, { error: result.error });
      if (oldLesson) {
        const index = lessons.indexOf(oldLesson);
        lessons[index] = result.lesson;
      } else {
        lessons.unshift(result.lesson);
      }
      const retainedImages = new Set(result.lesson.steps.map((step) => step.imageName).filter(Boolean));
      for (const step of oldLesson?.steps || []) {
        if (step.imageName && !retainedImages.has(step.imageName)) {
          await fs.rm(path.join(uploadsDirectory, step.imageName), { force: true });
        }
      }
      await saveJson(filePaths.lessons, lessons);
      return sendJson(response, oldLesson ? 200 : 201, result.lesson);
    }

    const lessonAction = url.pathname.match(/^\/api\/admin\/lessons\/([0-9a-f-]+)\/(publish|delete)$/);
    if (lessonAction) {
      if (!adminOnly(response, session)) return;
      const lessons = await loadLessons();
      const index = lessons.findIndex((item) => item.id === lessonAction[1]);
      if (index < 0) return sendJson(response, 404, { error: "الدرس غير موجود." });
      const lesson = lessons[index];
      if (request.method === "POST" && lessonAction[2] === "publish") {
        const body = await readJson(request);
        if (typeof body.published !== "boolean") return sendJson(response, 400, { error: "حالة النشر غير صالحة." });
        lesson.published = body.published;
        lesson.updatedAt = new Date().toISOString();
        await saveJson(filePaths.lessons, lessons);
        return sendJson(response, 200, { published: lesson.published });
      }
      if (request.method === "POST" && lessonAction[2] === "delete") {
        lessons.splice(index, 1);
        await Promise.all(lesson.steps.map((step) =>
          step.imageName ? fs.rm(path.join(uploadsDirectory, step.imageName), { force: true }) : Promise.resolve(),
        ));
        await saveJson(filePaths.lessons, lessons);
        return sendJson(response, 200, { ok: true });
      }
      return sendJson(response, 405, { error: "طريقة الطلب غير مدعومة." });
    }

    const lessonImageMatch = url.pathname.match(/^\/api\/lessons\/([0-9a-f-]+)\/images\/(\d+)$/);
    if (request.method === "GET" && lessonImageMatch) {
      if (!role) return sendJson(response, 401, { error: "يلزم تسجيل الدخول أولاً." });
      const lessons = await loadLessons();
      const lesson = lessons.find((item) => item.id === lessonImageMatch[1]);
      const step = lesson?.steps[Number(lessonImageMatch[2])];
      if (!lesson || !step || (!lesson.published && role !== "admin")) {
        return sendJson(response, 404, { error: "الصورة غير موجودة." });
      }
      if (step.imageName) {
        return serveStoredFile(response, path.join(uploadsDirectory, step.imageName), step.imageMime, step.imageName);
      }
      return sendJson(response, 404, { error: "الصورة غير موجودة." });
    }

    if (request.method === "GET" && url.pathname === "/api/admin/students") {
      if (!adminOnly(response, session)) return;
      const students = await loadStudents();
      return sendJson(response, 200, students.map(({ normalizedName, ...student }) => student));
    }

    const studentAction = url.pathname.match(/^\/api\/admin\/students\/([0-9a-f-]+)\/(ban|unban)$/);
    if (studentAction) {
      if (!adminOnly(response, session)) return;
      if (request.method !== "POST") return sendJson(response, 405, { error: "طريقة الطلب غير مدعومة." });
      const students = await loadStudents();
      const student = students.find((item) => item.id === studentAction[1]);
      if (!student) return sendJson(response, 404, { error: "التلميذ غير موجود." });
      student.banned = studentAction[2] === "ban";
      student.updatedAt = new Date().toISOString();
      await saveJson(filePaths.students, students);
      return sendJson(response, 200, { banned: student.banned });
    }

    if (request.method === "GET" && url.pathname === "/api/admin/stats") {
      if (!adminOnly(response, session)) return;
      const [documents, lessons, students] = await Promise.all([loadDocuments(), loadLessons(), loadStudents()]);
      return sendJson(response, 200, {
        publishedLessons: lessons.filter((item) => item.published).length,
        drafts: documents.filter((item) => !item.published).length + lessons.filter((item) => !item.published).length,
        students: students.length,
        bannedStudents: students.filter((item) => item.banned).length,
      });
    }

    if (url.pathname === "/api/admin/backup") {
      if (!adminOnly(response, session)) return;
      if (request.method === "GET") {
        const [documents, lessons, students, settings] = await Promise.all([
          loadDocuments(), loadLessons(), loadStudents(), loadSettings(),
        ]);
        const files = {};
        const fileNames = [
          ...documents.map((item) => item.storageName).filter(Boolean),
          ...lessons.flatMap((item) => item.steps.map((step) => step.imageName).filter(Boolean)),
        ];
        let backupSize = 0;
        for (const name of new Set(fileNames)) {
          const file = await fs.readFile(path.join(uploadsDirectory, name));
          backupSize += file.length;
          if (backupSize > MAX_BACKUP_BYTES) return sendJson(response, 413, { error: "حجم النسخة الاحتياطية أكبر من الحد المسموح." });
          files[name] = file.toString("base64");
        }
        const backup = JSON.stringify({ version: 1, createdAt: new Date().toISOString(), documents, lessons, students, settings, files });
        if (Buffer.byteLength(backup) > MAX_BACKUP_BYTES) {
          return sendJson(response, 413, { error: "حجم النسخة الاحتياطية أكبر من الحد المسموح." });
        }
        response.writeHead(200, {
          "Cache-Control": "no-store",
          "Content-Disposition": 'attachment; filename="club-mathematiques-backup.json"',
          "Content-Length": Buffer.byteLength(backup),
          "Content-Type": "application/json; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
        });
        return response.end(backup);
      }
      if (request.method !== "POST") return sendJson(response, 405, { error: "طريقة الطلب غير مدعومة." });
      const backup = await readJson(request, MAX_BACKUP_BYTES);
      const restored = await restoreBackup(backup);
      if (restored.error) return sendJson(response, 400, { error: restored.error });
      return sendJson(response, 200, { ok: true });
    }

    if (request.method === "GET" && url.pathname.startsWith("/api/documents/")) {
      if (!role) return sendJson(response, 401, { error: "يلزم تسجيل الدخول أولاً." });
      const fileMatch = url.pathname.match(/^\/api\/documents\/([0-9a-f-]+)\/file$/);
      if (!fileMatch) return sendJson(response, 404, { error: "المسار غير موجود." });
      const documents = await loadDocuments();
      const document = documents.find((item) => item.id === fileMatch[1]);
      if (!document || !document.storageName || (!document.published && role !== "admin")) {
        return sendJson(response, 404, { error: "الوثيقة غير موجودة." });
      }
      return serveStoredFile(
        response,
        path.join(uploadsDirectory, document.storageName),
        document.mimeType,
        document.fileName,
      );
    }

    return sendJson(response, 404, { error: "المسار غير موجود." });
  }

  async function restoreBackup(backup) {
    if (
      !backup || backup.version !== 1 || !Array.isArray(backup.documents) ||
      !Array.isArray(backup.lessons) || !Array.isArray(backup.students) ||
      !backup.settings || typeof backup.files !== "object" || !backup.files
    ) return { error: "ملف النسخة الاحتياطية غير صالح أو غير مدعوم." };

    const documents = [];
    for (const item of backup.documents) {
      if (
        !item || !UUID_PATTERN.test(item.id) || !cleanText(item.title) ||
        !TERMS.has(String(item.term)) || !CATEGORY_VALUES.has(item.category) ||
        typeof item.published !== "boolean"
      ) return { error: "تحتوي النسخة الاحتياطية على وثيقة غير صالحة." };
      const sourceType = item.sourceType || (item.storageName ? "file" : "drive");
      if (sourceType === "drive") {
        if (!isGoogleDriveUrl(item.linkUrl)) return { error: "رابط في النسخة الاحتياطية غير صالح." };
        documents.push({ ...item, sourceType, storageName: "", fileName: "", mimeType: "" });
      } else if (sourceType === "file") {
        const extension = fileExtension(item.fileName);
        if (!DOCUMENT_EXTENSIONS.has(extension)) return { error: "صيغة ملف في النسخة الاحتياطية غير مدعومة." };
        const storageName = `${item.id}${extension}`;
        documents.push({
          ...item,
          sourceType,
          backupStorageName: item.storageName,
          storageName,
          mimeType: MIME_TYPES[extension],
        });
      } else {
        return { error: "نوع وثيقة في النسخة الاحتياطية غير صالح." };
      }
    }

    const lessons = [];
    for (const lesson of backup.lessons) {
      if (
        !lesson || !UUID_PATTERN.test(lesson.id) || !cleanText(lesson.title) ||
        !TERMS.has(String(lesson.term)) || typeof lesson.published !== "boolean" ||
        !Array.isArray(lesson.steps) || lesson.steps.length === 0 || lesson.steps.length > 30
      ) return { error: "تحتوي النسخة الاحتياطية على درس غير صالح." };
      const steps = [];
      for (const step of lesson.steps) {
        if (!step || !isImageUrl(step.imageUrl || "")) return { error: "رابط صورة في النسخة الاحتياطية غير صالح." };
        let imageName = "";
        let imageMime = "";
        if (step.imageName) {
          const extension = fileExtension(step.imageName);
          if (!IMAGE_EXTENSIONS.has(extension)) return { error: "صيغة صورة في النسخة الاحتياطية غير مدعومة." };
          imageName = `${lesson.id}-${crypto.randomUUID()}${extension}`;
          imageMime = MIME_TYPES[extension];
        }
        steps.push({
          text: cleanText(step.text, 5000),
          nextLabel: cleanText(step.nextLabel, 80) || "الخطوة التالية",
          imageUrl: cleanText(step.imageUrl, 2048),
          imageName,
          imageMime,
        });
      }
      lessons.push({ ...lesson, steps });
    }

    const students = [];
    for (const student of backup.students) {
      const name = cleanStudentName(student?.name);
      if (!student || !UUID_PATTERN.test(student.id) || !name || typeof student.banned !== "boolean") {
        return { error: "تحتوي النسخة الاحتياطية على سجل تلميذ غير صالح." };
      }
      students.push({
        ...student,
        name,
        normalizedName: normalizedName(name),
        visits: Math.max(0, Number(student.visits) || 0),
      });
    }

    const restoredFiles = new Map();
    let totalBytes = 0;
    for (const [name, encoded] of Object.entries(backup.files)) {
      const data = decodeBase64(encoded, MAX_BACKUP_FILE_BYTES);
      if (!data) return { error: "ملف في النسخة الاحتياطية تالف أو أكبر من الحد المسموح." };
      totalBytes += data.length;
      if (totalBytes > MAX_BACKUP_BYTES) return { error: "حجم الملفات في النسخة الاحتياطية أكبر من الحد المسموح." };
      restoredFiles.set(name, data);
    }

    const newFiles = new Map();
    for (const item of documents) {
      if (!item.storageName) continue;
      const extension = fileExtension(item.storageName);
      const matching = Object.entries(backup.files).find(([name]) => name === item.backupStorageName);
      if (!matching) return { error: "ملف وثيقة مفقود من النسخة الاحتياطية." };
      newFiles.set(item.storageName, restoredFiles.get(matching[0]));
      delete item.backupStorageName;
    }
    for (const lesson of backup.lessons) {
      const restoredLesson = lessons.find((item) => item.id === lesson.id);
      for (let index = 0; index < lesson.steps.length; index += 1) {
        const oldStep = lesson.steps[index];
        if (!oldStep.imageName) continue;
        const matching = restoredFiles.get(oldStep.imageName);
        if (!matching) return { error: "صورة درس مفقودة من النسخة الاحتياطية." };
        const newName = restoredLesson.steps[index].imageName;
        newFiles.set(newName, matching);
      }
    }

    const settings = {
      announcement: {
        text: cleanText(backup.settings.announcement?.text, 300),
        visible: Boolean(backup.settings.announcement?.visible && cleanText(backup.settings.announcement?.text, 300)),
      },
    };
    const stagingDirectory = path.join(dataDirectory, `restore-${crypto.randomUUID()}`);
    const stagedUploads = path.join(stagingDirectory, "uploads");
    await fs.mkdir(stagedUploads, { recursive: true, mode: 0o700 });
    for (const [name, data] of newFiles) {
      if (!/^[a-zA-Z0-9._-]{1,180}$/.test(name) || name.includes("..")) {
        await fs.rm(stagingDirectory, { recursive: true, force: true });
        return { error: "اسم ملف في النسخة الاحتياطية غير صالح." };
      }
      await fs.writeFile(path.join(stagedUploads, name), data, { mode: 0o600 });
    }

    const stagedData = {
      documents: { documents },
      lessons: { lessons },
      students: { students },
      settings: { settings },
    };
    const tempPaths = {};
    for (const [key, value] of Object.entries(stagedData)) {
      tempPaths[key] = path.join(stagingDirectory, `${key}.json`);
      await fs.writeFile(tempPaths[key], JSON.stringify(value[key], null, 2), { mode: 0o600 });
    }
    const oldUploads = path.join(dataDirectory, `uploads-old-${crypto.randomUUID()}`);
    const oldData = {};
    for (const [key, filePath] of Object.entries(filePaths)) {
      oldData[key] = await fs.readFile(filePath).catch((error) => error.code === "ENOENT" ? null : Promise.reject(error));
    }
    let swappedUploads = false;
    try {
      await fs.rename(uploadsDirectory, oldUploads);
      await fs.rename(stagedUploads, uploadsDirectory);
      swappedUploads = true;
      for (const [key, filePath] of Object.entries(filePaths)) {
        await fs.rename(tempPaths[key], filePath);
      }
    } catch (error) {
      if (swappedUploads) {
        await fs.rm(uploadsDirectory, { recursive: true, force: true });
      }
      await fs.rename(oldUploads, uploadsDirectory).catch(() => {});
      for (const [key, filePath] of Object.entries(filePaths)) {
        if (oldData[key]) await fs.writeFile(filePath, oldData[key], { mode: 0o600 });
        else await fs.rm(filePath, { force: true });
      }
      await fs.rm(stagingDirectory, { recursive: true, force: true });
      return { error: "تعذّرت استعادة النسخة الاحتياطية؛ بقيت البيانات السابقة كما هي." };
    }
    await fs.rm(oldUploads, { recursive: true, force: true });
    await fs.rm(stagingDirectory, { recursive: true, force: true });
    return { ok: true };
  }

  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://localhost");
      if (url.pathname.startsWith("/api/")) {
        await handleApi(request, response, url);
        return;
      }
      if (request.method !== "GET" && request.method !== "HEAD") {
        sendJson(response, 405, { error: "طريقة الطلب غير مدعومة." });
        return;
      }
      const requestedPath = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      const filePath = path.resolve(publicDirectory, requestedPath);
      if (!filePath.startsWith(`${publicDirectory}${path.sep}`)) {
        sendJson(response, 404, { error: "الصفحة غير موجودة." });
        return;
      }
      const contentTypes = {
        ".css": "text/css; charset=utf-8",
        ".html": "text/html; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".svg": "image/svg+xml",
      };
      const contentType = contentTypes[path.extname(filePath)];
      if (!contentType) {
        sendJson(response, 404, { error: "الصفحة غير موجودة." });
        return;
      }
      const content = await fs.readFile(filePath);
      response.writeHead(200, {
        "Cache-Control": "no-cache",
        "Content-Length": content.length,
        "Content-Security-Policy": "default-src 'self'; connect-src 'self'; img-src 'self' https: data:; style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'",
        "Content-Type": contentType,
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
      });
      response.end(request.method === "HEAD" ? undefined : content);
    } catch (error) {
      if (response.headersSent || response.destroyed) return;
      if (error.status) {
        sendJson(response, error.status, { error: error.message });
        return;
      }
      console.error("Request failed:", error);
      sendJson(response, 500, { error: "حدث خطأ. حاول مرة أخرى." });
    }
  });

  server.initialize = async () => {
    await fs.mkdir(uploadsDirectory, { recursive: true, mode: 0o700 });
    for (const filePath of Object.values(filePaths)) {
      const fallback = filePath === filePaths.settings ? { announcement: { text: "", visible: false } } : [];
      await loadJson(filePath, fallback);
    }
  };
  return server;
}

if (require.main === module) {
  const server = createServer();
  server.initialize()
    .then(() => server.listen(PORT, "0.0.0.0", () => {
      console.log(`Club des mathématiques listening on port ${PORT}`);
    }))
    .catch((error) => {
      console.error("Server startup failed:", error);
      process.exitCode = 1;
    });
}

module.exports = { createServer };
