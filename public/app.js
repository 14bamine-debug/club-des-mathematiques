const categoryLabels = {
  "interactive-lessons": "دروس تفاعلية",
  qcm: "اختبارات QCM",
  tests: "فروض مراقبة وتأليفية",
};
const termLabels = { "2": "الثلاثي الثاني", "3": "الثلاثي الثالث" };
const mathSymbols = ["÷", "×", "±", "√", "π", "≤", "≥", "≠", "²", "³", "∈", "∉"];
const state = {
  role: null,
  term: null,
  category: null,
  documents: [],
  lessons: [],
  currentLesson: null,
  currentStep: 0,
};

const gate = document.querySelector("#gate");
const site = document.querySelector("#site");
const resources = document.querySelector("#resources");
const documentList = document.querySelector("#document-list");
const adminPanel = document.querySelector("#admin-panel");
const studentForm = document.querySelector("#student-login");
const adminForm = document.querySelector("#admin-login");
const uploadForm = document.querySelector("#upload-form");
const adminItems = document.querySelector("#admin-items");
const lessonTitleDialog = document.querySelector("#lesson-title-dialog");
const lessonEditorDialog = document.querySelector("#lesson-editor-dialog");
const lessonViewerDialog = document.querySelector("#lesson-viewer-dialog");
const studentsDialog = document.querySelector("#students-dialog");
const editDocumentDialog = document.querySelector("#edit-document-dialog");
let editingLessonId = null;

function show(element, visible) {
  element.classList.toggle("hidden", !visible);
}

async function request(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(result.error || "تعذّر إكمال الطلب."), { result, status: response.status });
  return result;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function allResources() {
  return [
    ...state.documents.map((item) => ({ ...item, resourceType: "document" })),
    ...state.lessons.map((item) => ({
      ...item,
      resourceType: "lesson",
      category: "interactive-lessons",
      sourceType: "lesson",
    })),
  ];
}

async function loadContent() {
  const [documents, lessons] = await Promise.all([
    request("/api/documents"),
    request("/api/lessons"),
  ]);
  state.documents = documents;
  state.lessons = lessons;
  renderStudentResources();
  renderAdminItems();
}

async function loadSiteSettings() {
  const { announcement } = await request("/api/site");
  const banner = document.querySelector("#announcement-banner");
  banner.textContent = announcement?.text || "";
  show(banner, Boolean(announcement?.visible && announcement.text));
  if (state.role === "admin") {
    document.querySelector("#announcement-form [name=text]").value = announcement?.text || "";
    document.querySelector("#announcement-form [name=visible]").checked = Boolean(announcement?.visible);
  }
}

function showSite(role) {
  state.role = role;
  show(gate, false);
  show(site, true);
  show(document.querySelector("#admin-toggle"), role === "admin");
  show(adminPanel, role === "admin");
  loadContent().catch((error) => {
    documentList.innerHTML = `<p class="empty-state">${escapeHtml(error.message)}</p>`;
  });
  loadSiteSettings().catch((error) => {
    document.querySelector("#announcement-banner").textContent = error.message;
  });
  if (role === "admin") refreshStats();
}

function selectedResources() {
  const search = document.querySelector("#resource-search").value.trim().toLocaleLowerCase();
  return allResources().filter((item) => {
    const category = item.category || (item.type === "lesson" ? "interactive-lessons" : "");
    const inTerm = item.term === state.term;
    const inCategory = search || !state.category || state.category === category;
    const isVisible = state.role === "admin" || item.published;
    return inTerm && inCategory && isVisible && (!search || item.title.toLocaleLowerCase().includes(search));
  });
}

