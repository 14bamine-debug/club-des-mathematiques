const crypto = require("node:crypto");
const nodeFs = require("node:fs");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");

const PORT = Number(process.env.PORT || 3000);
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_VIDEO_REQUEST_BYTES = 70 * 1024 * 1024;
const MAX_LESSON_IMAGE_BYTES = 1024 * 1024;
const MAX_JSON_BYTES = 15 * 1024 * 1024;
const MAX_BACKUP_BYTES = 100 * 1024 * 1024;
const MAX_BACKUP_FILE_BYTES = 50 * 1024 * 1024;
const MAX_BACKUP_JSON_BYTES = 140 * 1024 * 1024;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_ATTEMPT_LIMIT = 8;
const CATEGORY_VALUES = new Set(["interactive-lessons", "qcm", "tests", "series"]);
const TERMS = new Set(["1", "2", "3"]);
const DOCUMENT_EXTENSIONS = new Set([
  ".pdf", ".doc", ".docx", ".ppt", ".pptx", ".png", ".jpg", ".jpeg", ".webp",
]);
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const VIDEO_EXTENSIONS = new Set([".mp4", ".webm", ".mov"]);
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
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
};
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SUBSCRIPTION_PLANS = {
  standard: { name: "Standard", price: 0, features: ["السلاسل", "الكلاسام"] },
  maths_plus: { name: "Maths Plus", price: 0, features: ["الدروس التفاعلية", "QCM", "الفروض", "السلاسل", "الكلاسام"] },
  maths_premium: { name: "Maths Premium", price: 0, features: ["جميع موارد النادي", "الفيديوهات التعليمية", "الكلاسام"] },
  maths_elite_vip: { name: "Maths Élite VIP", price: 0, features: ["جميع الموارد", "الفيديوهات التعليمية", "الكلاسام", "امتيازات VIP"] },
};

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

const LEVELS = ["السنة السابعة", "السنة الثامنة", "السنة التاسعة", "الأولى ثانوي", "الثانية ثانوي", "الثالثة ثانوي", "البكالوريا"];

function itemLevel(item) {
  return LEVELS.includes(item?.level) ? item.level : LEVELS[0];
}

function resolveLevel(value, previous) {
  if (value === undefined || value === null || value === "") return itemLevel(previous);
  return LEVELS.includes(value) ? value : null;
}

function defaultAcademicYear(date = new Date()) {
  const start = date.getMonth() >= 8 ? date.getFullYear() : date.getFullYear() - 1;
  return `${start}-${start + 1}`;
}

function safeUsername(value) {
  return typeof value === "string" && /^[a-zA-Z0-9._-]{3,24}$/.test(value);
}

function passwordDigest(password, salt = crypto.randomBytes(16).toString("hex")) {
  return {
    salt,
    hash: crypto.scryptSync(password, salt, 64).toString("hex"),
  };
}

