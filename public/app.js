const categoryLabels = {
  "interactive-lessons": "دروس تفاعلية",
  qcm: "اختبارات QCM",
  tests: "فروض مراقبة وتأليفية",
  series: "السلاسل",
  videos: "فيديوهات تعليمية",
};
const LEVELS = ["السنة السابعة", "السنة الثامنة", "السنة التاسعة", "الأولى ثانوي", "الثانية ثانوي", "الثالثة ثانوي", "البكالوريا"];
const termLabels = { "1": "الثلاثي الأول", "2": "الثلاثي الثاني", "3": "الثلاثي الثالث" };
const mathSymbols = ["÷", "×", "±", "√", "π", "≤", "≥", "≠", "²", "³", "∈", "∉"];
const state = {
  role: null,
  term: null,
  workLevel: localStorage.getItem("workLevel") || LEVELS[0],
  category: null,
  documents: [],
  lessons: [],
  videos: [],
  profile: null,
  certificateSettings: null,
  currentLesson: null,
  currentStep: 0,
};

const gate = document.querySelector("#gate");
const site = document.querySelector("#site");
const resources = document.querySelector("#resources");
const documentList = document.querySelector("#document-list");
const adminPanel = document.querySelector("#admin-panel");
const studentForm = document.querySelector("#student-login");
const studentRegisterForm = document.querySelector("#student-register");
const adminForm = document.querySelector("#admin-login");
const uploadForm = document.querySelector("#upload-form");
const adminItems = document.querySelector("#admin-items");
const lessonTitleDialog = document.querySelector("#lesson-title-dialog");
const lessonEditorDialog = document.querySelector("#lesson-editor-dialog");
const lessonViewerDialog = document.querySelector("#lesson-viewer-dialog");
const studentsDialog = document.querySelector("#students-dialog");
const editDocumentDialog = document.querySelector("#edit-document-dialog");
const subscriptionGrantDialog = document.querySelector("#subscription-grant-dialog");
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
    ...state.videos.map((item) => ({ ...item, category: "videos", sourceType: "video", resourceType: "video" })),
    ...state.lessons.map((item) => ({
      ...item,
      resourceType: "lesson",
      category: "interactive-lessons",
      sourceType: "lesson",
    })),
  ];
}

