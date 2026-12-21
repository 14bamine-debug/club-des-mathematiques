const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { after, before, test } = require("node:test");
const { createServer } = require("../server");

let server;
let baseUrl;
let dataDirectory;
let studentCookie;
let adminCookie;
let uploadedDocument;
let createdLesson;

async function post(route, body, cookie) {
  return fetch(`${baseUrl}${route}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function get(route, cookie) {
  return fetch(`${baseUrl}${route}`, {
    headers: cookie ? { Cookie: cookie } : {},
  });
}

async function put(route, body, cookie) {
  return fetch(`${baseUrl}${route}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(body),
  });
}

before(async () => {
  dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "math-club-test-"));
  server = createServer({
    studentCode: "test-student-code",
    adminSecretText: "test-admin-phrase",
    adminCode: "1234567",
    dataDirectory,
    secureCookies: false,
  });
  await server.initialize();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await fs.rm(dataDirectory, { recursive: true, force: true });
});

test("private resources and files require a student or teacher session", async () => {
  assert.equal((await get("/api/documents")).status, 401);
  assert.equal((await get("/api/lessons")).status, 401);
  assert.equal((await get("/api/documents/00000000-0000-0000-0000-000000000000/file")).status, 401);
});

test("student must provide a valid code and a name; successful entry is recorded", async () => {
  const invalid = await post("/api/login", { code: "wrong", fullName: "ريم بن علي" });
  assert.equal(invalid.status, 401);

  const missingName = await post("/api/login", { code: "test-student-code", fullName: "" });
  assert.equal(missingName.status, 400);

  const valid = await post("/api/login", { code: "test-student-code", fullName: "ريم بن علي" });
  assert.equal(valid.status, 200);
  studentCookie = valid.headers.get("set-cookie").split(";")[0];
});

test("teacher requires both credentials and document drafts can be published", async () => {
  const denied = await post("/api/admin/documents", {
    title: "اختبار",
    term: "2",
    category: "qcm",
    fileName: "test.pdf",
    fileData: Buffer.from("sample pdf").toString("base64"),
  }, studentCookie);
  assert.equal(denied.status, 403);

  const badText = await post("/api/admin/login", { secretText: "wrong", numericCode: "1234567" });
  assert.equal(badText.status, 401);
  assert.ok((await badText.json()).fieldErrors.secretText);
  const badCode = await post("/api/admin/login", { secretText: "test-admin-phrase", numericCode: "wrong" });
  assert.equal(badCode.status, 401);
  assert.ok((await badCode.json()).fieldErrors.numericCode);

  const login = await post("/api/admin/login", { secretText: "test-admin-phrase", numericCode: "1234567" });
  assert.equal(login.status, 200);
  adminCookie = login.headers.get("set-cookie").split(";")[0];

  const upload = await post("/api/admin/documents", {
    title: "اختبار تجريبي",
    term: "2",
    category: "qcm",
    fileName: "test.pdf",
    fileData: Buffer.from("sample pdf").toString("base64"),
  }, adminCookie);
  assert.equal(upload.status, 201);
  uploadedDocument = await upload.json();

  const studentList = await get("/api/documents", studentCookie);
  assert.deepEqual(await studentList.json(), []);
  assert.equal((await get(`/api/documents/${uploadedDocument.id}/file`, studentCookie)).status, 404);

  const publish = await post(`/api/admin/documents/${uploadedDocument.id}/publish`, { published: true }, adminCookie);
  assert.equal(publish.status, 200);
  assert.equal((await get("/api/documents", studentCookie)).status, 200);
  const visibleFile = await get(`/api/documents/${uploadedDocument.id}/file`, studentCookie);
  assert.equal(visibleFile.status, 200);
  assert.equal(await visibleFile.text(), "sample pdf");
});