function renderStudentResources() {
  if (!state.term || (!state.category && !document.querySelector("#resource-search").value.trim())) {
    documentList.innerHTML = `<p class="empty-state">اختر نوع المورد أو ابحث بعنوانه.</p>`;
    return;
  }
  const items = selectedResources();
  if (!items.length) {
    documentList.innerHTML = `<p class="empty-state">لا توجد موارد مطابقة في هذا القسم حالياً.</p>`;
    return;
  }
  documentList.innerHTML = items.map((item) => {
    if (item.resourceType === "lesson") {
      return `<article class="document-card">
        <div><h3>${escapeHtml(item.title)}</h3><p>${escapeHtml(termLabels[item.term])} · درس تفاعلي · ${item.steps.length} خطوات</p></div>
        <button class="open-resource" data-action="view-lesson" data-id="${escapeHtml(item.id)}" type="button">ابدأ الرحلة ←</button>
      </article>`;
    }
    const link = item.sourceType === "drive"
      ? escapeHtml(item.linkUrl)
      : `/api/documents/${encodeURIComponent(item.id)}/file`;
    const target = item.sourceType === "drive" ? ' target="_blank" rel="noopener noreferrer"' : ' target="_blank" rel="noopener"';
    const label = item.sourceType === "drive" ? "فتح / تحميل" : "فتح / تحميل";
    return `<article class="document-card">
      <div><h3>${escapeHtml(item.title)}</h3><p>${escapeHtml(termLabels[item.term])} · ${escapeHtml(categoryLabels[item.category])}</p></div>
      <a class="open-resource" href="${link}"${target}>${label} ←</a>
    </article>`;
  }).join("");
}

function renderAdminItems() {
  if (state.role !== "admin") return;
  const query = document.querySelector("#admin-search").value.trim().toLocaleLowerCase();
  const term = document.querySelector("#admin-term-filter").value;
  const status = document.querySelector("#admin-status-filter").value;
  const items = allResources().filter((item) => {
    const isPublished = Boolean(item.published);
    return (!term || item.term === term) &&
      (status === "all" || (status === "published" ? isPublished : !isPublished)) &&
      (!query || item.title.toLocaleLowerCase().includes(query));
  });
  if (!items.length) {
    adminItems.innerHTML = '<p class="empty-state">لا توجد عناصر مطابقة.</p>';
    return;
  }
  adminItems.innerHTML = items.map((item) => {
    const label = item.resourceType === "lesson" ? "درس تفاعلي" : categoryLabels[item.category];
    return `<article class="admin-document">
      <div class="admin-document-info">
        <strong>${escapeHtml(item.title)}</strong>
        <small>${escapeHtml(termLabels[item.term])} · ${escapeHtml(label)}</small>
        <span class="status-badge ${item.published ? "published" : "draft"}">${item.published ? "منشور" : "مسودة تجريبية"}</span>
      </div>
      <div class="admin-actions">
        ${item.resourceType === "lesson" ? `<button data-action="edit-lesson" data-id="${escapeHtml(item.id)}" type="button">تعديل</button>` : `<button data-action="edit-document" data-id="${escapeHtml(item.id)}" type="button">تعديل</button>`}
        <button class="publish-action" data-action="publish" data-type="${item.resourceType}" data-id="${escapeHtml(item.id)}" data-published="${!item.published}" type="button">${item.published ? "إلغاء النشر" : "نشر للعموم"}</button>
        <button class="delete-action" data-action="delete" data-type="${item.resourceType}" data-id="${escapeHtml(item.id)}" type="button">حذف</button>
      </div>
    </article>`;
  }).join("");
}

async function refreshStats() {
  if (state.role !== "admin") return;
  try {
    const stats = await request("/api/admin/stats");
    document.querySelector("#stat-published").textContent = stats.publishedLessons;
    document.querySelector("#stat-drafts").textContent = stats.drafts;
    document.querySelector("#stat-students").textContent = stats.students;
    document.querySelector("#stat-banned").textContent = stats.bannedStudents;
  } catch (error) {
    document.querySelector("#stats-grid").setAttribute("aria-label", error.message);
  }
}

function displayFieldErrors(form, errors = {}) {
  if (form === studentForm) {
    document.querySelector("#student-error").textContent = errors.fullName || errors.code || "";
    return;
  }
  document.querySelector("#admin-secret-error").textContent = errors.secretText || "";
  document.querySelector("#admin-code-error").textContent = errors.numericCode || "";
}

