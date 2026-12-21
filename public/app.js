const categoryLabels = {
  "interactive-lessons": "دروس تفاعلية",
  qcm: "اختبارات QCM",
  tests: "فروض مراقبة وتأليفية",
};
const termLabels = { "2": "الثلاثي الثاني", "3": "الثلاثي الثالث" };
const state = { role: null, term: null, category: null, documents: [] };

const gate = document.querySelector("#gate");
const site = document.querySelector("#site");
const resources = document.querySelector("#resources");
const documentList = document.querySelector("#document-list");
const adminPanel = document.querySelector("#admin-panel");
const adminDocuments = document.querySelector("#admin-documents");
const studentForm = document.querySelector("#student-login");
const adminForm = document.querySelector("#admin-login");
const uploadForm = document.querySelector("#upload-form");

function show(element, visible) {
  element.classList.toggle("hidden", !visible);
}

async function request(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...options.headers },
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "تعذّر إكمال الطلب.");
  return result;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function showSite(role) {
  state.role = role;
  show(gate, false);
  show(site, true);
  show(document.querySelector("#admin-toggle"), role === "admin");
  show(adminPanel, role === "admin");
  if (role === "admin") loadAdminDocuments();
  loadDocuments();
}

async function loadDocuments() {
  try {
    state.documents = await request("/api/documents");
    renderDocuments();
  } catch (error) {
    documentList.innerHTML = `<p class="empty-state">${escapeHtml(error.message)}</p>`;
  }
}

function renderDocuments() {
  if (!state.term || !state.category) {
    documentList.innerHTML = "";
    return;
  }
  const items = state.documents.filter((item) => item.term === state.term && item.category === state.category && item.published);
  documentList.innerHTML = items.length
    ? items.map((item) => `
      <article class="document-card">
        <div><h3>${escapeHtml(item.title)}</h3><p>${escapeHtml(item.fileName)}</p></div>
        <a href="/api/documents/${encodeURIComponent(item.id)}/file" target="_blank" rel="noopener">فتح الوثيقة ←</a>
      </article>`).join("")
    : `<p class="empty-state">لا توجد موارد منشورة في هذا القسم حالياً. سيضيف الأستاذ الوثائق قريباً.</p>`;
}

async function loadAdminDocuments() {
  if (state.role !== "admin") return;
  try {
    state.documents = await request("/api/documents");
    const drafts = state.documents.filter((item) => !item.published).length;
    document.querySelector("#draft-count").textContent = `${drafts} مسودة`;
    adminDocuments.innerHTML = state.documents.length
      ? state.documents.map((item) => `
        <article class="admin-document">
          <div><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(termLabels[item.term])} · ${escapeHtml(categoryLabels[item.category])} · ${item.published ? "منشورة" : "مسودة"}</small></div>
          <div class="admin-actions">
            <button class="publish-action" data-action="publish" data-id="${escapeHtml(item.id)}" data-published="${!item.published}" type="button">${item.published ? "إلغاء النشر" : "نشر"}</button>
            <button data-action="delete" data-id="${escapeHtml(item.id)}" type="button">حذف</button>
          </div>
        </article>`).join("")
      : '<p class="empty-state">لم تُضف أي وثائق بعد.</p>';
    renderDocuments();
  } catch (error) {
    adminDocuments.innerHTML = `<p class="empty-state">${escapeHtml(error.message)}</p>`;
  }
}

studentForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const message = document.querySelector("#student-error");
  message.textContent = "";
  try {
    const result = await request("/api/login", {
      method: "POST",
      body: JSON.stringify({ code: new FormData(studentForm).get("code") }),
    });
    showSite(result.role);
  } catch (error) {
    message.textContent = error.message;
  }
});

document.querySelector("#show-admin-login").addEventListener("click", () => {
  show(adminForm, true);
  adminForm.querySelector("input").focus();
});

adminForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const message = document.querySelector("#admin-error");
  message.textContent = "";
  try {
    const result = await request("/api/admin/login", {
      method: "POST",
      body: JSON.stringify({ password: new FormData(adminForm).get("password") }),
    });
    showSite(result.role);
  } catch (error) {
    message.textContent = error.message;
  }
});

document.querySelectorAll(".term-card").forEach((button) => {
  button.addEventListener("click", () => {
    state.term = button.dataset.term;
    state.category = null;
    document.querySelector("#selected-term-label").textContent = termLabels[state.term];
    document.querySelectorAll(".category-card").forEach((card) => card.classList.remove("active"));
    show(resources, true);
    renderDocuments();
    resources.scrollIntoView({ behavior: "smooth", block: "start" });
  });
});

document.querySelector("#back-to-terms").addEventListener("click", () => {
  state.term = null;
  state.category = null;
  show(resources, false);
});

document.querySelectorAll(".category-card").forEach((button) => {
  button.addEventListener("click", () => {
    state.category = button.dataset.category;
    document.querySelectorAll(".category-card").forEach((card) => card.classList.toggle("active", card === button));
    renderDocuments();
  });
});

document.querySelector("#admin-toggle").addEventListener("click", () => {
  adminPanel.scrollIntoView({ behavior: "smooth", block: "start" });
});

document.querySelector("#logout").addEventListener("click", async () => {
  await request("/api/logout", { method: "POST", body: "{}" });
  window.location.reload();
});

uploadForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const message = document.querySelector("#upload-message");
  const submitButton = uploadForm.querySelector("button[type=submit]");
  const formData = new FormData(uploadForm);
  const file = formData.get("file");
  if (!file || file.size === 0) {
    message.textContent = "اختر ملفاً أولاً.";
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    message.textContent = "حجم الملف يجب ألا يتجاوز 10 ميغابايت.";
    return;
  }
  submitButton.disabled = true;
  message.textContent = "جارٍ رفع الملف...";
  try {
    const fileData = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1]);
      reader.onerror = () => reject(new Error("تعذّرت قراءة الملف."));
      reader.readAsDataURL(file);
    });
    await request("/api/admin/documents", {
      method: "POST",
      body: JSON.stringify({
        title: formData.get("title"),
        term: formData.get("term"),
        category: formData.get("category"),
        fileName: file.name,
        fileData,
      }),
    });
    uploadForm.reset();
    message.textContent = "حُفظت الوثيقة كمسودة. انشرها من القائمة عند جاهزيتها.";
    await loadAdminDocuments();
  } catch (error) {
    message.textContent = error.message;
  } finally {
    submitButton.disabled = false;
  }
});

adminDocuments.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const { action, id } = button.dataset;
  try {
    if (action === "publish") {
      await request(`/api/admin/documents/${encodeURIComponent(id)}/publish`, {
        method: "POST",
        body: JSON.stringify({ published: button.dataset.published === "true" }),
      });
    } else if (action === "delete" && window.confirm("هل تريد حذف هذه الوثيقة نهائياً؟")) {
      await request(`/api/admin/documents/${encodeURIComponent(id)}/delete`, { method: "POST", body: "{}" });
    } else {
      return;
    }
    await loadAdminDocuments();
  } catch (error) {
    window.alert(error.message);
  }
});

request("/api/session")
  .then(({ role }) => role ? showSite(role) : show(gate, true))
  .catch(() => show(gate, true));