test("lesson slides stay draft, preserve custom next labels, and serve protected images", async () => {
  const image = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const created = await post("/api/admin/lessons", {
    title: "الجذور",
    term: "3",
    steps: [
      { text: "الخطوة الأولى √9 = 3", nextLabel: "تابع الحل", imageName: "figure.png", imageData: image.toString("base64") },
      { text: "النهاية", nextLabel: "إنهاء" },
    ],
  }, adminCookie);
  assert.equal(created.status, 201);
  createdLesson = await created.json();

  assert.deepEqual(await (await get("/api/lessons", studentCookie)).json(), []);
  const publish = await post(`/api/admin/lessons/${createdLesson.id}/publish`, { published: true }, adminCookie);
  assert.equal(publish.status, 200);
  const lessonList = await get("/api/lessons", studentCookie);
  assert.equal((await lessonList.json())[0].steps[0].nextLabel, "تابع الحل");
  const imageResponse = await get(`/api/lessons/${createdLesson.id}/images/0`, studentCookie);
  assert.equal(imageResponse.status, 200);
  assert.deepEqual(Buffer.from(await imageResponse.arrayBuffer()), image);

  const edit = await post("/api/admin/lessons", {
    id: createdLesson.id,
    title: "الجذور المربعة",
    term: "3",
    steps: [{ text: "الخطوة بعد التعديل", nextLabel: "التالي", imageName: createdLesson.steps[0].imageName }],
  }, adminCookie);
  assert.equal(edit.status, 200);
  assert.equal((await edit.json()).published, true);
});

test("Google Drive links, announcement settings, ban/unban, and teacher statistics work", async () => {
  const link = await post("/api/admin/documents", {
    title: "ملف Drive",
    term: "2",
    category: "tests",
    driveUrl: "https://drive.google.com/file/d/example/view",
  }, adminCookie);
  assert.equal(link.status, 201);
  const driveDocument = await link.json();
  assert.equal(driveDocument.sourceType, "drive");
  const editedLink = await put(`/api/admin/documents/${driveDocument.id}`, {
    title: "ملف Drive معدل",
    term: "2",
    category: "tests",
    driveUrl: "https://docs.google.com/document/d/example/edit",
  }, adminCookie);
  assert.equal(editedLink.status, 200);
  assert.equal((await editedLink.json()).title, "ملف Drive معدل");

  const announcement = await post("/api/admin/announcement", {
    text: "فرض المراقبة يوم الاثنين",
    visible: true,
  }, adminCookie);
  assert.equal(announcement.status, 200);
  assert.equal((await (await get("/api/site", studentCookie)).json()).announcement.visible, true);

  const studentRows = await get("/api/admin/students", adminCookie);
  const [student] = await studentRows.json();
  assert.equal(student.name, "ريم بن علي");
  assert.equal((await post(`/api/admin/students/${student.id}/ban`, {}, adminCookie)).status, 200);
  assert.equal((await get("/api/documents", studentCookie)).status, 403);
  assert.equal((await post("/api/login", { code: "test-student-code", fullName: "ريم بن علي" })).status, 403);
  const teacherAfterBan = await post("/api/admin/login", {
    secretText: "test-admin-phrase",
    numericCode: "1234567",
  }, studentCookie);
  assert.equal(teacherAfterBan.status, 200);
  assert.equal((await post(`/api/admin/students/${student.id}/unban`, {}, adminCookie)).status, 200);
  const loginAgain = await post("/api/login", { code: "test-student-code", fullName: "ريم بن علي" });
  assert.equal(loginAgain.status, 200);
  studentCookie = loginAgain.headers.get("set-cookie").split(";")[0];

  const stats = await get("/api/admin/stats", adminCookie);
  assert.deepEqual(await stats.json(), {
    publishedLessons: 1,
    drafts: 1,
    students: 1,
    bannedStudents: 0,
  });
});

test("administrator can export and restore a complete JSON backup", async () => {
  const response = await get("/api/admin/backup", adminCookie);
  assert.equal(response.status, 200);
  const backup = await response.json();
  assert.equal(backup.version, 1);
  assert.equal(backup.documents.length, 2);
  assert.equal(backup.lessons.length, 1);
  assert.ok(Object.keys(backup.files).length >= 2);

  await post(`/api/admin/documents/${uploadedDocument.id}/delete`, {}, adminCookie);
  assert.equal((await (await get("/api/documents", studentCookie)).json()).length, 0);
  const restore = await post("/api/admin/backup", backup, adminCookie);
  const restoreResult = await restore.json();
  assert.equal(restore.status, 200, restoreResult.error);
  assert.equal((await (await get("/api/documents", adminCookie)).json()).length, 2);
  assert.equal((await (await get("/api/lessons", studentCookie)).json()).length, 1);
});