async function loadContent() {
  const [documents, lessons, videos] = await Promise.all([
    request("/api/documents"),
    request("/api/lessons"),
    request("/api/videos"),
  ]);
  state.documents = documents;
  state.lessons = lessons;
  state.videos = videos;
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

async function showSite(role) {
  state.role = role;
  show(gate, false);
  show(site, true);
  show(document.querySelector("#admin-toggle"), role === "admin");
  show(adminPanel, role === "admin");
  show(document.querySelector("#student-dashboard"), role === "student");
  show(document.querySelector("#subscription-wall"), false);
  show(document.querySelector("#student-hero"), role === "admin");
  show(document.querySelector("#learning-content"), role === "admin");
  try {
    await loadSiteSettings();
    if (role === "admin") {
      show(document.querySelector("#student-hero"), true);
      show(document.querySelector("#learning-content"), true);
      await Promise.all([loadContent(), refreshStats(), loadTeacherSettings(), loadActivity()]);
      return;
    }
    const profile = await request("/api/student/profile");
    state.profile = profile.student;
    state.certificateSettings = profile.certificateSettings;
    state.currentYear = profile.currentYear;
    renderStudentDashboard(profile);
    const hasAccess = Boolean(profile.student.currentSubscription);
    show(document.querySelector("#subscription-wall"), !hasAccess);
    show(document.querySelector("#student-hero"), hasAccess);
    show(document.querySelector("#learning-content"), hasAccess);
    if (hasAccess) await loadContent();
  } catch (error) {
    if (error.result?.code === "subscription_required") {
      show(document.querySelector("#subscription-wall"), true);
      show(document.querySelector("#student-hero"), false);
      show(document.querySelector("#learning-content"), false);
      return;
    }
    document.querySelector("#student-error").textContent = error.message;
    if (role === "student") {
      await request("/api/logout", { method: "POST", body: "{}" }).catch(() => {});
      window.location.reload();
    }
  }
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
  const illustration = document.querySelector("#resource-illustration");
  illustration.classList.toggle("term-three", state.term === "3");
  illustration.classList.toggle("term-two", state.term === "2" || state.term === "1");
  illustration.dataset.category = state.category || "search";
  illustration.setAttribute(
    "aria-label",
    `زخرفة رياضية لـ${termLabels[state.term] || "الثلاثي"}، ${categoryLabels[state.category] || "كل الأقسام"}`,
  );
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
    if (item.resourceType === "video") {
      return `<article class="video-card">
        <h3>${escapeHtml(item.title)}</h3>
        <video controls preload="metadata" src="/api/videos/${encodeURIComponent(item.id)}/file"></video>
        <p>${escapeHtml(termLabels[item.term])} · فيديو تعليمي</p>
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
  const category = document.querySelector("#admin-category-filter").value;
  const status = document.querySelector("#admin-status-filter").value;
  const items = allResources().filter((item) => {
    const isPublished = Boolean(item.published);
    return (item.level || LEVELS[0]) === state.workLevel && (!term || item.term === term) &&
      (!category || item.category === category) &&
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
        <small>${escapeHtml(item.level || LEVELS[0])} · ${escapeHtml(termLabels[item.term])} · ${escapeHtml(label)}</small>
        <span class="status-badge ${item.published ? "published" : "draft"}">${item.published ? "منشور" : "مسودة تجريبية"}</span>
      </div>
      <div class="admin-actions">
        ${item.resourceType === "lesson" ? `<button data-action="edit-lesson" data-id="${escapeHtml(item.id)}" type="button">تعديل</button>` : item.resourceType === "document" ? `<button data-action="edit-document" data-id="${escapeHtml(item.id)}" type="button">تعديل</button>` : ""}
        <button class="publish-action" data-action="publish" data-type="${item.resourceType}" data-id="${escapeHtml(item.id)}" data-published="${!item.published}" type="button">${item.published ? "إلغاء النشر" : "نشر"}</button>
        <button class="delete-action" data-action="delete" data-type="${item.resourceType}" data-id="${escapeHtml(item.id)}" type="button">حذف</button>
      </div>
    </article>`;
  }).join("");
}

function renderStudentDashboard(profile) {
  const student = profile.student;
  document.querySelector("#student-display-name").textContent = student.name;
  document.querySelector("#student-xp").textContent = student.xp || 0;
  document.querySelector("#subscription-year").textContent = profile.currentYear;
  const levelSelect = document.querySelector("#student-level-select");
  levelSelect.innerHTML = (student.availableLevels || [student.level]).map((level) => `<option ${level === student.level ? "selected" : ""}>${escapeHtml(level)}</option>`).join("");
  document.querySelector("#student-level-title").textContent = student.level;
  document.querySelector("#student-level-badge").textContent = student.level;
  const membership = document.querySelector("#student-membership");
  if (student.currentSubscription) {
    const plan = profile.plans[student.currentSubscription.plan];
    membership.innerHTML = `<span class="status-badge published">🎉 مجاني بمناسبة الافتتاح</span><strong>وصول كامل لكل موارد النادي</strong><small>${escapeHtml(student.currentSubscription.year)}</small>`;
    document.querySelector("#subscription-status").textContent = "اشتراكك مفعّل؛ استمتع بموارد النادي.";
    const contact = document.querySelector("#elite-contact");
    if (student.eliteContactPhone) {
      contact.textContent = `رقم التواصل الخاص بـ Maths Élite VIP: ${student.eliteContactPhone}`;
      show(contact, true);
    }
  } else {
    membership.innerHTML = '<span class="status-badge draft">لا يوجد اشتراك للسنة الحالية</span>';
    document.querySelector("#subscription-status").textContent = "تُفتح الموارد بعد الدفع الإلكتروني المؤكد أو منحة الأستاذ.";
  }
  const planCards = document.querySelector("#plan-cards");
  planCards.innerHTML = Object.entries(profile.plans).map(([id, plan]) => `
    <article class="plan-card">
      <p class="eyebrow">ABONNEMENT ANNUEL</p>
      <h2>${escapeHtml(plan.name)}</h2>
      <p class="plan-price">${plan.price} <span>DT / an</span></p>
      <ul>${plan.features.map((feature) => `<li>${escapeHtml(feature)}</li>`).join("")}</ul>
      <button class="outline-button" data-checkout-plan="${escapeHtml(id)}" type="button" ${profile.bankCardPaymentsAvailable ? "" : "disabled"}>
        ${profile.bankCardPaymentsAvailable ? "Payer par carte bancaire" : "Paiement bancaire bientôt disponible"}
      </button>
    </article>`).join("");
  renderCertificate();
}

