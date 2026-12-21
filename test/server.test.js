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

test("student registration requires the invitation code, unique username, and personal password", async () => {
  const invalid = await post("/api/student/register", {
    inviteCode: "wrong",
    fullName: "ريم بن علي",
    username: "reem1",
    password: "student-password",
  });
  assert.equal(invalid.status, 401);

  const suggestions = await post("/api/student/suggestions", {
    inviteCode: "test-student-code",
    fullName: "ريم بن علي",
  });
  assert.equal(suggestions.status, 200);
  assert.ok((await suggestions.json()).suggestions.length > 0);

  const registered = await post("/api/student/register", {
    inviteCode: "test-student-code",
    fullName: "ريم بن علي",
    username: "reem1",
    password: "student-password",
  });
  assert.equal(registered.status, 201);
  studentCookie = registered.headers.get("set-cookie").split(";")[0];
  assert.equal((await get("/api/documents", studentCookie)).status, 200);

  const duplicate = await post("/api/student/register", {
    inviteCode: "test-student-code",
    fullName: "ريم بن علي",
    username: "reem2",
    password: "student-password",
  });
  assert.equal(duplicate.status, 409);

  assert.equal((await post("/api/student/login", {
    username: "reem1",
    password: "wrong-password",
  })).status, 401);
  assert.equal((await post("/api/student/login", {
    username: "reem1",
    password: "student-password",
  })).status, 200);
});

test("teacher requires both credentials and can grant a yearly membership", async () => {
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

  assert.deepEqual(await (await get("/api/documents", adminCookie)).json(), []);
  assert.deepEqual(await (await get("/api/lessons", adminCookie)).json(), []);
  assert.deepEqual(await (await get("/api/videos", adminCookie)).json(), []);
  assert.equal((await (await get("/api/site", adminCookie)).json()).announcement.visible, false);
  assert.equal((await (await get("/api/student/profile", studentCookie)).json()).student.currentSubscription.grantedFree, true);
  const unavailableCheckout = await post("/api/student/checkout", { plan: "standard" }, studentCookie);
  assert.equal(unavailableCheckout.status, 503);
  assert.equal((await unavailableCheckout.json()).code, "bank_gateway_not_configured");

  const [student] = await (await get("/api/admin/students", adminCookie)).json();
  const settings = await (await get("/api/admin/years", adminCookie)).json();
  assert.equal((await post(`/api/admin/students/${student.id}/subscription`, {
    plan: "maths_premium",
    year: settings.currentYear,
  }, adminCookie)).status, 200);
  const relogin = await post("/api/student/login", { username: "reem1", password: "student-password" });
  studentCookie = relogin.headers.get("set-cookie").split(";")[0];
});