async function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("تعذّرت قراءة الملف."));
    reader.readAsDataURL(file);
  });
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem("math-club-theme", theme);
  } catch {}
  const symbol = theme === "dark" ? "☀" : "☾";
  document.querySelectorAll(".theme-toggle").forEach((button) => {
    button.textContent = symbol;
    button.setAttribute("aria-label", theme === "dark" ? "التبديل إلى الوضع الفاتح" : "التبديل إلى الوضع الليلي");
  });
}

function switchLoginTab(tab) {
  const isStudent = tab === "student";
  document.querySelector("#student-tab").classList.toggle("active", isStudent);
  document.querySelector("#admin-tab").classList.toggle("active", !isStudent);
  document.querySelector("#student-tab").setAttribute("aria-selected", String(isStudent));
  document.querySelector("#admin-tab").setAttribute("aria-selected", String(!isStudent));
  show(studentForm, isStudent);
  show(adminForm, !isStudent);
  document.querySelector("#student-error").textContent = "";
  document.querySelector("#admin-error").textContent = "";
  document.querySelector("#admin-secret-error").textContent = "";
  document.querySelector("#admin-code-error").textContent = "";
}

studentForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const errorMessage = document.querySelector("#student-error");
  errorMessage.textContent = "";
  try {
    const result = await request("/api/login", {
      method: "POST",
      body: JSON.stringify({
        fullName: new FormData(studentForm).get("fullName"),
        code: new FormData(studentForm).get("code"),
      }),
    });
    showSite(result.role);
  } catch (error) {
    const fieldErrors = error.result?.fieldErrors || {};
    errorMessage.textContent = fieldErrors.fullName || fieldErrors.code || error.message;
  }
});

adminForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  document.querySelector("#admin-error").textContent = "";
  document.querySelector("#admin-secret-error").textContent = "";
  document.querySelector("#admin-code-error").textContent = "";
  const formData = new FormData(adminForm);
  try {
    const result = await request("/api/admin/login", {
      method: "POST",
      body: JSON.stringify({
        secretText: formData.get("secretText"),
        numericCode: formData.get("numericCode"),
      }),
    });
    showSite(result.role);
  } catch (error) {
    displayFieldErrors(adminForm, error.result?.fieldErrors);
    if (!Object.keys(error.result?.fieldErrors || {}).length) {
      document.querySelector("#admin-error").textContent = error.message;
    }
  }
});

document.querySelector("#student-tab").addEventListener("click", () => switchLoginTab("student"));
document.querySelector("#admin-tab").addEventListener("click", () => switchLoginTab("admin"));
document.querySelector("#toggle-admin-code").addEventListener("click", (event) => {
  const input = document.querySelector("#admin-numeric-code");
  const visible = input.type === "password";
  input.type = visible ? "text" : "password";
  event.currentTarget.setAttribute("aria-pressed", String(visible));
  event.currentTarget.setAttribute("aria-label", visible ? "إخفاء الرمز الرقمي" : "إظهار الرمز الرقمي");
});

document.querySelectorAll(".theme-toggle").forEach((button) => {
  button.addEventListener("click", () => {
    setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
  });
});

document.querySelectorAll(".term-card").forEach((button) => {
  button.addEventListener("click", () => {
    state.term = button.dataset.term;
    state.category = null;
    document.querySelector("#resource-search").value = "";
    document.querySelector("#selected-term-label").textContent = termLabels[state.term];
    document.querySelectorAll(".category-card").forEach((card) => card.classList.remove("active"));
    show(resources, true);
    renderStudentResources();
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
    document.querySelectorAll(".category-card").forEach((card) =>
      card.classList.toggle("active", card === button),
    );
    renderStudentResources();
  });
});

