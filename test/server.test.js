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

before(async () => {
  dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "math-club-test-"));
  server = createServer({
    studentCode: "test-student-code",
    adminPassword: "test-admin-password",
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

test("documents and file downloads are unavailable before entering the student code", async () => {
  const documents = await fetch(`${baseUrl}/api/documents`);
  const file = await fetch(`${baseUrl}/api/documents/00000000-0000-0000-0000-000000000000/file`);
  assert.equal(documents.status, 401);
  assert.equal(file.status, 401);
});

test("student code establishes a session; incorrect codes do not", async () => {
  const invalid = await post("/api/login", { code: "wrong" });
  assert.equal(invalid.status, 401);

  const valid = await post("/api/login", { code: "test-student-code" });
  assert.equal(valid.status, 200);
  studentCookie = valid.headers.get("set-cookie").split(";")[0];
});

test("admin-only uploads stay private as drafts until explicitly published", async () => {
  const denied = await post("/api/admin/documents", {
    title: "اختبار",
    term: "2",
    category: "qcm",
    fileName: "test.pdf",
    fileData: Buffer.from("sample pdf").toString("base64"),
  }, studentCookie);
  assert.equal(denied.status, 403);

  const login = await post("/api/admin/login", { password: "test-admin-password" });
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
  const document = await upload.json();

  const studentList = await fetch(`${baseUrl}/api/documents`, { headers: { Cookie: studentCookie } });
  assert.deepEqual(await studentList.json(), []);

  const draftFile = await fetch(`${baseUrl}/api/documents/${document.id}/file`, {
    headers: { Cookie: studentCookie },
  });
  assert.equal(draftFile.status, 404);

  const publish = await post(`/api/admin/documents/${document.id}/publish`, { published: true }, adminCookie);
  assert.equal(publish.status, 200);

  const visibleList = await fetch(`${baseUrl}/api/documents`, { headers: { Cookie: studentCookie } });
  assert.equal((await visibleList.json()).length, 1);
  const visibleFile = await fetch(`${baseUrl}/api/documents/${document.id}/file`, {
    headers: { Cookie: studentCookie },
  });
  assert.equal(visibleFile.status, 200);
  assert.equal(await visibleFile.text(), "sample pdf");
});