test("document drafts can be published and restore from trash", async () => {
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

  assert.equal((await post(`/api/admin/documents/${uploadedDocument.id}/delete`, {}, adminCookie)).status, 200);
  assert.deepEqual(await (await get("/api/documents", adminCookie)).json(), []);
  const trash = await get("/api/admin/trash", adminCookie);
  const [trashed] = await trash.json();
  assert.equal(trashed.item.title, "اختبار تجريبي");
  assert.equal((await post(`/api/admin/trash/${trashed.id}/restore`, {}, adminCookie)).status, 200);
  assert.equal((await (await get("/api/documents", adminCookie)).json()).length, 1);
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

test("video access follows the active subscription and lesson completion awards XP once", async () => {
  const [student] = await (await get("/api/admin/students", adminCookie)).json();
  const { currentYear } = await (await get("/api/admin/years", adminCookie)).json();
  const videoData = Buffer.from("sample video");
  const upload = await post("/api/admin/videos", {
    title: "فيديو الجذور",
    term: "3",
    fileName: "roots.mp4",
    fileData: videoData.toString("base64"),
  }, adminCookie);
  assert.equal(upload.status, 201);
  const video = await upload.json();
  assert.equal((await post(`/api/admin/videos/${video.id}/publish`, { published: true }, adminCookie)).status, 200);

  assert.equal((await post(`/api/admin/students/${student.id}/subscription`, {
    plan: "standard",
    year: currentYear,
  }, adminCookie)).status, 200);
  // Grand opening: every plan is free, so videos are open to all students.

  assert.equal((await post(`/api/admin/students/${student.id}/subscription`, {
    plan: "maths_premium",
    year: currentYear,
  }, adminCookie)).status, 200);
  const visibleVideos = await (await get("/api/videos", studentCookie)).json();
  assert.equal(visibleVideos[0].title, "فيديو الجذور");
  assert.equal(await (await get(`/api/videos/${video.id}/file`, studentCookie)).text(), "sample video");

  const firstCompletion = await post(`/api/student/lessons/${createdLesson.id}/complete`, {}, studentCookie);
  assert.equal(firstCompletion.status, 200);
  assert.deepEqual(await firstCompletion.json(), { xp: 10, certificate: null, awarded: true });
  const duplicateCompletion = await post(`/api/student/lessons/${createdLesson.id}/complete`, {}, studentCookie);
  assert.equal(duplicateCompletion.status, 200);
  assert.deepEqual(await duplicateCompletion.json(), { xp: 10, certificate: null, awarded: false });

  for (let index = 0; index < 9; index += 1) {
    const lessonResponse = await post("/api/admin/lessons", {
      title: `تمرين ${index + 1}`,
      term: "3",
      steps: [{ text: `حلّ التمرين ${index + 1}` }],
    }, adminCookie);
    assert.equal(lessonResponse.status, 201);
    const lesson = await lessonResponse.json();
    assert.equal((await post(`/api/admin/lessons/${lesson.id}/publish`, { published: true }, adminCookie)).status, 200);
    assert.equal((await post(`/api/student/lessons/${lesson.id}/complete`, {}, studentCookie)).status, 200);
  }
  const profile = await (await get("/api/student/profile", studentCookie)).json();
  assert.equal(profile.student.xp, 100);
  assert.equal(profile.student.certificates[0].milestone, 100);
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
  assert.equal((await post(`/api/admin/documents/${driveDocument.id}/delete`, {}, adminCookie)).status, 200);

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
  assert.equal((await post("/api/login", { username: "reem1", password: "student-password" })).status, 403);
  const teacherAfterBan = await post("/api/admin/login", {
    secretText: "test-admin-phrase",
    numericCode: "1234567",
  }, studentCookie);
  assert.equal(teacherAfterBan.status, 200);
  assert.equal((await post(`/api/admin/students/${student.id}/unban`, {}, adminCookie)).status, 200);
  const loginAgain = await post("/api/student/login", { username: "reem1", password: "student-password" });
  assert.equal(loginAgain.status, 200);
  studentCookie = loginAgain.headers.get("set-cookie").split(";")[0];

  const stats = await get("/api/admin/stats", adminCookie);
  assert.deepEqual(await stats.json(), {
    publishedLessons: 10,
    drafts: 0,
    students: 1,
    bannedStudents: 0,
  });
});

test("administrator can export and restore a complete JSON backup", async () => {
  const response = await get("/api/admin/backup", adminCookie);
  assert.equal(response.status, 200);
  const backup = await response.json();
  assert.equal(backup.version, 2);
  assert.equal(backup.documents.length, 1);
  assert.equal(backup.lessons.length, 10);
  assert.equal(backup.videos.length, 1);
  assert.equal(backup.trash.length, 1);
  assert.ok(Object.keys(backup.files).length >= 2);

  await post(`/api/admin/documents/${uploadedDocument.id}/delete`, {}, adminCookie);
  assert.equal((await (await get("/api/documents", studentCookie)).json()).length, 0);
  const restore = await post("/api/admin/backup", backup, adminCookie);
  const restoreResult = await restore.json();
  assert.equal(restore.status, 200, restoreResult.error);
  assert.equal((await (await get("/api/documents", adminCookie)).json()).length, 1);
  assert.equal((await (await get("/api/lessons", studentCookie)).json()).length, 10);
  assert.equal((await (await get("/api/videos", studentCookie)).json()).length, 1);
});

test("teacher can publish on creation, give XP and issue certificates", async () => {
  const [student] = await (await get("/api/admin/students", adminCookie)).json();
  const before = student.xp;
  const xp = await post(`/api/admin/students/${student.id}/xp`, { amount: 25 }, adminCookie);
  assert.equal(xp.status, 200);
  assert.equal((await xp.json()).xp, before + 25);
  assert.equal((await post(`/api/admin/students/${student.id}/xp`, { amount: 0 }, adminCookie)).status, 400);
  assert.equal((await post(`/api/admin/students/${student.id}/xp`, { amount: 5 }, studentCookie)).status, 403);
  const cert = await post(`/api/admin/students/${student.id}/certificate`, {}, adminCookie);
  assert.equal(cert.status, 201);
  const profile = await (await get("/api/student/profile", studentCookie)).json();
  assert.ok(profile.student.certificates.some((item) => item.milestone === "teacher"));
  const doc = await post("/api/admin/documents", {
    title: "سلسلة منشورة", term: "2", category: "series", published: true,
    driveUrl: "https://drive.google.com/file/d/abc/view",
  }, adminCookie);
  assert.equal(doc.status, 201);
  assert.equal((await doc.json()).published, true);
});

test("content is delivered only to students of the targeted level and term 1 exists", async () => {
  const make = (level) => post("/api/admin/documents", {
    title: `سلسلة ${level}`, term: "1", level, category: "series", published: true,
    driveUrl: "https://drive.google.com/file/d/lvl/view",
  }, adminCookie);
  assert.equal((await make("السنة الثامنة")).status, 201);
  assert.equal((await post("/api/admin/documents", {
    title: "x", term: "1", level: "غير معروف", category: "series",
    driveUrl: "https://drive.google.com/file/d/lvl/view",
  }, adminCookie)).status, 400);
  const titles = async () => (await (await get("/api/documents", studentCookie)).json()).map((item) => item.title);
  assert.ok(!(await titles()).includes("سلسلة السنة الثامنة"));
  assert.equal((await post("/api/student/level", { level: "السنة الثامنة" }, studentCookie)).status, 200);
  const after = await titles();
  assert.deepEqual(after.filter((t) => t.startsWith("سلسلة السنة")), ["سلسلة السنة الثامنة"]);
  assert.ok(!after.includes("سلسلة منشورة"));
  await post("/api/student/level", { level: "السنة السابعة" }, studentCookie);
});