document.querySelector("#resource-search").addEventListener("input", () => {
  if (document.querySelector("#resource-search").value.trim()) {
    state.category = null;
    document.querySelectorAll(".category-card").forEach((card) => card.classList.remove("active"));
  }
  renderStudentResources();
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
  const driveUrl = String(formData.get("driveUrl") || "").trim();
  if (!file?.size && !driveUrl) {
    message.textContent = "اختر ملفاً من جهازك أو أضف رابط Google Drive.";
    return;
  }
  if (file?.size > 10 * 1024 * 1024) {
    message.textContent = "حجم الملف يجب ألا يتجاوز 10 ميغابايت.";
    return;
  }
  submitButton.disabled = true;
  message.textContent = "جارٍ حفظ المورد كمسودة...";
  try {
    const payload = {
      title: formData.get("title"),
      term: formData.get("term"),
      category: formData.get("category"),
      driveUrl,
    };
    if (file?.size) {
      payload.fileName = file.name;
      payload.fileData = await readFileAsBase64(file);
    }
    await request("/api/admin/documents", { method: "POST", body: JSON.stringify(payload) });
    uploadForm.reset();
    message.textContent = "حُفظ المورد كمسودة تجريبية. انشره من القائمة بعد مراجعته.";
    await reloadAdminContent();
  } catch (error) {
    message.textContent = error.message;
  } finally {
    submitButton.disabled = false;
  }
});

function resetLessonEditor(lesson = null, title = "") {
  editingLessonId = lesson?.id || null;
  document.querySelector("#lesson-title-input").value = lesson?.title || title;
  document.querySelector("#lesson-term-input").value = lesson?.term || state.term || "2";
  document.querySelector("#lesson-editor-title").textContent = lesson ? "تعديل الدرس التفاعلي" : "إنشاء درس تفاعلي";
  document.querySelector("#lesson-editor-message").textContent = "";
  document.querySelector("#lesson-steps").replaceChildren();
  (lesson?.steps || [{}]).forEach((step, index) => addLessonStep(step, index));
}

function addLessonStep(step = {}, index = document.querySelectorAll(".lesson-step-editor").length) {
  const card = document.createElement("section");
  card.className = "lesson-step-editor";
  card.dataset.imageName = step.imageName || "";
  card.dataset.imageMime = step.imageMime || "";
  const heading = document.createElement("div");
  heading.className = "step-editor-heading";
  const title = document.createElement("h3");
  title.textContent = `الخطوة ${index + 1}`;
  const remove = document.createElement("button");
  remove.className = "text-button";
  remove.type = "button";
  remove.dataset.action = "remove-step";
  remove.textContent = "حذف الخطوة";
  heading.append(title, remove);

  const symbols = document.createElement("div");
  symbols.className = "symbol-toolbar";
  symbols.setAttribute("aria-label", "رموز رياضية");
  const textarea = document.createElement("textarea");
  textarea.className = "step-text";
  textarea.rows = 4;
  textarea.maxLength = 5000;
  textarea.placeholder = "اكتب شرح هذه الخطوة...";
  textarea.value = step.text || "";
  symbols.append(...mathSymbols.map((symbol) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = symbol;
    button.dataset.symbol = symbol;
    return button;
  }));
  const imageUrlLabel = document.createElement("label");
  imageUrlLabel.textContent = "رابط صورة (اختياري)";
  const imageUrl = document.createElement("input");
  imageUrl.className = "step-image-url";
  imageUrl.type = "url";
  imageUrl.placeholder = "https://...";
  imageUrl.value = step.imageUrl || "";
  imageUrlLabel.append(imageUrl);
  const fileLabel = document.createElement("label");
  fileLabel.textContent = "أو رفع صورة من الجهاز";
  const imageFile = document.createElement("input");
  imageFile.className = "step-image-file";
  imageFile.type = "file";
  imageFile.accept = ".png,.jpg,.jpeg,.webp,.gif,image/*";
  fileLabel.append(imageFile);
  const currentImage = document.createElement("small");
  currentImage.className = "current-image";
  currentImage.textContent = step.imageName ? "توجد صورة مرفوعة لهذه الخطوة. ارفع صورة أخرى لاستبدالها." : "";
  const nextLabelField = document.createElement("label");
  nextLabelField.textContent = "نص زر الانتقال";
  const nextLabel = document.createElement("input");
  nextLabel.className = "step-next-label";
  nextLabel.maxLength = 80;
  nextLabel.value = step.nextLabel || "الخطوة التالية";
  nextLabelField.append(nextLabel);
  card.append(heading, symbols, textarea, imageUrlLabel, fileLabel, currentImage, nextLabelField);
  imageUrl.addEventListener("input", () => {
    if (!imageUrl.value.trim()) return;
    card.dataset.imageName = "";
    card.dataset.imageMime = "";
    imageFile.value = "";
    currentImage.textContent = "";
  });
  imageFile.addEventListener("change", () => {
    if (!imageFile.files[0]) return;
    imageUrl.value = "";
    card.dataset.imageName = "";
    card.dataset.imageMime = "";
    currentImage.textContent = "";
  });
  document.querySelector("#lesson-steps").append(card);
}