function certificateHtml(certificate, studentName, settings, year) {
  const color = escapeHtml(settings.color || "#1d5fc4");
  const signatory = escapeHtml(settings.signatory || "أمين البجاوي").replace(/^الأستاذ\s+/, "");
  return `<article class="certificate" style="--certificate-color:${color}">
    <span class="cert-corner c1"></span><span class="cert-corner c2"></span><span class="cert-corner c3"></span><span class="cert-corner c4"></span>
    <div class="certificate-inner">
      <div class="cert-brand"><img src="/club-logo.svg" alt="" class="cert-logo"><span>[ club de mathématiques ]</span></div>
      <h2>${escapeHtml(settings.title || "شهادة تقدير")} وتميّز</h2>
      <div class="cert-divider"><span>∑</span></div>
      <p class="cert-lead">بكل فخر واعتزاز، يقدّم موقع <b>club de mathématiques</b> — بإشراف الأستاذ <b>أمين البجاوي</b> — هذه الشهادة تكريمًا وتمجيدًا للمثابرة العالية والتفوّق المشرّف للتلميذ(ة):</p>
      <strong class="certificate-student">${escapeHtml(studentName)}</strong>
      <p>تقديرًا لروحه التحليلية، وشغفه بالأرقام والبرهان، وقدرته على تحويل التحديات الرياضية إلى إبداعٍ يُحتذى به، وذلك برسم السنة الدراسية: <b>${escapeHtml(certificate.year || year || "")}</b>.</p>
      <p>إنّ مسارك في club de mathématiques يبرهن أن العقل المنظّم والاجتهاد المستمر يصنعان الفارق، ويجعلان منك نموذجًا يُفتخر به في مجتمع الرياضيات.</p>
      <p class="cert-wish">مع أطيب التمنيات بمزيد من التألق والنجاحات.</p>
      <div class="certificate-signature"><div><small>إمضاء الأستاذ</small><span class="cert-sign">${signatory ? "الأستاذ " + signatory : ""}</span></div><div><small>المنصة</small><span>club de mathématiques</span></div></div>
    </div>
  </article>`;
}

function renderCertificate() {
  const container = document.querySelector("#student-certificate");
  const certificates = state.profile?.certificates || [];
  if (!certificates.length) {
    container.innerHTML = '<p class="empty-state">ستصدر لك شهادة عند بلوغ 100 XP أو حين يمنحك الأستاذ شهادة.</p>';
    return;
  }
  const settings = state.certificateSettings || {};
  container.innerHTML = certificates.slice().reverse().map((certificate) =>
    certificateHtml(certificate, state.profile.name, settings, state.currentYear)).join("") +
    '<button id="print-certificate" class="outline-button no-print" type="button">طباعة الشهادة</button>';
  document.querySelector("#print-certificate").addEventListener("click", () => window.print());
}

