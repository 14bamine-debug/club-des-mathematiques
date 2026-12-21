const crypto = require("node:crypto");
const nodeFs = require("node:fs");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");

const PORT = Number(process.env.PORT || 3000);
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_JSON_BYTES = 15 * 1024 * 1024;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_ATTEMPT_LIMIT = 8;
const CATEGORIES = new Set(["interactive-lessons", "qcm", "tests"]);
const TERMS = new Set(["2", "3"]);
const ALLOWED_EXTENSIONS = new Set([
  ".pdf",
  ".doc",
  ".docx",
  ".ppt",
  ".pptx",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
]);
const MIME_TYPES = {
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".webp": "image/webp",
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

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    let tooLarge = false;
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      if (tooLarge) return;
      body += chunk;
      if (Buffer.byteLength(body) > MAX_JSON_BYTES) {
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

function cleanTitle(value) {
  return typeof value === "string" ? value.trim().slice(0, 120) : "";
}

function createServer({
  studentCode = process.env.STUDENT_CODE,
  adminPassword = process.env.ADMIN_PASSWORD,
  dataDirectory = process.env.DATA_DIR || path.join(__dirname, "data"),
  secureCookies = process.env.NODE_ENV === "production",
} = {}) {
  if (!studentCode || !adminPassword) {
    throw new Error("STUDENT_CODE and ADMIN_PASSWORD must be configured.");
  }

  const uploadsDirectory = path.join(dataDirectory, "uploads");
  const documentsPath = path.join(dataDirectory, "documents.json");
  const sessions = new Map();
  const loginAttempts = new Map();
  const publicDirectory = path.join(__dirname, "public");

  async function loadDocuments() {
    try {
      const content = await fs.readFile(documentsPath, "utf8");
      const documents = JSON.parse(content);
      if (!Array.isArray(documents)) throw new Error("Invalid document database.");
      return documents;
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  }

  async function saveDocuments(documents) {
    const temporaryPath = `${documentsPath}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(temporaryPath, JSON.stringify(documents, null, 2), {
      mode: 0o600,
    });
    await fs.rename(temporaryPath, documentsPath);
  }

  function getRole(request) {
    const sessionId = parseCookies(request.headers.cookie).club_session;
    const session = sessionId && sessions.get(sessionId);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      sessions.delete(sessionId);
      return null;
    }
    return session.role;
  }

  function setSession(response, role) {
    for (const [id, session] of sessions) {
      if (session.expiresAt <= Date.now()) sessions.delete(id);
    }
    const sessionId = crypto.randomBytes(32).toString("base64url");
    sessions.set(sessionId, { role, expiresAt: Date.now() + SESSION_TTL_MS });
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

  async function handleApi(request, response, url) {
    const role = getRole(request);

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
        return sendJson(response, 401, { error: "الرمز غير صحيح." });
      }
      loginAttempts.delete(address);
      setSession(response, "student");
      return sendJson(response, 200, { role: "student" });
    }

    if (request.method === "POST" && url.pathname === "/api/admin/login") {
      const address = getClientAddress(request);
      if (isRateLimited(address)) {
        return sendJson(response, 429, { error: "محاولات كثيرة. حاول لاحقاً." });
      }
      const body = await readJson(request);
      if (typeof body.password !== "string" || !safeEqual(body.password, adminPassword)) {
        recordFailedLogin(address);
        return sendJson(response, 401, { error: "كلمة مرور الإدارة غير صحيحة." });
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

    if (request.method === "GET" && url.pathname === "/api/documents") {
      if (!role) return sendJson(response, 401, { error: "يلزم إدخال الرمز أولاً." });
      const documents = await loadDocuments();
      return sendJson(
        response,
        200,
        documents
          .filter((document) => document.published || role === "admin")
          .map(({ storageName, ...document }) => document),
      );
    }

    if (url.pathname === "/api/admin/documents" && role !== "admin") {
      return sendJson(response, role ? 403 : 401, { error: "الدخول للإدارة غير مصرّح." });
    }

    if (request.method === "POST" && url.pathname === "/api/admin/documents") {
      const body = await readJson(request);
      const title = cleanTitle(body.title);
      const originalName = typeof body.fileName === "string" ? path.basename(body.fileName) : "";
      const extension = fileExtension(originalName);
      if (
        !title ||
        !TERMS.has(String(body.term)) ||
        !CATEGORIES.has(body.category) ||
        !ALLOWED_EXTENSIONS.has(extension) ||
        typeof body.fileData !== "string" ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(body.fileData)
      ) {
        return sendJson(response, 400, { error: "تحقق من عنوان الملف وتصنيفه وصيغته." });
      }
      const file = Buffer.from(body.fileData, "base64");
      if (file.length === 0 || file.length > MAX_UPLOAD_BYTES) {
        return sendJson(response, 413, { error: "حجم الملف يجب ألا يتجاوز 10 ميغابايت." });
      }

      const id = crypto.randomUUID();
      const storageName = `${id}${extension}`;
      await fs.writeFile(path.join(uploadsDirectory, storageName), file, { mode: 0o600 });
      const documents = await loadDocuments();
      const document = {
        id,
        title,
        term: String(body.term),
        category: body.category,
        fileName: originalName,
        mimeType: MIME_TYPES[extension],
        published: false,
        createdAt: new Date().toISOString(),
        storageName,
      };
      documents.unshift(document);
      await saveDocuments(documents);
      const { storageName: _storageName, ...publicDocument } = document;
      return sendJson(response, 201, publicDocument);
    }

    const documentAction = url.pathname.match(/^\/api\/admin\/documents\/([0-9a-f-]+)\/(publish|delete)$/);
    if (documentAction && role !== "admin") {
      return sendJson(response, role ? 403 : 401, { error: "الدخول للإدارة غير مصرّح." });
    }
    if (documentAction && request.method === "POST" && documentAction[2] === "publish") {
      const body = await readJson(request);
      if (typeof body.published !== "boolean") {
        return sendJson(response, 400, { error: "حالة النشر غير صالحة." });
      }
      const documents = await loadDocuments();
      const document = documents.find((item) => item.id === documentAction[1]);
      if (!document) return sendJson(response, 404, { error: "الوثيقة غير موجودة." });
      document.published = body.published;
      await saveDocuments(documents);
      return sendJson(response, 200, { published: document.published });
    }
    if (documentAction && request.method === "POST" && documentAction[2] === "delete") {
      const documents = await loadDocuments();
      const index = documents.findIndex((item) => item.id === documentAction[1]);
      if (index === -1) return sendJson(response, 404, { error: "الوثيقة غير موجودة." });
      const [document] = documents.splice(index, 1);
      await fs.rm(path.join(uploadsDirectory, document.storageName), { force: true });
      await saveDocuments(documents);
      return sendJson(response, 200, { ok: true });
    }

    const fileMatch = url.pathname.match(/^\/api\/documents\/([0-9a-f-]+)\/file$/);
    if (request.method === "GET" && fileMatch) {
      if (!role) return sendJson(response, 401, { error: "يلزم إدخال الرمز أولاً." });
      const documents = await loadDocuments();
      const document = documents.find((item) => item.id === fileMatch[1]);
      if (!document || (!document.published && role !== "admin")) {
        return sendJson(response, 404, { error: "الوثيقة غير موجودة." });
      }
      const filePath = path.join(uploadsDirectory, document.storageName);
      const stat = await fs.stat(filePath).catch(() => null);
      if (!stat || !stat.isFile()) return sendJson(response, 404, { error: "الملف غير موجود." });
      response.writeHead(200, {
        "Cache-Control": "private, no-store",
        "Content-Length": stat.size,
        "Content-Disposition": `inline; filename="document${fileExtension(document.fileName)}"`,
        "Content-Security-Policy": "sandbox",
        "Content-Type": document.mimeType,
        "X-Content-Type-Options": "nosniff",
      });
      const fileStream = nodeFs.createReadStream(filePath);
      fileStream.on("error", (error) => {
        console.error("Document streaming failed:", error);
        response.destroy();
      });
      return fileStream.pipe(response);
    }

    return sendJson(response, 404, { error: "المسار غير موجود." });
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
        "Content-Security-Policy": "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'",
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
    await loadDocuments();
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