document.querySelector("#new-lesson").addEventListener("click", () => {
  document.querySelector("#lesson-title-form [name=title]").value = "";
  lessonTitleDialog.showModal();
  document.querySelector("#lesson-title-form [name=title]").focus();
});

document.querySelector("#lesson-title-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const title = new FormData(event.currentTarget).get("title").trim();
  if (!title) return;
  lessonTitleDialog.close();
  resetLessonEditor(null, title);
  lessonEditorDialog.showModal();
});

document.querySelector("#add-lesson-step").addEventListener("click", () => addLessonStep());

document.querySelector("#lesson-steps").addEventListener("click", (event) => {
  const remove = event.target.closest("[data-action=remove-step]");
  if (remove) {
    if (document.querySelectorAll(".lesson-step-editor").length === 1) {
      document.querySelector("#lesson-editor-message").textContent = "يجب أن يحتوي الدرس على خطوة واحدة على الأقل.";
      return;
    }
    remove.closest(".lesson-step-editor").remove();
    document.querySelectorAll(".lesson-step-editor h3").forEach((heading, index) => {
      heading.textContent = `الخطوة ${index + 1}`;
    });
  }
  const symbolButton = event.target.closest("[data-symbol]");
  if (symbolButton) {
    const textarea = symbolButton.closest(".lesson-step-editor").querySelector(".step-text");
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    textarea.setRangeText(symbolButton.dataset.symbol, start, end, "end");
    textarea.focus();
  }
});

document.querySelector("#lesson-editor-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const message = document.querySelector("#lesson-editor-message");
  const submitButton = event.currentTarget.querySelector('button[type="submit"]');
  const steps = [];
  try {
    for (const card of document.querySelectorAll(".lesson-step-editor")) {
      const file = card.querySelector(".step-image-file").files[0];
      if (file?.size > 1024 * 1024) throw new Error("حجم صورة الخطوة يجب ألا يتجاوز 1 ميغابايت.");
      const step = {
        text: card.querySelector(".step-text").value,
        imageUrl: card.querySelector(".step-image-url").value.trim(),
        imageName: card.dataset.imageName,
        nextLabel: card.querySelector(".step-next-label").value.trim(),
      };
      if (file) {
        step.imageName = file.name;
        step.imageData = await readFileAsBase64(file);
      }
      steps.push(step);
    }
    const payload = {
      title: document.querySelector("#lesson-title-input").value.trim(),
      term: document.querySelector("#lesson-term-input").value,
      steps,
    };
    if (editingLessonId) payload.id = editingLessonId;
    submitButton.disabled = true;
    message.textContent = "جارٍ حفظ الدرس كمسودة...";
    await request("/api/admin/lessons", { method: "POST", body: JSON.stringify(payload) });
    lessonEditorDialog.close();
    await reloadAdminContent();
  } catch (error) {
    message.textContent = error.message;
  } finally {
    submitButton.disabled = false;
  }
});

document.querySelector("[data-close-editor]").addEventListener("click", () => lessonEditorDialog.close());
document.querySelector("#close-lesson-viewer").addEventListener("click", () => lessonViewerDialog.close());

function openLesson(lesson) {
  state.currentLesson = lesson;
  state.currentStep = 0;
  document.querySelector("#viewer-title").textContent = lesson.title;
  renderLessonStep();
  lessonViewerDialog.showModal();
}