async function loadTeacherSettings() {
  const settings = await request("/api/admin/settings");
  const form = document.querySelector("#certificate-form");
  form.elements.title.value = settings.certificate?.title || "شهادة تقدير";
  form.elements.signatory.value = settings.certificate?.signatory || "الأستاذ أمين البجاوي";
  form.elements.color.value = settings.certificate?.color || "#1d5fc4";
  document.querySelector("#academic-year-form [name=year]").value = settings.currentYear || "";
}

async function loadActivity() {
  const list = document.querySelector("#activity-list");
  const entries = await request("/api/admin/activity");
  list.innerHTML = entries.length
    ? entries.map((entry) => `<li class="${entry.ok ? "" : "failed"}"><time>${escapeHtml(new Date(entry.at).toLocaleString("ar-TN"))}</time><strong>${escapeHtml(entry.actor)}</strong><span>${escapeHtml(entry.action)}${entry.ok ? "" : " (فشل)"}</span></li>`).join("")
    : "<li>لا يوجد نشاط مسجّل بعد.</li>";
}
document.querySelector("#refresh-activity").addEventListener("click", () => loadActivity().catch(() => {}));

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
  show(studentRegisterForm, false);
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
        username: new FormData(studentForm).get("username"),
        password: new FormData(studentForm).get("password"),
      }),
    });
    await showSite(result.role);
  } catch (error) {
    errorMessage.textContent = error.message;
  }
});

document.querySelector("#show-registration").addEventListener("click", () => {
  show(studentForm, false);
  show(studentRegisterForm, true);
  document.querySelector("#register-error").textContent = "";
});

document.querySelector("#back-to-login").addEventListener("click", () => {
  show(studentRegisterForm, false);
  show(studentForm, true);
});

document.querySelector("#suggest-usernames").addEventListener("click", async () => {
  const form = new FormData(studentRegisterForm);
  const container = document.querySelector("#username-suggestions");
  container.replaceChildren();
  try {
    const result = await request("/api/student/suggestions", {
      method: "POST",
      body: JSON.stringify({
        inviteCode: form.get("inviteCode"),
        fullName: form.get("fullName"),
      }),
    });
    result.suggestions.forEach((username) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "username-suggestion";
      button.textContent = username;
      button.addEventListener("click", () => {
        studentRegisterForm.elements.username.value = username;
      });
      container.append(button);
    });
  } catch (error) {
    document.querySelector("#register-error").textContent = error.message;
  }
});

studentRegisterForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(studentRegisterForm);
  const message = document.querySelector("#register-error");
  message.textContent = "";
  try {
    const result = await request("/api/student/register", {
      method: "POST",
      body: JSON.stringify({
        inviteCode: data.get("inviteCode"),
        fullName: data.get("fullName"),
        username: data.get("username"),
        password: data.get("password"),
      }),
    });
    await showSite(result.role);
  } catch (error) {
    message.textContent = error.message;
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
    await showSite(result.role);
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
      level: state.workLevel,
      category: formData.get("category"),
      published: formData.get("published") === "on",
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
  document.querySelector("#lesson-term-input").value = lesson?.term || state.term || "1";
  document.querySelector("#lesson-level-input").value = lesson?.level || state.workLevel;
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
      level: document.querySelector("#lesson-level-input").value,
      steps,
      published: document.querySelector("#lesson-published-input").checked,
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
    if (state.role !== "student") {
      lessonViewerDialog.close();
      return;
    }
    const nextButton = document.querySelector("#next-step");
    nextButton.disabled = true;
    request(`/api/student/lessons/${encodeURIComponent(state.currentLesson.id)}/complete`, {
      method: "POST",
      body: "{}",
    }).then(async (result) => {
      const message = document.querySelector("#lesson-completion-message");
      message.textContent = result.awarded
        ? `أحسنت! حصلت على 10 XP. مجموع نقاطك: ${result.xp}${result.certificate ? " — مبروك، أُصدرت شهادتك عند 100 XP!" : ""}`
        : "أكملت هذا الدرس من قبل؛ نقاط XP تُمنح مرة واحدة لكل درس.";
      const profile = await request("/api/student/profile");
      state.profile = profile.student;
      state.certificateSettings = profile.certificateSettings;
      document.querySelector("#student-xp").textContent = state.profile.xp || 0;
      renderCertificate();
    }).catch((error) => {
      document.querySelector("#lesson-completion-message").textContent = error.message;
    }).finally(() => {
      nextButton.disabled = false;
    });
  }
});