function verifyPassword(password, salt, expectedHash) {
  if (typeof password !== "string" || !salt || !expectedHash) return false;
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function suggestedUsernameBase(name) {
  const latin = name.normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[أإآ]/g, "a")
    .replace(/[بتث]/g, "b")
    .replace(/[جحخ]/g, "j")
    .replace(/[دذ]/g, "d")
    .replace(/[ر]/g, "r")
    .replace(/[ز]/g, "z")
    .replace(/[سش]/g, "s")
    .replace(/[صض]/g, "s")
    .replace(/[طظ]/g, "t")
    .replace(/[عغ]/g, "a")
    .replace(/[فق]/g, "f")
    .replace(/[كل]/g, "k")
    .replace(/[من]/g, "m")
    .replace(/[وه]/g, "h")
    .replace(/[يى]/g, "y")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/^\.+|\.+$/g, "")
    .slice(0, 18);
  return latin.length >= 3 ? latin : "eleve";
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
    videos: path.join(dataDirectory, "videos.json"),
    students: path.join(dataDirectory, "students.json"),
    settings: path.join(dataDirectory, "settings.json"),
    trash: path.join(dataDirectory, "trash.json"),
    activity: path.join(dataDirectory, "activity.json"),
  };
  const sessions = new Map();
  const eventClients = new Set();
  const MAX_ACTIVITY_ENTRIES = 5000;
  const ACTIVITY_LABELS = [
    [/^\/api\/admin\/login$/, "دخول الأستاذ"],
    [/^\/api\/(student\/)?login$|^\/api\/student\/login$/, "دخول تلميذ"],
    [/^\/api\/student\/register$/, "تسجيل تلميذ جديد"],
    [/^\/api\/student\/level$/, "تغيير مستوى تلميذ"],
    [/^\/api\/admin\/advance-year$/, "تغيير السنة الدراسية"],
    [/^\/api\/admin\/years$/, "إضافة سنة دراسية"],
    [/^\/api\/admin\/documents/, "تعديل المستندات"],
    [/^\/api\/admin\/lessons/, "تعديل الدروس التفاعلية"],
    [/^\/api\/admin\/videos/, "تعديل الفيديوهات"],
    [/^\/api\/admin\/students/, "إدارة التلاميذ"],
    [/^\/api\/admin\/backup|^\/api\/admin\/import/, "النسخ الاحتياطي"],
    [/^\/api\/admin\/trash/, "القمامة"],
    [/^\/api\/admin\/announcement$/, "تحديث الإعلان"],
    [/^\/api\/admin\/certificate/, "إعدادات الشهادة"],
  ];
  let activityQueue = Promise.resolve();
  function recordActivity(request, response, url, session) {
    const isLogin = /login$/.test(url.pathname);
    if (response.statusCode >= 300 && !isLogin) return;
    if (url.pathname === "/api/logout") return;
    const label = ACTIVITY_LABELS.find(([pattern]) => pattern.test(url.pathname))?.[1] || "نشاط";
    activityQueue = activityQueue.then(async () => {
      let actor = session?.role === "admin" ? "الأستاذ" : "";
      if (session?.role === "student") {
        const student = (await loadStudents()).find((item) => item.id === session.studentId);
        actor = student ? `تلميذ: ${student.name}` : "تلميذ";
      }
      if (!actor) actor = url.pathname.includes("/admin/") ? "الأستاذ" : "تلميذ";
      const entries = await loadJson(filePaths.activity, []);
      entries.push({
        at: new Date().toISOString(),
        actor,
        action: label,
        method: request.method,
        path: url.pathname,
        ok: response.statusCode < 300,
      });
      await saveJson(filePaths.activity, entries.slice(-MAX_ACTIVITY_ENTRIES));
    }).catch((error) => console.error("Activity log failed:", error));
  }
  function broadcastChange(scope) {
    const message = `event: change\ndata: ${JSON.stringify({ scope, at: Date.now() })}\n\n`;
    for (const client of eventClients) client.write(message);
  }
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
  const loadVideos = () => loadJson(filePaths.videos, []);
  const loadTrash = () => loadJson(filePaths.trash, []);
  async function loadSettings() {
    const currentYear = defaultAcademicYear();
    const defaults = {
      announcement: { text: "", visible: false },
      academicYears: [currentYear],
      currentYear,
      levels: [...LEVELS],
      certificate: { title: "شهادة تقدير", signatory: "الأستاذ أمين البجاوي", color: "#1d5fc4" },
    };
    const stored = await loadJson(filePaths.settings, defaults);
    return {
      ...defaults,
      ...stored,
      announcement: { ...defaults.announcement, ...stored.announcement },
      academicYears: Array.isArray(stored.academicYears) && stored.academicYears.length
        ? stored.academicYears
        : defaults.academicYears,
      currentYear: stored.currentYear || defaults.currentYear,
      levels: [...LEVELS],
      certificate: { ...defaults.certificate, ...stored.certificate },
    };
  }
  const loadCurrentYear = async () => (await loadSettings()).currentYear || defaultAcademicYear();
  // Grand opening: every plan is free, so every student has full access.
  const activeSubscription = (student, currentYear) =>
    student?.subscriptions?.find((item) => item.year === currentYear && item.status === "active") || (student
      ? {
        id: "free-opening",
        plan: "maths_elite_vip",
        year: currentYear,
        status: "active",
        grantedFree: true,
        grantedBy: "opening",
        startedAt: student.createdAt || new Date().toISOString(),
      }
      : null);
  const planFeatures = {
    standard: new Set(["series", "classam"]),
    maths_plus: new Set(["series", "classam", "tests", "qcm", "interactive-lessons"]),
    maths_premium: new Set(["series", "classam", "tests", "qcm", "interactive-lessons", "videos"]),
    maths_elite_vip: new Set(["series", "classam", "tests", "qcm", "interactive-lessons", "videos"]),
  };
  function studentHasFeature(student, feature, currentYear) {
    const subscription = activeSubscription(student, currentYear);
    return Boolean(subscription && planFeatures[subscription.plan]?.has(feature));
  }

  async function sanitizeStudent(student) {
    const { normalizedName, passwordSalt, passwordHash, ...safeStudent } = student;
    const settings = await loadSettings();
    const currentSubscription = activeSubscription(student, settings.currentYear);
    safeStudent.currentSubscription = currentSubscription
      ? {
        plan: currentSubscription.plan,
        year: currentSubscription.year,
        status: currentSubscription.status,
        grantedFree: currentSubscription.grantedFree,
        startedAt: currentSubscription.startedAt,
      }
      : null;
    safeStudent.xp = Number(student.xp) || 0;
    safeStudent.level = LEVELS.includes(student.level) ? student.level : LEVELS[0];
    safeStudent.availableLevels = settings.levels;
    safeStudent.certificate = student.certificate || null;
    if (
      currentSubscription?.plan === "maths_elite_vip" &&
      currentSubscription.paymentVerified === true &&
      process.env.VIP_CONTACT_PHONE
    ) {
      safeStudent.eliteContactPhone = process.env.VIP_CONTACT_PHONE;
    }
    return safeStudent;
  }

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

  async function moveToTrash(type, item) {
    const trash = await loadTrash();
    trash.unshift({
      id: crypto.randomUUID(),
      type,
      deletedAt: new Date().toISOString(),
      item,
    });
    await saveJson(filePaths.trash, trash);
  }

  async function grantSubscription(student, plan, year, grantedBy = "teacher") {
    if (!SUBSCRIPTION_PLANS[plan]) return false;
    student.subscriptions ||= [];
    student.subscriptions = student.subscriptions.filter((subscription) => subscription.year !== year);
    student.subscriptions.unshift({
      id: crypto.randomUUID(),
      plan,
      year,
      status: "active",
      grantedFree: grantedBy === "teacher",
      grantedBy,
      startedAt: new Date().toISOString(),
      expiresAt: `${Number(year.slice(0, 4)) + 1}-08-31T23:59:59.999Z`,
    });
    return true;
  }

  async function createLesson(body, oldLesson = null) {
    const title = cleanText(body.title);
    const term = String(body.term);
    const level = resolveLevel(body.level, oldLesson);
    if (!level) return { error: "المستوى الدراسي غير صالح." };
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
          level,
          steps,
          published: oldLesson ? oldLesson.published : body.published === true,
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
      url.pathname !== "/api/admin/login" &&
      url.pathname !== "/api/student/suggestions"
    ) {
      const students = await loadStudents();
      const student = students.find((item) => item.id === session.studentId);
      if (!student || student.banned) {
        return sendJson(response, 403, {
          code: "student_banned",
          error: "تم حظر هذا الحساب. تواصل مع الأستاذ إذا كنت تعتقد أن ذلك حدث بالخطأ.",
        });
      }
      const currentYear = await loadCurrentYear();
      const publicStudentRoutes = new Set([
        "/api/session",
        "/api/site",
        "/api/student/profile",
        "/api/student/plans",
        "/api/student/checkout",
      ]);
      if (!publicStudentRoutes.has(url.pathname) && !activeSubscription(student, currentYear)) {
        return sendJson(response, 402, {
          code: "subscription_required",
          error: "اختر باقة سنوية واطلب تفعيلها من الأستاذ للوصول إلى الموارد.",
        });
      }
    }

    if (request.method === "GET" && url.pathname === "/api/session") {
      return sendJson(response, 200, { role });
    }

    if (request.method === "POST" && url.pathname === "/api/student/suggestions") {
      const body = await readJson(request);
      if (typeof body.inviteCode !== "string" || !safeEqual(body.inviteCode, studentCode)) {
        return sendJson(response, 401, { error: "أدخل رمز الدعوة العام الصحيح أولاً." });
      }
      const name = cleanStudentName(body.fullName);
      if (!name) return sendJson(response, 400, { error: "أدخل الاسم واللقب أولاً." });
      const students = await loadStudents();
      const taken = new Set(students.map((item) => item.username?.toLowerCase()).filter(Boolean));
      const base = suggestedUsernameBase(name);
      const suggestions = [];
      for (let suffix = 1; suggestions.length < 5 && suffix < 10000; suffix += 1) {
        const username = `${base}${suffix}`;
        if (!taken.has(username)) suggestions.push(username);
      }
      return sendJson(response, 200, { suggestions });
    }

    if (request.method === "POST" && url.pathname === "/api/student/register") {
      const address = getClientAddress(request);
      if (isRateLimited(address)) return sendJson(response, 429, { error: "محاولات كثيرة. حاول لاحقاً." });
      const body = await readJson(request);
      if (typeof body.inviteCode !== "string" || !safeEqual(body.inviteCode, studentCode)) {
        recordFailedLogin(address);
        return sendJson(response, 401, { error: "رمز الدعوة العام غير صحيح.", fieldErrors: { inviteCode: "رمز الدعوة العام غير صحيح." } });
      }
      const name = cleanStudentName(body.fullName);
      if (!name) return sendJson(response, 400, { error: "أدخل الاسم واللقب بشكل صحيح.", fieldErrors: { fullName: "أدخل الاسم واللقب بشكل صحيح." } });
      if (!safeUsername(body.username)) {
        return sendJson(response, 400, { error: "اسم المستخدم يجب أن يتكون من 3 إلى 24 حرفاً لاتينياً أو رقماً.", fieldErrors: { username: "اسم المستخدم غير صالح." } });
      }
      if (typeof body.password !== "string" || body.password.length < 8 || body.password.length > 128) {
        return sendJson(response, 400, { error: "الرمز الشخصي يجب ألا يقل عن 8 أحرف.", fieldErrors: { password: "الرمز الشخصي يجب ألا يقل عن 8 أحرف." } });
      }
      const students = await loadStudents();
      if (students.some((item) => item.username?.toLowerCase() === body.username.toLowerCase())) {
        return sendJson(response, 409, { error: "اسم المستخدم مستعمل. اختر اقتراحاً آخر.", fieldErrors: { username: "اسم المستخدم مستعمل." } });
      }
      const normalized = normalizedName(name);
      const previousAccount = students.find((item) => item.normalizedName === normalized);
      if (previousAccount?.banned) {
        return sendJson(response, 403, { code: "student_banned", error: "تم حظر هذا الحساب. تواصل مع الأستاذ." });
      }
      if (previousAccount) {
        return sendJson(response, 409, { error: "هذا الاسم مسجل من قبل. سجّل الدخول باسم المستخدم الخاص بك." });
      }
      const credentials = passwordDigest(body.password);
      const student = {
        id: crypto.randomUUID(),
        name,
        normalizedName: normalized,
        username: body.username,
        passwordSalt: credentials.salt,
        passwordHash: credentials.hash,
        visits: 1,
        xp: 0,
        completedLessonIds: [],
        subscriptions: [],
        level: LEVELS[0],
        certificates: [],
        banned: false,
        createdAt: new Date().toISOString(),
        lastLoginAt: new Date().toISOString(),
      };
      students.push(student);
      await saveJson(filePaths.students, students);
      loginAttempts.delete(address);
      setSession(response, "student", student.id);
      return sendJson(response, 201, { role: "student", needsSubscription: true });
    }

    if (request.method === "POST" && (url.pathname === "/api/login" || url.pathname === "/api/student/login")) {
      const address = getClientAddress(request);
      if (isRateLimited(address)) {
        return sendJson(response, 429, { error: "محاولات كثيرة. حاول لاحقاً." });
      }
      const body = await readJson(request);
      if (!safeUsername(body.username) || typeof body.password !== "string") {
        recordFailedLogin(address);
        return sendJson(response, 401, { error: "اسم المستخدم أو الرمز الشخصي غير صحيح." });
      }
      const students = await loadStudents();
      const student = students.find((item) => item.username?.toLowerCase() === body.username.toLowerCase());
      if (!student || !verifyPassword(body.password, student.passwordSalt, student.passwordHash)) {
        recordFailedLogin(address);
        return sendJson(response, 401, { error: "اسم المستخدم أو الرمز الشخصي غير صحيح." });
      }
      if (student?.banned) {
        return sendJson(response, 403, {
          code: "student_banned",
          error: "تم حظرك من دخول الموقع. تواصل مع الأستاذ.",
        });
      }
      student.visits += 1;
      student.lastLoginAt = new Date().toISOString();
      await saveJson(filePaths.students, students);
      loginAttempts.delete(address);
      setSession(response, "student", student.id);
      return sendJson(response, 200, { role: "student", needsSubscription: !activeSubscription(student, await loadCurrentYear()) });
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

    if (request.method === "GET" && url.pathname === "/api/student/profile") {
      if (session?.role !== "student") return sendJson(response, session ? 403 : 401, { error: "يلزم تسجيل الدخول بحساب تلميذ." });
      const students = await loadStudents();
      const student = students.find((item) => item.id === session.studentId);
      return sendJson(response, 200, {
        student: await sanitizeStudent(student),
        plans: SUBSCRIPTION_PLANS,
        currentYear: await loadCurrentYear(),
        bankCardPaymentsAvailable: false,
        certificateSettings: (await loadSettings()).certificate,
      });
    }

    if (request.method === "GET" && url.pathname === "/api/student/plans") {
      if (!session) return sendJson(response, 401, { error: "يلزم تسجيل الدخول أولاً." });
      return sendJson(response, 200, {
        plans: SUBSCRIPTION_PLANS,
        currentYear: await loadCurrentYear(),
        bankCardPaymentsAvailable: false,
      });
    }

    if (request.method === "POST" && url.pathname === "/api/student/checkout") {
      if (session?.role !== "student") return sendJson(response, session ? 403 : 401, { error: "يلزم تسجيل الدخول بحساب تلميذ." });
      return sendJson(response, 503, {
        code: "bank_gateway_not_configured",
        error: "الدفع بالبطاقة البنكية غير مفعّل بعد. يلزم ربط بوابة الدفع الإلكتروني الخاصة بالبنك والتحقق من الدفع لدى البنك قبل تفعيل الباقة.",
      });
    }

    if (request.method === "GET" && url.pathname === "/api/student/leaderboard") {
      if (session?.role !== "student") return sendJson(response, session ? 403 : 401, { error: "يلزم تسجيل الدخول بحساب تلميذ." });
      const students = await loadStudents();
      const currentStudent = students.find((item) => item.id === session.studentId);
      if (!studentHasFeature(currentStudent, "classam", await loadCurrentYear())) {
        return sendJson(response, 403, { error: "الكلاسام متاحة للمشتركين في باقة Standard أو أعلى." });
      }
      return sendJson(response, 200, students
        .filter((student) => !student.banned && Number(student.xp) > 0)
        .sort((first, second) => (second.xp || 0) - (first.xp || 0))
        .slice(0, 20)
        .map((student, index) => ({ rank: index + 1, name: student.name, xp: student.xp || 0 })));
    }

    const completeLesson = url.pathname.match(/^\/api\/student\/lessons\/([0-9a-f-]+)\/complete$/);
    if (request.method === "POST" && completeLesson) {
      if (session?.role !== "student") return sendJson(response, session ? 403 : 401, { error: "يلزم الدخول بحساب تلميذ." });
      const lessons = await loadLessons();
      const lesson = lessons.find((item) => item.id === completeLesson[1] && item.published);
      if (!lesson) return sendJson(response, 404, { error: "الدرس غير موجود." });
      const students = await loadStudents();
      const student = students.find((item) => item.id === session.studentId);
      if (!studentHasFeature(student, "interactive-lessons", await loadCurrentYear())) {
        return sendJson(response, 403, { error: "الدروس التفاعلية غير متاحة ضمن باقتك الحالية." });
      }
      student.completedLessonIds ||= [];
      student.certificates ||= [];
      const earned = !student.completedLessonIds.includes(lesson.id);
      if (earned) {
        student.completedLessonIds.push(lesson.id);
        student.xp = (Number(student.xp) || 0) + 10;
        if (student.xp >= 100 && !student.certificates.some((certificate) => certificate.milestone === 100)) {
          student.certificates.push({
            id: crypto.randomUUID(),
            milestone: 100,
            issuedAt: new Date().toISOString(),
          });
        }
        await saveJson(filePaths.students, students);
      }
      return sendJson(response, 200, {
        xp: student.xp || 0,
        certificate: student.certificates.find((certificate) => certificate.milestone === 100) || null,
        awarded: earned,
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

    if (request.method === "POST" && url.pathname === "/api/admin/years") {
      if (!adminOnly(response, session)) return;
      const body = await readJson(request);
      const year = cleanText(body.year, 9);
      const match = year.match(/^(\d{4})-(\d{4})$/);
      if (!match || Number(match[2]) !== Number(match[1]) + 1) {
        return sendJson(response, 400, { error: "صيغة السنة الدراسية غير صالحة. استخدم مثال 2027-2028." });
      }
      const settings = await loadSettings();
      settings.academicYears ||= [];
      if (!settings.academicYears.includes(year)) settings.academicYears.push(year);
      settings.currentYear = year;
      await saveJson(filePaths.settings, settings);
      return sendJson(response, 200, { academicYears: settings.academicYears, currentYear: year });
    }

    if (request.method === "POST" && url.pathname === "/api/admin/levels") {
      if (!adminOnly(response, session)) return;
      const body = await readJson(request);
      if (!LEVELS.includes(body.level)) return sendJson(response, 400, { error: "المستوى غير معروف." });
      const settings = await loadSettings();
      if (!settings.levels.includes(body.level)) settings.levels.push(body.level);
      settings.levels = LEVELS.filter((level) => settings.levels.includes(level));
      await saveJson(filePaths.settings, settings);
      return sendJson(response, 200, { levels: settings.levels });
    }

    if (request.method === "POST" && url.pathname === "/api/student/level") {
      if (session?.role !== "student") return sendJson(response, session ? 403 : 401, { error: "يلزم تسجيل الدخول بحساب تلميذ." });
      const body = await readJson(request);
      const settings = await loadSettings();
      if (!settings.levels.includes(body.level)) return sendJson(response, 400, { error: "هذا المستوى غير متاح بعد." });
      const students = await loadStudents();
      const student = students.find((item) => item.id === session.studentId);
      if (!student) return sendJson(response, 404, { error: "الحساب غير موجود." });
      student.level = body.level;
      await saveJson(filePaths.students, students);
      return sendJson(response, 200, { level: student.level });
    }

    if (request.method === "POST" && url.pathname === "/api/admin/advance-year") {
      if (!adminOnly(response, session)) return;
      const settings = await loadSettings();
      const start = Number(settings.currentYear.slice(0, 4)) + 1;
      const year = `${start}-${start + 1}`;
      const students = await loadStudents();
      let promoted = 0;
      for (const student of students) {
        const index = Math.max(0, LEVELS.indexOf(student.level));
        if (index < LEVELS.length - 1) {
          student.level = LEVELS[index + 1];
          promoted += 1;
        } else {
          student.level = LEVELS[index];
        }
        if (!settings.levels.includes(student.level)) settings.levels.push(student.level);
      }
      settings.levels = LEVELS.filter((level) => settings.levels.includes(level));
      settings.academicYears.push(year);
      settings.currentYear = year;
      await saveJson(filePaths.students, students);
      await saveJson(filePaths.settings, settings);
      return sendJson(response, 200, { currentYear: year, promoted, total: students.length, levels: settings.levels });
    }

    if (request.method === "GET" && url.pathname === "/api/admin/activity") {
      if (!adminOnly(response, session)) return;
      const entries = await loadJson(filePaths.activity, []);
      return sendJson(response, 200, entries.slice(-200).reverse());
    }

    if (request.method === "GET" && url.pathname === "/api/admin/settings") {
      if (!adminOnly(response, session)) return;
      const settings = await loadSettings();
      return sendJson(response, 200, { ...settings, allLevels: LEVELS });
    }

    if (request.method === "POST" && url.pathname === "/api/admin/certificate-settings") {
      if (!adminOnly(response, session)) return;
      const body = await readJson(request);
      const color = /^#[0-9a-f]{6}$/i.test(body.color) ? body.color : "#1d5fc4";
      const settings = await loadSettings();
      settings.certificate = {
        title: cleanText(body.title, 100) || "شهادة تقدير",
        signatory: cleanText(body.signatory, 100) || "الأستاذ أمين البجاوي",
        color,
      };
      await saveJson(filePaths.settings, settings);
      return sendJson(response, 200, settings.certificate);
    }

    if (request.method === "GET" && url.pathname === "/api/admin/years") {
      if (!adminOnly(response, session)) return;
      const settings = await loadSettings();
      return sendJson(response, 200, {
        academicYears: settings.academicYears || [settings.currentYear || defaultAcademicYear()],
        currentYear: settings.currentYear || defaultAcademicYear(),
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
      if (role === "admin") return sendJson(response, 200, documents);
      const students = await loadStudents();
      const student = students.find((item) => item.id === session.studentId);
      const year = await loadCurrentYear();
      return sendJson(response, 200, documents.filter((item) =>
        item.published && itemLevel(item) === itemLevel(student) && studentHasFeature(student, item.category, year),
      ));
    }

    if (request.method === "POST" && url.pathname === "/api/admin/documents") {
      if (!adminOnly(response, session)) return;
      const body = await readJson(request);
      const title = cleanText(body.title);
      const term = String(body.term);
      const category = body.category;
      const level = resolveLevel(body.level, null);
      if (!level) return sendJson(response, 400, { error: "المستوى الدراسي غير صالح." });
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
        level,
        category,
        fileName: sourceType === "file" ? fileName : "",
        mimeType,
        sourceType,
        linkUrl: sourceType === "drive" ? driveUrl : "",
        storageName,
        published: body.published === true,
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
        await saveJson(filePaths.documents, documents);
        await moveToTrash("document", document);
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
      const level = resolveLevel(body.level, document);
      if (!level) return sendJson(response, 400, { error: "المستوى الدراسي غير صالح." });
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
        level,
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
      if (role === "admin") return sendJson(response, 200, lessons);
      const students = await loadStudents();
      const student = students.find((item) => item.id === session.studentId);
      const year = await loadCurrentYear();
      return sendJson(response, 200, lessons.filter((item) =>
        item.published && itemLevel(item) === itemLevel(student) && studentHasFeature(student, "interactive-lessons", year),
      ));
    }

    if (request.method === "GET" && url.pathname === "/api/videos") {
      if (!role) return sendJson(response, 401, { error: "يلزم تسجيل الدخول أولاً." });
      const videos = await loadVideos();
      if (role === "admin") return sendJson(response, 200, videos);
      const students = await loadStudents();
      const student = students.find((item) => item.id === session.studentId);
      const year = await loadCurrentYear();
      return sendJson(response, 200, videos.filter((item) =>
        item.published && itemLevel(item) === itemLevel(student) && studentHasFeature(student, "videos", year),
      ));
    }

    if (request.method === "POST" && url.pathname === "/api/admin/videos") {
      if (!adminOnly(response, session)) return;
      const body = await readJson(request, MAX_VIDEO_REQUEST_BYTES);
      const title = cleanText(body.title);
      const term = String(body.term);
      const level = resolveLevel(body.level, null);
      if (!level) return sendJson(response, 400, { error: "المستوى الدراسي غير صالح." });
      const fileName = typeof body.fileName === "string" ? path.basename(body.fileName) : "";
      const extension = fileExtension(fileName);
      if (!title || !TERMS.has(term) || !VIDEO_EXTENSIONS.has(extension)) {
        return sendJson(response, 400, { error: "تحقق من عنوان الفيديو والثلاثي وصيغته." });
      }
      const videoFile = decodeBase64(body.fileData, MAX_VIDEO_BYTES);
      if (!videoFile) return sendJson(response, 413, { error: "حجم الفيديو يجب ألا يتجاوز 50 ميغابايت." });
      const storageName = `${crypto.randomUUID()}${extension}`;
      await fs.writeFile(path.join(uploadsDirectory, storageName), videoFile, { mode: 0o600 });
      const video = {
        id: crypto.randomUUID(),
        title,
        term,
        level,
        fileName,
        storageName,
        mimeType: MIME_TYPES[extension],
        published: body.published === true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const videos = await loadVideos();
      videos.unshift(video);
      await saveJson(filePaths.videos, videos);
      return sendJson(response, 201, video);
    }

    const videoAction = url.pathname.match(/^\/api\/admin\/videos\/([0-9a-f-]+)\/(publish|delete)$/);
    if (videoAction) {
      if (!adminOnly(response, session)) return;
      const videos = await loadVideos();
      const index = videos.findIndex((item) => item.id === videoAction[1]);
      if (index < 0) return sendJson(response, 404, { error: "الفيديو غير موجود." });
      if (request.method !== "POST") return sendJson(response, 405, { error: "طريقة الطلب غير مدعومة." });
      const video = videos[index];
      if (videoAction[2] === "publish") {
        const body = await readJson(request);
        if (typeof body.published !== "boolean") return sendJson(response, 400, { error: "حالة النشر غير صالحة." });
        video.published = body.published;
        video.updatedAt = new Date().toISOString();
        await saveJson(filePaths.videos, videos);
        return sendJson(response, 200, { published: video.published });
      }
      videos.splice(index, 1);
      await saveJson(filePaths.videos, videos);
      await moveToTrash("video", video);
      return sendJson(response, 200, { ok: true });
    }

    const videoFileMatch = url.pathname.match(/^\/api\/videos\/([0-9a-f-]+)\/file$/);
    if (request.method === "GET" && videoFileMatch) {
      if (!role) return sendJson(response, 401, { error: "يلزم تسجيل الدخول أولاً." });
      const videos = await loadVideos();
      const video = videos.find((item) => item.id === videoFileMatch[1] && (item.published || role === "admin"));
      if (!video) return sendJson(response, 404, { error: "الفيديو غير موجود." });
      if (role !== "admin") {
        const students = await loadStudents();
        const student = students.find((item) => item.id === session.studentId);
        if (itemLevel(video) !== itemLevel(student)) {
          return sendJson(response, 403, { error: "هذا الفيديو غير متاح لمستواك الدراسي." });
        }
        if (!studentHasFeature(student, "videos", await loadCurrentYear())) {
          return sendJson(response, 403, { error: "الفيديوهات التعليمية متاحة ضمن باقات Maths Premium وMaths Élite VIP." });
        }
      }
      return serveStoredFile(response, path.join(uploadsDirectory, video.storageName), video.mimeType, video.fileName);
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
        await saveJson(filePaths.lessons, lessons);
        await moveToTrash("lesson", lesson);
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
      if (role !== "admin") {
        const students = await loadStudents();
        const student = students.find((item) => item.id === session.studentId);
        if (itemLevel(lesson) !== itemLevel(student)) {
          return sendJson(response, 403, { error: "هذا الدرس غير متاح لمستواك الدراسي." });
        }
        if (!studentHasFeature(student, "interactive-lessons", await loadCurrentYear())) {
          return sendJson(response, 403, { error: "الدروس التفاعلية غير متاحة ضمن باقتك الحالية." });
        }
      }
      if (step.imageName) {
        return serveStoredFile(response, path.join(uploadsDirectory, step.imageName), step.imageMime, step.imageName);
      }
      return sendJson(response, 404, { error: "الصورة غير موجودة." });
    }

    if (request.method === "GET" && url.pathname === "/api/admin/students") {
      if (!adminOnly(response, session)) return;
      const students = await loadStudents();
      return sendJson(response, 200, await Promise.all(students.map(sanitizeStudent)));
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

    const xpAction = url.pathname.match(/^\/api\/admin\/students\/([0-9a-f-]+)\/xp$/);
    if (xpAction && request.method === "POST") {
      if (!adminOnly(response, session)) return;
      const body = await readJson(request);
      const amount = Math.trunc(Number(body.amount));
      if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 10000) {
        return sendJson(response, 400, { error: "أدخل عدد XP صالحاً (بين 1 و10000)." });
      }
      const students = await loadStudents();
      const student = students.find((item) => item.id === xpAction[1]);
      if (!student) return sendJson(response, 404, { error: "التلميذ غير موجود." });
      student.xp = Math.max(0, (Number(student.xp) || 0) + amount);
      student.updatedAt = new Date().toISOString();
      await saveJson(filePaths.students, students);
      return sendJson(response, 200, { xp: student.xp });
    }

    const certificateAction = url.pathname.match(/^\/api\/admin\/students\/([0-9a-f-]+)\/certificate$/);
    if (certificateAction && request.method === "POST") {
      if (!adminOnly(response, session)) return;
      const students = await loadStudents();
      const student = students.find((item) => item.id === certificateAction[1]);
      if (!student) return sendJson(response, 404, { error: "التلميذ غير موجود." });
      const year = await loadCurrentYear();
      student.certificates ||= [];
      const certificate = {
        id: crypto.randomUUID(),
        milestone: "teacher",
        year,
        issuedAt: new Date().toISOString(),
      };
      student.certificates.push(certificate);
      student.updatedAt = new Date().toISOString();
      await saveJson(filePaths.students, students);
      return sendJson(response, 201, certificate);
    }

    const subscriptionAction = url.pathname.match(/^\/api\/admin\/students\/([0-9a-f-]+)\/subscription$/);
    if (subscriptionAction && request.method === "POST") {
      if (!adminOnly(response, session)) return;
      const body = await readJson(request);
      const settings = await loadSettings();
      const year = body.year || settings.currentYear || defaultAcademicYear();
      if (!settings.academicYears?.includes(year)) return sendJson(response, 400, { error: "السنة الدراسية غير معرّفة." });
      const students = await loadStudents();
      const student = students.find((item) => item.id === subscriptionAction[1]);
      if (!student) return sendJson(response, 404, { error: "التلميذ غير موجود." });
      if (!SUBSCRIPTION_PLANS[body.plan]) return sendJson(response, 400, { error: "الباقة غير معروفة." });
      await grantSubscription(student, body.plan, year, "teacher");
      await saveJson(filePaths.students, students);
      return sendJson(response, 200, { ok: true, plan: body.plan, year });
    }

    if (request.method === "GET" && url.pathname === "/api/admin/trash") {
      if (!adminOnly(response, session)) return;
      return sendJson(response, 200, await loadTrash());
    }

    const trashAction = url.pathname.match(/^\/api\/admin\/trash\/([0-9a-f-]+)\/(restore|purge)$/);
    if (trashAction && request.method === "POST") {
      if (!adminOnly(response, session)) return;
      const trash = await loadTrash();
      const index = trash.findIndex((entry) => entry.id === trashAction[1]);
      if (index < 0) return sendJson(response, 404, { error: "العنصر غير موجود في القمامة." });
      const [entry] = trash.splice(index, 1);
      if (trashAction[2] === "restore") {
        const stores = {
          document: { path: filePaths.documents, load: loadDocuments },
          lesson: { path: filePaths.lessons, load: loadLessons },
          video: { path: filePaths.videos, load: loadVideos },
        };
        const store = stores[entry.type];
        if (!store) return sendJson(response, 400, { error: "نوع العنصر غير معروف." });
        const items = await store.load();
        if (items.some((item) => item.id === entry.item.id)) {
          return sendJson(response, 409, { error: "العنصر موجود بالفعل." });
        }
        items.unshift(entry.item);
        await saveJson(store.path, items);
      } else {
        if (entry.type === "document" && entry.item.storageName) {
          await fs.rm(path.join(uploadsDirectory, entry.item.storageName), { force: true });
        }
        if (entry.type === "video" && entry.item.storageName) {
          await fs.rm(path.join(uploadsDirectory, entry.item.storageName), { force: true });
        }
        if (entry.type === "lesson") {
          await Promise.all(entry.item.steps.map((step) =>
            step.imageName ? fs.rm(path.join(uploadsDirectory, step.imageName), { force: true }) : Promise.resolve(),
          ));
        }
      }
      await saveJson(filePaths.trash, trash);
      return sendJson(response, 200, { ok: true });
    }

    if (request.method === "GET" && url.pathname === "/api/admin/stats") {
      if (!adminOnly(response, session)) return;
      const [documents, lessons, videos, students] = await Promise.all([
        loadDocuments(), loadLessons(), loadVideos(), loadStudents(),
      ]);
      return sendJson(response, 200, {
        publishedLessons: lessons.filter((item) => item.published).length,
        drafts: documents.filter((item) => !item.published).length +
          lessons.filter((item) => !item.published).length +
          videos.filter((item) => !item.published).length,
        students: students.length,
        bannedStudents: students.filter((item) => item.banned).length,
      });
    }

    if (url.pathname === "/api/admin/backup") {
      if (!adminOnly(response, session)) return;
      if (request.method === "GET") {
        const [documents, lessons, videos, students, settings, trash] = await Promise.all([
          loadDocuments(), loadLessons(), loadVideos(), loadStudents(), loadSettings(), loadTrash(),
        ]);
        const files = {};
        const fileNames = [
          ...documents.map((item) => item.storageName).filter(Boolean),
          ...lessons.flatMap((item) => item.steps.map((step) => step.imageName).filter(Boolean)),
          ...videos.map((item) => item.storageName).filter(Boolean),
          ...trash.flatMap((entry) => {
            if (entry.type === "lesson") return entry.item.steps.map((step) => step.imageName).filter(Boolean);
            return entry.item.storageName ? [entry.item.storageName] : [];
          }),
        ];
        let backupSize = 0;
        for (const name of new Set(fileNames)) {
          const file = await fs.readFile(path.join(uploadsDirectory, name));
          backupSize += file.length;
          if (backupSize > MAX_BACKUP_BYTES) return sendJson(response, 413, { error: "حجم النسخة الاحتياطية أكبر من الحد المسموح." });
          files[name] = file.toString("base64");
        }
        const backup = JSON.stringify({
          version: 2,
          createdAt: new Date().toISOString(),
          documents,
          lessons,
          videos,
          students,
          settings,
          trash,
          files,
        });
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
      const backup = await readJson(request, MAX_BACKUP_JSON_BYTES);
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
      if (role !== "admin") {
        const students = await loadStudents();
        const student = students.find((item) => item.id === session.studentId);
        if (itemLevel(document) !== itemLevel(student)) {
          return sendJson(response, 403, { error: "هذا المورد غير متاح لمستواك الدراسي." });
        }
        if (!studentHasFeature(student, document.category, await loadCurrentYear())) {
          return sendJson(response, 403, { error: "هذا المورد غير متاح ضمن باقتك الحالية." });
        }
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
      !backup || ![1, 2].includes(backup.version) || !Array.isArray(backup.documents) ||
      !Array.isArray(backup.lessons) || !Array.isArray(backup.students) ||
      !backup.settings || typeof backup.files !== "object" || !backup.files
    ) return { error: "ملف النسخة الاحتياطية غير صالح أو غير مدعوم." };
    const videosInput = backup.version === 2 ? backup.videos : [];
    const trashInput = backup.version === 2 ? backup.trash : [];
    if (!Array.isArray(videosInput) || !Array.isArray(trashInput)) {
      return { error: "تحتوي النسخة الاحتياطية على قوائم غير صالحة." };
    }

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

    const videos = [];
    for (const video of videosInput) {
      const extension = fileExtension(video?.fileName || "");
      if (
        !video || !UUID_PATTERN.test(video.id) || !cleanText(video.title) ||
        !TERMS.has(String(video.term)) || !VIDEO_EXTENSIONS.has(extension) ||
        typeof video.published !== "boolean"
      ) return { error: "تحتوي النسخة الاحتياطية على فيديو غير صالح." };
      videos.push({
        ...video,
        backupStorageName: video.storageName,
        storageName: `${video.id}${extension}`,
        mimeType: MIME_TYPES[extension],
      });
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
      const matching = Object.entries(backup.files).find(([name]) => name === item.backupStorageName);
      if (!matching) return { error: "ملف وثيقة مفقود من النسخة الاحتياطية." };
      newFiles.set(item.storageName, restoredFiles.get(matching[0]));
      delete item.backupStorageName;
    }
    for (const video of videos) {
      const data = restoredFiles.get(video.backupStorageName);
      if (!data) return { error: "ملف فيديو مفقود من النسخة الاحتياطية." };
      newFiles.set(video.storageName, data);
      delete video.backupStorageName;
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

    const trash = [];
    for (const entry of trashInput) {
      if (
        !entry || !UUID_PATTERN.test(entry.id) ||
        !["document", "lesson", "video"].includes(entry.type) || !entry.item
      ) return { error: "تحتوي النسخة الاحتياطية على عنصر قمامة غير صالح." };
      const item = structuredClone(entry.item);
      if (entry.type === "document" && item.storageName) {
        const data = restoredFiles.get(item.storageName);
        if (!data) return { error: "ملف عنصر في القمامة مفقود من النسخة الاحتياطية." };
        newFiles.set(item.storageName, data);
      } else if (entry.type === "video") {
        const data = restoredFiles.get(item.storageName);
        if (!VIDEO_EXTENSIONS.has(fileExtension(item.fileName)) || !data) {
          return { error: "فيديو في القمامة مفقود أو غير صالح." };
        }
        newFiles.set(item.storageName, data);
      } else if (entry.type === "lesson") {
        if (!Array.isArray(item.steps)) return { error: "درس في القمامة غير صالح." };
        for (const step of item.steps) {
          if (!step.imageName) continue;
          const data = restoredFiles.get(step.imageName);
          if (!data) return { error: "صورة درس في القمامة مفقودة من النسخة الاحتياطية." };
          newFiles.set(step.imageName, data);
        }
      }
      trash.push({ ...entry, item });
    }

    const settings = {
      announcement: {
        text: cleanText(backup.settings.announcement?.text, 300),
        visible: Boolean(backup.settings.announcement?.visible && cleanText(backup.settings.announcement?.text, 300)),
      },
      academicYears: Array.isArray(backup.settings.academicYears)
        ? [...new Set(backup.settings.academicYears.filter((year) => /^\d{4}-\d{4}$/.test(year)))]
        : [defaultAcademicYear()],
      currentYear: /^\d{4}-\d{4}$/.test(backup.settings.currentYear)
        ? backup.settings.currentYear
        : defaultAcademicYear(),
      certificate: {
        title: cleanText(backup.settings.certificate?.title, 100) || "شهادة تقدير",
        signatory: cleanText(backup.settings.certificate?.signatory, 100) || "الأستاذ أمين البجاوي",
        color: /^#[0-9a-f]{6}$/i.test(backup.settings.certificate?.color)
          ? backup.settings.certificate.color
          : "#1d5fc4",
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
      videos: { videos },
      students: { students },
      settings: { settings },
      trash: { trash },
    };
    const tempPaths = {};
    for (const [key, value] of Object.entries(stagedData)) {
      tempPaths[key] = path.join(stagingDirectory, `${key}.json`);
      await fs.writeFile(tempPaths[key], JSON.stringify(value[key], null, 2), { mode: 0o600 });
    }
    const oldUploads = path.join(dataDirectory, `uploads-old-${crypto.randomUUID()}`);
    const oldData = {};
    const restoredPaths = Object.entries(filePaths).filter(([key]) => key in tempPaths);
    for (const [key, filePath] of restoredPaths) {
      oldData[key] = await fs.readFile(filePath).catch((error) => error.code === "ENOENT" ? null : Promise.reject(error));
    }
    let swappedUploads = false;
    try {
      await fs.rename(uploadsDirectory, oldUploads);
      await fs.rename(stagedUploads, uploadsDirectory);
      swappedUploads = true;
      for (const [key, filePath] of restoredPaths) {
        await fs.rename(tempPaths[key], filePath);
      }
    } catch (error) {
      if (swappedUploads) {
        await fs.rm(uploadsDirectory, { recursive: true, force: true });
      }
      await fs.rename(oldUploads, uploadsDirectory).catch(() => {});
      for (const [key, filePath] of restoredPaths) {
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
      if (url.pathname === "/api/events" && request.method === "GET") {
        if (!getSession(request)) {
          sendJson(response, 401, { error: "يلزم تسجيل الدخول أولاً." });
          return;
        }
        response.writeHead(200, {
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "Content-Type": "text/event-stream",
          "X-Accel-Buffering": "no",
        });
        response.write("retry: 3000\n\n");
        eventClients.add(response);
        const heartbeat = setInterval(() => response.write(": ping\n\n"), 25000);
        request.on("close", () => {
          clearInterval(heartbeat);
          eventClients.delete(response);
        });
        return;
      }
      if (url.pathname.startsWith("/api/")) {
        const mutating = request.method !== "GET" && request.method !== "HEAD";
        if (mutating) {
          const activitySession = getSession(request);
          response.on("finish", () => {
            recordActivity(request, response, url, activitySession);
            if (response.statusCode < 300 && url.pathname !== "/api/logout" && !url.pathname.endsWith("/login")) {
              broadcastChange(url.pathname.startsWith("/api/admin/") ? "admin" : "student");
            }
          });
        }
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
      const fallback = filePath === filePaths.settings
        ? {
          announcement: { text: "", visible: false },
          academicYears: [defaultAcademicYear()],
          currentYear: defaultAcademicYear(),
          certificate: { title: "شهادة تقدير", signatory: "الأستاذ أمين البجاوي", color: "#1d5fc4" },
        }
        : [];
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