function renderLessonStep() {
  const lesson = state.currentLesson;
  if (!lesson) return;
  const index = state.currentStep;
  const step = lesson.steps[index];
  const content = document.querySelector("#lesson-step-content");
  content.replaceChildren();
  if (step.text) {
    const text = document.createElement("p");
    text.textContent = step.text;
    content.append(text);
  }
  if (step.imageUrl || step.imageName) {
    const image = document.createElement("img");
    image.alt = `صورة الخطوة ${index + 1}`;
    image.src = step.imageName
      ? `/api/lessons/${encodeURIComponent(lesson.id)}/images/${index}`
      : step.imageUrl;
    content.append(image);
  }
  document.querySelector("#lesson-step-count").textContent = `الخطوة ${index + 1} من ${lesson.steps.length}`;
  document.querySelector("#lesson-progress").style.width = `${((index + 1) / lesson.steps.length) * 100}%`;
  document.querySelector("#previous-step").disabled = index === 0;
  document.querySelector("#next-step").textContent = index === lesson.steps.length - 1 ? "إنهاء" : (step.nextLabel || "الخطوة التالية");
}

document.querySelector("#previous-step").addEventListener("click", () => {
  if (state.currentStep > 0) state.currentStep -= 1;
  renderLessonStep();
});
document.querySelector("#next-step").addEventListener("click", () => {
  if (state.currentStep < state.currentLesson.steps.length - 1) {
    state.currentStep += 1;
    renderLessonStep();
  } else {
    lessonViewerDialog.close();
  }
});

document.querySelector("#document-list").addEventListener("click", (event) => {
  const button = event.target.closest("[data-action=view-lesson]");
  if (!button) return;
  const lesson = state.lessons.find((item) => item.id === button.dataset.id);
  if (lesson) openLesson(lesson);
});

async function reloadAdminContent() {
  await loadContent();
  await refreshStats();
}

document.querySelector("#admin-items").addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const { action, id, type } = button.dataset;
  const item = (type === "lesson" ? state.lessons : state.documents).find((resource) => resource.id === id);
  if (action === "edit-lesson" && item) {
    resetLessonEditor(item);
    lessonEditorDialog.showModal();
    return;
  }
  if (action === "edit-document" && item) {
    const form = document.querySelector("#edit-document-form");
    form.elements.id.value = item.id;
    form.elements.title.value = item.title;
    form.elements.term.value = item.term;
    form.elements.category.value = item.category;
    form.elements.driveUrl.value = item.sourceType === "drive" ? item.linkUrl : "";
    editDocumentDialog.showModal();
    return;
  }
  try {
    if (action === "publish") {
      await request(`/api/admin/${type === "lesson" ? "lessons" : "documents"}/${encodeURIComponent(id)}/publish`, {
        method: "POST",
        body: JSON.stringify({ published: button.dataset.published === "true" }),
      });
    } else if (action === "delete" && window.confirm("هل تريد حذف هذا العنصر نهائياً؟")) {
      await request(`/api/admin/${type === "lesson" ? "lessons" : "documents"}/${encodeURIComponent(id)}/delete`, {
        method: "POST",
        body: "{}",
      });
    } else return;
    await reloadAdminContent();
  } catch (error) {
    window.alert(error.message);
  }
});

