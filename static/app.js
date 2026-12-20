let state = null;
let route = "/login";
let pageSize = 10;
const CONTENTS_PAGE_SIZE = 100;
let pages = {};
let gradesSort = "deadline-desc";
const assignmentSorts = {
  todo: {key:'date', dir:1}, submitted: {key:'date', dir:-1},
  'assignments-submitted': {key:'date', dir:-1}, 'assignments-search': {key:'date', dir:1},
};
const gradeMeters = new Map();
let query = { assignments: "", grades: "", courses: "", contents: "" };
let openFolders = { todo: true, submitted: true, graded: true, pending: true };
let hideEvents = false;
let busy = false;
let feedback = null;
let viewer = null;
let logoutDialog = false;
let calendarMode = "calendar";
let calendarTimeframe = "month";
let calendarDay = "";
let calendarReturn = null;
let calendarAnchor = startOfDay(new Date());
let contentsMode = "folder";
let contentsPath = [];
let pendingContentsFocus = null;
let contentsHistory = [];
let contentsSelected = new Set();
let contentsFolders = new Set();
let contentsAnchor = "";
let contentsSort = { key: "name", dir: 1 };
let searchSort = { key: "relevance", dir: -1 };
let contentsOnlySelected = false;
let contentsSearchHere = false;
let contentsCourseMode = "all";
let contentsCourseIds = new Set();
let contentsDrag = null;
let loading = null;
let colorDialog = null;
let colorDrag = null;
let jobError = "";
const SWATCHES = [
  "#9f1239", "#ea580c", "#eab308", "#22c55e", "#2563eb", "#1d4ed8",
  "#15803d", "#a16207", "#c2410c", "#7e22ce", "#0f766e", "#be185d",
  "#4338ca", "#6d28d9", "#db2777", "#0891b2", "#65a30d", "#0f172a",
];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const pendingApi = new Map();
let apiSeq = 0;
let contentsNote = "";
let selectMode = false;
let selectedAssignments = new Set();
let filterDialog = null;
let paintedFilterDialog = null;
let contentIndex = null;
let searchTimer = 0;
let lazyRequests = new Set();
let courseFilterCache = null;
let manualMarks = new Set();
let detailReturn = "";
const UI_FONTS = {
  system: "system-ui, sans-serif",
  segoe: '"Segoe UI", sans-serif',
  calibri: "Calibri, sans-serif",
  candara: "Candara, sans-serif",
  constantia: "Constantia, serif",
  cambria: "Cambria, serif",
  georgia: "Georgia, serif",
  verdana: "Verdana, sans-serif",
  trebuchet: '"Trebuchet MS", sans-serif',
  arial: "Arial, sans-serif",
};
const UI_FONT_LABELS = [
  ["system", "System default"],
  ["segoe", "Segoe UI"],
  ["calibri", "Calibri"],
  ["candara", "Candara"],
  ["constantia", "Constantia"],
  ["cambria", "Cambria"],
  ["georgia", "Georgia"],
  ["verdana", "Verdana"],
  ["trebuchet", "Trebuchet MS"],
  ["arial", "Arial"],
];
const PAGE_OPENERS = [
  ["auto", "Automatic (Chrome first)"],
  ["builtin", "Built-in display"],
];

function api(path, body) {
  if (!window.chrome || !window.chrome.webview) {
    return Promise.reject(new Error("Open WhiteBoard from its desktop window."));
  }
  const id = ++apiSeq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pendingApi.delete(id); reject(new Error("The action timed out. Try again.")); }, path === "/api/download" ? 30 * 60 * 1000 : path === "/api/open" ? 90000 : 45000);
    pendingApi.set(id, { resolve, reject, timer });
    window.chrome.webview.postMessage(JSON.stringify({ id, path, body: body || {} }));
  });
}

if (window.chrome && window.chrome.webview) {
  window.chrome.webview.addEventListener("message", (event) => {
    let message = event.data;
    if (typeof message === "string") {
      try { message = JSON.parse(message); } catch (error) { return; }
    }
    if (message && message.event === "download") {
      showDownloadProgress(message);
      return;
    }
    if (!message || message.id == null) return;
    const waiter = pendingApi.get(message.id);
    if (!waiter) return;
    clearTimeout(waiter.timer);
    pendingApi.delete(message.id);
    if (message.error) waiter.reject(new Error(message.error));
    else waiter.resolve(message.body);
  });
}
const NAV = [
  ["/home", "Home", "home"],
  ["/assignments", "Assignments", "assignment"],
  ["/ignored", "Ignored", "hidden"],
  ["/grades", "Grades", "grade"],
  ["/contents", "Contents", "folder"],
  ["/calendar", "Calendar", "calendar"],
  ["/settings", "Settings", "settings"],
];

async function loadState() {
  const generation = pollGen;
  const previous = state;
  const token = previous?.extension && previous.content_loaded && previous.content_token;
  const compact = token || globalThis.location?.protocol === "chrome-extension:";
  const next = await api("/api/state", compact ? { content_token: token, calendar_references: true } : {});
  if (generation !== pollGen) return;
  if (Array.isArray(next.content_courses) && token && next.content_token?.key === token.key) {
    const changed = new Set(next.content_courses);
    next.content_nodes = changed.size
      ? previous.content_nodes.filter(node => !changed.has(node.course_id)).concat(next.content_nodes)
      : previous.content_nodes;
    delete next.content_courses;
  }
  if (next.calendar_references) {
    next.calendar.forEach((day, i) => {
      if (!day.cached_details) return;
      const cached = previous.calendar[i];
      if (cached && cached.id === day.id && cached.course_id === day.course_id) {
        day.description = cached.description;
        day.description_html = cached.description_html;
        day.attachments = cached.attachments;
      }
      delete day.cached_details;
    });
    next.assignments = next.calendar.filter(day => day.kind === "assignment");
    next.home_due = next.home_due.map(index => next.calendar[index]);
    for (const page of Object.values(next.course_pages)) page.upcoming = page.upcoming.map(index => next.calendar[index]);
    delete next.calendar_references;
  }
  state = next;
  pageSize = state.page_size || 10;
  hideEvents = !!state.hide_calendar_events;
  contentsMode = state.contents_view_mode === 'columns' ? 'columns' : 'folder';
  jobError = (state.job && state.job.error) || "";
  if (needsLogin() && route !== "/login") { route = "/login"; location.hash = route; }
  if (state.content_nodes !== previous?.content_nodes) contentIndex = null;
  courseFilterCache = null;
  manualMarks = new Set((state.assignments || []).filter((item) => item.manual).map((item) => item.id));
  reapplyManualMarks();
}

function needsLogin() {
  return !state || !state.has_snapshot || !!state.auth_required;
}

let sessionCheckPending = false;
async function checkSchoolSession({ startup = false } = {}) {
  if (sessionCheckPending || !state || state.offline || loading || busy ||
      (!startup && (document.hidden || route === "/login"))) return;
  sessionCheckPending = true;
  const generation = pollGen;
  try {
    const result = await api("/api/session");
    if (generation !== pollGen) return;
    if (result.auth_required) {
      state.auth_required = true;
      jobError = result.message || "Your Blackboard session expired. Sign in again.";
      route = "/login";
      if (!startup) { location.hash = route; render(); }
    } else if (state.content_notifications?.some(n => n.detected < result.notification_cutoff)) {
      state.content_notifications = state.content_notifications.filter(n => n.detected >= result.notification_cutoff);
      if (!startup) {
        if (route === '/home') render();
        else paintChrome();
      }
    }
  } catch (_) { /* Connection failures do not imply an expired session. */ }
  finally { sessionCheckPending = false; }
}

async function boot() {
  bindOnce();
  try { await loadState(); } catch (error) {
    state = { has_snapshot: false };
    jobError = error.message;
  }
  // The extension's content script has already checked the account to load this
  // snapshot. The initial refresh also runs in that verified account.
  if (!needsLogin() && !state.extension) await checkSchoolSession({ startup: true });
  route = needsLogin() ? "/login" : "/home";
  setInterval(tickCountdowns, 1000);
  setInterval(checkSchoolSession, 60000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) checkSchoolSession(); });
  window.addEventListener("hashchange", () => {
    route = location.hash.slice(1) || "/login";
    if (route === "/submitted") route = "/assignments";
    if (needsLogin() && route !== "/login") route = "/login";
    render();
  });
  if (location.hash !== "#" + route) location.hash = route;
  else render();
}

function go(path) {
  if (topOf(route) === "/calendar" && String(path).startsWith("/assignments/")) {
    detailReturn = "/calendar";
  } else if (!String(path).startsWith("/assignments/")) {
    detailReturn = "";
  }
  location.hash = path;
}

function applyUiFont(id) {
  document.body.style.fontFamily = UI_FONTS[id] || UI_FONTS.system;
}

const RIPPLE_HOST = ".assign, .card, .nav-btn, .outline-btn, .fill-btn, .text-btn, .course-link, .chip-btn, .event-chip, .folder > button";
let pointer = null;
let rippleHost = null;
let rippleFrame = 0;
let pollGen = 0;

function bindOnce() {
  document.addEventListener("pointermove", rememberPointer, true);
  document.addEventListener("pointerover", rememberPointer, true);
  document.addEventListener("pointerenter", onRipple, true);
  document.addEventListener("scroll", onScrollRipple, true);
  document.addEventListener("click", onClick);
  document.addEventListener("dblclick", onContentsDoubleClick);
  document.addEventListener("pointerdown", onContentsPointerDown);
  document.addEventListener("pointerdown", onColorPointerDown);
  document.addEventListener("pointermove", onColorPointerMove);
  document.addEventListener("pointerup", () => { colorDrag = null; });
  document.addEventListener("pointercancel", () => { colorDrag = null; });
  document.addEventListener("pointermove", onContentsPointerMove);
  document.addEventListener("pointerup", onContentsPointerUp);
  document.addEventListener("input", onInput);
  document.addEventListener("change", onChange);
  document.addEventListener("submit", onSubmit);
  document.addEventListener("keydown", onKeyDown);
  new MutationObserver(() => { if (!a11yPending) { a11yPending=true; requestAnimationFrame(() => { a11yPending=false; enhanceAccessibility(); }); } }).observe(document.getElementById("app"),{childList:true,subtree:true});
}

function rememberPointer(event) {
  pointer = { x: event.clientX, y: event.clientY };
}

function hostUnderPointer() {
  if (!pointer) return null;
  const node = document.elementFromPoint(pointer.x, pointer.y);
  if (!node || !node.closest) return null;
  return node.closest(RIPPLE_HOST);
}

function spawnRipple(host, x, y) {
  const rect = host.getBoundingClientRect();
  const size = Math.max(rect.width, rect.height) * 1.4;
  const ink = document.createElement("span");
  ink.className = "ripple";
  ink.style.pointerEvents = "none";
  ink.style.width = `${size}px`;
  ink.style.height = `${size}px`;
  ink.style.left = `${x - rect.left - size / 2}px`;
  ink.style.top = `${y - rect.top - size / 2}px`;
  host.appendChild(ink);
  setTimeout(() => ink.remove(), 700);
}

function onRipple(event) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || !state || !state.motion_effects) return;
  const target = event.target;
  if (!target || !target.closest) return;
  const host = target.closest(RIPPLE_HOST);
  if (!host || host === rippleHost) return;
  if (event.relatedTarget && event.relatedTarget.closest && host.contains(event.relatedTarget)) return;
  rippleHost = host;
  spawnRipple(host, event.clientX, event.clientY);
}

function onScrollRipple() {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || !state || !state.motion_effects) return;
  if (rippleFrame) return;
  rippleFrame = requestAnimationFrame(() => {
    rippleFrame = 0;
    const host = hostUnderPointer();
    if (host === rippleHost) return;
    rippleHost = host;
    if (host && pointer) spawnRipple(host, pointer.x, pointer.y);
  });
}

function controlOf(event) {
  const target = event.target;
  return target && target.closest ? target : null;
}