document.querySelector("#plan-cards").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-checkout-plan]");
  if (!button) return;
  try {
    await request("/api/student/checkout", {
      method: "POST",
      body: JSON.stringify({ plan: button.dataset.checkoutPlan }),
    });
  } catch (error) {
    document.querySelector("#subscription-status").textContent = error.message;
  }
});

document.querySelectorAll("[data-student-section]").forEach((button) => {
  button.addEventListener("click", async () => {
    const section = button.dataset.studentSection;
    if (section === "classam") {
      const leaderboard = document.querySelector("#student-leaderboard");
      try {
        const rows = await request("/api/student/leaderboard");
        leaderboard.innerHTML = `<h3>الكلاسام · ترتيب XP</h3>${rows.length
          ? rows.map((row) => `<article class="leaderboard-row"><span>${row.rank}</span><strong>${escapeHtml(row.name)}</strong><small>${row.xp} XP</small></article>`).join("")
          : '<p class="empty-state">ابدأ رحلتك واجمع نقاط XP.</p>'}`;
        show(leaderboard, true);
        leaderboard.scrollIntoView({ behavior: "smooth", block: "start" });
      } catch (error) {
        leaderboard.innerHTML = `<p class="empty-state">${escapeHtml(error.message)}</p>`;
        show(leaderboard, true);
      }
      return;
    }
    if (section === "certificate") {
      const certificate = document.querySelector("#student-certificate");
      show(certificate, true);
      certificate.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    state.term ||= "2";
    state.category = section;
    document.querySelector("#selected-term-label").textContent = termLabels[state.term];
    show(resources, true);
    document.querySelectorAll(".category-card").forEach((card) =>
      card.classList.toggle("active", card.dataset.category === section),
    );
    renderStudentResources();
    resources.scrollIntoView({ behavior: "smooth", block: "start" });
  });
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
  const item = (type === "lesson" ? state.lessons : type === "video" ? state.videos : state.documents)
    .find((resource) => resource.id === id);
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
    form.elements.level.value = item.level || LEVELS[0];
    form.elements.category.value = item.category;
    form.elements.driveUrl.value = item.sourceType === "drive" ? item.linkUrl : "";
    editDocumentDialog.showModal();
    return;
  }
  try {
    if (action === "publish") {
      const collection = type === "lesson" ? "lessons" : type === "video" ? "videos" : "documents";
      await request(`/api/admin/${collection}/${encodeURIComponent(id)}/publish`, {
        method: "POST",
        body: JSON.stringify({ published: button.dataset.published === "true" }),
      });
    } else if (action === "delete" && window.confirm(deleteConfirmation(item))) {
      const collection = type === "lesson" ? "lessons" : type === "video" ? "videos" : "documents";
      await request(`/api/admin/${collection}/${encodeURIComponent(id)}/delete`, {
        method: "POST",
        body: "{}",
      });
    } else return;
    await reloadAdminContent();
  } catch (error) {
    window.alert(error.message);
  }
});

function deleteConfirmation(item) {
  let resource = "المستند";
  if (item?.resourceType === "lesson") resource = "الدرس";
  else if (item?.resourceType === "video") resource = "الفيديو التعليمي";
  else if (item?.category === "qcm") resource = "الـ QCM";
  else if (item?.category === "tests") resource = "الفرض";
  else if (item?.category === "series") resource = "السلسلة";
  return `هل أنت متأكد يا سيد الأستاذ أمين البجاوي من حذفِك لهذا ${resource}؟`;
}