document.querySelector("#edit-document-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('button[type="submit"]');
  const message = document.querySelector("#edit-document-message");
  const data = new FormData(form);
  const payload = {
    title: data.get("title"),
    term: data.get("term"),
    category: data.get("category"),
    driveUrl: data.get("driveUrl"),
  };
  const file = data.get("file");
  if (file?.size > 10 * 1024 * 1024) {
    message.textContent = "حجم الملف يجب ألا يتجاوز 10 ميغابايت.";
    return;
  }
  try {
    submit.disabled = true;
    if (file?.size) {
      payload.fileName = file.name;
      payload.fileData = await readFileAsBase64(file);
    }
    await request(`/api/admin/documents/${encodeURIComponent(data.get("id"))}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    });
    editDocumentDialog.close();
    await reloadAdminContent();
  } catch (error) {
    message.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});

document.querySelector("[data-close-edit]").addEventListener("click", () => editDocumentDialog.close());

document.querySelectorAll("#admin-search, #admin-term-filter, #admin-status-filter").forEach((control) => {
  control.addEventListener(control.tagName === "SELECT" ? "change" : "input", renderAdminItems);
});

document.querySelector("#announcement-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const message = document.querySelector("#announcement-message");
  try {
    const announcement = await request("/api/admin/announcement", {
      method: "POST",
      body: JSON.stringify({ text: form.get("text"), visible: form.get("visible") === "on" }),
    });
    const banner = document.querySelector("#announcement-banner");
    banner.textContent = announcement.text;
    show(banner, announcement.visible);
    message.textContent = "حُفظ الإعلان.";
  } catch (error) {
    message.textContent = error.message;
  }
});

document.querySelector("#open-students").addEventListener("click", async () => {
  try {
    const students = await request("/api/admin/students");
    const list = document.querySelector("#student-list");
    list.innerHTML = students.length ? students.map((student) => `
      <article class="student-row">
        <div><strong>${escapeHtml(student.name)}</strong><small>${student.visits} دخول · آخر دخول ${student.lastLoginAt ? new Date(student.lastLoginAt).toLocaleDateString("ar-TN") : "—"}</small></div>
        <span class="status-badge ${student.banned ? "draft" : "published"}">${student.banned ? "محظور" : "نشط"}</span>
        <button class="${student.banned ? "outline-button" : "ban-button"}" data-student-id="${escapeHtml(student.id)}" data-banned="${student.banned}" type="button">${student.banned ? "فك الحظر" : "حظر"}</button>
      </article>`).join("") : '<p class="empty-state">لا يوجد تلاميذ مسجلون حتى الآن.</p>';
    studentsDialog.showModal();
  } catch (error) {
    window.alert(error.message);
  }
});

document.querySelector("#student-list").addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-student-id]");
  if (!button) return;
  const action = button.dataset.banned === "true" ? "unban" : "ban";
  try {
    await request(`/api/admin/students/${encodeURIComponent(button.dataset.studentId)}/${action}`, {
      method: "POST",
      body: "{}",
    });
    document.querySelector("#open-students").click();
    await refreshStats();
  } catch (error) {
    window.alert(error.message);
  }
});

document.querySelectorAll("[data-close-dialog]").forEach((button) => {
  button.addEventListener("click", () => studentsDialog.close());
});

document.querySelector("#export-backup").addEventListener("click", async () => {
  const message = document.querySelector("#backup-message");
  try {
    const response = await fetch("/api/admin/backup");
    if (!response.ok) {
      const result = await response.json();
      throw new Error(result.error || "تعذّر تنزيل النسخة الاحتياطية.");
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "club-mathematiques-backup.json";
    anchor.click();
    URL.revokeObjectURL(url);
    message.textContent = "تم تنزيل النسخة الاحتياطية.";
  } catch (error) {
    message.textContent = error.message;
  }
});

document.querySelector("#import-backup").addEventListener("click", () => {
  document.querySelector("#backup-file").click();
});
document.querySelector("#backup-file").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  const message = document.querySelector("#backup-message");
  if (!file) return;
  if (file.size > 100 * 1024 * 1024) {
    message.textContent = "حجم النسخة الاحتياطية يجب ألا يتجاوز 100 ميغابايت.";
    event.target.value = "";
    return;
  }
  if (!window.confirm("سيؤدي الاستيراد إلى استبدال المحتوى والسجلات الحالية. هل تريد المتابعة؟")) {
    event.target.value = "";
    return;
  }
  try {
    message.textContent = "جارٍ التحقق من النسخة واستعادتها...";
    const backup = JSON.parse(await file.text());
    await request("/api/admin/backup", { method: "POST", body: JSON.stringify(backup) });
    message.textContent = "تمت استعادة النسخة الاحتياطية.";
    await loadContent();
    await refreshStats();
    await loadSiteSettings();
  } catch (error) {
    message.textContent = error.message;
  } finally {
    event.target.value = "";
  }
});

request("/api/session")
  .then(({ role }) => role ? showSite(role) : show(gate, true))
  .catch((error) => {
    show(gate, true);
    if (error.result?.code === "student_banned") {
      document.querySelector("#student-error").textContent = error.message;
    }
  });

try {
  setTheme(localStorage.getItem("math-club-theme") === "dark" ? "dark" : "light");
} catch {
  setTheme("light");
}

window.setInterval(() => {
  if (!state.role) return;
  loadSiteSettings().catch(() => {});
}, 30000);