function onClick(event) {
  const source = controlOf(event);
  const contents = source?.closest('[data-notification-contents]');
  if (contents) { openNotificationContents(contents.dataset.notificationContents); return; }
  const details = source?.closest('[data-notification-details]');
  if (details) { showNotificationDetails(details.dataset.notificationDetails); return; }
  const removeNotice = source?.closest('[data-notification-delete]');
  if (removeNotice) {
    removeNotice.disabled = true;
    persistSettings({delete_notification:removeNotice.dataset.notificationDelete}).then(render)
      .catch(error => { removeNotice.disabled = false; showError(error); });
    return;
  }
  const acknowledge = source?.closest('[data-notification-ack]');
  if (acknowledge || source?.closest('#acknowledge-all')) {
    const ids = acknowledge ? [acknowledge.dataset.notificationAck] : visibleNotifications().filter(item => !item.acknowledged).map(item => item.id);
    persistSettings({acknowledge_notifications:ids}).then(render).catch(showError);
    return;
  }
  if (source.closest('#contents-back')) { contentsBack(); return; }
  if (source.closest("#sidebar-toggle")) { persistSettings({sidebar_collapsed:!state.sidebar_collapsed}).then(render).catch(showError); return; }
  const favorite=source.closest("[data-favorite]");
  if (favorite) { const ids=new Set(state.favorite_courses || []); const id=favorite.dataset.favorite; if(ids.has(id))ids.delete(id);else ids.add(id);persistSettings({favorite_courses:[...ids]}).then(paintCourses).catch(showError);return; }
  if (source.closest("#logout-cancel")) { logoutDialog=false;paintPage();return; }
  if (source.closest("#logout-confirm")) { finishSignOut(document.getElementById("keep-offline").checked, document.getElementById("keep-crawl-cache").checked);return; }
  const moreDay = source.closest("[data-cal-day]");
  if (moreDay) { calendarReturn = {mode:calendarMode,timeframe:calendarTimeframe,anchor:calendarAnchor,scroll:document.getElementById("page-body").scrollTop}; calendarDay=moreDay.dataset.calDay; paintCalendarRoot(); return; }
  if (source.closest("#cal-day-back")) { calendarDay=""; calendarMode=calendarReturn.mode; calendarTimeframe=calendarReturn.timeframe; calendarAnchor=calendarReturn.anchor; paintPage(); document.getElementById("page-body").scrollTop=calendarReturn.scroll; return; }
  if (source.closest("#cancel-download")) { api("/api/download/cancel",{}).catch(showError); return; }
  if (source.closest("#show-password")) {
    const input = document.getElementById("pass");
    input.type = input.type === "password" ? "text" : "password";
    source.textContent = input.type === "password" ? "Show password" : "Hide password";
    return;
  }
  if (!source) return;
  const assignCheck = source.closest("[data-assign-select]");
  if (assignCheck) {
    const input = assignCheck.matches("input") ? assignCheck : assignCheck.querySelector("input");
    if (input) {
      if (input.checked) selectedAssignments.add(input.dataset.assignSelect);
      else selectedAssignments.delete(input.dataset.assignSelect);
      refreshAssignToolbar();
    }
    return;
  }
  const assignAction = source.closest("[data-assign-mark], [data-assign-undo], [data-assign-ignore], [data-assign-restore]");
  if (assignAction) {
    const action = assignAction.dataset.assignMark != null ? "submitted"
      : assignAction.dataset.assignUndo != null ? "unsubmit"
      : assignAction.dataset.assignIgnore != null ? "ignore"
      : "restore";
    const id = assignAction.dataset.assignMark || assignAction.dataset.assignUndo
      || assignAction.dataset.assignIgnore || assignAction.dataset.assignRestore;
    changeAssignments(action, [id]);
    return;
  }
  if (source.closest("#assign-select")) {
    selectMode = !selectMode;
    if (!selectMode) selectedAssignments.clear();
    paintPage();
    return;
  }
  if (source.closest("#assign-select-all")) {
    selectMode = true;
    assignmentItems(assignmentMode()).forEach((item) => selectedAssignments.add(item.id));
    paintPage();
    return;
  }
  if (source.closest("#assign-mark")) {
    const ids = assignmentItems(assignmentMode())
      .filter((item) => selectedAssignments.has(item.id) && item.status !== "submitted")
      .map((item) => item.id);
    changeAssignments("submitted", ids);
    return;
  }
  if (source.closest("#assign-ignore")) {
    changeAssignments("ignore", [...selectedAssignments]);
    return;
  }
  if (source.closest("#assign-restore")) {
    changeAssignments("restore", [...selectedAssignments]);
    return;
  }
  if (source.closest("#assign-undo-open") || source.closest("#cal-undo-open")) {
    changeAssignments("undo_not_due", []);
    return;
  }
  if (source.closest("#assign-mark-late")) {
    const count = lateAssignments().length;
    if (!count) return;
    filterDialog = { kind: "late", count };
    paintFilterDialog();
    return;
  }
  if (source.closest("#mark-late-confirm")) {
    const ids = lateAssignments().map((item) => item.id);
    filterDialog = null;
    paintFilterDialog();
    changeAssignments("submitted", ids);
    return;
  }
  const goBtn = source.closest("[data-go]");
  if (goBtn) {
    const nested = source.closest("button, input, a, select, label");
    if (!nested || nested === goBtn) {
      go(goBtn.getAttribute("data-go"));
      return;
    }
  }
  const openBtn = source.closest("[data-open]");
  if (openBtn) {
    event.preventDefault();
    openUrl(openBtn.dataset.open, openBtn.dataset.title || "", openBtn.dataset.id || "");
    return;
  }
  const folderBtn = source.closest("[data-folder]");
  if (folderBtn) {
    const key = folderBtn.dataset.folder;
    openFolders[key] = !openFolders[key];
    paintListRoot();
    return;
  }
  const pageBtn = source.closest("[data-page]");
  if (pageBtn) {
    const separator = pageBtn.dataset.page.lastIndexOf(":");
    const key = pageBtn.dataset.page.slice(0, separator);
    const delta = pageBtn.dataset.page.slice(separator + 1);
    pages[key] = Math.max(0, (pages[key] || 0) + Number(delta));
    if (topOf(route) === "/calendar") paintCalendarRoot();
    else if (route === "/contents") paintContentsRoot();
    else paintListRoot();
    return;
  }
  const feedbackBtn = source.closest("[data-feedback]");
  if (feedbackBtn) {
    event.stopPropagation();
    feedback = [...state.graded, ...state.pending].find((item) => item.id === feedbackBtn.dataset.feedback) || null;
    paintPage();
    return;
  }
  if (source.closest("#close-feedback")) {
    feedback = null;
    paintPage();
    return;
  }
  if (source.closest("#filter-new")) {
    filterDialog = { kind: "new", name: "", search: "", selected: new Set(), error: "" };
    paintFilterDialog();
    return;
  }
  const filterToggle = source.closest("[data-filter-toggle]");
  if (filterToggle) {
    const id = filterToggle.dataset.filterToggle;
    const current = state.active_custom_filter || "";
    saveFilters({ active_custom_filter: current === id ? "" : id });
    return;
  }
  const filterDelete = source.closest("[data-filter-delete]");
  if (filterDelete) {
    const id = filterDelete.dataset.filterDelete;
    const item = (state.custom_filters || []).find((row) => row.id === id);
    filterDialog = { kind: "delete", id, name: item ? item.name : "this filter" };
    paintFilterDialog();
    return;
  }
  if (source.closest("#filter-cancel")) {
    filterDialog = null;
    paintFilterDialog();
    return;
  }
  if (source.closest("#filter-save")) {
    saveNewFilter();
    return;
  }
  if (source.closest("#filter-delete-confirm") && filterDialog) {
    const id = filterDialog.id;
    filterDialog = null;
    saveFilters({ delete_custom_filter: id });
    return;
  }
  const reveal = source.closest("[data-reveal]");
  if (reveal) {
    revealContent(reveal.dataset.reveal);
    return;
  }
  if (source.closest("#retry-failed-courses")) { refreshNow(false, true); return; }
  if (source.closest("#full-refresh")) {
    refreshNow(true);
    return;
  }
  if (source.closest("#refresh")) {
    refreshNow();
    return;
  }
  if (source.closest("#logout")) {
    signOut();
    return;
  }
  if (source.closest("#saved")) {
    go("/home");
    return;
  }
  if (source.closest("#viewer-home") || source.closest("#viewer-back")) {
    viewer = null;
    render();
    return;
  }
  const calMode = source.closest("[data-cal-mode]");
  if (calMode) {
    calendarMode = calMode.dataset.calMode;
    calendarDay = "";
    pages["calendar-list"] = 0;
    paintPage();
    return;
  }
  if (source.closest("#cal-today")) {
    calendarAnchor = startOfDay(new Date());
    calendarDay = "";
    pages["calendar-list"] = 0;
    paintPage();
    return;
  }
  if (source.closest("#cal-prev")) {
    shiftCalendar(-1);
    paintPage();
    return;
  }
  if (source.closest("#cal-next")) {
    shiftCalendar(1);
    paintPage();
    return;
  }
  const timeframeBtn = source.closest("[data-cal-timeframe]");
  if (timeframeBtn) {
    calendarTimeframe = timeframeBtn.dataset.calTimeframe;
    calendarDay = "";
    pages["calendar-list"] = 0;
    paintPage();
    return;
  }
  if (source.closest("#hide-events")) {
    hideEvents = !hideEvents;
    source.closest("#hide-events").classList.toggle("active", hideEvents);
    persistSettings({ hide_calendar_events: hideEvents });
    paintCalendarRoot();
    return;
  }
  const contentsModeBtn = source.closest("[data-contents-mode]");
  if (contentsModeBtn) {
    if (!['folder', 'columns'].includes(contentsModeBtn.dataset.contentsMode)) return;
    rememberContentsLocation();
    contentsOnlySelected = false;
    contentsMode = contentsModeBtn.dataset.contentsMode;
    persistSettings({ contents_view_mode: contentsMode });
    paintPage();
    return;
  }
  const contentsOpen = source.closest("[data-contents-open]");
  if (contentsOpen) {
    contentsOpenFolder(contentsOpen.dataset.contentsParent || null, contentsOpen.dataset.contentsOpen);
    paintPage();
    focusContentsItem();
    return;
  }
  if ((source.closest("[id]") || source).id === "contents-up") {
    rememberContentsLocation();
    contentsPath = contentsPath.slice(0, -1);
    paintPage();
    return;
  }
  const crumb = source.closest("[data-crumb]");
  if (crumb) {
    rememberContentsLocation();
    const index = Number(crumb.dataset.crumb);
    contentsPath = index < 0 ? [] : contentsPath.slice(0, index + 1);
    paintPage();
    return;
  }
  const assignmentSortBtn = source.closest('[data-assignment-sort]');
  if (assignmentSortBtn) {
    const key = assignmentSortBtn.dataset.assignmentSort, list = assignmentSortBtn.dataset.assignmentList;
    if (!['name', 'course', 'date'].includes(key) || !Object.hasOwn(assignmentSorts, list)) return;
    const sort = assignmentSorts[list];
    assignmentSorts[list] = {key, dir: sort.key === key ? -sort.dir : 1};
    pages[list] = 0;
    paintListRoot();
    document.querySelector(`[data-assignment-list="${list}"][data-assignment-sort="${key}"]`)?.focus();
    return;
  }
  const gradeSortBtn = source.closest('[data-grade-sort]');
  if (gradeSortBtn) {
    const key = gradeSortBtn.dataset.gradeSort;
    if (!['name', 'course', 'deadline', 'posted', 'score', 'status', 'feedback'].includes(key)) return;
    const [previous, direction] = gradesSort.split('-');
    gradesSort = `${key}-${previous === key && direction === 'asc' ? 'desc' : 'asc'}`;
    pages.grades = 0;
    paintListRoot();
    document.querySelector(`[data-grade-sort="${key}"]`)?.focus();
    return;
  }
  const sortBtn = source.closest("[data-sort]");
  if (sortBtn) {
    const key = sortBtn.dataset.sort;
    const sort = query.contents.trim() ? searchSort : contentsSort;
    sort.dir = sort.key === key ? -sort.dir : 1;
    sort.key = key;
    pages["contents-search"] = 0;
    pages["contents-selected"] = 0;
    paintContentsRoot();
    return;
  }
  if (source.closest("#contents-view-selected")) {
    rememberContentsLocation();
    contentsOnlySelected = !contentsOnlySelected;
    if (contentsOnlySelected) {
      query.contents = "";
      contentsSearchHere = false;
      contentsCourseMode = "all";
      contentsCourseIds.clear();
      pages["contents-selected"] = 0;
    }
    paintPage();
    return;
  }
  if (source.closest("#contents-search-clear")) {
    clearContentsSearch();
    return;
  }
  if (source.closest("#contents-courses-reset")) {
    contentsCourseMode = "all"; contentsCourseIds.clear(); pages["contents-search"] = 0;
    paintContentsSearchControls(); paintContentsRoot(); return;
  }
  if (source.closest("#contents-search-here")) {
    contentsSearchHere = !contentsSearchHere;
    paintContentsSearchControls();
    pages["contents-search"] = 0;
    paintContentsRoot();
    return;
  }
  const selectBtn = source.closest("[data-select]");
  if (selectBtn) {
    const box = selectBtn.querySelector("input[type=checkbox]");
    if (!box) return;
    const apply = () => {
      const id = selectBtn.dataset.select;
      if (source.shiftKey && contentsAnchor) return;
      toggleContentSelected(id, box.checked);
      contentsAnchor = id;
      refreshContentsSelection();
    };
    if (source.matches("input[type=checkbox]")) apply();
    else setTimeout(apply, 0);
    return;
  }
  if (source.closest("#contents-download")) {
    downloadSelected();
    return;
  }
  if ((source.closest("[id]") || source).id === "contents-open-selected") {
    const node = (state.content_nodes || []).find((item) => contentsSelected.has(item.id) && item.url);
    if (node) openUrl(node.url);
    return;
  }
  if ((source.closest("[id]") || source).id === "google-signin") {
    googleAction("/api/google/signin");
    return;
  }
  if (source.closest('#google-cancel')) { api('/api/google/cancel', {}).catch(showError); return; }
  if (source.closest('#inspect-storage')) {
    api('/api/storage').then(result => { storageInfo = result; paintPage(); }).catch(showError); return;
  }
  const clearStorage = source.closest('[data-clear-storage]');
  if (clearStorage) {
    storageConfirm = clearStorage.dataset.clearStorage; paintPage(); return;
  }
  if (source.closest('#cancel-clear-storage')) { storageConfirm = ''; paintPage(); return; }
  if (source.closest('#confirm-clear-storage')) {
    api('/api/storage/clear', {account: storageConfirm}).then(async result => {
      storageInfo = result; storageConfirm = ''; await loadState(); render();
    }).catch(showError); return;
  }
  if ((source.closest("[id]") || source).id === "google-sync") {
    googleAction("/api/google/sync");
    return;
  }
  if ((source.closest("[id]") || source).id === "google-signout") {
    googleAction("/api/google/signout");
    return;
  }
  if (source.closest("#cancel-loading")) {
    api("/api/cancel", { id: (loading || {}).id }).catch(showError);
    if (loading) loading.message = "Cancelling…";
    render();
    return;
  }
  const deadlineColor = source.closest("[data-deadline-color]");
  if (deadlineColor) {
    openColorDialog(
      `${deadlineColor.dataset.deadlineLabel} color`,
      deadlineColor.dataset.deadlineCurrent,
      (color) => persistSettings({ deadline_color: { key: deadlineColor.dataset.deadlineColor, color } }).then(() => { colorDialog = null; render(); })
    );
    return;
  }
  const courseColor = source.closest("[data-course-color]");
  if (courseColor) {
    openColorDialog(
      courseColor.dataset.courseName,
      courseColor.dataset.courseCurrent,
      (color) => persistSettings({ course_color: { id: courseColor.dataset.courseColor, color } }).then(() => { colorDialog = null; render(); })
    );
    return;
  }
  if ((source.closest("[id]") || source).id === "reset-deadline-colors") {
    persistSettings({ reset_deadline_colors: true }).then(() => render());
    return;
  }
  if ((source.closest("[id]") || source).id === "reset-course-colors") {
    persistSettings({ reset_course_colors: true }).then(() => render());
    return;
  }
  const resetCourse = source.closest("[data-reset-course]");
  if (resetCourse) {
    persistSettings({ reset_course_color: resetCourse.dataset.resetCourse }).then(() => render());
    return;
  }
  const swatch = source.closest("[data-swatch]");
  if (swatch && colorDialog) {
    setPickerHex(swatch.dataset.swatch);
    return;
  }
  if ((source.closest("[id]") || source).id === "color-cancel") {
    colorDialog = null;
    paintPage();
    return;
  }
  if ((source.closest("[id]") || source).id === "color-apply" && colorDialog) {
    const field = document.getElementById("color-hex");
    const value = (field && field.value) || colorDialog.current;
    if (!/^#?[0-9a-fA-F]{6}$/.test(value.trim())) return;
    const hex = value.trim().startsWith("#") ? value.trim() : `#${value.trim()}`;
    const apply = colorDialog.onPick;
    colorDialog = null;
    apply(hex.toLowerCase());
  }
}

function onInput(event) {
  if (colorDialog && event.target.id === "color-hex") {
    const value = normalizePickerHex(event.target.value);
    event.target.setAttribute("aria-invalid", String(!value));
    document.getElementById("color-apply").disabled = !value;
    document.getElementById("color-error").textContent = value ? "" : "Enter six hexadecimal digits, for example #2563EB.";
    if (value) setPickerHex(value, false);
    return;
  }
  if (colorDialog && ["color-hue", "color-saturation", "color-value"].includes(event.target.id)) {
    const key = {"color-hue":"h", "color-saturation":"s", "color-value":"v"}[event.target.id];
    colorDialog.hsv[key] = Number(event.target.value);
    syncColorPicker(); return;
  }
  if (event.target.id === "course-q") {
    query.courses = event.target.value;
    paintCourses();
    if (route === "/contents" || route === "/grades") paintPage();
    return;
  }
  if (event.target.id === "contents-search") {
    if (!query.contents.trim()) searchSort = {key:'relevance',dir:-1};
    query.contents = event.target.value;
    if (!query.contents.trim()) contentsSearchHere = false;
    paintContentsSearchControls();
    pages["contents-search"] = 0;
    pages["contents-selected"] = 0;
    clearTimeout(searchTimer); searchTimer = setTimeout(paintContentsRoot, 120);
    return;
  }
  if (event.target.id === "filter-name" && filterDialog) {
    filterDialog.name = event.target.value;
  }
  if (event.target.id === "filter-course-search" && filterDialog?.kind === "new") {
    filterDialog.search = event.target.value;
    const list = document.getElementById('filter-course-list');
    if (list) { list.innerHTML = filterCourseChoices(); list.scrollTop = 0; }
    return;
  }
  if (event.target.id === "list-search") {
    const key = event.target.dataset.key;
    query[key] = event.target.value;
    pages[key] = 0;
    if (key === 'assignments') Object.keys(assignmentSorts).forEach(list => { pages[list] = 0; });
    paintListRoot();
    return;
  }
}

function onChange(event) {
  if (event.target.id === "contents-sort") {
    const key = event.target.value;
    searchSort = {key,dir:key === 'date' || key === 'relevance' ? -1 : 1};
    pages['contents-search'] = pages['contents-selected'] = 0;
    paintContentsRoot();
    document.getElementById('contents-sort')?.focus();
    return;
  }
  if (event.target.id === "contents-course-mode") {
    contentsCourseMode = event.target.value;
    pages["contents-search"] = 0;
    paintContentsSearchControls(); paintContentsRoot(); return;
  }
  if (event.target.matches("[data-search-course]")) {
    const id = event.target.dataset.searchCourse;
    if (event.target.checked) contentsCourseIds.add(id); else contentsCourseIds.delete(id);
    pages["contents-search"] = 0;
    paintContentsRoot(); return;
  }
  if (event.target.id === "motion-effects") { persistSettings({motion_effects:event.target.checked}).catch(showError); return; }
  if (event.target.id === "history-mode") {
    const mode = event.target.value;
    saveFilters({
      assignment_history: mode,
      assignment_history_date: state.assignment_history_date || "",
    });
    return;
  }
  if (event.target.id === "history-date") {
    saveFilters({ assignment_history: "date", assignment_history_date: event.target.value });
    return;
  }
  if (event.target.id === "course-activity") {
    saveFilters({ inactivity: event.target.value });
    return;
  }
  if (event.target.id === "hide-filtered") {
    saveFilters({ hide_filtered_assignments: event.target.checked });
    return;
  }
  if (event.target.id === "ui-font") {
    if (state) state.ui_font = event.target.value;
    applyUiFont(event.target.value);
    persistSettings({ ui_font: event.target.value });
    return;
  }
  if (event.target.id === "page-opener") {
    if (state) state.page_opener = event.target.value;
    persistSettings({ page_opener: event.target.value });
    return;
  }
  if (event.target.id === "load-filter") {
    saveFilters({ load_filter_courses_only: event.target.checked });
    return;
  }
  if (event.target.matches("[data-filter-course]") && filterDialog) {
    const id = event.target.dataset.filterCourse;
    if (event.target.checked) filterDialog.selected.add(id);
    else filterDialog.selected.delete(id);
    return;
  }
  if (event.target.id === "page-size") {
    pageSize = Number(event.target.value);
    pages = {};
    persistSettings({ list_page_size: pageSize });
    paintPage();
    return;
  }
  if (event.target.id === "google-sync-enabled") {
    persistSettings({ google_sync_enabled: event.target.checked });
  }
}

function beginLoading(kind, message, job) {
  pollGen += 1;
  jobError = "";
  loading = {
    kind,
    id: job?.id,
    percent: job?.percent ?? 0.02,
    message,
    detail: "",
    log: [],
    counts: { courses: 0, folders: 0, files: 0 },
  };
  document.title = `WhiteBoard — ${message}`;
  render();
}

function startLogin() {
  const username = (document.getElementById("user") || {}).value || "";
  const password = (document.getElementById("pass") || {}).value || "";
  const baseUrl = (document.getElementById("base-url") || {}).value || "";
  try { const url = new URL(baseUrl); if (url.protocol !== "https:" || url.username || url.password || !username.trim() || !password) throw new Error(); }
  catch (_) { jobError = "Enter an HTTPS school address, username, and password."; render(); return; }
  beginLoading("login", "Signing in…");
  api("/api/login", { username: username.trim(), password, base_url: baseUrl.trim(), interactive: false })
    .then(() => pollJob()).catch(error => { loading = null; busy = false; showError(error); });
}

function onSubmit(event) {
  if (event.target.id !== "login-form") return;
  event.preventDefault();
  startLogin();
}

async function pollJob() {
  const mine = ++pollGen;
  let failures = 0;
  let shownRevision = 0;
  let wait;
  while (mine === pollGen) {
    let job = null;
    try {
      job = await api("/api/progress", wait ? { wait } : undefined);
      if (mine !== pollGen) return;
    } catch (error) {
      if (mine !== pollGen) return;
      if (++failures >= 3) { loading = null; busy = false; showError(error); return; }
      loading = {
        id: loading?.id,
        kind: (loading && loading.kind) || "login",
        percent: loading ? loading.percent : 0,
        message: (error && error.message) || "Could not read sign-in progress.",
      };
      render();
      await new Promise((resolve) => setTimeout(resolve, 700));
      continue;
    }
    failures = 0;
    loading = {
      id: job.id,
      kind: job.kind || (loading && loading.kind) || "refresh",
      percent: job.percent || 0,
      message: job.message || "Working…",
      detail: job.detail || "",
      log: job.log || [],
      counts: job.counts || null,
    };
    const changedStage = job.busy && job.revision > shownRevision;
    if (changedStage) {
      shownRevision = job.revision; await loadState();
      if (mine !== pollGen) return;
      if (!needsLogin() && route === "/login") { route = "/home"; location.hash = route; }
    }
    document.title = `WhiteBoard — ${loading.message}`;
    if (state.has_snapshot && document.getElementById("shell") && !changedStage) paintChrome(); else render();
    if (!job.busy) {
      await loadState();
      if (mine !== pollGen) return;
      loading = null;
      busy = false;
      if (job.error) {
        jobError = job.error;
        if (job.auth_required) state.auth_required = true;
        if (needsLogin()) { route = "/login"; location.hash = route; }
      } else {
        jobError = "";
        if (!needsLogin() && (route === "/login" || !route)) {
          route = "/home";
          if (location.hash !== "#/home") location.hash = "/home";
        }
      }
      render();
      const note = document.getElementById("login-note");
      if (note && job.error) note.textContent = job.error;
      return;
    }
    // The owner can wake this poll as soon as priority work is available.
    // Other tabs continue polling only the owner's saved checkpoints.
    wait = state.extension && job.id && !job.external && !job.links_checked
      ? { id: job.id, revision: shownRevision } : null;
    if (!wait) await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

async function persistSettings(body) {
  const result = await api("/api/settings", body);
  if (result && Array.isArray(result.courses)) {
    const kept = new Set(manualMarks);
    (result.assignments || []).forEach((item) => {
      if (item.manual) kept.add(item.id);
    });
    manualMarks = kept;
    state = result;
    reapplyManualMarks();
    contentIndex = null;
    courseFilterCache = null;
    pageSize = state.page_size || pageSize;
    hideEvents = !!state.hide_calendar_events;
    return state;
  }
  if (result && result.patch) {
    Object.assign(state, result.patch);
    courseFilterCache = null;
    reapplyManualMarks();
    if (result.patch.page_size) pageSize = result.patch.page_size;
    if ("hide_calendar_events" in result.patch) hideEvents = !!result.patch.hide_calendar_events;
    if ("google_sync_enabled" in result.patch && state.google) {
      state.google.sync_enabled = !!result.patch.google_sync_enabled;
    }
  }
  return state;
}

function reapplyManualMarks() {
  if (!state || !manualMarks.size) return;
  const flag = (item) => {
    if (!item) return;
    if (!manualMarks.has(item.id) && !manualMarks.has(item.assignment_id)) return;
    item.manual = true;
    item.status = "submitted";
    item.finished = true;
  };
  (state.assignments || []).forEach(flag);
  (state.calendar || []).forEach(flag);
  (state.home_due || []).forEach(flag);
  Object.values(state.course_pages || {}).forEach((page) => {
    (page.upcoming || []).forEach(flag);
  });
}

async function googleAction(path) {
  busy = true;
  paintChrome();
  state = await api(path, {});
  pollGoogle();
}

async function pollGoogle() {
  try { Object.assign(state, await api("/api/google/status")); } catch (error) { busy=false; showError(error); return; }
  if (route === "/settings") paintPage();
  paintChrome();
  if (state.google_busy) {
    setTimeout(pollGoogle, 800);
    return;
  }
  busy = false;
  paintChrome();
}

async function refreshNow(full = false, retryFailed = false) {
  if (busy || loading) return;
  busy = true;
  beginLoading("refresh", "Refreshing from Blackboard…");
  api("/api/refresh", { full, retry_failed: retryFailed }).then(() => pollJob()).catch(error => { loading = null; busy = false; showError(error); });
}

function render() {
  applyUiFont(state && state.ui_font);
  const dialog = document.getElementById('notification-details');
  if (dialog && (route !== '/home' || needsLogin() || !visibleNotifications().some(n => n.id === dialog.dataset.notice))) dialog.close();
  const app = document.getElementById("app");
  if (loading && (needsLogin() || route === "/login")) {
    app.innerHTML = loadingView();
    return;
  }
  if (needsLogin() || route === "/login") {
    app.innerHTML = loginView();
    return;
  }
  if (viewer) {
    app.innerHTML = viewerView();
    return;
  }
  if (!document.getElementById("shell")) {
    app.innerHTML = shellFrame();
  }
  paintChrome();
  paintFilterChrome();
  paintCourses();
  paintFilterDialog();
  paintPage();
  tickCountdowns();
}

function loadingView() {
  const percent = Math.max(0, Math.min(100, Math.round((loading.percent || 0) * 100)));
  const title = loading.percent > .12 ? "Loading your dashboard" : "Signing in";
  const blurb = loading.message || (loading.kind === "refresh"
    ? "Collecting courses, assignment links, and submission status."
    : "Opening Blackboard…");
  const counts = loading.counts || {};
  const countLine = (counts.courses || counts.folders || counts.files)
    ? `${counts.courses || 0} courses · ${counts.folders || 0} folders · ${counts.files || 0} files`
    : "";
  const latest = loading.detail
    ? `<p class="load-latest"><span class="muted">Latest</span><br>${escapeHtml(loading.detail)}</p>`
    : "";
  const log = (loading.log || []).map((line) => `<li>${escapeHtml(line)}</li>`).join("");
  return `<div class="loading-screen"><div class="loading-card">
    <div class="row" style="justify-content:center"><img src="logo.png" width="64" height="64" alt="" /></div>
    <h2>${title}</h2>
    <p>${escapeHtml(blurb)}</p>
    <div class="row"><span class="muted">Progress</span><span class="spacer"></span><span class="muted">${percent}%</span></div>
    <div class="load-track"><span style="width:${Math.max(percent, 4)}%"></span></div>
    ${countLine ? `<p class="load-counts">${escapeHtml(countLine)}</p>` : ""}
    ${latest}
    ${log ? `<ul class="load-log">${log}</ul>` : ""}
    <button class="text-btn" id="cancel-loading" style="margin-top:16px">Cancel</button>
  </div></div>`;
}

function loginView() {
  const saved = state && state.has_snapshot
    ? '<button class="outline-btn" type="button" id="saved">Open saved dashboard</button>'
    : "";
  return `<div class="login"><form class="card" id="login-form">
    <div class="row"><img src="logo.png" width="48" height="48" alt="" /><h2>WhiteBoard</h2></div>
    <p class="muted">See your deadlines, grades, and course files together. Your password is sent only to your school and is not saved.</p>
    <label for="base-url">School URL</label><input type="url" autocomplete="url" required id="base-url" value="${escapeAttr((state && state.base_url) || "https://shs.blackboardchina.cn")}" />
    <label for="user">Username</label><input type="text" autocomplete="username" required id="user" value="${escapeAttr((state && state.username) || "")}" />
    <label for="pass">Password</label><input type="password" autocomplete="current-password" required id="pass" /><button class="text-btn" id="show-password" type="button">Show password</button>
    <div class="row" style="margin-top:14px">
      <button class="fill-btn" id="sign-in" type="submit">Sign in</button>
      ${saved}
    </div>
    <p class="muted" id="login-note">${escapeHtml(jobError || "")}</p>
  </form></div>`;
}

function shellFrame() {
  return `<div class="app" id="shell">
    <aside class="sidebar">
      <div class="brand"><img src="logo.png" alt="" /><span>WhiteBoard</span></div>
      <div class="label">Your courses</div>
      <input id="course-q" placeholder="Search courses" value="${escapeAttr(query.courses)}" />
      <label class="side-note" for="course-activity">Activity</label>
      <select id="course-activity">
        ${activityOptions()}
      </select>
      <div class="filter-head"><span>Custom filters</span><button id="filter-new" type="button">New</button></div>
      <div class="filter-chips" id="filter-chips"></div>
      <label class="check"><input id="hide-filtered" type="checkbox" /> Hide assignments outside this filter</label>
      <label class="check"><input id="load-filter" type="checkbox" /> Next launch, only load this filter</label>
      <div class="course-list" id="course-list"></div>
    </aside>
    <div class="main">
      <header class="topbar" id="topbar"></header>
      <div id="busy-slot"></div>
      <div class="content" id="page-body"></div>
    </div>
  </div><div id="filter-modal"></div>`;
}

function paintChrome() {
  const topbar = document.getElementById("topbar");
  const busySlot = document.getElementById("busy-slot");
  if (!topbar) return;
  document.getElementById("shell").classList.toggle("sidebar-collapsed", !!state.sidebar_collapsed);
  const nav = NAV.map(([path, label, icon]) => {
    const active = topOf(route) === path ? "active" : "";
    const badge = path === "/assignments" ? todoBadge() : path === "/home" ? notificationDot() : "";
    const name = path === "/assignments" ? `${label}, ${todoCount()} to do` : path === '/home' && visibleNotifications().some(item => !item.acknowledged) ? 'Home, unread notifications' : label;
    return `<button class="nav-btn ${active}" data-go="${path}" aria-label="${escapeAttr(name)}" title="${escapeAttr(label)}" ${active ? 'aria-current="page"' : ''}>${navIcon(icon)}<span class="label">${label}</span>${badge}</button>`;
  }).join("");
  const chromeHtml = `
    <button class="text-btn" id="sidebar-toggle" aria-label="Toggle course sidebar" aria-expanded="${!state.sidebar_collapsed}">☰</button>
    <nav class="primary-nav" aria-label="Main navigation">${nav}</nav>
    <button class="outline-btn pill" id="refresh" ${loading ? 'disabled' : ''}>Refresh</button>
    <details class="account-menu"><summary>Account</summary><div class="account-popover"><strong>${escapeHtml(state.user_name || state.username || "WhiteBoard")}</strong><p class="muted">${state.offline ? 'Offline copy · ' : ''}Updated ${escapeHtml(state.fetched_at)}</p><button class="text-btn" data-go="/settings">Settings</button><button class="text-btn" id="logout">Sign out</button></div></details>`;
  if (topbar.whiteboardMarkup !== chromeHtml) {
    topbar.innerHTML = chromeHtml;
    topbar.whiteboardMarkup = chromeHtml;
  }
  if (busySlot) {
    const on = busy || state.google_busy;
    if (loading) {
      // Keep Cancel focused and clickable as the final course count changes.
      if (!busySlot.querySelector('.sync-status')) busySlot.innerHTML = `<div class="sync-status">
        <div class="sync-progress" role="progressbar" aria-label="Refreshing WhiteBoard"><span></span></div>
        <div class="sync-message"><span role="status"></span> <span class="muted">Some details are still being verified.</span></div>
        <button id="cancel-loading" class="text-btn">Cancel refresh</button></div>`;
      const progress = busySlot.querySelector('.sync-progress');
      if (loading.id && Number.isFinite(loading.percent)) {
        const fraction = Math.max(0, Math.min(1, loading.percent));
        progress.setAttribute('aria-valuenow', String(Math.round(fraction * 100)));
        progress.firstElementChild.style.transform = `scaleX(${fraction})`;
      } else {
        progress.removeAttribute('aria-valuenow');
        progress.firstElementChild.style.transform = '';
      }
      const status = busySlot.querySelector('[role="status"]');
      if (status.textContent !== loading.message) status.textContent = loading.message;
      busySlot.querySelector('.muted').hidden = !state.partial;
    } else {
      busySlot.innerHTML = `<div class="busy-bar ${on ? "" : "idle"}"><span></span></div>`;
    }
  }
}

const INACTIVITY_DAYS = { "1w": 7, "1m": 30, "3m": 90, "6m": 180, "1y": 365 };

function activityOptions() {
  const current = (state && state.inactivity) || "all";
  return [
    ["all", "Any activity"],
    ["1w", "Past 1 week"],
    ["1m", "Past 1 month"],
    ["3m", "Past 3 months"],
    ["6m", "Past 6 months"],
    ["1y", "Past 1 year"],
  ].map(([key, label]) => `<option value="${key}" ${key === current ? "selected" : ""}>${label}</option>`).join("");
}

function activeCustomFilter() {
  const id = (state && state.active_custom_filter) || "";
  return ((state && state.custom_filters) || []).find((item) => item.id === id) || null;
}

function courseFilteredOut(course) {
  const custom = activeCustomFilter();
  if (custom) {
    const allowed = new Set(custom.course_ids || []);
    if (!allowed.has(course.id)) return true;
  }
  const days = INACTIVITY_DAYS[state.inactivity || "all"];
  if (days && course.activity && course.activity < Date.now() / 1000 - days * 86400) return true;
  return false;
}

function visibleCourseIds() {
  const filter = activeCustomFilter();
  const stamp = `${state.inactivity}|${filter ? filter.id : ""}|${(state.courses || []).length}`;
  if (courseFilterCache && courseFilterCache.stamp === stamp) return courseFilterCache.ids;
  const ids = new Set((state.courses || []).filter((course) => !courseFilteredOut(course)).map((course) => course.id));
  courseFilterCache = { stamp, ids };
  return ids;
}

function inActiveFilter(courseId) {
  if (!state.hide_filtered_assignments) return true;
  const allowed = visibleCourseIds();
  if (!allowed.size) return true;
  return allowed.has(courseId);
}

function listedCourses() {
  const needle = query.courses.trim().toLowerCase();
  const rows = [];
  (state.courses || []).forEach((course) => {
    const hidden = courseFilteredOut(course);
    if (needle) {
      const haystack = `${course.name} ${course.term || ""} ${course.instructor || ""}`.toLowerCase();
      if (haystack.includes(needle)) rows.push({ course, hidden });
    } else if (!hidden) {
      rows.push({ course, hidden: false });
    }
  });
  return rows;
}

function shownCourses() {
  return listedCourses()
    .filter((row) => !(row.hidden && state.hide_filtered_assignments))
    .map((row) => row.course);
}

function paintFilterChrome() {
  const chips = document.getElementById("filter-chips");
  if (!chips) return;
  const active = state.active_custom_filter || "";
  const filters = state.custom_filters || [];
  chips.innerHTML = filters.length
    ? filters.map((item) => `<span class="filter-chip ${item.id === active ? "on" : ""}">
        <button class="name" type="button" data-filter-toggle="${escapeAttr(item.id)}">${escapeHtml(item.name)}</button>
        <button class="x" type="button" data-filter-delete="${escapeAttr(item.id)}" aria-label="Delete filter">×</button>
      </span>`).join("")
    : `<p class="side-note">No custom filters yet.</p>`;
  const activity = document.getElementById("course-activity");
  if (activity && document.activeElement !== activity) activity.value = state.inactivity || "all";
  const hide = document.getElementById("hide-filtered");
  if (hide) hide.checked = !!state.hide_filtered_assignments;
  const load = document.getElementById("load-filter");
  if (load) load.checked = !!state.load_filter_courses_only;
}

function paintFilterDialog() {
  const host = document.getElementById("filter-modal");
  if (!host) return;
  // Refreshing courses must not replace a dialog that is being read or edited.
  if (paintedFilterDialog === filterDialog && !!host.firstElementChild === !!filterDialog) return;
  paintedFilterDialog = filterDialog;
  host.innerHTML = filterDialog ? filterModal() : "";
}

function filterCourseChoices() {
  const courses = state.courses || [], needle = (filterDialog.search || '').trim().toLowerCase();
  const matches = courses.filter(course => `${course.name} ${course.term || ''}`.toLowerCase().includes(needle));
  return matches.map(course => `<label class="check">
    <input type="checkbox" data-filter-course="${escapeAttr(course.id)}" ${filterDialog.selected.has(course.id) ? 'checked' : ''} />
    <span>${escapeHtml(course.name)}</span>
  </label>`).join('') || `<p class="muted" role="status">${courses.length ? 'No courses match your search.' : 'No courses available.'}</p>`;
}

function filterModal() {
  if (filterDialog.kind === "late") {
    const count = filterDialog.count || 0;
    const noun = count === 1 ? "assignment" : "assignments";
    return `<div class="modal-back"><div class="modal" role="dialog" aria-modal="true">
      <h3>Mark overdue assignments done in WhiteBoard?</h3>
      <p>This marks ${count} overdue ${noun} done in WhiteBoard only. It does not submit coursework to Blackboard. Undo is available on each card.</p>
      <div class="row" style="margin-top:12px">
        <button class="text-btn" id="filter-cancel" type="button">Cancel</button>
        <button class="fill-btn" id="mark-late-confirm" type="button">Mark done locally</button>
      </div>
    </div></div>`;
  }
  if (filterDialog.kind === "delete") {
    return `<div class="modal-back"><div class="modal" role="dialog" aria-modal="true">
      <h3>Delete filter?</h3>
      <p>Delete "${escapeHtml(filterDialog.name)}"? This cannot be undone.</p>
      <div class="row" style="margin-top:12px">
        <button class="text-btn" id="filter-cancel" type="button">Cancel</button>
        <button class="fill-btn danger" id="filter-delete-confirm" type="button">Delete</button>
      </div>
    </div></div>`;
  }
  return `<div class="modal-back"><div class="modal" role="dialog" aria-modal="true">
    <h3>New course filter</h3>
    <p class="muted">Only the courses you check appear in the left list when this filter is on. Assignments and deadlines from other courses still show until you hide them.</p>
    <label>Filter name</label>
    <input id="filter-name" type="text" value="${escapeAttr(filterDialog.name || "")}" />
    <label for="filter-course-search">Search courses</label>
    <input id="filter-course-search" class="search" type="search" placeholder="Search course names or terms" aria-controls="filter-course-list" value="${escapeAttr(filterDialog.search || '')}" />
    <div class="filter-courses" id="filter-course-list">${filterCourseChoices()}</div>
    <p class="warn" id="filter-error">${escapeHtml(filterDialog.error || "")}</p>
    <div class="row">
      <button class="text-btn" id="filter-cancel" type="button">Cancel</button>
      <button class="fill-btn" id="filter-save" type="button">Save</button>
    </div>
  </div></div>`;
}

function saveFilters(body) {
  const local = {};
  ["inactivity", "hide_filtered_assignments", "load_filter_courses_only", "active_custom_filter", "assignment_history", "assignment_history_date"].forEach((key) => {
    if (key in body) local[key] = body[key];
  });
  Object.assign(state, local);
  courseFilterCache = null;
  paintFilterChrome();
  paintCourses();
  paintFilterDialog();
  paintPage();
  updateTodoBadge();
  persistSettings(body).then(() => {
    paintFilterChrome();
    paintCourses();
    paintPage();
    updateTodoBadge();
  }).catch(() => {});
}

function saveNewFilter() {
  const field = document.getElementById("filter-name");
  const name = ((field && field.value) || "").trim();
  const ids = [...(filterDialog ? filterDialog.selected : [])];
  if (!name) {
    filterDialog.error = "Give the filter a name.";
    const note = document.getElementById("filter-error");
    if (note) note.textContent = filterDialog.error;
    return;
  }
  if (!ids.length) {
    filterDialog.error = "Select at least one course for the whitelist.";
    const note = document.getElementById("filter-error");
    if (note) note.textContent = filterDialog.error;
    return;
  }
  filterDialog = null;
  saveFilters({ add_custom_filter: { name, course_ids: ids } });
}

function paintCourses() {
  const box = document.getElementById("course-list");
  if (!box) return;
  const rows = listedCourses();
  const empty = query.courses.trim() ? "No matching courses." : "No courses in this filter.";
  const favorites=new Set(state.favorite_courses || []);
  const rowHtml=({course,hidden})=>`<div class="course-row"><button class="course-link ${route.endsWith(course.id)?'active':''}" data-go="/courses/${encodeURIComponent(course.id)}" title="${escapeAttr(course.name)}" style="border-left:4px solid ${course.ink};opacity:${hidden ? 0.55 : 1}"><span class="name">${escapeHtml(course.name)}</span><span class="term">${escapeHtml(course.term || 'Course')}</span></button><button class="favorite" data-favorite="${escapeAttr(course.id)}" aria-label="${favorites.has(course.id)?'Unfavorite':'Favorite'} ${escapeAttr(course.name)}" aria-pressed="${favorites.has(course.id)}">${favorites.has(course.id)?'★':'☆'}</button></div>`;
  const favoriteRows=rows.filter(row=>favorites.has(row.course.id));
  const others=rows.filter(row=>!favorites.has(row.course.id));
  const cutoff=Date.now()/1000-180*86400;
  const current=others.filter(row=>!row.course.activity || row.course.activity>=cutoff);
  const older=others.filter(row=>row.course.activity && row.course.activity<cutoff);
  box.innerHTML=(favoriteRows.length?`<div class="label">Favorites</div>${favoriteRows.map(rowHtml).join('')}`:'')+`<div class="label">Current and undated</div>${current.map(rowHtml).join('')}`+(older.length?`<details ${query.courses?'open':''}><summary>Older courses (${older.length})</summary>${older.map(rowHtml).join('')}</details>`:'');
  if (!rows.length) box.innerHTML=`<p class="side-note">${empty}</p>`;

}

function paintPage() {
  const body = document.getElementById("page-body");
  if (!body) return;
  // Preserve the visible position of an in-flight transition before replacing the page.
  body.querySelectorAll('[data-grade-meter]').forEach(bar => {
    const meter = gradeMeters.get(bar.dataset.gradeMeter);
    const width = bar.parentElement.getBoundingClientRect().width;
    if (meter && width) meter.value = bar.getBoundingClientRect().width / width * 100;
  });
  const search = document.activeElement;
  const activeSearch = search?.matches?.('#contents-search, #list-search') && body.contains(search);
  const expanded = Array.from(body.querySelectorAll('details[open][data-keep-open]'), panel => panel.id);
  const banner = jobError ? `<div class="banner">${escapeHtml(jobError)}</div>` : "";
  body.innerHTML = banner + viewFor(route) + (logoutDialog ? `<div class="modal-back"><div class="modal" role="dialog" aria-modal="true"><h3>Sign out of WhiteBoard</h3><p>Your WhiteBoard school session and saved Google credentials will be removed. Your regular browser session is separate.</p><label class="row"><input id="keep-offline" type="checkbox" />Keep an offline dashboard on this computer</label><p class="muted">Anyone using this computer account can open an offline copy.</p><label class="row"><input id="keep-crawl-cache" type="checkbox" checked />Keep file index for faster next sign-in</label><p class="muted">Keeps file names, course-page content, links, and sizes locally for this school account. Used after signing in to the same account; grades and login credentials are not included. Clear both choices to remove saved dashboard and file data.</p><div class="row"><button class="text-btn" id="logout-cancel">Cancel</button><button class="fill-btn" id="logout-confirm">Sign out</button></div></div></div>` : "");
  for (const id of expanded) {
    const panel = document.getElementById(id);
    if (panel) panel.open = true;
  }
  if (activeSearch) {
    const next = document.getElementById(search.id);
    if (next && next.dataset.key === search.dataset.key && next.value === search.value) {
      next.replaceWith(search);
      search.focus({preventScroll:true});
    }
  }
  if (route === '/contents' && pendingContentsFocus !== null) {
    const id = pendingContentsFocus;
    pendingContentsFocus = null;
    const row = id && body.querySelector(`.file-row[data-row-id="${CSS.escape(id)}"]`);
    const target = row ? row.querySelector('.name') : body.querySelector(`.crumb [data-crumb="${contentsPath.length - 1}"]`);
    if (row) row.classList.add('hi');
    if (target) {
      target.tabIndex = 0;
      target.focus({preventScroll:true});
      target.scrollIntoView({block:'center',inline:'nearest'});
    } else body.scrollTop = 0;
  }
  animateMeters();
}

function paintListRoot() {
  const root = document.getElementById("list-root");
  if (!root) {
    paintPage();
    return;
  }
  if (route === "/assignments" || route === "/submitted") root.innerHTML = assignmentFolders("all");
  else if (route === "/ignored") root.innerHTML = assignmentFolders("ignored");
  else if (route === "/grades") root.innerHTML = gradesLists();
  else paintPage();
}

function paintCalendarRoot() {
  const root = document.getElementById("calendar-root");
  if (!root) {
    paintPage();
    return;
  }
  root.innerHTML = calendarBody();
}

function paintContentsRoot() {
  const back = document.getElementById('contents-back');
  if (back) back.disabled = !contentsHistory.length;
  const root = document.getElementById("contents-root");
  if (!root) {
    paintPage();
    return;
  }
  root.innerHTML = contentsBody();
}

function viewFor(path) {
  if (path.startsWith("/courses/")) return courseView(decodeURIComponent(path.slice("/courses/".length)));
  if (path.startsWith("/assignments/")) return assignmentView(decodeURIComponent(path.slice("/assignments/".length)));
  if (path === "/assignments" || path === "/submitted") return assignmentList("all");
  if (path === "/ignored") return assignmentList("ignored");
  if (path === "/grades") return gradesView();
  if (path === "/calendar") return calendarView();
  if (path === "/contents") { ensureLazyContent(); return contentsView(); }
  if (path === "/settings") return settingsView();
  return homeView();
}

function homeView() {
  const dueItems = (state.home_due || []).filter((item) =>
    !item.ignored && !item.finished && keptByHistory(item) && (!item.course_id || inActiveFilter(item.course_id))
  );
  const gradeItems = (state.home_grades || []).filter((grade) => inActiveFilter(grade.course_id));
  const assignments = dueItems.filter((item) => !item.classification_pending && item.kind !== "other");
  const events = dueItems.filter((item) => !item.classification_pending && item.kind === "other" && (!item.ts || item.ts > Date.now() / 1000));
  const checking = dueItems.filter((item) => item.classification_pending);
  const due = assignments.map((item) => assignCard(item, true)).join("") || `<p class="empty">No assignments this week.</p>`;
  const eventList = events.map((item) => `<div data-home-event-at="${Number(item.ts) || 0}">${assignCard(item, false)}</div>`).join("")
    + `<p class="empty" id="home-events-empty" ${events.length ? "hidden" : ""}>No events this week.</p>`;
  const checkingList = checking.length ? `<section aria-labelledby="home-checking"><h3 id="home-checking">Checking type</h3><p class="muted">These entries are still being checked for a submission page.</p>${checking.map((item) => assignCard(item, false)).join("")}</section>` : "";
  const grades = gradeItems.map((grade) => `<div class="card row grade-card" data-go="${grade.assignment_id ? "/assignments/" + encodeURIComponent(grade.assignment_id) : "/courses/" + encodeURIComponent(grade.course_id)}" style="background:${grade.fill};border-color:${grade.ink}"><div><strong>${escapeHtml(grade.title)}</strong><div class="muted">${escapeHtml(grade.course)}</div></div><span class="spacer"></span><strong style="color:${grade.ink}">${escapeHtml(grade.label)}</strong></div>`).join("") || `<p class="empty">No new grades.</p>`;
  const banners = errorBanners();
  return `<h2>Home</h2><p class="muted">This week at a glance.</p>${banners}
    ${legend()}<section aria-labelledby="home-assignments"><h3 id="home-assignments">Assignments this week</h3>${due}</section>
    <section aria-labelledby="home-events"><h3 id="home-events">Events this week</h3>${eventList}</section>${checkingList}
    ${homeNotifications()}
    <h3>Grades</h3><p class="muted">Posted dates may be unavailable; this is not necessarily chronological.</p>${grades}`;
}

function visibleNotifications() {
  // Notifications always respect course filters, independently of the option
  // that lets filtered assignments remain visible elsewhere in the dashboard.
  const allowed = new Set((state.courses || []).filter(course => !courseFilteredOut(course)).map(course => course.id));
  return (state.content_notifications || []).filter(item => allowed.has(item.course_id));
}

function notificationDot() {
  const unread = visibleNotifications().some(item => !item.acknowledged);
  return `<span class="notification-dot" role="img" aria-label="Unread notifications" ${unread ? '' : 'hidden'}></span>`;
}

function homeNotifications() {
  const changes = visibleNotifications();
  const labels = {added:'Added', updated:'Updated', removed:'Removed'};
  const rows = changes.map(item => {
    const label = labels[item.change] || 'Updated';
    const name = item.url ? `<button class="text-btn notification-link" type="button" data-open="${escapeAttr(item.url)}" data-title="${escapeAttr(item.title)}">${escapeHtml(item.title)}</button>` : `<strong>${escapeHtml(item.title)}</strong>`;
    return `<li class="notification-row${item.acknowledged ? ' notification-read' : ''}"><span class="notification-kind notification-${labels[item.change] ? item.change : 'updated'}">${label}</span>
      <div>${name}<div class="muted">${escapeHtml(item.course)}</div><div class="notification-summary">${escapeHtml(item.summary || 'Earlier change · limited details')}</div></div>
      <span class="notification-actions"><button class="outline-btn notification-ack" type="button" data-notification-ack="${escapeAttr(item.id)}" aria-label="${item.acknowledged ? 'Acknowledged' : 'Acknowledge'}: ${escapeAttr(item.title)}" ${item.acknowledged ? 'disabled' : ''}>${item.acknowledged ? 'Acknowledged' : 'Acknowledge'}</button>
      <button class="outline-btn" type="button" data-notification-contents="${escapeAttr(item.id)}" aria-label="Open in Contents for ${escapeAttr(item.title)}">Open in Contents</button>
      <button class="outline-btn" type="button" data-notification-details="${escapeAttr(item.id)}" aria-label="See details for ${escapeAttr(item.title)}">See details</button>
      <button class="outline-btn notification-delete" type="button" data-notification-delete="${escapeAttr(item.id)}" aria-label="Delete notification for ${escapeAttr(item.title)}">Delete</button></span></li>`;
  }).join('');
  return `<section class="home-notifications" aria-labelledby="home-notifications"><div class="notification-heading"><h3 id="home-notifications">Notifications ${notificationDot()}</h3><button class="outline-btn" type="button" id="acknowledge-all" ${changes.some(item => !item.acknowledged) ? '' : 'disabled'}>Acknowledge all</button></div><p class="muted">Notifications are automatically deleted after 7 days, even if unread.</p>${rows ? `<ul class="notification-list">${rows}</ul>` : '<p class="empty">No content changes in your selected courses.</p>'}</section>`;
}

async function showNotificationDetails(id) {
  const item = visibleNotifications().find(n => n.id === id);
  if (!item || document.getElementById('notification-details')) return;
  const dialog = document.createElement('dialog');
  dialog.id = 'notification-details';
  dialog.dataset.notice = id;
  dialog.setAttribute('aria-labelledby', 'change-title');
  dialog.innerHTML = `<header><div><div class="muted">${escapeHtml(item.course)} · ${escapeHtml(item.change)}${item.detected ? ' · ' + escapeHtml(new Date(item.detected).toLocaleString()) : ''}</div>
    <h2 id="change-title">${escapeHtml(item.title)}</h2></div><button class="outline-btn" type="button" autofocus>Close</button></header>
    <div class="change-log">Loading details…</div>`;
  dialog.querySelector('button').onclick = () => dialog.close();
  dialog.addEventListener('close', () => dialog.remove(), {once:true});
  document.body.append(dialog);
  dialog.showModal();
  const log = dialog.querySelector('.change-log');
  try {
    const details = await api('/api/notification', {id});
    if (dialog.open) log.innerHTML = notificationLog(item, details);
  } catch (error) { log.textContent = error.message || 'Could not load change details.'; }
}

// Match common lines before emitting edits, so insertions do not mark every
// following line as changed. Bound the comparison table for very large files.
function diffLines(before, after) {
  const lines = text => text ? text.replace(/\r\n?/g, '\n').split('\n') : [];
  const a = lines(before), b = lines(after), rows = [];
  let i = 0, j = 0, endA = a.length, endB = b.length;
  const keep = () => rows.push({type:'same',text:a[i],old:++i,current:++j});
  const remove = () => rows.push({type:'removed',text:a[i],old:++i});
  const add = () => rows.push({type:'added',text:b[j],current:++j});
  while (i < endA && j < endB && a[i] === b[j]) keep();
  while (i < endA && j < endB && a[endA-1] === b[endB-1]) { endA--; endB--; }
  const start = i, width = endB - j + 1, cells = (endA - i + 1) * width;
  if (i < endA && j < endB && cells <= 2000000) {
    const lengths = new Uint32Array(cells);
    for (let x=endA-1; x>=start; x--) for (let y=endB-1; y>=start; y--) {
      const k = (x-start)*width + y-start;
      lengths[k] = a[x] === b[y] ? lengths[k+width+1]+1 : Math.max(lengths[k+width], lengths[k+1]);
    }
    while (i < endA && j < endB) {
      const k = (i-start)*width + j-start;
      if (a[i] === b[j]) keep();
      else if (lengths[k+width] >= lengths[k+1]) remove();
      else add();
    }
  } else if (i < endA && j < endB) {
    // Use ordered matching positions when the full table would be too large.
    const positions = new Map();
    for (let y=endB-1; y>=j; y--) {
      if (!positions.has(b[y])) positions.set(b[y], []);
      positions.get(b[y]).push(y);
    }
    while (i < endA && j < endB) {
      const matches = positions.get(a[i]);
      while (matches?.length && matches.at(-1) < j) matches.pop();
      if (!matches?.length) { remove(); continue; }
      while (j < matches.at(-1)) add();
      keep();
    }
  }
  while (i < endA) remove();
  while (j < endB) add();
  while (i < a.length) keep();
  return rows;
}

function changeDiff(title, before, after) {
  if (!before && !after) return '';
  const rows = diffLines(before, after);
  const added = rows.filter(r => r.type === 'added').length;
  const removed = rows.filter(r => r.type === 'removed').length;
  const lines = rows.map(row => {
    const sign = row.type === 'added' ? '+' : row.type === 'removed' ? '−' : ' ';
    // Preserve literal entities in source files; only escape for HTML output.
    const text = row.text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
    return `<div class="diff-line diff-${row.type}"><span>${row.old || ''}</span><span>${row.current || ''}</span><span>${sign}</span><code>${text}</code></div>`;
  }).join('');
  return `<section class="change-diff"><h3>${escapeHtml(title)}</h3>
    <div class="diff-head"><span>Old</span><span>New</span><span></span><span>${added} added · ${removed} removed · ${rows.length-added-removed} unchanged</span></div>${lines}</section>`;
}

function notificationLog(item, details) {
  if (!details) return '<p>This notification predates change tracking. The original paths and text were not saved.</p>';
  const {before,after} = details;
  const row = (label, value) => `<dt>${label}</dt><dd>${escapeHtml(value)}</dd>`;
  const fields = [];
  const date = ts => ts ? new Date(ts * 1000).toLocaleString() : 'None';
  if (details.legacy) {
    fields.push(row('Saved location', details.path.join(' / ')));
    if (details.modified) fields.push(row('Modified', date(details.modified)));
    return `<p>Only one version was saved for this earlier notification.</p><dl>${fields.join('')}</dl>
      ${details.description ? `<h3>Saved description</h3><pre>${escapeHtml(details.description)}</pre>` : ''}`;
  }
  if (before) fields.push(row('Before', before.path.join(' / ')));
  if (after) fields.push(row('After', after.path.join(' / ')));
  if ((!before || !after) && (before || after).modified) fields.push(row('Modified', date((before || after).modified)));
  if (before && after) {
    if (before.modified !== after.modified) fields.push(row('Modified', date(before.modified)+' → '+date(after.modified)));
    if (before.due !== after.due) fields.push(row('Due date', date(before.due)+' → '+date(after.due)));
    if (before.kind !== after.kind) fields.push(row('Item type', before.kind+' → '+after.kind));
    if (details.linkChanged) fields.push(row('Link', 'The destination changed.'));
  }
  const diffs = [changeDiff('Description', before?.description, after?.description)];
  if (details.markup) diffs.push(changeDiff('Formatting and links (HTML)', ...details.markup));
  if ((before?.resources?.length || after?.resources?.length) && JSON.stringify(before?.resources) !== JSON.stringify(after?.resources))
    diffs.push(changeDiff('Files and links', before?.resources.join('\n'), after?.resources.join('\n')));
  const oldFiles = new Map((before?.files || []).map(f=>[f.key,f]));
  const newFiles = new Map((after?.files || []).map(f=>[f.key,f]));
  let unavailable = (after || before).kind === 'file' && !oldFiles.size && !newFiles.size;
  for (const key of new Set([...oldFiles.keys(), ...newFiles.keys()])) {
    const old = oldFiles.get(key), current = newFiles.get(key);
    if ((!old && before?.fileKeys.includes(key)) || (!current && after?.fileKeys.includes(key))) {
      unavailable = true;
      continue;
    }
    diffs.push(changeDiff((current || old).name, old?.text, current?.text));
  }
  const note = unavailable ? 'File text is unavailable for this comparison. Only saved Blackboard details are shown.' :
    !diffs.some(Boolean) ? 'There is no saved text to compare for this item.' : '';
  return `<strong>${escapeHtml(item.summary)}</strong><dl>${fields.join('')}</dl>${note ? `<p class="muted">${note}</p>` : ''}${diffs.join('')}`;
}

function assignmentMode() {
  if (route === "/ignored") return "ignored";
  return "all";
}

function todoCount() {
  if (!state || !state.assignments) return 0;
  return state.assignments.filter(item => item.status !== "submitted" && !item.ignored && keptByHistory(item) && inActiveFilter(item.course_id)).length;
}

function todoBadge() {
  const count = todoCount();
  return `<span class="todo-badge" id="todo-badge" ${count ? "" : "hidden"}>${count}</span>`;
}

function updateTodoBadge() {
  const badge = document.getElementById("todo-badge");
  if (!badge) return;
  const count = todoCount();
  badge.textContent = String(count);
  badge.hidden = count === 0;
}

const HISTORY_DAYS = { "1w": 7, "1m": 30, "3m": 90, "6m": 180, "1y": 365 };

function historyCutoff() {
  const mode = (state && state.assignment_history) || "off";
  if (mode === "date") {
    const raw = state.assignment_history_date || "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return 0;
    const ts = new Date(`${raw}T00:00:00`).getTime() / 1000;
    return Number.isFinite(ts) ? ts : 0;
  }
  const days = HISTORY_DAYS[mode];
  if (!days) return 0;
  return Date.now() / 1000 - days * 86400;
}

function keptByHistory(item) {
  const cutoff = historyCutoff();
  if (!cutoff) return true;
  const ts = item.ts || 0;
  if (!ts || item.kind === "other") return true;
  return ts >= cutoff;
}

function historyControl() {
  const mode = state.assignment_history || "off";
  const options = [
    ["off", "Show all assignments"],
    ["1w", "Hide due more than 1 week ago"],
    ["1m", "Hide due more than 1 month ago"],
    ["3m", "Hide due more than 3 months ago"],
    ["6m", "Hide due more than 6 months ago"],
    ["1y", "Hide due more than 1 year ago"],
    ["date", "Hide due before a date"],
  ].map(([key, label]) => `<option value="${key}" ${mode === key ? "selected" : ""}>${label}</option>`).join("");
  const date = mode === "date"
    ? `<input id="history-date" type="date" value="${escapeAttr(state.assignment_history_date || "")}" />`
    : "";
  return `<div class="row">
      <label class="muted" for="history-mode">Old assignments</label>
      <select id="history-mode">${options}</select>
      ${date}
    </div>
    <p class="muted">This display filter is reversible. Refresh keeps older assignments available.</p>`;
}

function byDueSoonest(a, b) {
  const left = a.ts || 0;
  const right = b.ts || 0;
  if (!left && !right) return (a.title || "").localeCompare(b.title || "");
  if (!left) return 1;
  if (!right) return -1;
  return left - right || (a.title || "").localeCompare(b.title || "");
}

function assignmentItems(mode) {
  reapplyManualMarks();
  const needle = query.assignments.trim().toLowerCase();
  let items = (state.assignments || []).filter((item) =>
    keptByHistory(item)
    && `${item.title} ${item.course}`.toLowerCase().includes(needle)
    && inActiveFilter(item.course_id)
  );
  if (mode === "ignored") return items.filter((item) => item.ignored).sort(byDueSoonest);
  items = items.filter((item) => !item.ignored);
  if (mode === "submitted") return items.filter((item) => item.status === "submitted").sort(byDueSoonest);
  return items.sort(byDueSoonest);
}

function assignmentList(mode) {
  const title = mode === "submitted" ? "Completed" : mode === "ignored" ? "Ignored" : "Assignments";
  return `<h2>${title}</h2>${historyControl()}${assignToolbar(mode)}${searchBox("assignments", "Search assignments")}<div id="list-root">${assignmentFolders(mode)}</div>`;
}

function assignToolbar(mode) {
  const items = assignmentItems(mode);
  const selected = items.filter((item) => selectedAssignments.has(item.id));
  const markable = selected.filter((item) => item.status !== "submitted").length;
  const undoOpen = notDueMarked().length;
  const late = mode === "ignored" ? [] : lateAssignments();
  const bulk = mode === "ignored"
    ? `<button class="outline-btn with-icon" id="assign-restore" type="button" ${selected.length ? "" : "disabled"}>${actionIcon("restore")}<span>Restore selected (${selected.length})</span></button>`
    : `<button class="outline-btn with-icon mark-btn" id="assign-mark" type="button" ${markable ? "" : "disabled"}>${actionIcon("submitted")}<span>Mark done (${markable})</span></button>
       <button class="outline-btn with-icon" id="assign-ignore" type="button" ${selected.length ? "" : "disabled"}>${actionIcon("ignore")}<span>Ignore selected (${selected.length})</span></button>`;
  const undoButton = `<button class="outline-btn with-icon" id="assign-undo-open" type="button" title="Clear the submitted mark on every item that is not due yet." ${undoOpen ? "" : "disabled"}>${actionIcon("undo")}<span>Undo not due yet</span></button>`;
  const lateButton = mode === "ignored" ? "" : `<button class="outline-btn with-icon mark-btn" id="assign-mark-late" type="button" title="Mark overdue items done locally. This does not submit coursework." ${late.length ? "" : "disabled"}>${actionIcon("submitted")}<span>Mark overdue done locally (${late.length})</span></button>`;
  return `<div class="row" id="assign-toolbar">
    <button class="outline-btn" id="assign-select" type="button">${selectMode ? "Done selecting" : "Select"}</button>
    <button class="text-btn" id="assign-select-all" type="button">Select all</button>
    ${bulk}
    ${lateButton}
    ${undoButton}
    <span class="muted">Mark done changes WhiteBoard only; submit coursework on Blackboard. Select several items for a bulk update.</span>
  </div>`;
}

function refreshAssignToolbar() {
  const box = document.getElementById("assign-toolbar");
  if (!box) return;
  box.outerHTML = assignToolbar(assignmentMode());
}

let assignmentWrite = 0;
let assignmentQueue = Promise.resolve();

function lateAssignments() {
  reapplyManualMarks();
  const now = Date.now() / 1000;
  return (state.assignments || []).filter((item) =>
    !item.ignored
    && item.status !== "submitted"
    && item.ts
    && item.ts < now
    && keptByHistory(item)
    && inActiveFilter(item.course_id)
  );
}

function notDueMarked() {
  const now = Date.now() / 1000;
  return (state.assignments || []).filter((item) => item.manual && (!item.ts || item.ts > now));
}

function previewUpdates(action, ids) {
  const now = Date.now() / 1000;
  const wanted = new Set(ids || []);
  const updates = [];
  (state.assignments || []).forEach((item) => {
    const hit = action === "undo_not_due"
      ? item.manual && (!item.ts || item.ts > now)
      : wanted.has(item.id);
    if (!hit) return;
    let manual = !!item.manual;
    let ignored = !!item.ignored;
    if (action === "submitted") manual = true;
    else if (action === "unsubmit" || action === "undo_not_due") manual = false;
    else if (action === "ignore") ignored = true;
    else if (action === "restore") ignored = false;
    const base = item.base_status || (item.manual ? "todo" : (item.status || "todo"));
    updates.push({
      id: item.id,
      status: base === "submitted" || manual ? "submitted" : base,
      manual,
      ignored,
    });
  });
  return updates;
}

function applyAssignmentUpdates(updates) {
  const byId = new Map((updates || []).map((row) => [row.id, row]));
  if (!byId.size) return;
  (state.assignments || []).forEach((item) => {
    const next = byId.get(item.id);
    if (!next) return;
    item.status = next.status;
    item.manual = !!next.manual;
    item.ignored = !!next.ignored;
    if ("submitted_ts" in next) item.submitted_ts = next.submitted_ts;
    if (item.manual) manualMarks.add(item.id);
    else manualMarks.delete(item.id);
  });
  const touch = (item) => {
    const next = byId.get(item.assignment_id) || byId.get(item.id);
    if (!next) return;
    Object.assign(item, next);
    item.finished = next.status === "submitted";
  };
  (state.calendar || []).forEach(touch);
  (state.home_due || []).forEach(touch);
  Object.values(state.course_pages || {}).forEach((page) => {
    (page.upcoming || []).forEach(touch);
  });

}

function paintAssignmentSurface() {
  const undo = document.getElementById("cal-undo-open");
  if (undo) undo.disabled = notDueMarked().length === 0;
  updateTodoBadge();
  if (route === "/assignments" || route === "/ignored") {
    refreshAssignToolbar();
    paintListRoot();
    return;
  }
  if (topOf(route) === "/calendar") {
    paintCalendarRoot();
    return;
  }
  paintPage();
}

function changeAssignments(action, ids) {
  if (action !== "undo_not_due" && !(ids && ids.length)) return;
  const token = ++assignmentWrite;
  const before = (state.assignments || []).filter((item) =>
    action === "undo_not_due" || (ids || []).includes(item.id)
  ).map((item) => ({
    id: item.id,
    status: item.status,
    manual: !!item.manual,
    ignored: !!item.ignored,
  }));
  applyAssignmentUpdates(previewUpdates(action, ids));
  if (action !== "undo_not_due") {
    selectedAssignments.clear();
    selectMode = false;
  }
  paintAssignmentSurface();
  assignmentQueue = assignmentQueue.catch(() => {}).then(() => api("/api/assignments", { action, ids: ids || [] })).then(async (result) => {
    if (token !== assignmentWrite) return;
    applyAssignmentUpdates((result && result.updates) || []);
    await loadState();
    paintAssignmentSurface();
    if (action === "submitted") showToast("Marked done in WhiteBoard. No coursework was submitted.", () => changeAssignments("unsubmit", ids));
  }).catch(async (error) => {
    if (token !== assignmentWrite) return;
    await loadState().catch(() => {});
    jobError = error.message;
    applyAssignmentUpdates(before);
    paintAssignmentSurface();
  });
}

function assignmentFolders(mode) {
  const items = assignmentItems(mode);
  const card = (item) => assignCard(item, true);
  if (mode === "submitted") return assignmentTable(items, 'assignments-submitted');
  if (mode === "ignored") {
    return items.length ? paged("assignments-ignored", items, card) : `<p class="empty">No ignored assignments.</p>`;
  }
  if (query.assignments.trim()) return `<p class="muted">${items.length} results · Completed and not yet completed</p>${assignmentTable(items, 'assignments-search', 'Search results')}`;
  const todo = items.filter(item=>item.status !== "submitted");
  const done=items.filter(item=>item.status === "submitted");
  const group = (key, title, rows) => `<section class="folder"><button data-folder="${key}">${title} · ${rows.length}</button><div class="body">${openFolders[key] ? assignmentTable(rows, key, title) : ''}</div></section>`;
  return group('todo', 'Not yet completed', todo) + group('submitted', 'Completed', done);
}

function sortAssignmentRows(items, sort = assignmentSorts.submitted) {
  const {key, dir} = sort;
  const text = (a, b) => String(a || '').localeCompare(String(b || ''), undefined, {numeric:true, sensitivity:'base'});
  return [...items].sort((a, b) => {
    if (key === 'date' && !a.ts !== !b.ts) return a.ts ? -1 : 1;
    const order = key === 'date' ? (a.ts || 0) - (b.ts || 0) : text(key === 'course' ? a.course : a.title, key === 'course' ? b.course : b.title);
    return dir * order || text(a.title, b.title) || text(a.course, b.course) || text(a.id, b.id);
  });
}

function assignmentTable(items, key = 'submitted', label = 'Completed assignments') {
  if (!items.length) return '<p class="muted">No assignments match this list and your filters.</p>';
  const sort = assignmentSorts[key];
  const sorted = sortAssignmentRows(items, sort), size = pageSize;
  const page = Math.min(pages[key] || 0, Math.max(0, Math.ceil(sorted.length / size) - 1));
  pages[key] = page;
  const header = (column, label) => {
    const active = sort.key === column, ascending = sort.dir > 0;
    return `<th scope="col" aria-sort="${active ? ascending ? 'ascending' : 'descending' : 'none'}"><button type="button" data-assignment-list="${key}" data-assignment-sort="${column}" aria-label="Sort by ${label}">${label}${active ? ascending ? ' ↑' : ' ↓' : ''}</button></th>`;
  };
  const rows = sorted.slice(page * size, page * size + size).map(item => {
    const open = item.url ? actionButton(`data-open="${escapeAttr(item.url)}" data-title="${escapeAttr(item.title || '')}" data-id="${escapeAttr(item.id)}"`, item.grade_fallback ? 'Open course grades' : 'Open', 'open') : '';
    const done = item.status === 'submitted';
    const mark = done ? item.manual ? actionButton(`data-assign-undo="${escapeAttr(item.id)}"`, 'Undo', 'undo') : ''
      : actionButton(`data-assign-mark="${escapeAttr(item.id)}"`, 'Mark done', 'submitted', 'mark-btn');
    return `<tr class="${done ? 'assignment-done' : 'assignment-undone'}" data-assignment-row="${escapeAttr(item.id)}" ${done ? '' : `style="--deadline-color:${escapeAttr(colorForDue(item.ts))}"`}>
      ${selectMode ? `<td class="assignment-select"><input type="checkbox" data-assign-select="${escapeAttr(item.id)}" aria-label="Select ${escapeAttr(item.title)}" ${selectedAssignments.has(item.id) ? 'checked' : ''} /></td>` : ''}
      <td><button class="assignment-name" type="button" data-go="/assignments/${encodeURIComponent(item.assignment_id || item.id)}">${escapeHtml(item.title)}</button><div class="muted">${done ? item.manual ? 'Done locally' : 'Submitted on Blackboard' : 'Not yet completed'}</div></td>
      <td>${escapeHtml(item.course || '')}</td><td>${escapeHtml(item.ts ? item.when || item.when_date || '' : 'No date')}${!done && item.ts ? `<div class="countdown" data-due="${item.ts}">${escapeHtml(formatCountdown(item.ts))}</div>` : ''}</td>
      <td><div class="assignment-actions">${mark}${open}${actionButton(`data-assign-ignore="${escapeAttr(item.id)}"`, 'Ignore', 'ignore')}</div></td>
    </tr>`;
  }).join('');
  return `${pager(key, sorted.length, page, size)}<div class="assignment-table-wrap"><table class="assignment-table" aria-label="${escapeAttr(label)}"><thead><tr>${selectMode ? '<th class="assignment-select" scope="col">Select</th>' : ''}${header('name', 'Name')}${header('course', 'Course')}${header('date', 'Due date')}<th scope="col">Actions</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

// Rebuild untrusted school HTML using a small formatting allowlist. Never copy
// IDs, classes, event handlers or data attributes into the app's delegated UI.
function assignmentDescriptionHTML(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  const template = document.createElement('template');
  template.innerHTML = value;
  const output = document.createElement('div');
  const allowed = new Set('p div span br hr h1 h2 h3 h4 h5 h6 strong b em i u s strike del ins sub sup ul ol li dl dt dd blockquote pre code table caption thead tbody tfoot tr th td a img figure figcaption'.split(' '));
  const blocked = new Set('script style template noscript iframe object embed svg math form input button textarea select option link meta base audio video source'.split(' '));
  const safeURL = value => {
    if (!value || /[\x00-\x1f\\]/.test(value)) return '';
    try {
      const url = new URL(value.replace(/^@x@embeddedfile.requesturlstub@x@/i, '/'), state.base_url);
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
    } catch { return ''; }
  };
  const copy = (source, target) => {
    for (const child of source.childNodes) {
      if (child.nodeType === 3) { target.append(document.createTextNode(child.textContent)); continue; }
      if (child.nodeType !== 1) continue;
      const tag = child.localName;
      if (blocked.has(tag) || child.namespaceURI !== 'http://www.w3.org/1999/xhtml') continue;
      if (!allowed.has(tag)) { copy(child, target); continue; }
      const clean = document.createElement(tag);
      if (child.hasAttribute('title')) clean.title = child.getAttribute('title');
      if (['ltr', 'rtl', 'auto'].includes(child.getAttribute('dir'))) clean.dir = child.getAttribute('dir');
      for (const property of ['color', 'background-color', 'text-align', 'font-weight', 'font-style', 'text-decoration-line']) {
        const value = child.style.getPropertyValue(property);
        if (value && !/url\(|var\(/i.test(value)) clean.style.setProperty(property, value);
      }
      for (const attr of (tag === 'td' || tag === 'th' ? ['colspan', 'rowspan'] : tag === 'ol' ? ['start'] : [])) {
        const value = child.getAttribute(attr);
        if (/^\d{1,3}$/.test(value || '')) clean.setAttribute(attr, value);
      }
      if (tag === 'a') {
        const url = safeURL(child.getAttribute('href'));
        if (url) { clean.href = url; clean.dataset.open = url; clean.dataset.title = child.textContent.trim(); }
      }
      if (tag === 'img') {
        const url = safeURL(child.getAttribute('src'));
        if (!url) continue;
        clean.src = url; clean.alt = child.getAttribute('alt') || '';
        clean.loading = 'lazy'; clean.referrerPolicy = 'no-referrer';
      }
      copy(child, clean); target.append(clean);
    }
  };
  copy(template.content, output);
  return output.textContent.trim() || output.querySelector('img') ? output.innerHTML : '';
}

function assignmentView(id) {
  const item = state.assignments.find((row) => row.id === id);
  if (!item) return `<h2>Assignment</h2><p class="muted">Not in the saved dashboard.</p>`;
  const back = detailReturn || "/assignments";
  const backLabel = back === "/calendar" ? "Back to calendar" : "Back";
  const descriptionHTML = assignmentDescriptionHTML(item.description_html);
  const waiting = !item.details_available && (loading || state.job?.busy);
  const emptyMessage = item.grade_fallback
    ? waiting ? 'Looking for this assignment in the course. You can open course grades now.'
      : 'WhiteBoard could not match this deadline to an assignment link. You can check the course grades in Blackboard.'
    : waiting ? 'Assignment details are still loading. You can open the assignment in Blackboard now.'
      : 'No instructions were included in the saved course content. Open Blackboard to check the full assignment.';
  return `<button class="outline-btn with-icon assignment-back" type="button" data-go="${back}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 5-7 7 7 7" /></svg><span>${backLabel}</span></button>
    <h2>${escapeHtml(item.title)}</h2>
    ${assignCard(item, true)}
    <section class="card"><h3>Instructions</h3>${descriptionHTML
      ? `<div class="assignment-description">${descriptionHTML}</div>` : item.description
      ? `<div style="white-space:pre-wrap;overflow-wrap:anywhere">${escapeHtml(item.description)}</div>`
      : `<p class="muted">${emptyMessage}</p>`}</section>
    ${(item.attachments || []).length ? `<section class="card"><h3>Files and links</h3><ul>${item.attachments.map(file =>
      `<li><button class="text-btn" data-open="${escapeAttr(file.url)}" data-title="${escapeAttr(file.name)}">${openSvg()} ${escapeHtml(file.name)}</button></li>`).join('')}</ul></section>` : ''}`;
}

function gradesView() {
  const allowed = new Set(shownCourses().map((course) => course.id));
  const lines = (state.score_lines || []).filter((line) => allowed.has(line.id)).map((line) => `<div style="margin:12px 0">
      <div class="row"><span class="swatch" style="border-color:${line.ink};background:${line.fill}"></span><strong>${escapeHtml(line.name)}</strong><span class="spacer"></span><span>${line.percent}%</span></div>
      ${gradeMeter(line)}
    </div>`).join("");
  return `<h2>Grades</h2><p class="muted">Posted scores and submitted work waiting for a grade. Percentages are unweighted points estimates; Blackboard may use a different weighting.</p>
    ${state.errors?.grades ? `<button class="outline-btn" id="retry-failed-courses" ${loading ? 'disabled' : ''}>Retry failed courses</button>` : ''}
    ${lines}
    <p class="muted">Click a column heading to sort all grades. Scores with totals are compared as percentages; scores without totals use their numeric value. Missing dates and nonnumeric scores appear last.</p>
    <div class="grades-search">
      <label for="list-search">Search grades</label>
      <input class="search" type="search" id="list-search" data-key="grades" placeholder="Search assignments, courses, scores, or feedback" value="${escapeAttr(query.grades || '')}" aria-controls="list-root" />
    </div>
    <div id="list-root">${gradesLists()}</div>
    ${feedback ? feedbackModal() : ""}`;
}

function gradeSortScore(grade) {
  if (grade.grade_status === 'Submitted, not graded') return null;
  const numeric = value => value !== null && value !== undefined && String(value).trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
  const label = String(grade.label ?? '').trim();
  const fraction = /^([-+]?(?:\d+(?:\.\d*)?|\.\d+))\s*\/\s*(\d+(?:\.\d*)?|\.\d+)$/.exec(label);
  const earned = numeric(grade.points_earned) ?? (fraction ? Number(fraction[1]) : numeric(label));
  const possible = numeric(grade.points_possible) ?? (fraction ? Number(fraction[2]) : null);
  if (earned !== null && possible > 0) return earned / possible * 100;
  if (fraction || possible !== null) return null;
  const percent = /^([-+]?(?:\d+(?:\.\d*)?|\.\d+))\s*%$/.exec(label);
  return percent ? Number(percent[1]) : earned;
}

function sortGrades(items) {
  const [key, direction] = gradesSort.split("-");
  const dir = direction === "desc" ? -1 : 1;
  const text = (a, b) => String(a || "").localeCompare(String(b || ""), undefined, {numeric:true, sensitivity:"base"});
  return [...items].sort((a, b) => {
    let order = 0;
    if (['deadline', 'posted', 'score'].includes(key)) {
      const value = grade => key === 'score' ? gradeSortScore(grade) : (key === 'posted' ? grade.posted : grade.deadline_ts) || null;
      const left = value(a), right = value(b);
      if ((left === null) !== (right === null)) return left === null ? 1 : -1;
      order = key === 'score' && left === null && right === null ? text(a.label, b.label) : (left ?? 0) - (right ?? 0);
    } else {
      const field = {name:'title', course:'course', status:'grade_status', feedback:'note'}[key] || 'title';
      if (key === 'feedback' && !a.note !== !b.note) return a.note ? -1 : 1;
      order = text(a[field], b[field]);
    }
    return dir * order || text(a.course, b.course) || text(a.title, b.title) || text(a.id, b.id);
  });
}

function gradesLists() {
  const needle = query.grades.trim().toLowerCase();
  const items = [...(state.graded || []).map(grade => ({...grade, grade_status:'Graded'})),
    ...(state.pending || []).map(grade => ({...grade, grade_status:'Submitted, not graded'}))]
    .filter(grade => inActiveFilter(grade.course_id) && `${grade.title} ${grade.course} ${grade.label} ${grade.note || ''} ${grade.grade_status}`.toLowerCase().includes(needle));
  if (!items.length) return '<p class="empty">No grades match your search and course filters.</p>';
  const sorted = sortGrades(items), size = pageSize;
  const page = Math.min(pages.grades || 0, Math.max(0, Math.ceil(items.length / size) - 1));
  pages.grades = page;
  const [key, direction] = gradesSort.split('-');
  const headers = [['name','Name'],['course','Course'],['deadline','Due date'],['posted','Posted'],['score','Score'],['status','Status'],['feedback','Feedback']].map(([column,label]) =>
    `<th scope="col" aria-sort="${column === key ? direction === 'asc' ? 'ascending' : 'descending' : 'none'}"><button type="button" data-grade-sort="${column}" aria-label="Sort by ${label}">${label}${column === key ? direction === 'asc' ? ' ↑' : ' ↓' : ''}</button></th>`).join('');
  return `${pager('grades', items.length, page, size)}<div class="grades-table-wrap"><table class="grades-table" aria-label="Grades"><thead><tr>${headers}<th scope="col">Open</th></tr></thead><tbody>${sorted.slice(page * size, page * size + size).map(gradeCard).join('')}</tbody></table></div>`;
}

function courseView(id) {
  ensureLazyCourse(id);
  const course = state.courses.find((item) => item.id === id);
  const page = (state.course_pages || {})[id];
  if (!course || !page) return `<h2>Course</h2><p class="muted">Loading course details…</p>`;
  const ring = page.percent == null ? "" : `<div>${ringSvg(page.percent)}<div class="muted" style="text-align:center">${escapeHtml(page.fraction)}</div></div>`;
  const upcoming = (page.upcoming || []).filter(keptByHistory).map((item) => assignCard(item, true)).join("") || `<p class="empty">No upcoming work for this course.</p>`;
  const grades = page.grades.map((row) => `<div class="card row"><div><strong>${escapeHtml(row.title)}</strong><div class="muted">${escapeHtml(row.due)}</div></div><span class="spacer"></span><strong>${escapeHtml(row.label)}</strong></div>`).join("") || `<p class="empty">No grades for this course yet.</p>`;
  return `<div class="score-row"><h2>${escapeHtml(course.name)}</h2>${ring}</div>
    <h3>Upcoming work</h3>${upcoming}<h3>Grades</h3>${grades}`;
}

function calendarView() {
  return `<h2>Calendar</h2>
    <p class="muted">Assignments, tests, and other Blackboard calendar events.</p>
    ${legend()}
    ${calendarToolbar()}
    <div id="calendar-root">${calendarBody()}</div>`;
}

function calendarToolbar() {
  const modes = [["list", "List"], ["calendar", "Calendar"]]
    .map(([key, label]) => `<button type="button" class="chip-btn ${calendarMode === key ? "active" : ""}" data-cal-mode="${key}" aria-pressed="${calendarMode === key}">${label}</button>`)
    .join("");
  const timeframes = [["week", "Week"], ["month", "Month"]]
    .map(([key, label]) => `<button type="button" class="chip-btn ${calendarTimeframe === key ? "active" : ""}" data-cal-timeframe="${key}" aria-pressed="${calendarTimeframe === key}">${label}</button>`)
    .join("");
  return `<div class="cal-toolbar">
    <div class="row">
      <button class="outline-btn" id="cal-today">Today</button>
      <button class="outline-btn" id="cal-prev" aria-label="Previous ${calendarTimeframe}">‹</button>
      <button class="outline-btn" id="cal-next" aria-label="Next ${calendarTimeframe}">›</button>
      <strong id="cal-period">${escapeHtml(periodTitle())}</strong>
    </div>
    <div class="row">
      <div class="row" role="group" aria-label="View"><span class="muted">View</span>${modes}</div>
      <div class="row" role="group" aria-label="Timeframe"><span class="muted">Timeframe</span>${timeframes}</div>
    </div>
    <div class="row">
      <button class="chip-btn ${hideEvents ? "active" : ""}" id="hide-events" type="button">Hide events</button>
      <button class="outline-btn with-icon" id="cal-undo-open" type="button" title="Clear the submitted mark on every item that is not due yet." ${notDueMarked().length ? "" : "disabled"}>${actionIcon("undo")}<span>Undo not due yet</span></button>
    </div>
  </div>`;
}

function calendarBody() {
  if (calendarDay) {
    const items=visibleEvents(state.calendar.filter(item=>item.day===calendarDay || (item.ts && isoDate(new Date(item.ts*1000))===calendarDay)));
    return `<button id="cal-day-back" class="text-btn">Back to calendar</button><h3>${escapeHtml(calendarDay)}</h3>${items.map(item=>assignCard(item, false)).join("")}`;
  }
  if (calendarMode === "list") return calendarList();
  return calendarTimeframe === "month" ? monthGrid() : weekGrid();
}

function visibleEvents(items) {
  return items.filter((item) => {
    if (!keptByHistory(item)) return false;
    if (hideEvents && item.kind === "other" && !item.classification_pending) return false;
    if (!item.course_id) return true;
    return inActiveFilter(item.course_id);
  });
}

function calendarList() {
  const start = calendarTimeframe === "month"
    ? new Date(calendarAnchor.getFullYear(), calendarAnchor.getMonth(), 1)
    : weekStart(calendarAnchor);
  const end = calendarTimeframe === "month" ? addMonths(start, 1) : addDays(start, 7);
  const items = visibleEvents(state.calendar.filter((item) => {
    const ts = (item.ts || 0) * 1000;
    return ts >= start.getTime() && ts < end.getTime();
  })).sort((a, b) => (a.ts || 0) - (b.ts || 0));
  if (!items.length) return `<p class="empty">No events in this ${calendarTimeframe}.</p>`;
  const size = pageSize;
  const key = "calendar-list";
  const page = Math.min(pages[key] || 0, Math.max(0, Math.ceil(items.length / size) - 1));
  pages[key] = page;
  const slice = items.slice(page * size, page * size + size);
  let last = "";
  const blocks = slice.map((item) => {
    const head = item.day_label !== last ? `<h3>${escapeHtml(item.day_label)}</h3>` : "";
    last = item.day_label;
    return head + assignCard(item);
  }).join("");
  return pager(key, items.length, page, size) + blocks;
}

function monthGrid() {
  const monthStart = new Date(calendarAnchor.getFullYear(), calendarAnchor.getMonth(), 1);
  const gridStart = weekStart(monthStart);
  const monthEnd = addMonths(monthStart, 1);
  const rangeEnd = addDays(gridStart, 42);
  const byDay = eventsByDay(gridStart, rangeEnd);
  const today = startOfDay(new Date()).getTime();
  const header = WEEKDAYS.map((name) => `<span>${name}</span>`).join("");
  let rows = "";
  for (let week = 0; week < 6; week += 1) {
    let cells = "";
    for (let offset = 0; offset < 7; offset += 1) {
      const day = addDays(gridStart, week * 7 + offset);
      const inMonth = day >= monthStart && day < monthEnd;
      const isToday = day.getTime() === today;
      const events = (byDay.get(isoDate(day)) || []).slice(0, 3);
      const extra = (byDay.get(isoDate(day)) || []).length - events.length;
      cells += `<div class="cal-cell ${inMonth ? "" : "out"} ${isToday ? "today" : ""}">
        <div class="day-num">${day.getDate()}</div>
        ${events.map((item) => eventChip(item)).join("")}
        ${extra > 0 ? `<button class="text-btn" data-cal-day="${isoDate(day)}" aria-label="Show all events on ${isoDate(day)}">+${extra} more</button>` : ""}
      </div>`;
    }
    rows += `<div class="cal-row">${cells}</div>`;
  }
  return `<div class="cal-grid"><div class="cal-weekdays">${header}</div>${rows}</div>`;
}

function weekGrid() {
  const start = weekStart(calendarAnchor);
  const today = startOfDay(new Date()).getTime();
  const byDay = eventsByDay(start, addDays(start, 7));
  const heads = Array.from({ length: 7 }, (_, i) => {
    const day = addDays(start, i);
    const isToday = day.getTime() === today;
    return `<div class="week-head"><div class="muted">${WEEKDAYS[i]}</div><div class="week-num ${isToday ? "today" : ""}">${day.getDate()}</div></div>`;
  }).join("");
  const allDay = Array.from({ length: 7 }, (_, i) => {
    const items = (byDay.get(isoDate(addDays(start, i))) || []).filter((item) => item.all_day);
    return `<div class="week-stack">${items.map((item) => eventChip(item)).join("") || '<span class="muted">All day</span>'}</div>`;
  }).join("");
  const timed = Array.from({ length: 7 }, (_, i) => {
    const items = (byDay.get(isoDate(addDays(start, i))) || []).filter((item) => !item.all_day);
    return `<div class="week-stack timed">${items.map((item) => eventChip(item, true)).join("")}</div>`;
  }).join("");
  return `<div class="week-grid">
    <div class="week-row">${heads}</div>
    <div class="week-label muted">All-day</div>
    <div class="week-row">${allDay}</div>
    <div class="week-row">${timed}</div>
  </div>`;
}

function eventsByDay(start, end) {
  const map = new Map();
  visibleEvents(state.calendar).forEach((item) => {
    if (!item.day) return;
    const ts = (item.ts || 0) * 1000;
    if (ts < start.getTime() || ts >= end.getTime()) return;
    if (!map.has(item.day)) map.set(item.day, []);
    map.get(item.day).push(item);
  });
  return map;
}

function eventChip(item, showTime) {
  const dest = calendarDest(item);
  const fill = item.kind === "other" ? "var(--event-bg)" : (item.finished ? "#e2e8f0" : item.fill);
  const ink = item.kind === "other" ? "var(--event)" : (item.finished ? "var(--muted)" : item.ink || "var(--text)");
  const label = (showTime && item.time ? `${item.time} ${item.title}` : item.title) + (item.classification_pending ? " · Checking type" : "");
  return `<button class="event-chip" style="background:${fill};color:${ink}" data-go="${dest}">${escapeHtml(label)}</button>`;
}

function calendarDest(item) {
  const aid = item.assignment_id || item.id;
  if (aid && state.assignments.some((row) => row.id === aid)) return `/assignments/${encodeURIComponent(aid)}`;
  if (item.course_id) return `/courses/${encodeURIComponent(item.course_id)}`;
  return "/calendar";
}

function periodTitle() {
  if (calendarTimeframe === "month") {
    return calendarAnchor.toLocaleString("en-GB", { month: "long", year: "numeric" });
  }
  if (calendarTimeframe === "week") {
    const start = weekStart(calendarAnchor);
    const end = addDays(start, 6);
    if (start.getMonth() === end.getMonth()) {
      return `${start.toLocaleString("en-GB", { month: "short" })} ${start.getDate()} – ${end.getDate()}, ${end.getFullYear()}`;
    }
    return `${start.toLocaleString("en-GB", { month: "short" })} ${start.getDate()} – ${end.toLocaleString("en-GB", { month: "short" })} ${end.getDate()}, ${end.getFullYear()}`;
  }
}

function shiftCalendar(delta) {
  if (calendarTimeframe === "month") calendarAnchor = addMonths(calendarAnchor, delta);
  else calendarAnchor = addDays(calendarAnchor, delta * 7);
  calendarDay = "";
  pages["calendar-list"] = 0;
}

function contentsView() {
  return `<h2>Contents</h2>
    <p class="muted">Course files. Metadata loads with Refresh; files download only when you choose Download.</p>
    ${contentHealthView()}
    ${state.content_notice ? `<p class="muted" role="status">${escapeHtml(state.content_notice)}</p>` : ""}
    <div class="row">
      <button class="outline-btn" id="contents-back" type="button" ${contentsHistory.length ? '' : 'disabled'}>Back</button>
      ${["folder", "columns"].map((mode) => {
        const label = mode[0].toUpperCase() + mode.slice(1);
        return `<button class="${!contentsOnlySelected && contentsMode === mode ? "fill-btn" : "outline-btn"}" data-contents-mode="${mode}" aria-pressed="${!contentsOnlySelected && contentsMode === mode}">${label}</button>`;
      }).join("")}
      <button class="${contentsOnlySelected ? "fill-btn" : "outline-btn"}" id="contents-view-selected" type="button" aria-pressed="${contentsOnlySelected}">Selected items</button>
    </div>
    <div class="row" style="margin-top:8px">
      <button class="fill-btn" id="contents-download" type="button" ${hasDownloadSelection() ? "" : "disabled"}>Download</button>
      <button class="outline-btn" id="contents-open-selected" type="button" ${contentsSelected.size ? "" : "disabled"}>Open</button>
      <span class="muted" id="contents-note">${escapeHtml(contentsNote || contentsSelectionSummary())}</span>
    </div>
    <div class="contents-search-line">
      <div class="contents-search-box">
        <input class="search" id="contents-search" aria-label="Search course contents" autocomplete="off" spellcheck="false" placeholder="Search files, folders, courses and text · Try math IA paper" value="${escapeAttr(query.contents || "")}" />
        <button class="search-clear" id="contents-search-clear" type="button" aria-label="Clear search" title="Clear search" ${query.contents ? "" : "hidden"}>×</button>
      </div>
      <div id="contents-search-controls">${contentsSearchControls()}</div>
    </div>
    <div id="contents-root">${contentsBody()}</div>`;
}

function contentHealthView() {
  const health = state.content_health || {}, stats = health.stats || {}, failed = health.courses || [];
  if (!Object.keys(stats).length) return '';
  return `<details id="refresh-coverage" data-keep-open class="card"><summary>${health.complete ? 'All requested course sections verified' : 'Refresh coverage needs attention'}</summary>
    <p>${stats.reused || 0} reused · ${stats.changed || 0} changed · ${stats.added || 0} added · ${stats.removed || 0} removed · ${stats.pending_removal || 0} awaiting removal confirmation · ${stats.unknown_sizes || 0} unknown sizes</p>
    ${failed.map(course => `<section class="content-failures"><h3>${escapeHtml(course.name)}</h3>${course.failures?.length ? `<ul>${course.failures.map(failure=>{
      const scope={course:'Course listing',folder:'Folder listing',details:'Item details',attachments:'Attachment links'}[failure.scope]||'Content';
      const status=failure.status&&!String(failure.reason).includes('HTTP '+failure.status)?` (HTTP ${failure.status})`:'';
      return `<li><strong>${escapeHtml((failure.path||['Course contents']).join(' / '))}</strong><br>${escapeHtml(scope+': '+failure.reason+status)}</li>`;
    }).join('')}</ul>` : `<p>${(course.reasons || []).map(escapeHtml).join(' ')}</p>`}</section>`).join('')}
    ${failed.length ? `<button class="outline-btn" id="retry-failed-courses" ${loading ? 'disabled' : ''}>Retry failed courses</button><p class="muted">Retries these course sections only. Grades and deadlines keep their existing refresh time.</p>` : ''}
  </details>`;
}

function contentsSearchControls() {
  if (!query.contents.trim()) return "";
  const courses = contentsOnlySelected ? (state.courses || []) : shownCourses();
  return `${contentsOnlySelected ? "" : `<button class="outline-btn ${contentsSearchHere ? "fill-btn" : ""}" id="contents-search-here" type="button" aria-pressed="${contentsSearchHere}">Only this folder</button>`}
    <details class="search-course-filter" ${contentsCourseMode !== "all" ? "open" : ""}><summary>Course filter</summary>
      <label for="contents-course-mode">Search courses</label>
      <select id="contents-course-mode">
        ${[["all","All courses"],["include","Only selected courses"],["exclude","Exclude selected courses"]].map(([value,label]) => `<option value="${value}" ${contentsCourseMode === value ? "selected" : ""}>${label}</option>`).join("")}
      </select>
      ${contentsCourseMode !== "all" ? `<div class="search-course-options">${courses.map(course => `<label><input type="checkbox" data-search-course="${escapeAttr(course.id)}" ${contentsCourseIds.has(course.id) ? "checked" : ""}/> ${escapeHtml(course.name)}</label>`).join("")}</div>` : ""}
      ${contentsCourseMode === "include" && !courses.some(course => contentsCourseIds.has(course.id)) ? '<p class="muted">Select at least one course to show results.</p>' : ""}
      ${contentsCourseMode !== "all" ? '<button class="text-btn" id="contents-courses-reset">Reset course filter</button>' : ""}
    </details>`;
}

function paintContentsSearchControls() {
  const controls = document.getElementById("contents-search-controls");
  if (controls) controls.innerHTML = contentsSearchControls();
  const clear = document.getElementById("contents-search-clear");
  if (clear) clear.hidden = !query.contents;
}

function clearContentsSearch() {
  if (query.contents) rememberContentsLocation();
  clearTimeout(searchTimer);
  query.contents = ""; contentsSearchHere = false; pages["contents-search"] = 0;
  pages["contents-selected"] = 0;
  const input = document.getElementById("contents-search");
  if (input) { input.value = ""; input.focus(); }
  paintContentsSearchControls(); paintContentsRoot();
}

function searchCourseAllowed(id) {
  return contentsCourseMode === "include" ? contentsCourseIds.has(id)
    : contentsCourseMode === "exclude" ? !contentsCourseIds.has(id) : true;
}

function ensureContentIndex() {
  const nodes = (state && state.content_nodes) || [];
  if (contentIndex && contentIndex.source === nodes) return contentIndex;
  const byParent = new Map();
  const byCourse = new Map();
  const byId = new Map();
  nodes.forEach((node) => {
    byId.set(node.id, node);
    const courseList = byCourse.get(node.course_id);
    if (courseList) courseList.push(node);
    else byCourse.set(node.course_id, [node]);
    const key = `${node.course_id}\n${node.parent_id || ""}`;
    const siblings = byParent.get(key);
    if (siblings) siblings.push(node);
    else byParent.set(key, [node]);
  });
  byParent.forEach((list) => {
    list.sort((a, b) => (a.kind === "folder" ? 0 : 1) - (b.kind === "folder" ? 0 : 1) || a.name.localeCompare(b.name));
  });
  contentIndex = { source: nodes, byParent, byCourse, byId, trails: new Map() };
  return contentIndex;
}

function nodesForCourses(courses) {
  const index = ensureContentIndex();
  const out = [];
  courses.forEach((course) => {
    const list = index.byCourse.get(course.id);
    if (list) out.push(...list);
  });
  return out;
}

function contentsBody() {
  if (contentsOnlySelected) return selectedContentsView(state.courses || [], state.content_nodes || []);
  const courses = shownCourses();
  const nodes = nodesForCourses(courses);
  const needle = (query.contents || "").trim();
  if (needle) return contentsSearchView(courses, nodes, needle);
  if (!courses.length) return `<p class="empty">No courses in this filter.</p>`;
  const hint = !nodes.length
    ? `<p class="empty">${!state.content_loaded && state.files_indexed ? "Loading saved files…" : state.files_indexed
      ? "No course files were found in this filter."
      : (loading || state.content_indexing) ? "Checking course files. Links will appear here as they become available, before size checking finishes."
      : "File indexing is incomplete. Use Refresh to finish loading your files."}</p>`
    : "";
  if (contentsMode === "columns") return hint + columnsView(courses, nodes);
  return hint + folderView(courses, nodes);
}

function currentFolderNodes(nodes) {
  if (!contentsSearchHere) return nodes;
  const key = contentsPath[contentsPath.length - 1];
  if (!key) return nodes;
  if (key.startsWith("course:")) {
    const courseId = key.slice(7);
    return nodes.filter((node) => node.course_id === courseId);
  }
  const folder = nodes.find((node) => node.id === key);
  if (!folder) return [];
  const allowed = new Set([folder.id]);
  const walk = (parentId) => {
    contentChildren(nodes, folder.course_id, parentId).forEach((node) => {
      allowed.add(node.id);
      if (node.kind === "folder") walk(node.id);
    });
  };
  walk(folder.id);
  return nodes.filter((node) => allowed.has(node.id));
}

function folderNames(node) {
  const index = ensureContentIndex();
  if (index.trails.has(node.id)) return index.trails.get(node.id);
  const names = [];
  let parent = node.parent_id || "";
  const seen = new Set();
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const folder = index.byId.get(parent);
    if (!folder) break;
    names.unshift(folder.name);
    parent = folder.parent_id || "";
  }
  index.trails.set(node.id, names);
  return names;
}

function fileSearchHits(courses,nodes) {
  const names = new Map(courses.map(course => [course.id,course.name]));
  return nodes.map(node => {
    const course = names.get(node.course_id) || node.course_id || "";
    const folders = folderNames(node);
    return {key:node.id, name:node.name, course, course_id:node.course_id, node, folders,
      kind:fileTypeKey(node), path:[course,...folders].filter(Boolean).join(' / ') || 'Courses'};
  });
}

function rankedContents(hits,needle) {
  const index = ensureContentIndex();
  index.search ||= new Map();
  if (state.extension && !index.textRequest) {
    index.textRequest = api('/api/content/search-text').then(entries => {
      if (contentIndex !== index || needsLogin()) return;
      index.text = new Map(entries);
      for (const key of index.text.keys()) index.search.delete(key);
      if (index.text.size && route === '/contents' && query.contents.trim()) paintContentsRoot();
    }).catch(() => { index.textRequest = null; });
  }
  if (index.text) for (const hit of hits) Object.assign(hit,index.text.get(hit.key));
  return WBSearch.rank(hits,needle,index.search);
}

function contentsSearchView(courses, nodes, needle) {
  courses = courses.filter(course => searchCourseAllowed(course.id));
  nodes = nodes.filter(node => searchCourseAllowed(node.course_id));
  const scoped = currentFolderNodes(nodes);
  const courseHits = contentsSearchHere ? [] : courses
    .map((course) => ({
      key: `course:${course.id}`,
      name: course.name,
      url: course.url,
      course: course.name,
      course_id: course.id,
      kind: "folder",
      path: "Courses",
      node: null,
    }));
  const hits = rankedContents(courseHits.concat(fileSearchHits(courses,scoped)),needle);
  return contentsResults(hits, "contents-search", "No contents match this search and course filter.");
}

function contentsResults(hits, key, emptyMessage) {
  const searching = !!query.contents.trim();
  const items = sortSearchHits(hits, searching ? searchSort : contentsSort);
  const toolbar = searching ? `<div class="contents-results-bar">
    <span role="status">${items.length} result${items.length === 1 ? '' : 's'}</span>
    <label>Sort by <select id="contents-sort">${[['relevance','Relevance'],['name','Name'],['course','Course'],['date','Date uploaded'],['type','File type']].map(([value,label]) =>
      `<option value="${value}" ${searchSort.key===value?'selected':''}>${label}</option>`).join('')}</select></label></div>` : '';
  if (!items.length) return toolbar + `<p class="empty">${escapeHtml(emptyMessage)}</p>`;
  const size = CONTENTS_PAGE_SIZE;
  const page = Math.min(pages[key] || 0, Math.max(0, Math.ceil(items.length / size) - 1));
  pages[key] = page;
  const shown = items.slice(page * size, page * size + size);
  const rows = shown.map((item) => {
    const reveal = item.kind === "folder" ? `data-reveal="${escapeAttr(item.key)}"` : 'data-file-activate';
    const selected = item.node && (item.node.kind === "folder" ? folderSelected(item.node) : contentsSelected.has(item.node.id));
    const check = item.node
      ? `<label data-select="${escapeAttr(item.node.id)}"><input type="checkbox" aria-label="Select ${escapeAttr(item.name)}" ${selected ? "checked" : ""} /></label>`
      : `<span></span>`;
    const icon = item.kind === "folder" ? folderSvg(false) : fileSvg(item.node);
    const openBtn = contentsOpenButton(item.node || item);
    const extRaw = item.node && item.node.kind !== "folder"
      ? String(item.node.extension || "").replace(/^\./, "")
      : "";
    const showExt = extRaw && !item.name.toLowerCase().endsWith(`.${extRaw.toLowerCase()}`);
    const highlight = text => item.terms ? WBSearch.highlight(text,item.terms,escapeHtml) : escapeHtml(text);
    const ext = showExt ? `<span class="muted">.${highlight(extRaw)}</span>` : "";
    return `<div class="file-row ${selected ? "selected" : ""}" ${item.node ? `data-row-id="${escapeAttr(item.node.id)}"` : ""}>
      <span></span>${check}<span ${reveal}>${icon}</span>
      <span class="name stack ${item.kind === "folder" ? "folder" : ""}" ${reveal}>
        ${highlight(item.name)} ${ext}${item.node && item.node.type_label ? `<span class="content-type-label">${escapeHtml(item.node.type_label)}</span>` : ""}
        <span class="path">${highlight(item.path)}${item.matchLabel ? ' · Matched in ' + item.matchLabel.toLowerCase() : ''}</span>
      </span>
      <span class="muted" title="${escapeAttr(item.node ? item.node.size_title || "" : "")}">${item.node && item.node.kind !== "folder" ? escapeHtml(item.node.size_label) : "—"}</span>
      <span class="muted">${item.node ? escapeHtml(item.node.date) : "—"}</span>
      ${openBtn}
    </div>`;
  }).join("");
  return `${toolbar}${pager(key, items.length, page, size)}${fileHeader(true)}${rows}`;
}

function openNotificationContents(id) {
  const notice = visibleNotifications().find(n => n.id === id);
  if (!notice) return;
  const {byId,byCourse,byParent} = ensureContentIndex();
  const course = notice.course_id;
  // File records may be represented only by their attachments in Contents.
  let node = notice.change === 'removed' ? null : byId.get(notice.item_id);
  if (!node && notice.change !== 'removed') {
    const candidates = (byCourse.get(course) || []).filter(n => course + ':' + n.source_id === notice.item_id);
    node = candidates.find(n => n.url === notice.url) || candidates.find(n => n.name === notice.title) || candidates[0];
  }
  let destination = node;
  if (!node) {
    // Walk back to the nearest surviving folder. Never guess among duplicate names.
    destination = notice.folder_ids?.map(key => byId.get(key)).findLast(n => n?.kind === 'folder' && n.course_id === course);
    for (const name of notice.folder_names || []) {
      const siblings = byParent.get(course + '\n' + (destination?.id || '')) || [];
      const matches = siblings.filter(n => n.kind === 'folder' && n.name === name);
      if (matches.length !== 1) break;
      destination = matches[0];
    }
    showToast('This item is no longer available. Showing the nearest saved folder or course.');
  }
  if (query.courses && !shownCourses().some(c => c.id === course)) {
    query.courses = '';
    document.getElementById('course-q').value = '';
  }
  setContentsLocation(destination?.id || 'course:' + course);
  pendingContentsFocus = node && node.kind !== 'folder' ? node.id : '';
  go('/contents');
}

function revealContent(key) {
  setContentsLocation(key);
  paintPage();
}

function setContentsLocation(key) {
  rememberContentsLocation();
  clearTimeout(searchTimer);
  contentsOnlySelected = false;
  contentsSearchHere = false;
  query.contents = "";
  const {byId} = ensureContentIndex();
  const node = byId.get(key);
  if (key.startsWith("course:")) {
    contentsPath = [key];
  } else {
    if (!node) return;
    const chain = [];
    let cursor = node.kind === "folder" ? node.id : (node.parent_id || "");
    const seen = new Set();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      chain.unshift(cursor);
      const folder = byId.get(cursor);
      cursor = folder ? (folder.parent_id || "") : "";
    }
    contentsPath = [`course:${node.course_id}`, ...chain];
  }
  if (contentsMode === 'columns') {
    millerColumns(contentsPath).forEach(([parentKey]) => { delete pages[`contents-col:${parentKey || 'root'}`]; });
  }
  if (node && node.kind !== 'folder') {
    const index = contentChildren(null,node.course_id,node.parent_id).findIndex(n => n.id === key);
    const prefix = contentsMode === 'columns' ? 'contents-col:' : 'contents-folder:';
    pages[prefix + contentsPath.at(-1)] = Math.floor(index / CONTENTS_PAGE_SIZE);
  }
}

function folderView(courses, nodes) {
  const parentKey = contentsPath[contentsPath.length - 1] || null;
  const items = explorerItems(courses, nodes, parentKey);
  if (!items.length) {
    const empty = parentKey == null && !nodes.length
      ? "No course files indexed yet. Use Refresh after signing in."
      : "This folder is empty.";
    return `${breadcrumb(courses, nodes)}${fileHeader()}<p class="empty">${empty}</p>`;
  }
  const key = `contents-folder:${parentKey || "root"}`;
  const size = CONTENTS_PAGE_SIZE;
  const page = Math.min(pages[key] || 0, Math.max(0, Math.ceil(items.length / size) - 1));
  pages[key] = page;
  const shown = items.slice(page * size, page * size + size);
  return `${breadcrumb(courses, nodes)}${pager(key, items.length, page, size)}${fileHeader()}${shown.map((item) => explorerRow(item, parentKey, true)).join("")}`;
}

function columnsView(courses, nodes) {
  const specs = millerColumns(contentsPath);
  const cols = specs.map(([parentKey, selectedKey]) => {
    const items = explorerItems(courses, nodes, parentKey);
    const title = parentKey == null ? "Courses" : pathLabel(courses, nodes, parentKey);
    const key = `contents-col:${parentKey || "root"}`;
    const size = CONTENTS_PAGE_SIZE;
    const selectedIndex = items.findIndex((item) => item.key === selectedKey);
    let page = pages[key] || 0;
    if (!(key in pages) && selectedIndex >= 0) page = Math.floor(selectedIndex / size);
    const pageCount = Math.max(1, Math.ceil(items.length / size));
    page = Math.min(page, pageCount - 1);
    pages[key] = page;
    const shown = items.slice(page * size, page * size + size);
    const body = shown.map((item) => explorerRow(item, parentKey, false, item.key === selectedKey)).join("")
      || `<div class="muted" style="padding:12px">Empty</div>`;
    return `<div class="column"><h4>${escapeHtml(title)}</h4>${pager(key, items.length, page, size)}<div class="body">${body}</div></div>`;
  });
  while (cols.length < 3) cols.push(`<div class="column"></div>`);
  return `${breadcrumb(courses, nodes)}<div class="columns">${cols.join("")}</div>`;
}

function explorerItems(courses, nodes, parentKey) {
  if (parentKey == null) {
    return courses.map((course) => ({
      key: `course:${course.id}`,
      name: course.name,
      url: course.url,
      isFolder: true,
      isCourse: true,
      node: null,
    }));
  }
  if (parentKey.startsWith("course:")) {
    return contentChildren(nodes, parentKey.slice(7), "").map(nodeToItem);
  }
  const folder = nodes.find((node) => node.id === parentKey);
  if (!folder) return [];
  return contentChildren(nodes, folder.course_id, folder.id).map(nodeToItem);
}

function nodeToItem(node) {
  return {
    key: node.id,
    name: node.name,
    isFolder: node.kind === "folder",
    isCourse: false,
    node,
  };
}

function contentsOpenButton(item, current = false) {
  if (!item?.url) return current ? '' : '<span></span>';
  const native = item.url.startsWith(state.base_url + '/');
  const label = native ? 'Open in Blackboard' : 'Open link';
  const title = escapeAttr(`${label}: ${item.name}`);
  return `<button type="button" class="text-btn with-icon contents-native" data-open="${escapeAttr(item.url)}" data-title="${escapeAttr(item.name)}" title="${title}" aria-label="${title}">${openSvg()}${current ? label : ''}</button>`;
}

function explorerRow(item, parentKey, showMeta, highlighted) {
  const selected = item.node && (item.isFolder ? folderSelected(item.node) : contentsSelected.has(item.node.id));
  const cls = [highlighted ? "hi" : "", selected ? "selected" : ""].filter(Boolean).join(" ");
  const open = item.isFolder ? `data-contents-open="${escapeAttr(item.key)}" data-contents-parent="${escapeAttr(parentKey || "")}"` : 'data-file-activate';
  const check = item.isCourse
    ? `<span></span>`
    : `<label data-select="${escapeAttr(item.node ? item.node.id : "")}"><input type="checkbox" ${selected ? "checked" : ""} ${item.node ? "" : "disabled"} /></label>`;
  const icon = item.isFolder ? folderSvg(false) : fileSvg(item.node);
  const meta = showMeta
    ? `<span class="muted" title="${escapeAttr(item.node ? item.node.size_title || "" : "")}">${item.isFolder ? "—" : escapeHtml(item.node ? item.node.size_label : "—")}</span>
       <span class="muted">${item.node ? escapeHtml(item.node.date) : "—"}</span>`
    : "";
  const openBtn = contentsOpenButton(item.node || item);
  return `<div class="file-row ${cls}" ${item.node ? `data-row-id="${escapeAttr(item.node.id)}"` : ""}>
    <span></span>${check}<span ${open}>${icon}</span>
    <${item.isFolder ? 'button type="button"' : 'span'} class="name ${item.isFolder ? "folder folder-link" : ""}" ${open}>${escapeHtml(item.name)}${item.node && item.node.type_label ? `<span class="content-type-label">${escapeHtml(item.node.type_label)}</span>` : ""}</${item.isFolder ? 'button' : 'span'}>
    ${meta}${openBtn}
  </div>`;
}

function fileHeader(search = false) {
  const sort = search && query.contents.trim() ? searchSort : contentsSort;
  const mark = (key, label) => {
    const active = sort.key === key;
    const arrow = active ? (sort.dir > 0 ? " ↑" : " ↓") : "";
    return `<button type="button" data-sort="${key}" aria-label="Sort by ${label}${active ? (sort.dir > 0 ? ", ascending" : ", descending") : ""}">${label}${arrow}</button>`;
  };
  return `<div class="file-header"><span></span><span></span>${mark("type", "Type")}<span>${mark("name", "Name")}${search ? mark("course", "Course") : ""}</span><span>Size</span>${mark("date", "Date uploaded")}<span></span></div>`;
}

function breadcrumb(courses, nodes) {
  const crumbs = [`<button data-crumb="-1">Courses</button>`];
  const key = contentsPath.at(-1);
  const current = key?.startsWith('course:') ? courses.find(course => course.id === key.slice(7)) : nodes.find(node => node.id === key);
  contentsPath.forEach((key, index) => {
    crumbs.push(`<span class="muted">/</span><button data-crumb="${index}">${escapeHtml(pathLabel(courses, nodes, key))}</button>`);
  });
  return `<div class="crumb">
    <button class="outline-btn with-icon" id="contents-up" type="button" aria-label="Up one folder" title="Up one folder" ${contentsPath.length ? "" : "disabled"}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 15 7-7 7 7" /></svg></button>
    ${crumbs.join("")}
    ${contentsOpenButton(current, true)}
  </div>`;
}

function pathLabel(courses, nodes, key) {
  if (key.startsWith("course:")) {
    const course = courses.find((item) => item.id === key.slice(7));
    return course ? course.name : key;
  }
  const node = nodes.find((item) => item.id === key);
  return node ? node.name : key;
}

function contentsOpenFolder(parentKey, childKey) {
  rememberContentsLocation();
  if (!parentKey) {
    contentsPath = [childKey];
    return;
  }
  const index = contentsPath.indexOf(parentKey);
  contentsPath = index >= 0 ? contentsPath.slice(0, index + 1).concat(childKey) : [parentKey, childKey];
}

function rememberContentsLocation() {
  const focused = document.activeElement?.dataset || {};
  const focusAction = ['contentsOpen', 'reveal'].find(key => focused[key]);
  const location = {path:[...contentsPath], mode:contentsMode,
    focus: focusAction ? {action: focusAction, key: focused[focusAction]} : null,
    query:query.contents, onlySelected:contentsOnlySelected, here:contentsSearchHere,
    courseMode:contentsCourseMode, courseIds:[...contentsCourseIds], sort:{...contentsSort}, searchSort:{...searchSort},
    pages:Object.fromEntries(Object.entries(pages).filter(([key]) => key.startsWith('contents-')))};
  if (JSON.stringify(contentsHistory.at(-1)) !== JSON.stringify(location)) contentsHistory.push(location);
  if (contentsHistory.length > 50) contentsHistory.shift();
}

function contentsBack() {
  const leaving = contentsPath.at(-1);
  const previous = contentsHistory.pop();
  if (!previous) return;
  clearTimeout(searchTimer);
  contentsPath = previous.path; contentsMode = previous.mode === 'columns' ? 'columns' : 'folder';
  query.contents = previous.query;
  contentsOnlySelected = previous.onlySelected; contentsSearchHere = previous.here;
  contentsCourseMode = previous.courseMode; contentsCourseIds = new Set(previous.courseIds);
  contentsSort = previous.sort;
  searchSort = previous.searchSort;
  Object.keys(pages).filter(key => key.startsWith('contents-')).forEach(key => { delete pages[key]; });
  Object.assign(pages, previous.pages);
  paintPage();
  focusContentsItem(previous.focus?.key || leaving, previous.focus?.action || 'contentsOpen');
}

function focusContentsItem(key, action = 'contentsOpen') {
  if (!document.querySelectorAll) return;
  const rows = [...document.querySelectorAll('#contents-root button[data-contents-open], #contents-root .name[data-file-activate], #contents-root .name[data-reveal]')];
  const target = rows.find(el => key && el.dataset[action] === key) || rows[0] || document.querySelector('#contents-back');
  if (target) { target.tabIndex = 0; target.focus(); }
}

function millerColumns(path) {
  const n = Math.min(3, path.length + 1);
  const start = path.length + 1 - n;
  const columns = [];
  for (let offset = 0; offset < n; offset += 1) {
    const parentIndex = start + offset - 1;
    const parentKey = parentIndex < 0 ? null : path[parentIndex];
    const selected = start + offset < path.length ? path[start + offset] : null;
    columns.push([parentKey, selected]);
  }
  return columns;
}

function contentChildren(_nodes, courseId, parentId) {
  const index = ensureContentIndex();
  return sortContentList(index.byParent.get(`${courseId}\n${parentId || ""}`) || []);
}

function fileTypeKey(node) {
  if (node && node.kind === "assignment") return "assignment";
  if (!node || node.kind === "folder") return "folder";
  return String(node.extension || node.kind || "file").replace(/^\./, "").toLowerCase();
}

function sortContentList(list) {
  const dir = contentsSort.dir || 1;
  return list.slice().sort((a, b) => {
    const folder = (a.kind === "folder" ? 0 : 1) - (b.kind === "folder" ? 0 : 1);
    if (folder) return folder;
    let cmp = 0;
    if (contentsSort.key === "type") cmp = fileTypeKey(a).localeCompare(fileTypeKey(b));
    else if (contentsSort.key === "date") cmp = (a.date_ts || 0) - (b.date_ts || 0);
    else cmp = (a.name || "").localeCompare(b.name || "");
    if (!cmp) cmp = (a.name || "").localeCompare(b.name || "");
    return cmp * dir;
  });
}

function sortSearchHits(list,sort=contentsSort) {
  const dir = sort.dir || 1;
  return list.slice().sort((a, b) => {
    if (sort.key === 'relevance') return b.score-a.score || a.name.localeCompare(b.name) || a.path.localeCompare(b.path);
    const folder = (a.kind === "folder" ? 0 : 1) - (b.kind === "folder" ? 0 : 1);
    if (folder && !["course", "date"].includes(sort.key)) return folder;
    let cmp = 0;
    if (sort.key === "course") {
      cmp = (a.course || "").localeCompare(b.course || "");
    } else if (sort.key === "type") {
      cmp = String(a.kind || "").localeCompare(String(b.kind || ""));
    } else if (sort.key === "date") {
      cmp = ((a.node && a.node.date_ts) || 0) - ((b.node && b.node.date_ts) || 0);
    } else cmp = (a.name || "").localeCompare(b.name || "");
    if (!cmp) cmp = (a.name || "").localeCompare(b.name || "");
    return cmp * dir;
  });
}

function selectedContentsView(courses, nodes) {
  const picked = selectedContentNodes(nodes);
  const searching = !!query.contents.trim();
  const candidates = fileSearchHits(courses, picked.filter(node => !searching || searchCourseAllowed(node.course_id)));
  const hits = searching ? rankedContents(candidates,query.contents) : candidates;
  const heading = `<h3>Selected items (${picked.length})</h3><p class="muted">Selections from all courses. Selected folders include their downloadable files. Uncheck an item to remove it.</p>`;
  return heading + contentsResults(hits, "contents-selected", picked.length
    ? "No selected items match this search and course filter."
    : "Nothing is selected. Select files or folders in Folder or Columns view.");
}

function selectedContentNodes(nodes = (state && state.content_nodes) || []) {
  return nodes.filter(node => node.kind === "folder" ? folderSelected(node) : contentsSelected.has(node.id));
}

function descendantFiles(folder) {
  const nodes = state.content_nodes || [];
  const found = [];
  const walk = (parentId) => {
    contentChildren(nodes, folder.course_id, parentId).forEach((node) => {
      if (node.kind === "folder") walk(node.id);
      else if (node.kind !== "assignment") found.push(node);
    });
  };
  walk(folder.id);
  return found;
}

function folderSelected(folder) {
  if (contentsFolders.has(folder.id)) return true;
  const files = descendantFiles(folder);
  return files.length > 0 && files.every((node) => contentsSelected.has(node.id));
}

function toggleContentSelected(id, checked) {
  const node = ensureContentIndex().byId.get(id);
  if (!node) return;
  if (node.kind === "folder") {
    if (checked) contentsFolders.add(node.id);
    else contentsFolders.delete(node.id);
  }
  const targets = node.kind === "folder" ? descendantFiles(node) : [node];
  targets.forEach((item) => {
    if (checked) contentsSelected.add(item.id);
    else contentsSelected.delete(item.id);
  });
  if (!checked) {
    contentsFolders.forEach((folderId) => {
      const folder = ensureContentIndex().byId.get(folderId);
      if (node.kind === "folder" && folder && folder.course_id === node.course_id) {
        let parent = folder.parent_id;
        const seen = new Set();
        while (parent && !seen.has(parent)) {
          if (parent === node.id) { contentsFolders.delete(folderId); break; }
          seen.add(parent);
          parent = ensureContentIndex().byId.get(parent)?.parent_id;
        }
      }
      if (folder && !descendantFiles(folder).every(item => contentsSelected.has(item.id))) contentsFolders.delete(folderId);
    });
  }
}

function selectContentsRange(fromId, toId) {
  const rows = [...document.querySelectorAll("#contents-root .file-row[data-row-id]")];
  const ids = rows.map((row) => row.dataset.rowId);
  let start = ids.indexOf(fromId);
  let end = ids.indexOf(toId);
  if (end < 0) return;
  if (start < 0) start = end;
  const [left, right] = start < end ? [start, end] : [end, start];
  contentsSelected.clear();
  contentsFolders.clear();
  for (let index = left; index <= right; index += 1) toggleContentSelected(ids[index], true);
  contentsAnchor = toId;
  refreshContentsSelection();
}

function hasDownloadSelection() {
  return contentsFolders.size > 0 || ((state && state.content_nodes) || []).some(node => contentsSelected.has(node.id) && node.kind !== "assignment");
}

function contentsSelectionSummary() {
  const selected = selectedContentNodes();
  const folders = selected.filter(node => node.kind === "folder").length;
  return selected.length ? `${selected.length - folders} files or links, ${folders} folders selected`
    : "Select files or folders to download or open. Shift-click or drag to select a section.";
}

function refreshContentsSelection() {
  paintContentsRoot();
  const note = document.getElementById("contents-note");
  if (note) {
    note.textContent = contentsNote || contentsSelectionSummary();
  }
  ["contents-download", "contents-open-selected"].forEach((id) => {
    const button = document.getElementById(id);
    if (button) button.disabled = id === "contents-download"
      ? !hasDownloadSelection()
      : contentsSelected.size === 0;
  });
}

function activateContentsFile(target) {
  const row = target.closest('#contents-root .file-row[data-row-id]');
  if (!row) return;
  const node = (state.content_nodes || []).find(item => item.id === row.dataset.rowId);
  if (node && node.kind !== 'folder') openUrl(node.url, node.name, node.id);
}

function onContentsDoubleClick(event) {
  if (route !== '/contents' || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  if (!event.target.closest || event.target.closest('button, input, label, a')) return;
  activateContentsFile(event.target);
}

function onContentsPointerDown(event) {
  if (route !== "/contents" || event.button !== 0) return;
  const row = event.target.closest && event.target.closest("#contents-root .file-row[data-row-id]");
  if (!row) return;
  if (event.shiftKey) {
    event.preventDefault();
    selectContentsRange(contentsAnchor || row.dataset.rowId, row.dataset.rowId);
    contentsDrag = null;
    return;
  }
  if (event.target.closest("button, input, a")) return;
  contentsDrag = {
    x: event.clientX,
    y: event.clientY,
    moved: false,
    additive: false,
  };
}

function onContentsPointerMove(event) {
  if (!contentsDrag) return;
  const dx = event.clientX - contentsDrag.x;
  const dy = event.clientY - contentsDrag.y;
  if (!contentsDrag.moved && dx * dx + dy * dy < 25) return;
  contentsDrag.moved = true;
  paintContentsMarquee(contentsDrag.x, contentsDrag.y, event.clientX, event.clientY);
}

function onContentsPointerUp(event) {
  if (!contentsDrag) return;
  const drag = contentsDrag;
  contentsDrag = null;
  const box = document.getElementById("contents-marquee");
  if (box) box.remove();
  if (!drag.moved) return;
  const left = Math.min(drag.x, event.clientX);
  const right = Math.max(drag.x, event.clientX);
  const top = Math.min(drag.y, event.clientY);
  const bottom = Math.max(drag.y, event.clientY);
  const hits = [...document.querySelectorAll("#contents-root .file-row[data-row-id]")].filter((row) => {
    const rect = row.getBoundingClientRect();
    return rect.right >= left && rect.left <= right && rect.bottom >= top && rect.top <= bottom;
  }).map((row) => row.dataset.rowId);
  if (!drag.additive) {
    contentsSelected.clear();
    contentsFolders.clear();
  }
  hits.forEach((id) => toggleContentSelected(id, true));
  if (hits.length) contentsAnchor = hits[hits.length - 1];
  refreshContentsSelection();
}

function paintContentsMarquee(x1, y1, x2, y2) {
  let box = document.getElementById("contents-marquee");
  if (!box) {
    box = document.createElement("div");
    box.id = "contents-marquee";
    document.body.appendChild(box);
  }
  box.style.left = `${Math.min(x1, x2)}px`;
  box.style.top = `${Math.min(y1, y2)}px`;
  box.style.width = `${Math.abs(x2 - x1)}px`;
  box.style.height = `${Math.abs(y2 - y1)}px`;
}

let storageInfo = null, storageConfirm = '';
function storageView() {
  return `<div class="card"><h3>Local account storage</h3>
    <p>Course caches are readable JSON, including backup copies. Passwords and Google tokens use OS protection. Browser sessions and downloaded files are managed separately; use Sign out to clear the current session.</p>
    <button class="outline-btn" id="inspect-storage">Inspect storage</button>
    ${(storageInfo?.profiles || []).map(profile => `<details><summary>${profile.current ? 'Current account' : profile.id === 'signed-out' ? 'Signed-out preferences' : 'Account '+escapeHtml(profile.id.slice(0,8))}</summary>
      ${profile.categories.map(row => `<p>${escapeHtml(row.label)}: ${(row.bytes / 1024).toFixed(1)} KB · ${row.updated ? 'Updated '+escapeHtml(new Date(row.updated).toLocaleString()) : 'Not stored'}</p>`).join('')}
      <button class="outline-btn" data-clear-storage="${escapeAttr(profile.id)}" ${loading ? 'disabled' : ''}>Clear cached course data</button></details>`).join('')}
    ${storageConfirm ? '<div role="alert"><p>Remove this account’s saved courses, grades, offline dashboard and file index, including backups? The next refresh rebuilds them. Preferences, sign-in credentials and files in Downloads remain.</p><button class="fill-btn danger" id="confirm-clear-storage">Confirm clear</button><button class="text-btn" id="cancel-clear-storage">Cancel</button></div>' : ''}
  </div>`;
}

function refreshMetricsView() {
  const job = state.job || {}, times = job.timings || {}, metrics = job.metrics || {};
  const savedFiles = state.content_health?.stats?.reused && state.content_nodes?.some(node => node.kind === 'file');
  const fileTime = times.first_file != null ? times.first_file + ' s' : savedFiles ? 'from cache' : '—';
  const fallbackCount = state.extension && job.links_checked
    ? state.assignments.filter(item => item.grade_fallback).length : 0;
  if (!Object.keys(times).length) return '';
  return `<details id="refresh-measurements" data-keep-open class="card"><summary>Last refresh measurements</summary>
    ${state.extension ? `<p>First assignment ${times.first_assignment != null ? times.first_assignment + ' s' : '—'} · First file link ${fileTime}</p>` : ''}
    <p>Deadlines checked ${times.deadlines ?? '—'} s · Links checked ${times.file_links ?? '—'} s${times.links_displayed != null ? ` · Links displayed ${times.links_displayed} s` : ''} · Total ${times.complete ?? times.elapsed ?? '—'} s</p>
    ${state.extension && times.last_course_wait != null ? `<p>Time waiting for the last course · ${times.last_course_wait} s</p>` : ''}
    ${state.extension && metrics.stalled_link_retry ? '<p>WhiteBoard retried one unanswered link request early.</p>' : ''}
    ${state.extension ? `<p>${job.writes || 0} local saves · Up to ${metrics.peak || 0} simultaneous requests · ${metrics.bulk_files || 0} file IDs verified from native metadata · ${metrics.folder_items || 0} items checked through folder listings</p>
      ${fallbackCount ? `<p>${fallbackCount} calendar entries open course grades because no matching activity link was available.</p>` : ''}
      ${state.content_health?.courses?.length || state.errors?.calendar ? '<p>Some links could not be verified. See refresh coverage in Contents.</p>' : ''}` : ''}
    <p>${metrics.requests || 0} requests · ${metrics.cache_hits || 0} reused responses within this refresh. Each category sums the time spent on requests that can run in parallel.</p>
    ${Object.entries(metrics.classes || {}).map(([name,row]) => `<p>${escapeHtml(name.replaceAll('_',' '))}: ${row.requests} requests, ${row.retries} retries, ${row.failures} failed, ${row.repeated_urls} repeated, ${(row.elapsed_ms/1000).toFixed(2)} s</p>`).join('')}
  </details>`;
}

function settingsView() {
  const colors = state.deadline_colors || {};
  const swatches = Object.entries({ overdue: "Overdue", today: "Due today", soon: "Within 3 days", week: "This week", later: "Later" })
    .map(([key, label]) => `<div class="row">
      <span class="color-dot" style="border:4px solid ${colors[key]}"></span>
      <span style="width:130px">${label}</span>
      <span class="muted">${colors[key] || ""}</span>
      <button class="text-btn" data-deadline-color="${key}" data-deadline-label="${escapeAttr(label)}" data-deadline-current="${escapeAttr(colors[key] || "")}">Change</button>
    </div>`).join("");
  const google = state.google || {};
  const signed = google.signed_in;
  const who = signed && google.email ? `Signed in as ${google.email}` : signed ? "Signed in to Google." : "Not signed in.";
  const courseColors = state.courses.map((course) => `<div class="card">
    <div class="row">
      <span class="color-dot" style="background:${course.fill};border:3px solid ${course.ink}"></span>
      <span style="flex:1">${escapeHtml(course.name)}</span>
      <button class="text-btn" data-course-color="${escapeAttr(course.id)}" data-course-name="${escapeAttr(course.name)}" data-course-current="${escapeAttr(course.ink)}">Change</button>
      ${course.custom ? `<button class="text-btn" data-reset-course="${escapeAttr(course.id)}">Reset</button>` : ""}
    </div>
  </div>`).join("") || `<div class="card"><p class="muted">Sign in and refresh to choose course colors.</p></div>`;
  return `<h2>Settings</h2><p class="muted">WhiteBoard ${escapeHtml((state.build || {}).version || "")} · Build ${escapeHtml((state.build || {}).revision || "development")} · ${escapeHtml((state.build || {}).platform || "source")}</p><h3>Account</h3>
    <div class="card">
      <label>Blackboard base URL</label>
      <input class="settings-input" type="text" value="${escapeAttr(state.base_url || "")}" readonly />
      <p class="muted">${escapeHtml(state.fetched_at)}</p>
    </div>
    <p class="muted">This app is for your own account only. Course materials stay on Blackboard; do not republish them.</p>
    <h2 style="font-size:20px">Google Calendar</h2>
    <div class="card">
      <p class="muted">Sign in once. After each refresh, WhiteBoard updates a calendar named WhiteBoard. Finished work is removed. Google has to be reachable from this computer.</p>
      <label class="row"><input id="google-sync-enabled" type="checkbox" ${google.sync_enabled ? "checked" : ""}/> Update the WhiteBoard calendar after each refresh</label>
      <div class="row">
        <button class="fill-btn" id="google-signin" ${state.google_busy ? "disabled" : ""}>Sign in to Google</button>
        ${state.google_signing_in ? '<button class="outline-btn" id="google-cancel">Cancel sign-in</button>' : ''}
        <button class="outline-btn" id="google-sync" ${state.google_busy || !signed ? "disabled" : ""}>Sync now</button>
        <button class="text-btn" id="google-signout" ${!signed || state.google_busy ? "disabled" : ""}>Sign out</button>
      </div>
      <p class="muted">${escapeHtml(who)}</p>
      ${google.status ? `<p class="muted">${escapeHtml(google.status)}</p>` : ""}
    </div>
    <h2>Appearance</h2>
    <h2 style="font-size:20px">Font</h2>
    <div class="card">
      <p class="muted">Use your system font or an available typeface.</p>
      <select id="ui-font">
        ${UI_FONT_LABELS.filter(([id])=>id === "system" || document.fonts.check("12px " + UI_FONTS[id].split(",")[0])).map(([id, label]) => `<option value="${id}" ${id === (state.ui_font || "system") ? "selected" : ""}>${label}</option>`).join("")}
      </select>
    </div>
    <h2 style="font-size:20px">Opening pages</h2>
    <div class="card">
      <p class="muted">Automatic opens your regular Chrome browser first, then Edge on Windows or Safari on macOS. If neither browser can open the page, WhiteBoard uses its built-in viewer.</p>
      <select id="page-opener">
        ${PAGE_OPENERS.map(([id, label]) => `<option value="${id}" ${id === (state.page_opener || "auto") ? "selected" : ""}>${label}</option>`).join("")}
      </select>
      <p class="muted">Blackboard checks your browser session before opening the requested page. If signed out, sign in there and Blackboard continues automatically. Built-in display shares WhiteBoard's school session.</p>
    </div>
    <h2 style="font-size:20px">Lists</h2>
    <div class="card">
      <p class="muted">How many items to show at once on assignments, grades, and the calendar. Contents shows up to 100 rows per page in each list.</p>
      <select id="page-size">
        ${[10, 20, 50].map((size) => `<option value="${size}" ${size === pageSize ? "selected" : ""}>Show ${size} at once</option>`).join("")}
      </select>
      <p style="color:${pageSize > 20 ? "var(--warn)" : "var(--muted)"};font-weight:${pageSize > 20 ? 600 : 400}">More than 20 items on one page can make the app lag.</p>
    </div>
    <h2 style="font-size:20px">Colors</h2>
    <div class="card"><p class="muted">Borders show how close a deadline is. Fills show which course an item belongs to.</p>${swatches}
      <button class="text-btn" id="reset-deadline-colors">Reset deadline colors</button></div>
    <details id="course-colors" data-keep-open class="card"><summary>Course colors (${state.courses.length})</summary><p class="muted">Choose a course color.</p>${courseColors}</details>
    ${state.courses.some((course) => course.custom) ? '<button class="text-btn" id="reset-course-colors">Reset course colors</button>' : ""}
    <h3>Storage and refresh</h3><div class="card"><p>Saved data stays on this computer. Sign out to choose whether to keep an offline dashboard and a file index for faster next sign-in. Clear both choices to remove both copies.</p><p class="muted">Refresh loads deadlines first, then grades and files. Unchanged files reuse saved details. Unchanged revisions stay cached across days. Full refresh rechecks all file details. A failed refresh preserves the previous saved copy.</p><button class="outline-btn" id="full-refresh" ${loading ? "disabled" : ""}>Full refresh</button></div>
    <label class="row"><input id="motion-effects" type="checkbox" ${state.motion_effects ? "checked" : ""}/>Enable decorative ripple effects</label>
    ${storageView()}
    ${refreshMetricsView()}
    ${colorDialog ? colorModal() : ""}
`;
}

function assignCard(item, withActions) {
  const dest = item.assignment_id || item.id;
  const submitted = item.status === "submitted" || !!item.finished;
  const extra = [item.kind === "other" ? "event" : "", submitted || item.finished ? "dimmed" : ""].filter(Boolean).join(" ");
  const kind = item.classification_pending ? "Checking type" : item.manual ? "Done locally" : submitted ? "Submitted on Blackboard" : item.kind || item.status || "";
  const background = submitted ? "#e2e8f0" : (item.kind === "other" ? "" : item.fill);
  const check = withActions && selectMode
    ? `<input class="assign-check" type="checkbox" data-assign-select="${escapeAttr(item.id)}" ${selectedAssignments.has(item.id) ? "checked" : ""} />`
    : "";
  const open = item.url
    ? actionButton(`data-open="${escapeAttr(item.url)}" data-title="${escapeAttr(item.title || "")}" data-id="${escapeAttr(item.id || "")}"`, item.grade_fallback ? "Open course grades" : "Open", "open")
    : "";
  let actions = "";
  if (withActions && route === "/ignored") {
    actions = `${open}${actionButton(`data-assign-restore="${escapeAttr(item.id)}"`, "Restore", "restore")}`;
  } else if (withActions && item.kind !== "other" && !item.classification_pending) {
    const mark = submitted
      ? (item.manual ? actionButton(`data-assign-undo="${escapeAttr(item.id)}"`, "Undo", "undo") : "")
      : actionButton(`data-assign-mark="${escapeAttr(item.id)}"`, "Mark done in WhiteBoard", "submitted", "mark-btn");
    actions = `${mark}${open}${actionButton(`data-assign-ignore="${escapeAttr(item.id)}"`, "Ignore", "ignore")}`;
  }
  const timing = item.kind === "other"
    ? `<div class="countdown" data-event="1" data-due="${item.ts || 0}">${escapeHtml(formatCountdown(item.ts, true))}</div>`
    : submitted
    ? `<div class="countdown submitted" data-due="${item.ts || 0}" data-submitted="1" data-submitted-at="${item.submitted_ts || 0}" data-local="${item.manual ? "1" : "0"}">${escapeHtml(submittedTiming(item.ts || 0, item.submitted_ts || 0, item.manual))}</div>`
    : `<div class="countdown" data-due="${item.ts || 0}" style="color:var(--text)">${escapeHtml(item.countdown || formatCountdown(item.ts || 0))}</div>`;
  return `<article class="assign ${extra}" style="border-color:${submitted ? "#94a3b8" : item.border};background:${background}" ${item.kind === "other" ? `data-open="${escapeAttr(item.url || "")}"` : `data-go="/assignments/${encodeURIComponent(dest)}"`}>
    <div class="assign-copy">
      ${check}
      <div class="assign-main"><strong>${escapeHtml(item.title)}</strong><div class="assign-when">${escapeHtml(item.when || "")} · ${escapeHtml(item.course || "")}</div></div>
    </div>
    <div class="assign-meta">
      ${timing}
      <span class="chip ${kind}">${escapeHtml(kind)}</span>
      <div class="row">${actions}</div>
    </div>
  </article>`;
}

function gradeCard(grade) {
  const button = grade.note ? `<button class="text-btn" data-feedback="${escapeAttr(grade.id)}">View feedback</button>` : "";
  const open = grade.url ? `<button class="text-btn with-icon" type="button" data-open="${escapeAttr(grade.url)}" data-title="${escapeAttr(grade.title)}" aria-label="${escapeAttr((grade.open_label || 'Open in Blackboard') + ': ' + grade.title)}">${openSvg()}<span>${escapeHtml(grade.open_label || "Open in Blackboard")}</span></button>` : "";
  return `<tr class="grade-row">
    <td><strong>${escapeHtml(grade.title)}</strong></td>
    <td><button class="grade-course-link" type="button" data-go="/courses/${encodeURIComponent(grade.course_id)}">${escapeHtml(grade.course)}</button></td>
    <td>${escapeHtml(grade.deadline || 'Deadline unavailable')}</td><td>${escapeHtml(grade.due || 'Posted date unavailable')}</td>
    <td class="grade-score"><strong>${escapeHtml(grade.label)}</strong></td><td>${escapeHtml(grade.grade_status || 'Graded')}</td>
    <td><span class="grade-feedback" title="${escapeAttr(grade.note || '')}">${escapeHtml(grade.note || '—')}</span><div class="grade-actions">${button}</div></td>
    <td class="grade-actions">${open}</td>
  </tr>`;
}

function folder(key, title, items, renderItem) {
  const open = openFolders[key];
  const body = open ? paged(key, items, renderItem) : "";
  return `<section class="folder"><button data-folder="${key}">${title} · ${items.length}</button><div class="body">${body}</div></section>`;
}

function paged(key, items, renderItem) {
  const size = pageSize;
  const page = Math.min(pages[key] || 0, Math.max(0, Math.ceil(items.length / size) - 1));
  pages[key] = page;
  const slice = items.slice(page * size, page * size + size);
  const cards = slice.map(renderItem).join("") || `<p class="muted">Nothing in this list.</p>`;
  return pager(key, items.length, page, size) + cards;
}

function pager(key, total, page, size) {
  if (total <= size) return "";
  const start = page * size + 1;
  const end = Math.min(total, page * size + size);
  return `<div class="pager">
    <button class="outline-btn" data-page="${key}:-1" ${page === 0 ? "disabled" : ""}>Previous</button>
    <span class="muted">${start}–${end} of ${total}</span>
    <button class="outline-btn" data-page="${key}:1" ${end >= total ? "disabled" : ""}>Next</button>
  </div>`;
}

function searchBox(key, hint) {
  return `<input class="search" id="list-search" data-key="${key}" placeholder="${hint}" value="${escapeAttr(query[key] || "")}" />`;
}

function legend() {
  const colors = state.deadline_colors || {};
  const bits = [["overdue", "Overdue"], ["today", "Due today"], ["soon", "3 days"], ["week", "This week"], ["later", "Later"]]
    .map(([key, label]) => `<span class="row"><span class="swatch" style="border-color:${colors[key]}"></span>${label}</span>`).join("");
  return `<div class="legend"><span>Border: deadline</span>${bits}<span>Fill: course</span>
    <span class="row"><span class="swatch" style="border-color:var(--event);background:var(--event-bg)"></span>Event</span></div>`;
}

function errorBanners() {
  const labels = {
    harvest: "Could not read Ultra pages",
    profile: "Could not load your profile",
    calendar: "Couldn't load deadlines",
    grades: "Some grades are unavailable",
    courses: "Couldn't load courses",
    refresh: "Refresh failed",
    files: "Some files could not be loaded",
    network: "Refresh was incomplete",
    storage: "Saved data recovery",
    indexing: "File indexing is incomplete",
  };
  return Object.entries(labels).map(([key, label]) => {
    const text = (state.errors || {})[key];
    return text ? `<div class="banner">${escapeHtml(label)}: ${escapeHtml(text)}</div>` : "";
  }).join("");
}

function ringSvg(percent) {
  const radius = 30;
  const circ = 2 * Math.PI * radius;
  const target = circ * (1 - Math.max(0, Math.min(100, percent)) / 100);
  return `<svg class="ring" viewBox="0 0 76 76">
    <circle cx="38" cy="38" r="${radius}" fill="none" stroke="#e2e8f0" stroke-width="7"></circle>
    <circle class="value" data-ring="${target}" data-circ="${circ}" cx="38" cy="38" r="${radius}" fill="none" stroke="#2563eb" stroke-width="7"
      stroke-linecap="round" stroke-dasharray="${circ}" stroke-dashoffset="${circ}" transform="rotate(-90 38 38)"></circle>
    <text x="38" y="42" text-anchor="middle" font-size="13" font-weight="700" fill="#0f172a">${Math.round(percent)}%</text>
  </svg>`;
}

function gradeMeter(line) {
  const key = JSON.stringify([state.base_url, state.username, line.id]);
  const target = Math.max(0, Math.min(100, Number(line.percent) || 0));
  const now = performance.now();
  let meter = gradeMeters.get(key);
  if (!meter) {
    // Cached grades should be visible immediately on the first visit, too.
    meter = { value: target, target, end: now };
    gradeMeters.set(key, meter);
  }
  if (now >= meter.end) meter.value = meter.target;
  if (target !== meter.target) {
    meter.target = target;
    meter.end = now + 900;
  }
  const remaining = Math.max(0, meter.end - now);
  return `<div class="bar"><span data-grade-meter="${escapeAttr(key)}" data-bar="${target}" style="background:${line.ink};width:${meter.value}%;transition-duration:${remaining}ms;transition-timing-function:linear"></span></div>`;
}

function animateMeters() {
  // Paint preserved widths before transitioning to new values. Capture these nodes
  // so a callback from an older render cannot restart a newer render's meters.
  const bars = [...document.querySelectorAll('[data-bar]')];
  const rings = [...document.querySelectorAll('[data-ring]')];
  requestAnimationFrame(() => requestAnimationFrame(() => {
    bars.filter(bar => bar.isConnected).forEach((bar) => {
      bar.style.width = `${Math.max(0, Math.min(100, Number(bar.dataset.bar) || 0))}%`;
    });
    rings.filter(ring => ring.isConnected).forEach((ring) => {
      ring.style.strokeDashoffset = ring.dataset.ring;
    });
  }));
}

function feedbackModal() {
  return `<div class="modal-back"><div class="modal" role="dialog" aria-modal="true">
    <h3>${escapeHtml(feedback.title)}</h3>
    <p class="muted">${escapeHtml(feedback.course)}</p>
    <p><strong>${escapeHtml(feedback.label)}</strong></p>
    <p>${escapeHtml(feedback.note)}</p>
    <button class="outline-btn" id="close-feedback">Close</button>
  </div></div>`;
}

function viewerView() {
  return `<div class="viewer">
    <div class="chrome">
      <button class="outline-btn" id="viewer-back">Back</button>
      <div class="url">${escapeHtml(viewer)}</div>
      <button class="fill-btn pill" id="viewer-home">WhiteBoard</button>
    </div>
    <iframe src="${escapeAttr(viewer)}" style="flex:1;border:0"></iframe>
  </div>`;
}

async function openUrl(url, title, id) {
  if (!url && !id) return;
  const request = { url: url || "", title: title || "", id: id || "" };
  const generation = pollGen;
  try {
    const result = await api("/api/open", request);
    if (generation !== pollGen) return;
    if (result && result.ok === false) throw new Error(result.message || "Could not open that page.");
    if (result && result.message) {
      contentsNote = result.message;
      showToast(result.message);
      const note = document.getElementById("contents-note");
      if (note) note.textContent = contentsNote;
    }
  } catch (error) {
    contentsNote = (error && error.message) || "Could not open that page.";
    showToast(contentsNote);
    const note = document.getElementById("contents-note");
    if (note) note.textContent = contentsNote;
  }
}

function showDownloadProgress(message) {
  const banner = document.getElementById("download-banner");
  if (!banner) return;
  banner.hidden = false;
  const id = message.id || "main";
  let row = banner.querySelector(`[data-progress="${CSS.escape(id)}"]`);
  if (!row) {
    row = document.createElement("div");
    row.dataset.progress = id;
    row.className = "download-row";
    row.innerHTML = `<div class="zip-label"></div><div class="load-track"><span></span></div><button id="cancel-download" class="text-btn">Cancel download</button>`;
    banner.appendChild(row);
  }
  const label = row.querySelector(".zip-label");
  const fill = row.querySelector("span");
  const percent = Math.max(0, Math.min(100, Math.round((message.percent || 0) * 100)));
  const phase = message.phase || "Downloading";
  if (label) label.textContent = message.done ? `${message.name || "Download"} finished.` : `${phase} ${message.name || "files"}…`;
  if (fill) fill.style.width = `${Math.max(percent, 4)}%`;
  if (message.done) {
    setTimeout(() => {
      row.remove();
      if (!banner.querySelector("[data-progress]")) banner.hidden = true;
    }, 1600);
  }
}

async function downloadSelected() {
  const ids = [...contentsSelected];
  const folders = [...contentsFolders];
  if (!ids.length && !folders.length) return;
  contentsNote = "Downloading…";
  const note = document.getElementById("contents-note");
  if (note) note.textContent = contentsNote;
  showDownloadProgress({ name: "files", percent: 0.02, done: false });
  const button = document.getElementById("contents-download");
  if (button) button.disabled = true;
  try {
    const result = await api("/api/download", { ids, folders });
    contentsNote = (result && result.message) || "Download finished.";
  } catch (error) {
    contentsNote = (error && error.message) || "Download failed.";
  }
  if (note) note.textContent = contentsNote;
  if (button) button.disabled = contentsSelected.size === 0;
}

function topOf(path) {
  if (path.startsWith("/courses")) return "/home";
  if (path.startsWith("/assignments")) return "/assignments";
  return path;
}

function actionButton(attrs, label, icon, extraClass) {
  const cls = extraClass ? ` ${extraClass}` : "";
  return `<button class="outline-btn with-icon${cls}" type="button" title="${escapeAttr(label)}" ${attrs}>${actionIcon(icon)}<span>${label}</span></button>`;
}

function actionIcon(name) {
  const icons = {
    open: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M8 5H5v14h14v-3"/><path d="M11 13 19 5"/><path d="M13 5h6v6"/></svg>`,
    submitted: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="8"/><path d="M8.5 12.2 11 14.7 15.8 9.5"/></svg>`,
    ignore: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 5l18 14M10.5 10.7A3 3 0 0 0 13.3 13.5M9.9 6.1A10 10 0 0 1 12 5.8c5 0 8.5 4.2 9.4 5.4a1.3 1.3 0 0 1 0 1.6 12 12 0 0 1-3.2 3.1M6.2 8.3A12 12 0 0 0 2.6 12.8a1.3 1.3 0 0 0 0 1.6C3.5 15.6 7 19.8 12 19.8c1.2 0 2.3-.2 3.4-.6"/></svg>`,
    undo: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M8 7H4v4"/><path d="M5 10a7 7 0 1 1-1 4"/></svg>`,
    restore: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M2.5 12S6 6.8 12 6.8 21.5 12 21.5 12 18 17.2 12 17.2 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.4"/></svg>`,
  };
  return icons[name] || "";
}

function navIcon(name) {
  const icons = {
    home: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1z"/></svg>`,
    assignment: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="6" y="3.5" width="12" height="17" rx="2"/><path d="M9 3.5h6v3H9zM8 11h8M8 15h6"/></svg>`,
    "turned-in": `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="6" y="3.5" width="12" height="17" rx="2"/><path d="M9 3.5h6v3H9zM8.5 13.2l2.2 2.2 4.8-4.8"/></svg>`,
    hidden: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 5l18 14M10.5 10.7A3 3 0 0 0 13.3 13.5M9.9 6.1A10 10 0 0 1 12 5.8c5 0 8.5 4.2 9.4 5.4a1.3 1.3 0 0 1 0 1.6 12 12 0 0 1-3.2 3.1M6.2 8.3A12 12 0 0 0 2.6 12.8a1.3 1.3 0 0 0 0 1.6C3.5 15.6 7 19.8 12 19.8c1.2 0 2.3-.2 3.4-.6"/></svg>`,
    grade: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="m12 3.8 2.3 4.7 5.2.8-3.8 3.6.9 5.2L12 15.7 7.4 18.1l.9-5.2-3.8-3.6 5.2-.8z"/></svg>`,
    folder: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 7.5h6l2 2H20v9.2a1.3 1.3 0 0 1-1.3 1.3H5.3A1.3 1.3 0 0 1 4 18.7z"/></svg>`,
    calendar: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M8 3.5v3M16 3.5v3M4 10h16"/></svg>`,
    settings: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="3"/><path d="M19.4 13a7.8 7.8 0 0 0 .1-2l2-1.2-2-3.4-2.2.6a8 8 0 0 0-1.7-1L15.2 3h-6.4l-.4 2.8a8 8 0 0 0-1.7 1L4.5 6.4l-2 3.4 2 1.2a7.8 7.8 0 0 0 0 2l-2 1.2 2 3.4 2.2-.6a8 8 0 0 0 1.7 1l.4 2.8h6.4l.4-2.8a8 8 0 0 0 1.7-1l2.2.6 2-3.4z"/></svg>`,
  };
  return icons[name] || "";
}

function folderSvg(open) {
  return open
    ? `<svg class="file-icon folder" viewBox="0 0 24 24" fill="currentColor"><path d="M3 7h6l2 2h10v10H3z"/></svg>`
    : `<svg class="file-icon folder" viewBox="0 0 24 24" fill="currentColor"><path d="M3 6h7l2 2h9v11H3z"/></svg>`;
}

function fileTypeClass(node) {
  const ext = String((node && node.extension) || "").replace(/^\./, "").toLowerCase();
  const name = String((node && node.name) || "").toLowerCase();
  const kind = ext || (name.includes(".") ? name.split(".").pop() : "");
  if (kind === "ppt" || kind === "pptx") return "type-ppt";
  if (kind === "pdf") return "type-pdf";
  if (kind === "doc" || kind === "docx") return "type-word";
  if (kind === "xls" || kind === "xlsx" || kind === "csv") return "type-excel";
  if (kind === "mp3") return "type-audio";
  if (kind === "mp4" || kind === "m4v") return "type-video";
  return "type-other";
}

function fileSvg(node) {
  if (node && node.kind === "assignment") return `<svg class="file-icon type-assignment" role="img" aria-label="Assignment link" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V2h6v2M8 10l2 2 4-4M8 16h8"/></svg>`;
  if (node && node.kind === "link") return `<svg class="file-icon type-other" role="img" aria-label="Page link" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="m10 13 4-4M8 15l-2 2a3 3 0 0 1-4-4l4-4a3 3 0 0 1 4 0M14 9l2-2a3 3 0 0 1 4 4l-4 4a3 3 0 0 1-4 0"/></svg>`;
  const type = fileTypeClass(node);
  const common = `class="file-icon ${type}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"`;
  if (type === "type-ppt") {
    return `<svg ${common}><rect x="4" y="5" width="16" height="12" rx="1.5"/><path d="M8 17v2h8v-2M10 9h4M10 12h3"/></svg>`;
  }
  if (type === "type-pdf") {
    return `<svg ${common}><path d="M7 3.5h7l5 5V20a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4.5A1 1 0 0 1 7 3.5z"/><path d="M14 3.5V9h5M8 14h2.2a1.4 1.4 0 0 0 0-2.8H8V16"/></svg>`;
  }
  if (type === "type-word") {
    return `<svg ${common}><path d="M7 3.5h7l5 5V20a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4.5A1 1 0 0 1 7 3.5z"/><path d="M14 3.5V9h5M8 13h8M8 16h6"/></svg>`;
  }
  if (type === "type-excel") {
    return `<svg ${common}><rect x="4" y="4" width="16" height="16" rx="1.5"/><path d="M4 10h16M4 15h16M10 4v16M15 4v16"/></svg>`;
  }
  if (type === "type-audio") {
    return `<svg ${common}><path d="M9 17a2.5 2.5 0 1 1-2-2.45V6.5l10-2v8.2"/><circle cx="17" cy="13.5" r="2.5"/></svg>`;
  }
  if (type === "type-video") {
    return `<svg ${common}><rect x="3" y="6" width="13" height="12" rx="1.5"/><path d="M16 10.5 21 8v8l-5-2.5z"/></svg>`;
  }
  return `<svg ${common}><path d="M7 3.5h7l5 5V20a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4.5A1 1 0 0 1 7 3.5z"/><path d="M14 3.5V9h5"/></svg>`;
}

function openSvg() {
  return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M14 5h5v5M19 5l-8 8"/><path d="M11 6H6a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-5"/></svg>`;
}

function normalizePickerHex(value) {
  const text = String(value || "").trim();
  return /^#?[0-9a-f]{6}$/i.test(text) ? ("#" + text.replace(/^#/, "")).toLowerCase() : "";
}

function hexToHsv(hex) {
  const [r,g,b] = [1,3,5].map(index => parseInt(hex.slice(index,index+2),16)/255);
  const max=Math.max(r,g,b), min=Math.min(r,g,b), d=max-min;
  let h = d === 0 ? 0 : max === r ? ((g-b)/d)%6 : max === g ? (b-r)/d+2 : (r-g)/d+4;
  return {h:(h*60+360)%360, s:max ? d/max*100 : 0, v:max*100};
}

function hsvToHex({h,s,v}) {
  s/=100; v/=100;
  const channel = n => {
    const k=(n+h/60)%6;
    return Math.round(255*(v-v*s*Math.max(0,Math.min(k,4-k,1)))).toString(16).padStart(2,"0");
  };
  return "#"+channel(5)+channel(3)+channel(1);
}

function setPickerHex(hex, updateInput = true) {
  if (!colorDialog) return;
  colorDialog.current = normalizePickerHex(hex);
  colorDialog.hsv = hexToHsv(colorDialog.current);
  syncColorPicker(updateInput);
}

function syncColorPicker(updateInput = true) {
  const {h,s,v} = colorDialog.hsv;
  const hex = colorDialog.current = hsvToHex(colorDialog.hsv);
  const plane = document.getElementById("color-plane");
  plane.style.setProperty("--picker-hue", h);
  plane.setAttribute("aria-label", `Saturation ${Math.round(s)}%, brightness ${Math.round(v)}%`);
  const cursor = document.getElementById("color-cursor");
  cursor.style.left = `${s}%`; cursor.style.top = `${100-v}%`;
  for (const [id,value] of [["color-hue",h],["color-saturation",s],["color-value",v]]) document.getElementById(id).value = value;
  const field = document.getElementById("color-hex");
  if (updateInput) field.value = hex;
  field.setAttribute("aria-invalid", "false");
  document.getElementById("color-preview").style.background = hex;
  document.getElementById("color-value-label").textContent = hex.toUpperCase();
  document.getElementById("color-error").textContent = "";
  document.getElementById("color-apply").disabled = false;
  document.querySelectorAll("[data-swatch]").forEach(button => button.classList.toggle("current", button.dataset.swatch === hex));
}

function pickGradientPoint(event, plane) {
  const rect = plane.getBoundingClientRect();
  colorDialog.hsv.s = Math.max(0,Math.min(100,(event.clientX-rect.left)/rect.width*100));
  colorDialog.hsv.v = 100-Math.max(0,Math.min(100,(event.clientY-rect.top)/rect.height*100));
  syncColorPicker();
}

function onColorPointerDown(event) {
  if (!colorDialog || event.button !== 0) return;
  const plane = event.target.closest && event.target.closest("#color-plane");
  if (!plane) return;
  event.preventDefault(); plane.focus(); plane.setPointerCapture(event.pointerId);
  colorDrag = {plane, pointerId:event.pointerId}; pickGradientPoint(event,plane);
}

function onColorPointerMove(event) {
  if (colorDialog && colorDrag && event.pointerId === colorDrag.pointerId) pickGradientPoint(event,colorDrag.plane);
}

function openColorDialog(title, current, onPick) {
  current = normalizePickerHex(current) || "#2563eb";
  colorDialog = { title, current, hsv: hexToHsv(current), onPick };
  paintPage();
}

function colorModal() {
  const current = colorDialog.current || "#2563eb";
  const picks = SWATCHES.map((color) =>
    `<button class="swatch-pick ${color === current ? "current" : ""}" data-swatch="${color}" style="background:${color}" title="${color}"></button>`
  ).join("");
  return `<div class="modal-back"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="color-title">
    <h3 id="color-title">${escapeHtml(colorDialog.title)}</h3>
    <p class="muted" id="color-help">Choose on the gradient, adjust the sliders, or enter a HEX color. Arrow keys adjust the gradient; Shift makes larger steps.</p>
    <button type="button" id="color-plane" class="color-plane" aria-label="Saturation and brightness" aria-describedby="color-help" style="--picker-hue:${colorDialog.hsv.h}"><span id="color-cursor" style="left:${colorDialog.hsv.s}%;top:${100-colorDialog.hsv.v}%"></span></button>
    <div class="color-sliders">
      <label for="color-hue">Hue</label><input id="color-hue" class="hue-slider" type="range" min="0" max="360" value="${colorDialog.hsv.h}"/>
      <label for="color-saturation">Saturation</label><input id="color-saturation" type="range" min="0" max="100" value="${colorDialog.hsv.s}"/>
      <label for="color-value">Brightness</label><input id="color-value" type="range" min="0" max="100" value="${colorDialog.hsv.v}"/>
    </div>
    <div class="row"><span id="color-preview" class="color-preview" style="background:${current}"></span><output id="color-value-label">${current.toUpperCase()}</output></div>
    <div class="row">${picks}</div>
    <label for="color-hex">HEX color</label>
    <input id="color-hex" type="text" value="${escapeAttr(current)}" maxlength="7" spellcheck="false" aria-describedby="color-error" />
    <p id="color-error" class="color-error" aria-live="polite"></p>
    <div class="row" style="margin-top:12px">
      <button class="text-btn" id="color-cancel">Cancel</button>
      <button class="fill-btn" id="color-apply">Use this color</button>
    </div>
  </div></div>`;
}

function submittedTiming(dueTs, submittedTs, local = false) {
  const since = dueTs ? `${formatSpan(Math.abs(dueTs - Date.now() / 1000))} ${Date.now() / 1000 >= dueTs ? "since the deadline" : "until the deadline"}` : "";
  let submitted = local ? "Done in WhiteBoard" : "Submitted on Blackboard";
  if (submittedTs) {
    submitted = `Submitted ${new Date(submittedTs * 1000).toLocaleString("en-GB", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`;
  }
  return since ? `${submitted}\n${since}` : submitted;
}

function formatSpan(seconds) {
  seconds = Math.max(0, Math.trunc(seconds));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  const clock = `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  return days ? `${days}d ${clock}` : clock;
}

function formatCountdown(ts, event = false) {
  if (!ts) return "";
  const seconds = Math.trunc(ts - Date.now() / 1000);
  const body = formatSpan(Math.abs(seconds));
  if (event) return seconds < 0 ? `${body} ago` : `In ${body}`;
  return seconds < 0 ? `Overdue ${body}` : `Due in ${body}`;
}

function colorForDue(ts) {
  if (!ts) return "#94a3b8";
  const hours = (ts - Date.now() / 1000) / 3600;
  const colors = state && state.deadline_colors || {};
  if (hours < 0) return colors.overdue || "#9f1239";
  if (hours <= 24) return colors.today || "#ea580c";
  if (hours <= 72) return colors.soon || "#eab308";
  if (hours <= 168) return colors.week || "#22c55e";
  return colors.later || "#2563eb";
}

function tickCountdowns() {
  if (document.hidden) return;
  if (route === "/home") {
    const events = document.querySelectorAll("[data-home-event-at]");
    let remaining = events.length;
    events.forEach((node) => {
      const ts = Number(node.dataset.homeEventAt);
      if (ts && ts <= Date.now() / 1000) { node.remove(); remaining--; }
    });
    const empty = document.getElementById("home-events-empty");
    if (empty) empty.hidden = remaining > 0;
  }
  const nodes = document.querySelectorAll(".countdown[data-due]");
  if (!nodes.length) return;
  nodes.forEach((node) => {
    const ts = Number(node.dataset.due || 0);
    if (!ts) return;
    if (node.dataset.submitted === "1") {
      const text = submittedTiming(ts, Number(node.dataset.submittedAt || 0), node.dataset.local === "1");
      if (node.textContent !== text) node.textContent = text;
      return;
    }
    const text = formatCountdown(ts, node.dataset.event === "1");
    if (node.textContent !== text) node.textContent = text;
    if (node.dataset.event === "1") return;
    const band = colorForDue(ts);
    if (node.dataset.band === band) return;
    node.dataset.band = band;
    node.style.color = "var(--text)";
    const row = node.closest('.assignment-undone');
    if (row) row.style.setProperty('--deadline-color', band);
    const card = node.closest(".assign");
    if (card && !card.classList.contains("event") && !card.classList.contains("dimmed")) {
      card.style.borderColor = band;
    }
  });
}

function startOfDay(value) {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate());
}

function weekStart(value) {
  const day = startOfDay(value);
  const delta = (day.getDay() + 6) % 7;
  return addDays(day, -delta);
}

function addDays(value, amount) {
  const next = new Date(value);
  next.setDate(next.getDate() + amount);
  return startOfDay(next);
}

function addMonths(value, amount) {
  return new Date(value.getFullYear(), value.getMonth() + amount, 1);
}

function isoDate(value) {
  const month = `${value.getMonth() + 1}`.padStart(2, "0");
  const day = `${value.getDate()}`.padStart(2, "0");
  return `${value.getFullYear()}-${month}-${day}`;
}

function decodeText(value) {
  let text = String(value ?? "");
  for (let pass = 0; pass < 3; pass += 1) {
    const next = text
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"')
      .replace(/&#34;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">");
    if (next === text) break;
    text = next;
  }
  return text;
}

function escapeHtml(value) {
  return decodeText(value).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}
function escapeAttr(value) { return escapeHtml(value); }

boot();

function showError(error) { jobError = error.message || String(error); render(); }

function signOut() { logoutDialog=true;paintPage(); }
async function finishSignOut(keep, keepCrawlCache = true) {
  logoutDialog=false;
  pollGen += 1;
  try {
    await api("/api/logout", { keep_offline: keep, keep_crawl_cache: keepCrawlCache });
    loading = null; busy = false; jobError = "";
    feedback = null; colorDialog = null; filterDialog = null;
    manualMarks.clear(); contentsSelected.clear(); selectedAssignments.clear();
    query = {assignments:"", grades:"", courses:"", contents:""}; pages = {};
    gradesSort = "deadline-desc";
    contentsHistory = []; contentsPath = [];
    contentsCourseMode = "all"; contentsCourseIds.clear(); contentsSearchHere = false;
    await loadState(); go("/login"); render();
  } catch (error) { showError(error); }
}

async function ensureLazyContent() {
  if (!state || state.content_loaded || lazyRequests.has("content")) return;
  lazyRequests.add("content");
  const revision = state.revision;
  const generation = pollGen;
  try {
    const result = await api("/api/content");
    if (generation === pollGen && state.revision === revision) { Object.assign(state,result); contentIndex=null; if (route === "/contents") paintContentsRoot(); }
  } catch (error) { showError(error); }
  finally {
    lazyRequests.delete("content");
    if (generation === pollGen && state.revision !== revision && route === "/contents") ensureLazyContent();
  }
}
async function ensureLazyCourse(id) {
  if (state.course_pages[id] || lazyRequests.has(id)) return;
  lazyRequests.add(id);
  const revision = state.revision;
  const generation = pollGen;
  try {
    const result=await api("/api/course",{id});
    if (generation === pollGen && state.revision === revision) { Object.assign(state.course_pages,result.course_pages); if (route.startsWith("/courses/")) paintPage(); }
  } catch(error) { showError(error); }
  finally {
    lazyRequests.delete(id);
    if (generation === pollGen && state.revision !== revision && route === '/courses/' + encodeURIComponent(id)) ensureLazyCourse(id);
  }
}

let a11yPending = false;
let activeModal = null;
let focusBeforeModal = null;
function enhanceAccessibility() {
  document.querySelectorAll('[data-file-activate]').forEach(el => {
    el.setAttribute('role','button'); el.tabIndex=0;
    el.title='Double-click or press Enter to open';
  });
  document.querySelectorAll('[data-go]:not(button):not(a), [data-open]:not(button):not(a), [data-enter]:not(button), [data-reveal]:not(button)').forEach(el => {
    el.setAttribute('role','button'); el.tabIndex=0;
  });
  document.querySelectorAll('button, input, select').forEach((el,index) => {
    if (el.type === 'hidden') return;
    const previous=el.previousElementSibling;
    if (previous && previous.tagName === 'LABEL' && !previous.htmlFor) {
      if (!el.id) el.id='field-'+index;
      previous.htmlFor=el.id;
    }
    if (el.getAttribute('aria-label') || [...(el.labels || [])].some(label=>label.textContent.trim()) || (el.tagName==='BUTTON' && el.textContent.trim())) return;
    const row=el.closest('.file-row,.assign,.card');
    const name=row?.querySelector('.name,strong')?.textContent.trim();
    const label=el.title || el.placeholder || (el.dataset.open != null ? 'Open '+(name || 'file') : el.dataset.expand ? 'Expand or collapse '+(name || 'folder') : el.type==='checkbox' ? 'Select '+(name || 'item') : (el.id || 'Option').replaceAll('-',' '));
    el.setAttribute('aria-label',label);
  });
  document.querySelectorAll('[data-folder]').forEach(el=>el.setAttribute('aria-expanded',String(!!openFolders[el.dataset.folder])));
  const modal=document.querySelector('.modal');
  const shell=document.getElementById('shell');
  if (modal) {
    modal.setAttribute('role','dialog'); modal.setAttribute('aria-modal','true');
    const heading=modal.querySelector('h3'); if (heading) { heading.id='dialog-title'; modal.setAttribute('aria-labelledby',heading.id); }
    if (!activeModal) focusBeforeModal=document.activeElement;
    if (shell) shell.inert=!shell.contains(modal);
    if (modal!==activeModal) { activeModal=modal; (modal.querySelector('input,button,select') || modal).focus(); }
  } else {
    if (shell) shell.inert=false;
    if (activeModal) {
      activeModal=null;
      if (focusBeforeModal?.isConnected) focusBeforeModal.focus();
    }
  }
}
function onKeyDown(event) {
  if (route === '/contents' && event.target.hasAttribute('data-file-activate') && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault(); activateContentsFile(event.target); return;
  }
  if (colorDialog && event.target.id === "color-plane" && ["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(event.key)) {
    event.preventDefault();
    const step = event.shiftKey ? 10 : 1;
    if (event.key === "ArrowLeft") colorDialog.hsv.s -= step;
    if (event.key === "ArrowRight") colorDialog.hsv.s += step;
    if (event.key === "ArrowDown") colorDialog.hsv.v -= step;
    if (event.key === "ArrowUp") colorDialog.hsv.v += step;
    colorDialog.hsv.s = Math.max(0, Math.min(100, colorDialog.hsv.s));
    colorDialog.hsv.v = Math.max(0, Math.min(100, colorDialog.hsv.v));
    syncColorPicker(); return;
  }
  if (event.target.id === "contents-search" && event.key === "Escape") {
    event.preventDefault(); clearContentsSearch(); return;
  }
  const modal=document.querySelector('.modal');
  if (event.key==='Escape' && modal) {
    event.preventDefault(); feedback=null; colorDialog=null; filterDialog=null; logoutDialog=false; render(); return;
  }
  if (event.key==='Tab' && modal) {
    const controls=[...modal.querySelectorAll('button:not(:disabled),input:not(:disabled),select,[tabindex="0"]')];
    const first=controls[0], last=controls.at(-1);
    if (event.shiftKey && document.activeElement===first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement===last) { event.preventDefault(); first?.focus(); }
  }
  const button=event.target.closest('[role="button"]');
  if (button===event.target && (event.key==='Enter' || event.key===' ')) { event.preventDefault(); button.click(); }
}
function showToast(message, undo) {
  let toast=document.getElementById('toast');
  if (!toast) { toast=document.createElement('div'); toast.id='toast'; toast.className='toast'; toast.setAttribute('role','status'); document.body.appendChild(toast); }
  toast.replaceChildren(document.createTextNode(message));
  if (undo) { const button=document.createElement('button'); button.textContent='Undo'; button.className='outline-btn'; button.onclick=()=>{undo();toast.remove();};toast.appendChild(button); }
  clearTimeout(toast.dismissTimer); toast.dismissTimer=setTimeout(()=>toast.remove(),12000);
}