document.querySelector("#edit-document-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('button[type="submit"]');
  const message = document.querySelector("#edit-document-message");
  const data = new FormData(form);
  const payload = {
    title: data.get("title"),
    term: data.get("term"),
    level: data.get("level"),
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

document.querySelectorAll("#admin-search, #admin-term-filter, #admin-category-filter, #admin-status-filter").forEach((control) => {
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

async function openStudents() {
  try {
    const students = await request("/api/admin/students");
    const list = document.querySelector("#student-list");
    list.innerHTML = students.length ? students.map((student) => `
      <article class="student-row">
        <div><strong>${escapeHtml(student.name)} <small>@${escapeHtml(student.username || "")}</small></strong><small>${student.xp || 0} XP · ${student.visits} دخول · ${(student.certificates || []).length + " شهادة"}</small></div>
        <span class="status-badge ${student.banned ? "draft" : "published"}">${student.banned ? "محظور" : "نشط"}</span>
        <div class="student-admin-actions">
          <button class="outline-button" data-xp-id="${escapeHtml(student.id)}" data-student-name="${escapeHtml(student.name)}" type="button">＋ منح XP</button>
          <button class="outline-button" data-cert-id="${escapeHtml(student.id)}" data-student-name="${escapeHtml(student.name)}" type="button">🎓 منح شهادة</button>
          <button class="${student.banned ? "outline-button" : "ban-button"}" data-student-id="${escapeHtml(student.id)}" data-banned="${student.banned}" type="button">${student.banned ? "فك الحظر" : "حظر / بان"}</button>
        </div>
      </article>`).join("") : '<p class="empty-state">لا يوجد تلاميذ مسجلون حتى الآن.</p>';
    studentsDialog.showModal();
  } catch (error) {
    window.alert(error.message);
  }
}

document.querySelector("#open-students").addEventListener("click", openStudents);
document.querySelector("#open-students-shortcut").addEventListener("click", openStudents);

document.querySelector("#student-list").addEventListener("click", async (event) => {
  const xpButton = event.target.closest("button[data-xp-id]");
  if (xpButton) {
    const value = window.prompt(`كم نقطة XP تمنح للتلميذ ${xpButton.dataset.studentName}؟ (استعمل رقماً سالباً للخصم)`, "10");
    if (value === null) return;
    try {
      await request(`/api/admin/students/${encodeURIComponent(xpButton.dataset.xpId)}/xp`, {
        method: "POST",
        body: JSON.stringify({ amount: Number(value) }),
      });
      await openStudents();
    } catch (error) {
      window.alert(error.message);
    }
    return;
  }
  const certButton = event.target.closest("button[data-cert-id]");
  if (certButton) {
    if (!window.confirm(`منح شهادة تقدير وتميّز للتلميذ ${certButton.dataset.studentName}؟`)) return;
    try {
      await request(`/api/admin/students/${encodeURIComponent(certButton.dataset.certId)}/certificate`, {
        method: "POST",
        body: "{}",
      });
      window.alert("تم منح الشهادة.");
    } catch (error) {
      window.alert(error.message);
    }
    return;
  }
  const button = event.target.closest("button[data-student-id]");
  if (!button) return;
  const action = button.dataset.banned === "true" ? "unban" : "ban";
  try {
    await request(`/api/admin/students/${encodeURIComponent(button.dataset.studentId)}/${action}`, {
      method: "POST",
      body: "{}",
    });
    await openStudents();
    await refreshStats();
  } catch (error) {
    window.alert(error.message);
  }
});

document.querySelector("[data-close-grant]").addEventListener("click", () => subscriptionGrantDialog.close());
document.querySelector("#subscription-grant-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const message = document.querySelector("#grant-message");
  try {
    await request(`/api/admin/students/${encodeURIComponent(data.get("studentId"))}/subscription`, {
      method: "POST",
      body: JSON.stringify({ plan: data.get("plan"), year: data.get("year") }),
    });
    message.textContent = "تم منح الاشتراك مجاناً للسنة المحددة.";
    await openStudents();
    await refreshStats();
  } catch (error) {
    message.textContent = error.message;
  }
});

document.querySelector("#academic-year-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const year = new FormData(event.currentTarget).get("year");
  const message = document.querySelector("#year-message");
  try {
    const result = await request("/api/admin/years", {
      method: "POST",
      body: JSON.stringify({ year }),
    });
    document.querySelector("#academic-year-form [name=year]").value = result.currentYear;
    message.textContent = `أُضيفت السنة ${result.currentYear} وأصبحت السنة الحالية.`;
  } catch (error) {
    message.textContent = error.message;
  }
});

document.querySelector("#certificate-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  const message = document.querySelector("#certificate-message");
  try {
    await request("/api/admin/certificate-settings", {
      method: "POST",
      body: JSON.stringify({
        title: data.get("title"),
        signatory: data.get("signatory"),
        color: data.get("color"),
      }),
    });
    message.textContent = "تم حفظ تصميم الشهادة.";
  } catch (error) {
    message.textContent = error.message;
  }
});

document.querySelector("#video-upload-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const file = data.get("file");
  const message = document.querySelector("#video-upload-message");
  if (!file?.size) {
    message.textContent = "اختر ملف فيديو من الجهاز.";
    return;
  }
  if (file.size > 50 * 1024 * 1024) {
    message.textContent = "حجم الفيديو يجب ألا يتجاوز 50 MB.";
    return;
  }
  try {
    message.textContent = "جارٍ رفع الفيديو كمسودة...";
    await request("/api/admin/videos", {
      method: "POST",
      body: JSON.stringify({
        title: data.get("title"),
        term: data.get("term"),
        level: state.workLevel,
        fileName: file.name,
        fileData: await readFileAsBase64(file),
      }),
    });
    form.reset();
    message.textContent = "حُفظ الفيديو كمسودة تجريبية.";
    await reloadAdminContent();
  } catch (error) {
    message.textContent = error.message;
  }
});

document.querySelector("#open-trash").addEventListener("click", async () => {
  const panel = document.querySelector("#trash-panel");
  try {
    const items = await request("/api/admin/trash");
    const list = document.querySelector("#trash-list");
    list.innerHTML = items.length ? items.map((entry) => `
      <article class="admin-document">
        <div><strong>${escapeHtml(entry.item.title || entry.item.fileName || "عنصر")}</strong><small>${escapeHtml(entry.type)} · ${new Date(entry.deletedAt).toLocaleDateString("ar-TN")}</small></div>
        <div class="admin-actions"><button data-trash-action="restore" data-id="${escapeHtml(entry.id)}" type="button">استرجاع</button><button class="delete-action" data-trash-action="purge" data-id="${escapeHtml(entry.id)}" type="button">إلغاء نهائي</button></div>
      </article>`).join("") : '<p class="empty-state">القمامة فارغة.</p>';
    show(panel, true);
    panel.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (error) {
    window.alert(error.message);
  }
});

document.querySelector("#trash-list").addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-trash-action]");
  if (!button) return;
  if (button.dataset.trashAction === "purge" && !window.confirm("هل أنت متأكد من الحذف النهائي؟ لا يمكن استرجاع العنصر بعد ذلك.")) return;
  try {
    await request(`/api/admin/trash/${encodeURIComponent(button.dataset.id)}/${button.dataset.trashAction}`, {
      method: "POST",
      body: "{}",
    });
    document.querySelector("#open-trash").click();
    await reloadAdminContent();
  } catch (error) {
    window.alert(error.message);
  }
});

document.querySelector("#open-cert-studio").addEventListener("click", () => {
  const studio = document.querySelector("#certificate-studio");
  show(studio, !studio.classList.contains("hidden"));
  studio.scrollIntoView({ behavior: "smooth", block: "start" });
});

document.querySelectorAll("[data-admin-section]").forEach((button) => {
  button.addEventListener("click", () => {
    const section = button.dataset.adminSection;
    if (section === "classam") {
      openStudents();
      return;
    }
    document.querySelector("#admin-status-filter").value = "all";
    document.querySelector("#admin-search").value = "";
    document.querySelector("#admin-term-filter").value = "";
    document.querySelector("#admin-category-filter").value = section;
    renderAdminItems();
    document.querySelector("#admin-items").scrollIntoView({ behavior: "smooth", block: "start" });
  });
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

let liveTimer = null;
let liveSource = null;
async function refreshLive() {
  if (!state.role) return;
  try {
    if (state.role === "admin") {
      await Promise.all([loadContent(), refreshStats(), loadTeacherSettings(), loadSiteSettings(), loadActivity()]);
      return;
    }
    const profile = await request("/api/student/profile");
    state.profile = profile.student;
    state.certificateSettings = profile.certificateSettings;
    state.currentYear = profile.currentYear;
    renderStudentDashboard(profile);
    const hasAccess = Boolean(profile.student.currentSubscription);
    show(document.querySelector("#subscription-wall"), !hasAccess);
    show(document.querySelector("#student-hero"), hasAccess);
    show(document.querySelector("#learning-content"), hasAccess);
    await loadSiteSettings();
    if (hasAccess) await loadContent();
  } catch {
    // La prochaine notification réessaiera.
  }
}

function connectLive() {
  if (liveSource || !state.role || !window.EventSource) return;
  liveSource = new EventSource("/api/events");
  liveSource.addEventListener("change", () => {
    window.clearTimeout(liveTimer);
    liveTimer = window.setTimeout(refreshLive, 250);
  });
  liveSource.addEventListener("open", () => refreshLive());
  liveSource.onerror = () => {
    if (!state.role) { liveSource.close(); liveSource = null; }
  };
}

window.setInterval(() => {
  if (state.role && !liveSource) connectLive();
}, 2000);

window.setInterval(() => {
  if (!state.role) return;
  loadSiteSettings().catch(() => {});
}, 30000);

document.querySelector("#advance-year-button").addEventListener("click", async () => {
  if (!confirm("سيُنقل كل التلاميذ إلى المستوى الموالي وتتغير السنة الدراسية. متأكد؟")) return;
  const message = document.querySelector("#advance-message");
  try {
    const result = await request("/api/admin/advance-year", { method: "POST", body: "{}" });
    message.textContent = `السنة الدراسية الآن ${result.currentYear}؛ انتقل ${result.promoted} من ${result.total} تلميذ إلى المستوى الموالي.`;
    await loadTeacherSettings();
  } catch (error) {
    message.textContent = error.message;
  }
});

document.querySelector("#student-level-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const message = document.querySelector("#student-level-message");
  try {
    const level = new FormData(event.currentTarget).get("level");
    await request("/api/student/level", { method: "POST", body: JSON.stringify({ level }) });
    document.querySelector("#student-level-title").textContent = level;
    document.querySelector("#student-level-badge").textContent = level;
    message.textContent = "تم تغيير المستوى.";
    await loadContent();
    renderStudentResources();
  } catch (error) {
    message.textContent = error.message;
  }
});


function setupLevelSelectors() {
  const options = LEVELS.map((level) => `<option>${escapeHtml(level)}</option>`).join("");
  document.querySelectorAll(".level-options").forEach((select) => { select.innerHTML = options; });
  const workSelect = document.querySelector("#work-level-select");
  workSelect.innerHTML = options;
  if (!LEVELS.includes(state.workLevel)) state.workLevel = LEVELS[0];
  const apply = () => {
    workSelect.value = state.workLevel;
    document.querySelector("#work-level-title").textContent = state.workLevel;
    localStorage.setItem("workLevel", state.workLevel);
    renderAdminItems();
  };
  workSelect.addEventListener("change", () => { state.workLevel = workSelect.value; apply(); });
  apply();
}
setupLevelSelectors();
