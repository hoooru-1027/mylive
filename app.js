/* ==========================================================================
   MY LIVE - Firebase 실시간 연동 & 전체 로직 (app.js)
   ========================================================================== */

const firebaseConfig = {
  apiKey: "AIzaSyDrmZZ8wZYAT8SCNZEQPBk9YMz9vw4jDPg",
  authDomain: "mylive-5a1f7.firebaseapp.com",
  projectId: "mylive-5a1f7",
  storageBucket: "mylive-5a1f7.firebasestorage.app",
  messagingSenderId: "394645937511",
  appId: "1:394645937511:web:70669b7fb676850511a3c2"
};

firebase.initializeApp(firebaseConfig);
const auth = firebase.auth();
const db = firebase.firestore();

const PUBLIC_DOC_REF = db.collection("statusApp").doc("publicState");
const ADMIN_CFG_REF = db.collection("statusApp").doc("adminConfig");

/* ---------- 전역 상태 ---------- */
const DEFAULT_CATEGORIES = [
  { id: "study", name: "공부", icon: "📚", color: "#38BDF8", subs: ["전공", "교육학", "면접", "수업시연", "기출풀이"] },
  { id: "exercise", name: "운동", icon: "🏃", color: "#34D399", subs: ["러닝", "근력운동", "스트레칭"] },
  { id: "crypto", name: "코인/분석", icon: "🪙", color: "#F59E0B", subs: ["차트분석", "전략복기", "매매"] },
  { id: "rest", name: "휴식", icon: "☕", color: "#A78BFA", subs: ["식사", "휴식", "유튜브", "이동"] },
  { id: "sleep", name: "수면", icon: "🌙", color: "#64748B", subs: ["취침", "낮잠"] }
];

const STRENGTH_PRESETS = ["벤치프레스", "스쿼트", "데드리프트", "풀업", "오버헤드프레스", "바벨로우", "덤벨컬"];

let state = createDefaultState();
let adminConfig = { gasUrl: "", gasSecret: "" };
let currentUser = null;
let guestPreview = false;
let activeTab = "main";
let activeExerciseTab = "weight";
let summaryPeriod = "today";
let runChartMode = "dist";
let cryptoChartMode = "krw";

let quickSelectedCatId = "study";
let quickSelectedSub = "전공";
let pendingRunFile = null;
let lastFinishedStudyLogId = null;

const selectMode = { timeline: false, study: false, weight: false, running: false, strength: false, crypto: false };
const selectedIds = { timeline: new Set(), study: new Set(), weight: new Set(), running: new Set(), strength: new Set(), crypto: new Set() };

const charts = { doughnut: null, weight: null, running: null, strength: null, crypto: null };
let renameContext = null;
let confirmCallback = null;
let tickCounter = 0;

/* ---------- 기본 상태 생성 & 데이터 보호 마이그레이션 ---------- */
function createDefaultState() {
  return {
    categories: JSON.parse(JSON.stringify(DEFAULT_CATEGORIES)),
    visibility: { study: true, exercise: true, crypto: true, attachments: true },
    heightCm: 175,
    cryptoInitialCapital: 1000000,
    activityLogs: [],
    weightLogs: [],
    runningLogs: [],
    strengthLogs: [],
    cryptoLogs: [],
    lastUpdatedAt: Date.now()
  };
}

function normalizeState(raw) {
  const base = createDefaultState();
  if (!raw || typeof raw !== "object") return base;
  return {
    categories: Array.isArray(raw.categories) && raw.categories.length ? raw.categories.map(c => ({
      id: c.id || genId("cat"),
      name: c.name || "활동",
      icon: c.icon || "✨",
      color: c.color || "#38BDF8",
      subs: Array.isArray(c.subs) ? c.subs : []
    })) : base.categories,
    visibility: { ...base.visibility, ...(raw.visibility || {}) },
    heightCm: Number(raw.heightCm) || 175,
    cryptoInitialCapital: Number(raw.cryptoInitialCapital) || 0,
    activityLogs: Array.isArray(raw.activityLogs) ? raw.activityLogs.map(l => ({ ...l, attachments: Array.isArray(l.attachments) ? l.attachments : [] })) : [],
    weightLogs: Array.isArray(raw.weightLogs) ? raw.weightLogs : [],
    runningLogs: Array.isArray(raw.runningLogs) ? raw.runningLogs.map(l => ({ ...l, attachments: Array.isArray(l.attachments) ? l.attachments : [] })) : [],
    strengthLogs: Array.isArray(raw.strengthLogs) ? raw.strengthLogs : [],
    cryptoLogs: Array.isArray(raw.cryptoLogs) ? raw.cryptoLogs : [],
    lastUpdatedAt: raw.lastUpdatedAt || Date.now()
  };
}

function isAdmin() {
  return Boolean(currentUser) && !guestPreview;
}

/* ---------- 초기화 & Firebase 실시간 구독 ---------- */
function initApp() {
  setDefaultDateInputs();
  bindAllDragScrolls();

  auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL).catch(() => {});

  auth.onAuthStateChanged(async (user) => {
    currentUser = user || null;
    if (!currentUser) guestPreview = false;
    updateAuthUI();
    if (currentUser) {
      await loadAdminConfig();
    }
    renderAll();
  });

  PUBLIC_DOC_REF.onSnapshot(
    (doc) => {
      if (doc.exists) {
        state = normalizeState(doc.data());
      } else {
        state = createDefaultState();
      }
      setSyncBadge("live");
      renderAll();
    },
    (err) => {
      console.error("Firestore onSnapshot error:", err);
      setSyncBadge("error");
      if (err.code === "permission-denied") {
        showToast("Firestore 보안 규칙이 아직 게시되지 않았습니다.", "error");
      } else {
        showToast("실시간 DB 연결 오류: " + err.message, "error");
      }
    }
  );

  // 1초마다 LIVE 타이머 업데이트 (15초마다 오늘 통계 갱신)
  setInterval(() => {
    tickCounter++;
    updateLiveTimerOnly();
    if (tickCounter % 15 === 0 && activeTab === "main") {
      renderPeriodSummary();
    }
  }, 1000);
}

async function savePublicState() {
  if (!currentUser) {
    showToast("관리자 로그인 후 수정할 수 있습니다.", "error");
    return false;
  }
  try {
    state.lastUpdatedAt = Date.now();
    const clean = JSON.parse(JSON.stringify(state));
    await PUBLIC_DOC_REF.set(clean);
    return true;
  } catch (err) {
    console.error("savePublicState error:", err);
    showToast("저장 실패: " + err.message, "error");
    return false;
  }
}

async function loadAdminConfig() {
  try {
    const doc = await ADMIN_CFG_REF.get();
    if (doc.exists) {
      const d = doc.data() || {};
      adminConfig = { gasUrl: d.gasUrl || "", gasSecret: d.gasSecret || "" };
    }
  } catch (err) {
    console.warn("adminConfig load error:", err);
  }
}

async function saveAdminConfig() {
  if (!currentUser) return;
  const gasUrl = document.getElementById("gas-url-input").value.trim();
  const gasSecret = document.getElementById("gas-secret-input").value.trim();
  adminConfig = { gasUrl, gasSecret };
  try {
    await ADMIN_CFG_REF.set(adminConfig);
    document.getElementById("gas-status-msg").textContent = "✅ 연동 설정이 관리자 전용 DB에 안전하게 저장되었습니다.";
    showToast("구글 드라이브 연동 설정 저장 완료", "success");
  } catch (err) {
    showToast("설정 저장 실패: " + err.message, "error");
  }
}

/* ---------- 인증 & UI 상태 ---------- */
function setSyncBadge(status) {
  const el = document.getElementById("sync-badge");
  if (!el) return;
  if (status === "live") {
    el.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>LIVE 동기화`;
    el.className = "inline-flex items-center gap-1.5 text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-950/70 text-emerald-300 border border-emerald-500/40";
  } else if (status === "error") {
    el.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-rose-400"></span>연결 오류`;
    el.className = "inline-flex items-center gap-1.5 text-[11px] font-medium px-2 py-0.5 rounded-full bg-rose-950/70 text-rose-300 border border-rose-500/40";
  }
}

function updateAuthUI() {
  const loggedIn = Boolean(currentUser);
  document.getElementById("settings-btn").classList.toggle("hidden", !loggedIn);
  document.getElementById("guest-preview-btn").classList.toggle("hidden", !loggedIn);
  document.getElementById("guest-preview-banner").classList.toggle("hidden", !(loggedIn && guestPreview));
  const authBtn = document.getElementById("auth-btn");
  authBtn.textContent = loggedIn ? "🔓" : "🔒";
  authBtn.title = loggedIn ? "관리자 로그인됨 (클릭 시 설정)" : "관리자 로그인";
}

function handleAuthButton() {
  if (currentUser) {
    openSettingsModal();
  } else {
    document.getElementById("login-error").classList.add("hidden");
    openModal("modal-auth");
  }
}

async function submitAdminLogin() {
  const email = document.getElementById("login-email").value.trim();
  const pw = document.getElementById("login-password").value;
  const errEl = document.getElementById("login-error");
  errEl.classList.add("hidden");
  if (!email || !pw) {
    errEl.textContent = "이메일과 비밀번호를 입력해 주세요.";
    errEl.classList.remove("hidden");
    return;
  }
  try {
    await auth.signInWithEmailAndPassword(email, pw);
    document.getElementById("login-password").value = "";
    closeModal("modal-auth");
    showToast("관리자 로그인 완료!", "success");
  } catch (err) {
    errEl.textContent = "로그인 실패: 이메일 또는 비밀번호를 확인해 주세요.";
    errEl.classList.remove("hidden");
  }
}

async function adminLogout() {
  await auth.signOut();
  closeModal("modal-settings");
  showToast("로그아웃되었습니다.");
}

function toggleGuestPreview() {
  if (!currentUser) return;
  guestPreview = !guestPreview;
  updateAuthUI();
  ensureVisibleActiveTab();
  renderAll();
}

/* ---------- 네비게이션 ---------- */
function renderBottomNav() {
  const admin = isAdmin();
  const tabs = [
    { id: "main", label: "현황판", icon: "⏱️", visible: true },
    { id: "study", label: "공부", icon: "📚", visible: admin || state.visibility.study },
    { id: "exercise", label: "운동", icon: "🏃", visible: admin || state.visibility.exercise },
    { id: "crypto", label: "코인", icon: "🪙", visible: admin || state.visibility.crypto }
  ].filter(t => t.visible);

  const nav = document.getElementById("bottom-nav");
  nav.innerHTML = tabs.map(t => {
    const active = activeTab === t.id;
    const privMark = admin && t.id !== "main" && !state.visibility[t.id] ? `<span class="text-[9px] text-rose-400 ml-0.5">🔒</span>` : "";
    return `
      <button onclick="switchTab('${t.id}')" class="flex-1 flex flex-col items-center justify-center py-1.5 rounded-xl transition ${active ? "text-sky-400 font-bold" : "text-slate-400 hover:text-slate-200"}">
        <span class="text-lg leading-none">${t.icon}</span>
        <span class="text-[11px] mt-1">${t.label}${privMark}</span>
      </button>`;
  }).join("");
}

function ensureVisibleActiveTab() {
  if (!isAdmin() && activeTab !== "main" && !state.visibility[activeTab]) {
    activeTab = "main";
  }
}

function switchTab(tabId) {
  activeTab = tabId;
  ["main", "study", "exercise", "crypto"].forEach(id => {
    document.getElementById("tab-" + id).classList.toggle("hidden", id !== tabId);
  });
  renderBottomNav();
  renderActiveTab();
}

function setExerciseSubTab(sub) {
  activeExerciseTab = sub;
  ["weight", "running", "strength"].forEach(id => {
    document.getElementById("ex-panel-" + id).classList.toggle("hidden", id !== sub);
    const btn = document.querySelector(`[data-ex-tab="${id}"]`);
    if (btn) {
      btn.className = id === sub
        ? "py-2 rounded-lg bg-emerald-500 text-slate-950 font-bold transition"
        : "py-2 rounded-lg text-slate-400 hover:text-white transition";
    }
  });
  if (sub === "weight") renderWeightSection();
  if (sub === "running") renderRunningSection();
  if (sub === "strength") renderStrengthSection();
}

/* ---------- 전체 렌더링 ---------- */
function renderAll() {
  ensureVisibleActiveTab();
  renderBottomNav();
  ["main", "study", "exercise", "crypto"].forEach(id => {
    document.getElementById("tab-" + id).classList.toggle("hidden", id !== activeTab);
  });
  renderActiveTab();
}

function renderActiveTab() {
  if (activeTab === "main") renderMainTab();
  else if (activeTab === "study") renderStudyTab();
  else if (activeTab === "exercise") setExerciseSubTab(activeExerciseTab);
  else if (activeTab === "crypto") renderCryptoTab();
}

/* ==========================================================================
   TAB 1: 메인 현황판 (LIVE 상태 + 2단계 전환 + 자동 기간 집계 + 타임라인)
   ========================================================================== */
function getCurrentActiveLog() {
  for (let i = state.activityLogs.length - 1; i >= 0; i--) {
    if (!state.activityLogs[i].endTime) return state.activityLogs[i];
  }
  return null;
}

function getCategoryById(id) {
  return state.categories.find(c => c.id === id) || { id: id || "etc", name: "기타", icon: "✨", color: "#64748B", subs: [] };
}

function renderMainTab() {
  renderLiveCard();
  renderQuickPanel();
  renderPeriodSummary();
  renderTimeline();
}

function renderLiveCard() {
  const card = document.getElementById("live-card");
  const cur = getCurrentActiveLog();
  if (!cur) {
    card.innerHTML = `
      <div class="flex items-center justify-between">
        <span class="text-xs font-semibold text-slate-400">현재 상태</span>
        <span class="text-xs px-2 py-0.5 rounded-full bg-slate-800 text-slate-400">대기 중</span>
      </div>
      <div class="mt-3 text-xl font-bold text-slate-300">기록 중인 활동이 없습니다</div>
      <p class="text-xs text-slate-500 mt-1">관리자 로그인 후 아래에서 활동을 시작해 보세요.</p>`;
    return;
  }
  const cat = getCategoryById(cur.categoryId);
  const elapsed = Date.now() - cur.startTime;
  card.style.borderColor = cat.color + "55";
  card.innerHTML = `
    <div class="flex items-center justify-between">
      <div class="inline-flex items-center gap-2">
        <span class="relative inline-block w-2.5 h-2.5 rounded-full live-dot" style="color:${cat.color};background:${cat.color}"></span>
        <span class="text-xs font-bold tracking-wider" style="color:${cat.color}">NOW LIVE</span>
      </div>
      <span class="text-xs text-slate-400 tabular-nums">${formatTimeHM(cur.startTime)} 시작</span>
    </div>
    <div class="mt-3 flex items-center justify-between gap-3">
      <div class="min-w-0">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="text-2xl">${esc(cat.icon)}</span>
          <span class="text-xl font-extrabold text-white">${esc(cat.name)}</span>
          ${cur.subCategory ? `<span class="text-xs font-semibold px-2 py-0.5 rounded-full bg-slate-800 text-sky-300 border border-slate-700">${esc(cur.subCategory)}</span>` : ""}
        </div>
        ${cur.detail ? `<p class="text-sm text-slate-300 mt-1.5 break-words">${esc(cur.detail)}</p>` : `<p class="text-xs text-slate-500 mt-1">상세 메모 없음</p>`}
      </div>
      <div class="text-right shrink-0">
        <div id="live-elapsed" class="text-2xl font-extrabold tabular-nums text-white">${formatHMS(elapsed)}</div>
        <div class="text-[11px] text-slate-400 mt-0.5">진행 경과</div>
      </div>
    </div>`;
}

function updateLiveTimerOnly() {
  const el = document.getElementById("live-elapsed");
  const cur = getCurrentActiveLog();
  if (el && cur) {
    el.textContent = formatHMS(Date.now() - cur.startTime);
  }
}

function renderQuickPanel() {
  const panel = document.getElementById("admin-quick-panel");
  const admin = isAdmin();
  panel.classList.toggle("hidden", !admin);
  if (!admin) return;

  if (!state.categories.some(c => c.id === quickSelectedCatId) && state.categories.length) {
    quickSelectedCatId = state.categories[0].id;
  }
  const catGrid = document.getElementById("quick-cat-grid");
  catGrid.innerHTML = state.categories.map(c => {
    const sel = c.id === quickSelectedCatId;
    return `
      <button onclick="selectQuickCategory('${esc(c.id)}')" class="p-2.5 rounded-xl border text-left transition flex items-center gap-2 ${sel ? "bg-slate-800 border-sky-400 ring-1 ring-sky-400/50" : "bg-[#0B1120] border-slate-800 hover:border-slate-700"}">
        <span class="text-lg">${esc(c.icon)}</span>
        <span class="text-xs font-bold text-white truncate">${esc(c.name)}</span>
      </button>`;
  }).join("");

  const activeCat = getCategoryById(quickSelectedCatId);
  const subs = activeCat.subs || [];
  if (subs.length && !subs.includes(quickSelectedSub)) {
    quickSelectedSub = subs[0];
  } else if (!subs.length) {
    quickSelectedSub = "";
  }

  const subWrap = document.getElementById("quick-sub-chips");
  subWrap.innerHTML = subs.length
    ? subs.map(s => {
        const sel = s === quickSelectedSub;
        return `<button onclick="selectQuickSub('${escAttr(s)}')" class="px-2.5 py-1 rounded-full text-xs font-medium border transition ${sel ? "bg-sky-500 text-slate-950 border-sky-400 font-bold" : "bg-[#0B1120] text-slate-300 border-slate-700 hover:border-slate-500"}">${esc(s)}</button>`;
      }).join("")
    : `<span class="text-xs text-slate-500">하위 항목이 없습니다. 위에서 추가해 보세요.</span>`;
}

function selectQuickCategory(catId) {
  quickSelectedCatId = catId;
  const cat = getCategoryById(catId);
  quickSelectedSub = (cat.subs && cat.subs[0]) || "";
  renderQuickPanel();
}

function selectQuickSub(sub) {
  quickSelectedSub = sub;
  renderQuickPanel();
}

async function quickAddSubCategory() {
  const input = document.getElementById("quick-sub-add-input");
  const val = input.value.trim();
  if (!val) return;
  const cat = state.categories.find(c => c.id === quickSelectedCatId);
  if (!cat) return;
  if (!cat.subs.includes(val)) {
    cat.subs.push(val);
    quickSelectedSub = val;
    input.value = "";
    await savePublicState();
    showToast(`'${val}' 하위항목 추가됨`, "success");
  }
}

async function startOrSwitchActivity() {
  const now = Date.now();
  const detail = document.getElementById("quick-detail-input").value.trim();
  const cur = getCurrentActiveLog();
  let endedStudyId = null;

  if (cur) {
    cur.endTime = now;
    if (cur.categoryId === "study") endedStudyId = cur.id;
  }

  const newLog = {
    id: genId("act"),
    categoryId: quickSelectedCatId,
    subCategory: quickSelectedSub || "",
    detail,
    startTime: now,
    endTime: null,
    attachments: []
  };
  state.activityLogs.push(newLog);
  document.getElementById("quick-detail-input").value = "";

  const ok = await savePublicState();
  if (ok) {
    const cat = getCategoryById(quickSelectedCatId);
    showToast(`${cat.icon} ${cat.name} 시작!`, "success");
    if (endedStudyId) {
      lastFinishedStudyLogId = endedStudyId;
      document.getElementById("study-attach-prompt").classList.remove("hidden");
    }
  }
}

async function updateCurrentActivityMeta() {
  const cur = getCurrentActiveLog();
  if (!cur) {
    showToast("진행 중인 활동이 없습니다. 먼저 상태를 시작해 주세요.", "error");
    return;
  }
  const detail = document.getElementById("quick-detail-input").value.trim();
  cur.categoryId = quickSelectedCatId;
  cur.subCategory = quickSelectedSub || "";
  if (detail) cur.detail = detail;
  document.getElementById("quick-detail-input").value = "";
  const ok = await savePublicState();
  if (ok) showToast("현재 활동 내용이 수정되었습니다.", "success");
}

function jumpToLatestStudyAttach() {
  dismissStudyPrompt();
  switchTab("study");
}

function dismissStudyPrompt() {
  document.getElementById("study-attach-prompt").classList.add("hidden");
}

/* ---------- 기간별 자동 통계 (자정 경계 분할 계산) ---------- */
function setSummaryPeriod(p) {
  summaryPeriod = p;
  renderPeriodSummary();
}

function computePeriodTotals(period) {
  const now = Date.now();
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const days = period === "today" ? 1 : period === "7d" ? 7 : 30;
  const rangeStart = todayStart.getTime() - (days - 1) * 86400000;
  const totals = {};
  let sumMs = 0;

  for (const log of state.activityLogs) {
    const s = log.startTime;
    const e = log.endTime || now;
    const os = Math.max(s, rangeStart);
    const oe = Math.min(e, now);
    if (oe > os) {
      const dur = oe - os;
      totals[log.categoryId] = (totals[log.categoryId] || 0) + dur;
      sumMs += dur;
    }
  }
  return { totals, sumMs, periodMs: days * 86400000, days };
}

function renderPeriodSummary() {
  document.querySelectorAll("#period-btns button").forEach(btn => {
    const active = btn.dataset.period === summaryPeriod;
    btn.className = active
      ? "px-2.5 py-1 rounded-md font-bold bg-sky-500 text-slate-950"
      : "px-2.5 py-1 rounded-md font-medium text-slate-400 hover:text-white";
  });

  const { totals, sumMs, periodMs, days } = computePeriodTotals(summaryPeriod);
  const entries = Object.entries(totals).sort((a, b) => b[1] - a[1]);
  const labelEl = document.getElementById("period-total-label");
  labelEl.textContent = `총 기록 ${formatDurationKo(sumMs)} · ${days === 1 ? "하루 24시간 기준 %" : `최근 ${days}일 누적`}`;

  const listEl = document.getElementById("period-stats-list");
  if (!entries.length) {
    listEl.innerHTML = `<div class="text-slate-500 text-center py-4">해당 기간에 기록된 활동이 없습니다.</div>`;
  } else {
    listEl.innerHTML = entries.map(([catId, ms]) => {
      const cat = getCategoryById(catId);
      const dayPct = ((ms / periodMs) * 100).toFixed(1);
      const trackedPct = sumMs > 0 ? ((ms / sumMs) * 100).toFixed(1) : "0.0";
      return `
        <div class="flex items-center justify-between gap-2 p-2 rounded-lg bg-[#0B1120] border border-slate-800/80">
          <div class="flex items-center gap-2 min-w-0">
            <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${cat.color}"></span>
            <span class="truncate text-slate-200 font-medium">${esc(cat.icon)} ${esc(cat.name)}</span>
          </div>
          <div class="text-right shrink-0 tabular-nums">
            <span class="font-bold text-white">${formatDurationKo(ms)}</span>
            <span class="text-[11px] text-slate-400 ml-1">${days === 1 ? `(${dayPct}%)` : `(${trackedPct}%)`}</span>
          </div>
        </div>`;
    }).join("");
  }

  // 도넛 차트
  const ctx = document.getElementById("period-doughnut-canvas");
  if (charts.doughnut) charts.doughnut.destroy();
  const labels = entries.length ? entries.map(([id]) => getCategoryById(id).name) : ["기록 없음"];
  const data = entries.length ? entries.map(([, ms]) => +(ms / 3600000).toFixed(2)) : [1];
  const colors = entries.length ? entries.map(([id]) => getCategoryById(id).color) : ["#1E293B"];

  charts.doughnut = new Chart(ctx, {
    type: "doughnut",
    data: { labels, datasets: [{ data, backgroundColor: colors, borderWidth: 0, hoverOffset: 4 }] },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: "66%",
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (c) => entries.length ? `${c.label}: ${c.raw}시간` : "기록 없음"
          }
        }
      }
    }
  });
}

/* ---------- 오늘의 타임라인 ---------- */
function renderTimeline() {
  const admin = isAdmin();
  const toggleBtn = document.getElementById("timeline-select-toggle");
  toggleBtn.classList.toggle("hidden", !admin);
  renderSelectBar("timeline", getTodayLogs().map(l => l.id));

  const logs = getTodayLogs().slice().reverse();
  const listEl = document.getElementById("timeline-list");
  if (!logs.length) {
    listEl.innerHTML = `<div class="text-xs text-slate-500 text-center py-6">오늘 기록된 활동이 아직 없습니다.</div>`;
    return;
  }
  const now = Date.now();
  listEl.innerHTML = logs.map(log => {
    const cat = getCategoryById(log.categoryId);
    const dur = (log.endTime || now) - log.startTime;
    const isLive = !log.endTime;
    const checked = selectedIds.timeline.has(log.id) ? "checked" : "";
    return `
      <div class="flex items-start gap-2.5 p-3 rounded-xl bg-[#0B1120] border ${isLive ? "border-sky-500/40" : "border-slate-800/80"}">
        ${admin && selectMode.timeline ? `<input type="checkbox" ${checked} onchange="toggleItemSelect('timeline','${log.id}')" class="mt-1 w-4 h-4 accent-rose-500 shrink-0"/>` : ""}
        <div class="w-1 self-stretch rounded-full shrink-0" style="background:${cat.color}"></div>
        <div class="flex-1 min-w-0">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="text-xs font-bold text-white">${esc(cat.icon)} ${esc(cat.name)}</span>
              ${log.subCategory ? `<span class="text-[11px] px-1.5 py-0.5 rounded bg-slate-800 text-sky-300">${esc(log.subCategory)}</span>` : ""}
              ${isLive ? `<span class="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-bold">진행중</span>` : ""}
            </div>
            <span class="text-xs font-bold tabular-nums text-slate-300 shrink-0">${formatDurationKo(dur)}</span>
          </div>
          <div class="text-[11px] text-slate-400 mt-1 tabular-nums">
            ${formatTimeHM(log.startTime)} ~ ${isLive ? "현재" : formatTimeHM(log.endTime)}
            ${log.detail ? `<span class="text-slate-300 ml-1.5">· ${esc(log.detail)}</span>` : ""}
          </div>
        </div>
        ${admin && !selectMode.timeline ? `<button onclick="deleteSingleItem('timeline','${log.id}')" class="text-slate-500 hover:text-rose-400 text-sm px-1" title="삭제">🗑️</button>` : ""}
      </div>`;
  }).join("");
}

function getTodayLogs() {
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const startMs = todayStart.getTime();
  return state.activityLogs.filter(l => (l.endTime || Date.now()) >= startMs);
}

/* ==========================================================================
   TAB 2: 공부 (기록 + 스샷/PDF 업로드 + 인라인 파일명 수정)
   ========================================================================== */
function getStudyLogs() {
  return state.activityLogs.filter(l => l.categoryId === "study").slice().reverse();
}

function renderStudyTab() {
  const admin = isAdmin();
  document.getElementById("study-admin-form").classList.toggle("hidden", !admin);
  document.getElementById("study-select-toggle").classList.toggle("hidden", !admin);

  // 하위항목 셀렉트 갱신
  const studyCat = getCategoryById("study");
  const subSel = document.getElementById("study-sub-select");
  if (subSel) {
    const subs = studyCat.subs && studyCat.subs.length ? studyCat.subs : ["일반 공부"];
    subSel.innerHTML = subs.map(s => `<option value="${escAttr(s)}">${esc(s)}</option>`).join("");
  }

  // 요약 카드
  const tToday = computePeriodTotals("today").totals.study || 0;
  const t7d = computePeriodTotals("7d").totals.study || 0;
  const studyLogs = getStudyLogs();
  const totalFiles = studyLogs.reduce((acc, l) => acc + (l.attachments?.length || 0), 0);

  document.getElementById("study-summary-cards").innerHTML = `
    <div class="card p-3 text-center">
      <div class="text-[11px] text-slate-400">오늘 공부</div>
      <div class="text-sm font-extrabold text-sky-400 mt-1 tabular-nums">${formatDurationKo(tToday)}</div>
    </div>
    <div class="card p-3 text-center">
      <div class="text-[11px] text-slate-400">최근 7일</div>
      <div class="text-sm font-extrabold text-white mt-1 tabular-nums">${formatDurationKo(t7d)}</div>
    </div>
    <div class="card p-3 text-center">
      <div class="text-[11px] text-slate-400">기록 / 파일</div>
      <div class="text-sm font-extrabold text-indigo-300 mt-1 tabular-nums">${studyLogs.length}건 · ${totalFiles}개</div>
    </div>`;

  renderSelectBar("study", studyLogs.map(l => l.id));

  const showFiles = admin || state.visibility.attachments;
  const listEl = document.getElementById("study-list");
  if (!studyLogs.length) {
    listEl.innerHTML = `<div class="text-xs text-slate-500 text-center py-6">공부 기록이 아직 없습니다.</div>`;
    return;
  }

  listEl.innerHTML = studyLogs.map(log => {
    const dur = (log.endTime || Date.now()) - log.startTime;
    const checked = selectedIds.study.has(log.id) ? "checked" : "";
    const filesHtml = showFiles ? renderAttachmentList(log.attachments || [], "study", log.id) : `<div class="text-[11px] text-slate-500 italic">첨부파일 비공개 설정됨</div>`;
    return `
      <div class="p-3.5 rounded-xl bg-[#0B1120] border border-slate-800 space-y-2">
        <div class="flex items-start justify-between gap-2">
          <div class="flex items-start gap-2 min-w-0">
            ${admin && selectMode.study ? `<input type="checkbox" ${checked} onchange="toggleItemSelect('study','${log.id}')" class="mt-1 w-4 h-4 accent-rose-500 shrink-0"/>` : ""}
            <div class="min-w-0">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="text-xs font-bold text-sky-300">${esc(log.subCategory || "공부")}</span>
                <span class="text-[11px] text-slate-400 tabular-nums">${formatDateTimeShort(log.startTime)}</span>
                <span class="text-[11px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 tabular-nums">${formatDurationKo(dur)}</span>
              </div>
              ${log.detail ? `<p class="text-xs text-slate-200 mt-1 break-words">${esc(log.detail)}</p>` : ""}
            </div>
          </div>
          ${admin && !selectMode.study ? `<button onclick="deleteSingleItem('study','${log.id}')" class="text-slate-500 hover:text-rose-400 text-sm shrink-0">🗑️</button>` : ""}
        </div>
        <div class="space-y-1.5 pt-1 border-t border-slate-800/80">
          ${filesHtml}
          ${admin ? `
            <label class="inline-flex items-center gap-1 text-[11px] text-sky-400 hover:text-sky-300 cursor-pointer pt-1">
              <span>+ 스샷 / PDF 추가</span>
              <input type="file" accept="image/*,application/pdf" multiple onchange="attachFilesToRecord(event, 'study', '${log.id}')" class="hidden" />
            </label>` : ""}
        </div>
      </div>`;
  }).join("");
}

async function addManualStudyLog() {
  const dateStr = document.getElementById("study-date-input").value || todayStr();
  const mins = Number(document.getElementById("study-min-input").value) || 0;
  const sub = document.getElementById("study-sub-select").value || "공부";
  const detail = document.getElementById("study-detail-input").value.trim();
  const fileInput = document.getElementById("study-file-input");

  const startMs = new Date(dateStr + "T12:00:00").getTime();
  const endMs = startMs + Math.max(mins, 1) * 60000;
  const attachments = [];

  if (fileInput.files && fileInput.files.length) {
    showToast("구글 드라이브로 파일 업로드 중...", "info");
    for (const file of fileInput.files) {
      const uploaded = await uploadFileToDrive(file);
      if (uploaded) attachments.push(uploaded);
    }
  }

  state.activityLogs.push({
    id: genId("act"),
    categoryId: "study",
    subCategory: sub,
    detail: detail || `${sub} 기록`,
    startTime: startMs,
    endTime: endMs,
    attachments
  });

  document.getElementById("study-min-input").value = "";
  document.getElementById("study-detail-input").value = "";
  fileInput.value = "";

  if (await savePublicState()) showToast("공부 기록이 저장되었습니다!", "success");
}

/* ==========================================================================
   TAB 3-1: 운동 - 체중 & BMI
   ========================================================================== */
function renderWeightSection() {
  const admin = isAdmin();
  document.getElementById("weight-admin-panel").classList.toggle("hidden", !admin);
  document.getElementById("weight-select-toggle").classList.toggle("hidden", !admin);
  document.getElementById("input-height").value = state.heightCm || 175;

  const sorted = [...state.weightLogs].sort((a, b) => a.date.localeCompare(b.date));
  const latest = sorted[sorted.length - 1];
  const prev = sorted[sorted.length - 2];
  renderBmiCard(latest, prev);
  renderWeightChart(sorted);

  const desc = [...sorted].reverse();
  renderSelectBar("weight", desc.map(w => w.id));
  const listEl = document.getElementById("weight-list");
  if (!desc.length) {
    listEl.innerHTML = `<div class="text-xs text-slate-500 text-center py-5">몸무게 기록이 없습니다.</div>`;
    return;
  }
  listEl.innerHTML = desc.map((item, idx) => {
    const older = desc[idx + 1];
    const diff = older ? +(item.weight - older.weight).toFixed(1) : null;
    const diffHtml = diff === null ? "" : `<span class="text-[11px] ml-1.5 ${diff > 0 ? "text-rose-400" : diff < 0 ? "text-emerald-400" : "text-slate-400"}">${diff > 0 ? "+" : ""}${diff}kg</span>`;
    const bmi = calcBMI(item.weight, state.heightCm);
    const checked = selectedIds.weight.has(item.id) ? "checked" : "";
    return `
      <div class="flex items-center justify-between p-2.5 rounded-xl bg-[#0B1120] border border-slate-800 text-xs">
        <div class="flex items-center gap-2">
          ${admin && selectMode.weight ? `<input type="checkbox" ${checked} onchange="toggleItemSelect('weight','${item.id}')" class="w-4 h-4 accent-rose-500"/>` : ""}
          <span class="text-slate-400 tabular-nums">${esc(item.date)}</span>
          <span class="font-bold text-white tabular-nums">${item.weight.toFixed(1)} kg</span>${diffHtml}
        </div>
        <div class="flex items-center gap-2">
          <span class="text-[11px] text-slate-400 tabular-nums">BMI ${bmi.toFixed(1)}</span>
          ${admin && !selectMode.weight ? `<button onclick="deleteSingleItem('weight','${item.id}')" class="text-slate-500 hover:text-rose-400">🗑️</button>` : ""}
        </div>
      </div>`;
  }).join("");
}

function calcBMI(weightKg, heightCm) {
  const m = (heightCm || 175) / 100;
  return weightKg / (m * m);
}

function getBmiCategory(bmi) {
  if (bmi < 18.5) return { label: "저체중", color: "#38BDF8" };
  if (bmi < 23) return { label: "정상", color: "#34D399" };
  if (bmi < 25) return { label: "과체중", color: "#FBBF24" };
  if (bmi < 30) return { label: "비만", color: "#FB923C" };
  return { label: "고도비만", color: "#F43F5E" };
}

function renderBmiCard(latest, prev) {
  const el = document.getElementById("bmi-card");
  if (!latest) {
    el.innerHTML = `<div class="text-xs text-slate-400">키 ${state.heightCm}cm 기준 · 첫 몸무게를 입력하면 BMI가 자동 계산됩니다.</div>`;
    return;
  }
  const bmi = calcBMI(latest.weight, state.heightCm);
  const cat = getBmiCategory(bmi);
  const pct = Math.min(100, Math.max(0, ((bmi - 15) / 20) * 100));
  const diff = prev ? +(latest.weight - prev.weight).toFixed(1) : null;
  el.innerHTML = `
    <div class="flex items-end justify-between">
      <div>
        <div class="text-xs text-slate-400">최근 체중 (${esc(latest.date)}) · 키 ${state.heightCm}cm</div>
        <div class="text-2xl font-extrabold text-white tabular-nums mt-0.5">
          ${latest.weight.toFixed(1)} <span class="text-sm font-normal text-slate-400">kg</span>
          ${diff !== null ? `<span class="text-xs ml-1.5 ${diff > 0 ? "text-rose-400" : "text-emerald-400"}">(${diff > 0 ? "+" : ""}${diff}kg)</span>` : ""}
        </div>
      </div>
      <div class="text-right">
        <span class="text-xs font-bold px-2.5 py-1 rounded-full" style="background:${cat.color}22;color:${cat.color}">${cat.label}</span>
        <div class="text-sm font-bold text-white mt-1 tabular-nums">BMI ${bmi.toFixed(1)}</div>
      </div>
    </div>
    <div class="relative h-2 rounded-full overflow-hidden bg-gradient-to-r from-sky-400 via-emerald-400 via-amber-400 to-rose-500">
      <div class="absolute top-0 bottom-0 w-1.5 bg-white shadow" style="left:calc(${pct}% - 3px)"></div>
    </div>
    <div class="flex justify-between text-[10px] text-slate-500 tabular-nums">
      <span>15</span><span>18.5</span><span>23</span><span>25</span><span>30</span><span>35</span>
    </div>`;
}

function renderWeightChart(sorted) {
  const scrollEl = document.getElementById("weight-chart-scroll");
  const innerEl = document.getElementById("weight-chart-inner");
  const width = Math.max(scrollEl.clientWidth || 320, sorted.length * 46);
  innerEl.style.width = width + "px";

  const ctx = document.getElementById("weight-chart-canvas");
  if (charts.weight) charts.weight.destroy();
  charts.weight = new Chart(ctx, {
    type: "line",
    data: {
      labels: sorted.map(w => w.date.slice(5)),
      datasets: [{
        label: "몸무게(kg)",
        data: sorted.map(w => w.weight),
        borderColor: "#34D399",
        backgroundColor: "rgba(52,211,153,0.15)",
        fill: true,
        tension: 0.3,
        pointRadius: 3.5,
        pointBackgroundColor: "#34D399"
      }]
    },
    options: baseLineOptions("kg")
  });
  setTimeout(() => { scrollEl.scrollLeft = scrollEl.scrollWidth; }, 30);
}

async function updateHeight() {
  const val = Number(document.getElementById("input-height").value);
  if (val >= 100 && val <= 250) {
    state.heightCm = val;
    await savePublicState();
  }
}

async function addWeightLog() {
  const date = document.getElementById("input-weight-date").value || todayStr();
  const weight = Number(document.getElementById("input-weight-val").value);
  if (!weight || weight < 20 || weight > 300) {
    showToast("올바른 몸무게를 입력해 주세요.", "error");
    return;
  }
  const existing = state.weightLogs.find(w => w.date === date);
  if (existing) existing.weight = weight;
  else state.weightLogs.push({ id: genId("wt"), date, weight });
  document.getElementById("input-weight-val").value = "";
  if (await savePublicState()) showToast("몸무게 기록 완료!", "success");
}

/* ==========================================================================
   TAB 3-2: 운동 - 러닝 & AI 스샷 자동 입력
   ========================================================================== */
function setRunChartMode(mode) {
  runChartMode = mode;
  renderRunningSection();
}

function renderRunningSection() {
  const admin = isAdmin();
  document.getElementById("running-admin-panel").classList.toggle("hidden", !admin);
  document.getElementById("running-select-toggle").classList.toggle("hidden", !admin);

  document.getElementById("run-chart-mode-dist").className = runChartMode === "dist" ? "px-2 py-1 rounded-md bg-emerald-500 text-slate-950 font-bold" : "px-2 py-1 rounded-md text-slate-400";
  document.getElementById("run-chart-mode-pace").className = runChartMode === "pace" ? "px-2 py-1 rounded-md bg-emerald-500 text-slate-950 font-bold" : "px-2 py-1 rounded-md text-slate-400";

  const sorted = [...state.runningLogs].sort((a, b) => a.date.localeCompare(b.date));
  const scrollEl = document.getElementById("run-chart-scroll");
  const innerEl = document.getElementById("run-chart-inner");
  innerEl.style.width = Math.max(scrollEl.clientWidth || 320, sorted.length * 48) + "px";

  const ctx = document.getElementById("run-chart-canvas");
  if (charts.running) charts.running.destroy();
  const isDist = runChartMode === "dist";
  charts.running = new Chart(ctx, {
    type: "line",
    data: {
      labels: sorted.map(r => r.date.slice(5)),
      datasets: [{
        label: isDist ? "거리(km)" : "페이스(분/km)",
        data: sorted.map(r => isDist ? r.distanceKm : +(r.durationSec / 60 / Math.max(r.distanceKm, 0.01)).toFixed(2)),
        borderColor: isDist ? "#34D399" : "#38BDF8",
        backgroundColor: isDist ? "rgba(52,211,153,0.15)" : "rgba(56,189,248,0.15)",
        fill: true,
        tension: 0.3,
        pointRadius: 3.5
      }]
    },
    options: baseLineOptions(isDist ? "km" : "분/km", !isDist)
  });
  setTimeout(() => { scrollEl.scrollLeft = scrollEl.scrollWidth; }, 30);

  const desc = [...sorted].reverse();
  renderSelectBar("running", desc.map(r => r.id));
  const showFiles = admin || state.visibility.attachments;
  const listEl = document.getElementById("running-list");
  if (!desc.length) {
    listEl.innerHTML = `<div class="text-xs text-slate-500 text-center py-5">러닝 기록이 없습니다.</div>`;
    return;
  }

  listEl.innerHTML = desc.map(r => {
    const pace = formatPace(r.durationSec, r.distanceKm);
    const checked = selectedIds.running.has(r.id) ? "checked" : "";
    const filesHtml = showFiles ? renderAttachmentList(r.attachments || [], "running", r.id) : "";
    return `
      <div class="p-3 rounded-xl bg-[#0B1120] border border-slate-800 space-y-2 text-xs">
        <div class="flex items-start justify-between gap-2">
          <div class="flex items-start gap-2">
            ${admin && selectMode.running ? `<input type="checkbox" ${checked} onchange="toggleItemSelect('running','${r.id}')" class="mt-0.5 w-4 h-4 accent-rose-500"/>` : ""}
            <div>
              <div class="flex items-center gap-2 flex-wrap">
                <span class="text-slate-400 tabular-nums">${esc(r.date)}</span>
                <span class="font-extrabold text-emerald-400 tabular-nums">${r.distanceKm.toFixed(2)} km</span>
                <span class="text-white font-semibold tabular-nums">${formatMinSec(r.durationSec)}</span>
                <span class="text-[11px] px-1.5 py-0.5 rounded bg-slate-800 text-sky-300 tabular-nums">${pace}</span>
              </div>
              ${r.note ? `<p class="text-slate-300 mt-1">${esc(r.note)}</p>` : ""}
            </div>
          </div>
          ${admin && !selectMode.running ? `<button onclick="deleteSingleItem('running','${r.id}')" class="text-slate-500 hover:text-rose-400">🗑️</button>` : ""}
        </div>
        ${filesHtml}
        ${admin ? `
          <label class="inline-flex items-center gap-1 text-[11px] text-emerald-400 cursor-pointer">
            <span>+ 러닝 스샷 추가</span>
            <input type="file" accept="image/*" onchange="attachFilesToRecord(event, 'running', '${r.id}')" class="hidden" />
          </label>` : ""}
      </div>`;
  }).join("");
}

async function handleRunningScreenshotSelected(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  pendingRunFile = file;

  const previewBox = document.getElementById("run-preview-box");
  const statusEl = document.getElementById("run-ai-status");
  previewBox.innerHTML = `<img src="${URL.createObjectURL(file)}" class="max-h-36 rounded-lg border border-slate-700 mt-1"/>`;
  previewBox.classList.remove("hidden");

  if (!adminConfig.gasUrl) {
    statusEl.textContent = "ℹ️ AI 자동 인식을 쓰려면 설정(⚙️)에서 Google Apps Script를 연동해 주세요.";
    statusEl.className = "text-xs text-amber-300";
    statusEl.classList.remove("hidden");
    return;
  }

  statusEl.textContent = "🤖 AI가 러닝 스샷에서 거리와 시간을 읽는 중...";
  statusEl.className = "text-xs text-sky-300";
  statusEl.classList.remove("hidden");

  try {
    const compressed = await compressImageToBase64(file);
    const res = await callGas({
      action: "analyzeRunning",
      mimeType: compressed.mimeType,
      base64: compressed.base64
    });
    if (res && res.ok && res.data) {
      const d = res.data;
      if (d.date) document.getElementById("run-date").value = d.date;
      if (d.distanceKm) document.getElementById("run-dist").value = d.distanceKm;
      if (d.minutes !== undefined) document.getElementById("run-min").value = d.minutes;
      if (d.seconds !== undefined) document.getElementById("run-sec").value = d.seconds;
      if (d.note) document.getElementById("run-note").value = d.note;
      statusEl.textContent = "✅ AI 자동 입력 완료! 수치를 확인 후 저장하세요.";
      statusEl.className = "text-xs text-emerald-400 font-semibold";
      if (document.getElementById("run-ai-autosave").checked) {
        await addRunningLog();
      }
    } else {
      throw new Error((res && res.error) || "분석 실패");
    }
  } catch (err) {
    statusEl.textContent = "⚠️ AI 분석 실패 (직접 입력 가능): " + err.message;
    statusEl.className = "text-xs text-rose-400";
  }
}

async function addRunningLog() {
  const date = document.getElementById("run-date").value || todayStr();
  const distanceKm = Number(document.getElementById("run-dist").value);
  const mins = Number(document.getElementById("run-min").value) || 0;
  const secs = Number(document.getElementById("run-sec").value) || 0;
  const note = document.getElementById("run-note").value.trim();
  const durationSec = mins * 60 + secs;

  if (!distanceKm || durationSec <= 0) {
    showToast("거리와 소요 시간을 입력해 주세요.", "error");
    return;
  }

  const attachments = [];
  if (pendingRunFile) {
    if (adminConfig.gasUrl) {
      showToast("러닝 스샷을 구글 드라이브에 저장 중...", "info");
      const uploaded = await uploadFileToDrive(pendingRunFile);
      if (uploaded) attachments.push(uploaded);
    } else {
      showToast("드라이브 미연동으로 스샷 없이 수치만 저장합니다.", "info");
    }
  }

  state.runningLogs.push({ id: genId("run"), date, distanceKm, durationSec, note, attachments });
  pendingRunFile = null;
  document.getElementById("run-dist").value = "";
  document.getElementById("run-min").value = "";
  document.getElementById("run-sec").value = "";
  document.getElementById("run-note").value = "";
  document.getElementById("run-screenshot-input").value = "";
  document.getElementById("run-preview-box").classList.add("hidden");
  document.getElementById("run-ai-status").classList.add("hidden");

  if (await savePublicState()) showToast("러닝 기록 저장 완료!", "success");
}

/* ==========================================================================
   TAB 3-3: 운동 - 근력운동
   ========================================================================== */
function renderStrengthSection() {
  const admin = isAdmin();
  document.getElementById("strength-admin-panel").classList.toggle("hidden", !admin);
  document.getElementById("strength-select-toggle").classList.toggle("hidden", !admin);

  document.getElementById("str-preset-chips").innerHTML = STRENGTH_PRESETS.map(p =>
    `<button onclick="document.getElementById('str-name').value='${escAttr(p)}'" class="px-2 py-1 rounded-full text-[11px] bg-[#0B1120] border border-slate-700 text-slate-300 hover:border-emerald-400">${esc(p)}</button>`
  ).join("");

  const names = [...new Set(state.strengthLogs.map(s => s.name))];
  const filterSel = document.getElementById("str-chart-filter");
  const prevVal = filterSel.value || "ALL";
  filterSel.innerHTML = `<option value="ALL">전체 일일 볼륨</option>` + names.map(n => `<option value="${escAttr(n)}">${esc(n)}</option>`).join("");
  filterSel.value = names.includes(prevVal) ? prevVal : "ALL";

  renderStrengthChart();

  const desc = [...state.strengthLogs].sort((a, b) => b.date.localeCompare(a.date));
  renderSelectBar("strength", desc.map(s => s.id));
  const listEl = document.getElementById("strength-list");
  if (!desc.length) {
    listEl.innerHTML = `<div class="text-xs text-slate-500 text-center py-5">근력운동 기록이 없습니다.</div>`;
    return;
  }
  listEl.innerHTML = desc.map(s => {
    const vol = Math.round(s.weightKg * s.reps * s.sets);
    const checked = selectedIds.strength.has(s.id) ? "checked" : "";
    return `
      <div class="flex items-center justify-between p-2.5 rounded-xl bg-[#0B1120] border border-slate-800 text-xs">
        <div class="flex items-start gap-2">
          ${admin && selectMode.strength ? `<input type="checkbox" ${checked} onchange="toggleItemSelect('strength','${s.id}')" class="mt-0.5 w-4 h-4 accent-rose-500"/>` : ""}
          <div>
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="text-slate-400 tabular-nums">${esc(s.date)}</span>
              <span class="font-bold text-white">${esc(s.name)}</span>
              <span class="text-emerald-400 tabular-nums">${s.weightKg}kg × ${s.reps}회 × ${s.sets}세트</span>
            </div>
            ${s.note ? `<p class="text-[11px] text-slate-400 mt-0.5">${esc(s.note)}</p>` : ""}
          </div>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <span class="text-[11px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 tabular-nums">${vol.toLocaleString()}kg</span>
          ${admin && !selectMode.strength ? `<button onclick="deleteSingleItem('strength','${s.id}')" class="text-slate-500 hover:text-rose-400">🗑️</button>` : ""}
        </div>
      </div>`;
  }).join("");
}

function renderStrengthChart() {
  const filter = document.getElementById("str-chart-filter").value || "ALL";
  const filtered = filter === "ALL" ? state.strengthLogs : state.strengthLogs.filter(s => s.name === filter);
  const byDate = {};
  for (const s of filtered) {
    byDate[s.date] = (byDate[s.date] || 0) + s.weightKg * s.reps * s.sets;
  }
  const dates = Object.keys(byDate).sort();
  const scrollEl = document.getElementById("str-chart-scroll");
  const innerEl = document.getElementById("str-chart-inner");
  innerEl.style.width = Math.max(scrollEl.clientWidth || 320, dates.length * 48) + "px";

  const ctx = document.getElementById("str-chart-canvas");
  if (charts.strength) charts.strength.destroy();
  charts.strength = new Chart(ctx, {
    type: "bar",
    data: {
      labels: dates.map(d => d.slice(5)),
      datasets: [{
        label: "총 볼륨(kg)",
        data: dates.map(d => Math.round(byDate[d])),
        backgroundColor: "rgba(52,211,153,0.7)",
        borderRadius: 6
      }]
    },
    options: baseLineOptions("kg")
  });
  setTimeout(() => { scrollEl.scrollLeft = scrollEl.scrollWidth; }, 30);
}

async function addStrengthLog() {
  const date = document.getElementById("str-date").value || todayStr();
  const name = document.getElementById("str-name").value.trim();
  const weightKg = Number(document.getElementById("str-weight").value) || 0;
  const reps = Number(document.getElementById("str-reps").value) || 0;
  const sets = Number(document.getElementById("str-sets").value) || 0;
  const note = document.getElementById("str-note").value.trim();
  if (!name || reps <= 0 || sets <= 0) {
    showToast("종목, 회수, 세트를 입력해 주세요.", "error");
    return;
  }
  state.strengthLogs.push({ id: genId("str"), date, name, weightKg, reps, sets, note });
  document.getElementById("str-note").value = "";
  if (await savePublicState()) showToast("근력운동 기록 저장!", "success");
}

/* ==========================================================================
   TAB 4: 코인 투자 (초기 자본 + 일일 마감 손익/수익률 + 드래그 그래프)
   ========================================================================== */
function setCryptoChartMode(mode) {
  cryptoChartMode = mode;
  renderCryptoTab();
}

function renderCryptoTab() {
  const admin = isAdmin();
  document.getElementById("crypto-admin-panel").classList.toggle("hidden", !admin);
  document.getElementById("crypto-select-toggle").classList.toggle("hidden", !admin);
  document.getElementById("crypto-init-input").value = state.cryptoInitialCapital || 0;

  document.getElementById("crypto-chart-mode-krw").className = cryptoChartMode === "krw" ? "px-2 py-1 rounded-md bg-amber-500 text-slate-950 font-bold" : "px-2 py-1 rounded-md text-slate-400";
  document.getElementById("crypto-chart-mode-pct").className = cryptoChartMode === "pct" ? "px-2 py-1 rounded-md bg-amber-500 text-slate-950 font-bold" : "px-2 py-1 rounded-md text-slate-400";

  const initCap = Number(state.cryptoInitialCapital) || 0;
  const sorted = [...state.cryptoLogs].sort((a, b) => a.date.localeCompare(b.date));
  const latest = sorted[sorted.length - 1];
  const prev = sorted[sorted.length - 2];

  const curCap = latest ? latest.capital : initCap;
  const totalDiff = curCap - initCap;
  const totalPct = initCap > 0 ? (totalDiff / initCap) * 100 : 0;
  const dayDiff = latest && prev ? latest.capital - prev.capital : (latest ? latest.capital - initCap : 0);
  const dayBase = prev ? prev.capital : initCap;
  const dayPct = dayBase > 0 ? (dayDiff / dayBase) * 100 : 0;

  document.getElementById("crypto-stats-cards").innerHTML = `
    <div class="card p-3.5">
      <div class="text-[11px] text-slate-400">현재 자본</div>
      <div class="text-lg font-extrabold text-white mt-1 tabular-nums">${formatKRW(curCap)}</div>
      <div class="text-[11px] text-slate-500 mt-0.5 tabular-nums">원금 ${formatKRW(initCap)}</div>
    </div>
    <div class="card p-3.5">
      <div class="text-[11px] text-slate-400">총 누적 수익률</div>
      <div class="text-lg font-extrabold mt-1 tabular-nums ${totalDiff >= 0 ? "text-emerald-400" : "text-rose-400"}">
        ${totalDiff >= 0 ? "+" : ""}${totalPct.toFixed(2)}%
      </div>
      <div class="text-[11px] tabular-nums ${totalDiff >= 0 ? "text-emerald-300" : "text-rose-300"}">
        ${totalDiff >= 0 ? "+" : ""}${formatKRW(totalDiff)}
      </div>
    </div>
    <div class="card p-3.5 col-span-2 flex items-center justify-between">
      <span class="text-xs text-slate-400">전일 대비 변동</span>
      <span class="text-sm font-bold tabular-nums ${dayDiff >= 0 ? "text-emerald-400" : "text-rose-400"}">
        ${dayDiff >= 0 ? "+" : ""}${formatKRW(dayDiff)} (${dayDiff >= 0 ? "+" : ""}${dayPct.toFixed(2)}%)
      </span>
    </div>`;

  // 그래프
  const scrollEl = document.getElementById("crypto-chart-scroll");
  const innerEl = document.getElementById("crypto-chart-inner");
  innerEl.style.width = Math.max(scrollEl.clientWidth || 320, sorted.length * 48) + "px";

  const isKrw = cryptoChartMode === "krw";
  const values = sorted.map(c => isKrw ? c.capital : (initCap > 0 ? +(((c.capital - initCap) / initCap) * 100).toFixed(2) : 0));
  const refLine = sorted.map(() => (isKrw ? initCap : 0));

  const ctx = document.getElementById("crypto-chart-canvas");
  if (charts.crypto) charts.crypto.destroy();
  charts.crypto = new Chart(ctx, {
    type: "line",
    data: {
      labels: sorted.map(c => c.date.slice(5)),
      datasets: [
        {
          label: isKrw ? "자본(원)" : "누적 수익률(%)",
          data: values,
          borderColor: "#F59E0B",
          backgroundColor: "rgba(245,158,11,0.15)",
          fill: true,
          tension: 0.25,
          pointRadius: 3.5
        },
        {
          label: isKrw ? "초기 원금" : "0% 기준",
          data: refLine,
          borderColor: "#64748B",
          borderDash: [5, 5],
          borderWidth: 1.5,
          pointRadius: 0,
          fill: false
        }
      ]
    },
    options: baseLineOptions(isKrw ? "원" : "%")
  });
  setTimeout(() => { scrollEl.scrollLeft = scrollEl.scrollWidth; }, 30);

  // 리스트
  const desc = [...sorted].reverse();
  renderSelectBar("crypto", desc.map(c => c.id));
  const listEl = document.getElementById("crypto-list");
  if (!desc.length) {
    listEl.innerHTML = `<div class="text-xs text-slate-500 text-center py-5">코인 정산 기록이 없습니다.</div>`;
    return;
  }
  listEl.innerHTML = desc.map((c, idx) => {
    const prevItem = desc[idx + 1];
    const base = prevItem ? prevItem.capital : initCap;
    const dDiff = c.capital - base;
    const tPct = initCap > 0 ? (((c.capital - initCap) / initCap) * 100).toFixed(2) : "0.00";
    const checked = selectedIds.crypto.has(c.id) ? "checked" : "";
    return `
      <div class="p-3 rounded-xl bg-[#0B1120] border border-slate-800 flex items-start justify-between gap-2 text-xs">
        <div class="flex items-start gap-2">
          ${admin && selectMode.crypto ? `<input type="checkbox" ${checked} onchange="toggleItemSelect('crypto','${c.id}')" class="mt-0.5 w-4 h-4 accent-rose-500"/>` : ""}
          <div>
            <div class="flex items-center gap-2 flex-wrap">
              <span class="text-slate-400 tabular-nums">${esc(c.date)}</span>
              <span class="font-extrabold text-white tabular-nums">${formatKRW(c.capital)}</span>
              <span class="tabular-nums ${Number(tPct) >= 0 ? "text-emerald-400" : "text-rose-400"} font-bold">(${Number(tPct) >= 0 ? "+" : ""}${tPct}%)</span>
            </div>
            <div class="text-[11px] mt-0.5 tabular-nums ${dDiff >= 0 ? "text-emerald-300" : "text-rose-300"}">
              전일대비 ${dDiff >= 0 ? "+" : ""}${formatKRW(dDiff)}
              ${c.memo ? `<span class="text-slate-400 ml-1.5">· ${esc(c.memo)}</span>` : ""}
            </div>
          </div>
        </div>
        ${admin && !selectMode.crypto ? `<button onclick="deleteSingleItem('crypto','${c.id}')" class="text-slate-500 hover:text-rose-400">🗑️</button>` : ""}
      </div>`;
  }).join("");
}

async function saveInitialCapital() {
  const val = Number(document.getElementById("crypto-init-input").value);
  if (val < 0) return;
  state.cryptoInitialCapital = val;
  if (await savePublicState()) showToast("초기 자본이 저장되었습니다.", "success");
}

async function addCryptoLog() {
  const date = document.getElementById("crypto-date").value || todayStr();
  const capital = Number(document.getElementById("crypto-capital").value);
  const memo = document.getElementById("crypto-memo").value.trim();
  if (isNaN(capital) || capital < 0 || document.getElementById("crypto-capital").value === "") {
    showToast("현재 자본 금액을 입력해 주세요.", "error");
    return;
  }
  const existing = state.cryptoLogs.find(c => c.date === date);
  if (existing) { existing.capital = capital; existing.memo = memo; }
  else state.cryptoLogs.push({ id: genId("cry"), date, capital, memo });
  document.getElementById("crypto-capital").value = "";
  document.getElementById("crypto-memo").value = "";
  if (await savePublicState()) showToast("일일 자본 기록 완료!", "success");
}

/* ==========================================================================
   첨부파일 (구글 드라이브 업로드 / 미리보기 / 파일명 수정 / 삭제)
   ========================================================================== */
function renderAttachmentList(files, scope, recordId) {
  if (!files || !files.length) return "";
  const admin = isAdmin();
  return `<div class="space-y-1.5">` + files.map(f => {
    const isPdf = (f.mimeType || "").includes("pdf") || f.name.toLowerCase().endsWith(".pdf");
    return `
      <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-900/90 border border-slate-800 text-xs">
        <button onclick="openFilePreview('${scope}','${recordId}','${f.id}')" class="flex items-center gap-1.5 min-w-0 text-left hover:text-sky-300">
          <span class="px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${isPdf ? "bg-rose-500/20 text-rose-300" : "bg-sky-500/20 text-sky-300"}">${isPdf ? "PDF" : "IMG"}</span>
          <span class="truncate text-slate-200 underline decoration-slate-600">${esc(f.name)}</span>
        </button>
        ${admin ? `
          <div class="flex items-center gap-1.5 shrink-0">
            <button onclick="openRenameModal('${scope}','${recordId}','${f.id}')" class="text-slate-400 hover:text-sky-300" title="파일명 수정">✏️</button>
            <button onclick="deleteAttachment('${scope}','${recordId}','${f.id}')" class="text-slate-500 hover:text-rose-400" title="파일 삭제">✕</button>
          </div>` : ""}
      </div>`;
  }).join("") + `</div>`;
}

function findRecord(scope, recordId) {
  if (scope === "study") return state.activityLogs.find(l => l.id === recordId);
  if (scope === "running") return state.runningLogs.find(l => l.id === recordId);
  return null;
}

async function attachFilesToRecord(e, scope, recordId) {
  const files = e.target.files;
  if (!files || !files.length) return;
  const rec = findRecord(scope, recordId);
  if (!rec) return;
  if (!adminConfig.gasUrl) {
    showToast("먼저 설정(⚙️)에서 Google Apps Script를 연동해 주세요.", "error");
    e.target.value = "";
    return;
  }
  showToast(`파일 ${files.length}개 업로드 중...`, "info");
  let count = 0;
  for (const file of files) {
    const uploaded = await uploadFileToDrive(file);
    if (uploaded) {
      rec.attachments = rec.attachments || [];
      rec.attachments.push(uploaded);
      count++;
    }
  }
  e.target.value = "";
  if (count > 0 && await savePublicState()) {
    showToast(`${count}개 파일 업로드 완료!`, "success");
  }
}

async function uploadFileToDrive(file) {
  if (!adminConfig.gasUrl) {
    showToast("구글 드라이브 연동 URL이 설정되지 않았습니다.", "error");
    return null;
  }
  try {
    let base64, mimeType;
    if (file.type.startsWith("image/")) {
      const comp = await compressImageToBase64(file);
      base64 = comp.base64;
      mimeType = comp.mimeType;
    } else {
      if (file.size > 20 * 1024 * 1024) {
        showToast("PDF는 20MB 이하 파일만 업로드할 수 있습니다.", "error");
        return null;
      }
      base64 = await readFileAsBase64(file);
      mimeType = file.type || "application/pdf";
    }
    const res = await callGas({ action: "upload", name: file.name, mimeType, base64 });
    if (res && res.ok) {
      return {
        id: genId("file"),
        name: file.name,
        mimeType,
        driveId: res.fileId,
        url: res.viewUrl,
        previewUrl: res.previewUrl || res.viewUrl
      };
    }
    throw new Error((res && res.error) || "업로드 오류");
  } catch (err) {
    showToast("업로드 실패: " + err.message, "error");
    return null;
  }
}

function openFilePreview(scope, recordId, fileId) {
  const rec = findRecord(scope, recordId);
  const f = rec && (rec.attachments || []).find(x => x.id === fileId);
  if (!f) return;
  document.getElementById("preview-title").textContent = f.name;
  document.getElementById("preview-open-link").href = f.url || "#";
  const body = document.getElementById("preview-body");
  const isPdf = (f.mimeType || "").includes("pdf") || f.name.toLowerCase().endsWith(".pdf");

  if (isPdf) {
    const embedUrl = f.driveId ? `https://drive.google.com/file/d/${f.driveId}/preview` : f.previewUrl;
    body.innerHTML = `<iframe src="${escAttr(embedUrl)}" class="w-full h-[65vh] rounded-lg border-0 bg-white"></iframe>`;
  } else {
    const imgUrl = f.driveId ? `https://lh3.googleusercontent.com/d/${f.driveId}=w1400` : f.url;
    body.innerHTML = `<img src="${escAttr(imgUrl)}" alt="${escAttr(f.name)}" class="max-h-[70vh] max-w-full rounded-lg object-contain" onerror="this.outerHTML='<div class=\\'text-xs text-slate-400 p-6 text-center\\'>미리보기를 불러올 수 없습니다. 우측 상단 [새 창 열기]를 눌러 확인해 주세요.</div>'" />`;
  }
  openModal("modal-preview");
}

function openRenameModal(scope, recordId, fileId) {
  const rec = findRecord(scope, recordId);
  const f = rec && (rec.attachments || []).find(x => x.id === fileId);
  if (!f) return;
  renameContext = { scope, recordId, fileId };
  document.getElementById("rename-input").value = f.name;
  openModal("modal-rename");
}

async function confirmRenameFile() {
  if (!renameContext) return;
  const newName = document.getElementById("rename-input").value.trim();
  if (!newName) return;
  const rec = findRecord(renameContext.scope, renameContext.recordId);
  const f = rec && (rec.attachments || []).find(x => x.id === renameContext.fileId);
  if (!f) return;
  f.name = newName;
  if (f.driveId && adminConfig.gasUrl) {
    callGas({ action: "rename", fileId: f.driveId, newName }).catch(() => {});
  }
  closeModal("modal-rename");
  if (await savePublicState()) showToast("파일명이 수정되었습니다.", "success");
}

function deleteAttachment(scope, recordId, fileId) {
  openConfirm("파일 삭제", "이 첨부파일을 기록과 구글 드라이브에서 삭제할까요?", async () => {
    const rec = findRecord(scope, recordId);
    if (!rec) return;
    const target = (rec.attachments || []).find(x => x.id === fileId);
    rec.attachments = (rec.attachments || []).filter(x => x.id !== fileId);
    if (target && target.driveId && adminConfig.gasUrl) {
      callGas({ action: "delete", fileId: target.driveId }).catch(() => {});
    }
    if (await savePublicState()) showToast("파일이 삭제되었습니다.");
  });
}

/* ==========================================================================
   개별 삭제 & 다중 선택 삭제
   ========================================================================== */
function toggleSelectMode(section) {
  selectMode[section] = !selectMode[section];
  selectedIds[section].clear();
  renderActiveTab();
}

function toggleItemSelect(section, id) {
  if (selectedIds[section].has(id)) selectedIds[section].delete(id);
  else selectedIds[section].add(id);
  renderActiveTab();
}

function toggleSelectAll(section, allIds) {
  if (selectedIds[section].size === allIds.length) selectedIds[section].clear();
  else allIds.forEach(id => selectedIds[section].add(id));
  renderActiveTab();
}

function renderSelectBar(section, allIds) {
  const bar = document.getElementById(`${section}-select-bar`);
  const toggleBtn = document.getElementById(`${section}-select-toggle`);
  if (!bar) return;
  if (!isAdmin() || !selectMode[section]) {
    bar.classList.add("hidden");
    if (toggleBtn) toggleBtn.textContent = "선택 삭제";
    return;
  }
  if (toggleBtn) toggleBtn.textContent = "취소";
  bar.classList.remove("hidden");
  const count = selectedIds[section].size;
  const idsArg = JSON.stringify(allIds).replace(/"/g, "'");
  bar.innerHTML = `
    <button onclick="toggleSelectAll('${section}', ${idsArg})" class="text-slate-200 underline">
      ${count === allIds.length && allIds.length > 0 ? "전체 해제" : "전체 선택"} (${count}/${allIds.length})
    </button>
    <button onclick="deleteSelectedItems('${section}')" class="px-3 py-1 rounded-lg bg-rose-500 text-white font-bold ${count === 0 ? "opacity-40 pointer-events-none" : ""}">
      선택 ${count}개 삭제
    </button>`;
}

function deleteSingleItem(section, id) {
  openConfirm("기록 삭제", "선택한 기록을 삭제하시겠습니까?", async () => {
    await executeDeleteIds(section, new Set([id]));
  });
}

function deleteSelectedItems(section) {
  const ids = new Set(selectedIds[section]);
  if (!ids.size) return;
  openConfirm("선택 기록 삭제", `선택한 ${ids.size}개의 기록을 모두 삭제하시겠습니까?`, async () => {
    await executeDeleteIds(section, ids);
    selectMode[section] = false;
    selectedIds[section].clear();
  });
}

async function executeDeleteIds(section, idSet) {
  const driveIdsToDelete = [];
  if (section === "timeline" || section === "study") {
    const deletedLive = state.activityLogs.some(l => idSet.has(l.id) && !l.endTime);
    state.activityLogs.forEach(l => {
      if (idSet.has(l.id) && l.attachments) l.attachments.forEach(a => a.driveId && driveIdsToDelete.push(a.driveId));
    });
    state.activityLogs = state.activityLogs.filter(l => !idSet.has(l.id));
    if (deletedLive && state.activityLogs.length) {
      // 실수로 LIVE 상태를 지웠을 때 직전 활동으로 복귀
      state.activityLogs[state.activityLogs.length - 1].endTime = null;
    }
  } else if (section === "weight") {
    state.weightLogs = state.weightLogs.filter(x => !idSet.has(x.id));
  } else if (section === "running") {
    state.runningLogs.forEach(l => {
      if (idSet.has(l.id) && l.attachments) l.attachments.forEach(a => a.driveId && driveIdsToDelete.push(a.driveId));
    });
    state.runningLogs = state.runningLogs.filter(x => !idSet.has(x.id));
  } else if (section === "strength") {
    state.strengthLogs = state.strengthLogs.filter(x => !idSet.has(x.id));
  } else if (section === "crypto") {
    state.cryptoLogs = state.cryptoLogs.filter(x => !idSet.has(x.id));
  }

  if (adminConfig.gasUrl) {
    driveIdsToDelete.forEach(fid => callGas({ action: "delete", fileId: fid }).catch(() => {}));
  }
  if (await savePublicState()) showToast("삭제되었습니다.");
}

/* ==========================================================================
   관리자 설정 (공개범위 / 카테고리 / GAS 연동 / 백업 & 복원)
   ========================================================================== */
function openSettingsModal() {
  if (!currentUser) return;
  document.getElementById("vis-study").checked = Boolean(state.visibility.study);
  document.getElementById("vis-exercise").checked = Boolean(state.visibility.exercise);
  document.getElementById("vis-crypto").checked = Boolean(state.visibility.crypto);
  document.getElementById("vis-attachments").checked = Boolean(state.visibility.attachments);
  document.getElementById("gas-url-input").value = adminConfig.gasUrl || "";
  document.getElementById("gas-secret-input").value = adminConfig.gasSecret || "";
  document.getElementById("gas-status-msg").textContent = adminConfig.gasUrl ? "연동 URL이 저장되어 있습니다." : "아직 연동되지 않았습니다.";
  renderSettingsCategories();
  openModal("modal-settings");
}

async function updateVisibilitySetting() {
  state.visibility = {
    study: document.getElementById("vis-study").checked,
    exercise: document.getElementById("vis-exercise").checked,
    crypto: document.getElementById("vis-crypto").checked,
    attachments: document.getElementById("vis-attachments").checked
  };
  await savePublicState();
  showToast("공개 설정이 반영되었습니다.", "success");
}

function renderSettingsCategories() {
  const wrap = document.getElementById("settings-cat-list");
  wrap.innerHTML = state.categories.map(c => `
    <div class="p-3 rounded-xl bg-[#0B1120] border border-slate-800 space-y-2">
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2 text-xs font-bold text-white">
          <span class="w-3 h-3 rounded-full" style="background:${c.color}"></span>
          <span>${esc(c.icon)} ${esc(c.name)}</span>
        </div>
        ${state.categories.length > 1 ? `<button onclick="deleteCategory('${esc(c.id)}')" class="text-xs text-rose-400 hover:underline">삭제</button>` : ""}
      </div>
      <div class="flex flex-wrap gap-1">
        ${(c.subs || []).map(s => `
          <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-800 text-[11px] text-slate-300">
            ${esc(s)} <button onclick="removeSubFromCat('${esc(c.id)}','${escAttr(s)}')" class="text-slate-500 hover:text-rose-400">×</button>
          </span>`).join("")}
      </div>
    </div>`).join("");
}

async function addNewCategory() {
  const icon = document.getElementById("new-cat-icon").value.trim() || "✨";
  const name = document.getElementById("new-cat-name").value.trim();
  const color = document.getElementById("new-cat-color").value || "#A855F7";
  if (!name) return;
  state.categories.push({ id: genId("cat"), name, icon, color, subs: [] });
  document.getElementById("new-cat-name").value = "";
  if (await savePublicState()) {
    renderSettingsCategories();
    showToast(`'${name}' 카테고리 추가됨`, "success");
  }
}

async function deleteCategory(catId) {
  state.categories = state.categories.filter(c => c.id !== catId);
  if (await savePublicState()) {
    renderSettingsCategories();
    showToast("카테고리가 삭제되었습니다.");
  }
}

async function removeSubFromCat(catId, subName) {
  const cat = state.categories.find(c => c.id === catId);
  if (!cat) return;
  cat.subs = (cat.subs || []).filter(s => s !== subName);
  if (await savePublicState()) renderSettingsCategories();
}

/* ---------- 백업 다운로드 & 복원 & 초기화 ---------- */
function downloadBackupJSON() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `mylive-backup-${todayStr()}.json`;
  a.click();
  showToast("백업 JSON 파일 다운로드 완료!", "success");
}

function restoreBackupJSON(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(reader.result);
      openConfirm("백업 복원", "현재 클라우드의 모든 기록을 선택한 백업 파일 내용으로 덮어씁니다. 계속할까요?", async () => {
        state = normalizeState(parsed);
        if (await savePublicState()) {
          closeModal("modal-settings");
          showToast("백업 데이터가 복원되었습니다!", "success");
        }
      });
    } catch {
      showToast("올바른 JSON 백업 파일이 아닙니다.", "error");
    }
    e.target.value = "";
  };
  reader.readAsText(file);
}

function confirmClearAllData() {
  openConfirm("전체 기록 비우기", "모든 활동, 공부, 체중, 러닝, 근력, 코인 기록이 삭제됩니다. (카테고리는 유지) 계속할까요?", async () => {
    state.activityLogs = [];
    state.weightLogs = [];
    state.runningLogs = [];
    state.strengthLogs = [];
    state.cryptoLogs = [];
    if (await savePublicState()) {
      closeModal("modal-settings");
      showToast("모든 기록이 비워졌습니다.");
    }
  });
}

/* ---------- Google Apps Script 통신 & 코드 복사 ---------- */
async function callGas(payload) {
  const res = await fetch(adminConfig.gasUrl, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ ...payload, secret: adminConfig.gasSecret })
  });
  return res.json();
}

async function testGasConnection() {
  await saveAdminConfig();
  if (!adminConfig.gasUrl) return;
  const msgEl = document.getElementById("gas-status-msg");
  msgEl.textContent = "연결 확인 중...";
  try {
    const res = await callGas({ action: "ping" });
    if (res && res.ok) {
      msgEl.textContent = "✅ 구글 드라이브 & AI 서버 연결 성공!";
      showToast("연결 테스트 성공!", "success");
    } else {
      throw new Error((res && res.error) || "인증 실패");
    }
  } catch (err) {
    msgEl.textContent = "❌ 연결 실패: " + err.message;
    showToast("연결 실패: URL과 SECRET_KEY를 확인하세요.", "error");
  }
}

function copyAppsScriptCode() {
  const code = `const SECRET_KEY = '여기에_본인만의_비밀키_입력';
const GEMINI_API_KEY = '여기에_구글_AI_Studio_API키_입력';
const FOLDER_NAME = 'MY_LIVE_UPLOADS';

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    if (body.secret !== SECRET_KEY) return jsonOut({ ok: false, error: 'Unauthorized' });

    if (body.action === 'ping') return jsonOut({ ok: true });

    if (body.action === 'upload') {
      const folder = getOrCreateFolder(FOLDER_NAME);
      const blob = Utilities.newBlob(Utilities.base64Decode(body.base64), body.mimeType, body.name);
      const file = folder.createFile(blob);
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      return jsonOut({
        ok: true,
        fileId: file.getId(),
        viewUrl: 'https://drive.google.com/file/d/' + file.getId() + '/view',
        previewUrl: 'https://drive.google.com/file/d/' + file.getId() + '/preview'
      });
    }

    if (body.action === 'rename') {
      DriveApp.getFileById(body.fileId).setName(body.newName);
      return jsonOut({ ok: true });
    }

    if (body.action === 'delete') {
      DriveApp.getFileById(body.fileId).setTrashed(true);
      return jsonOut({ ok: true });
    }

    if (body.action === 'analyzeRunning') {
      const prompt = '이 러닝 앱 결과 스크린샷에서 날짜(YYYY-MM-DD, 없으면 빈문자열), 거리(km 숫자), 소요시간(분 정수, 초 정수), 한줄 요약 메모(페이스/심박수 등)를 추출해 반드시 다음 JSON 형식으로만 답해줘: {"date":"","distanceKm":0,"minutes":0,"seconds":0,"note":""}';
      const url = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=' + GEMINI_API_KEY;
      const payload = {
        contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: body.mimeType, data: body.base64 } }] }],
        generationConfig: { responseMimeType: 'application/json' }
      };
      const resp = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', payload: JSON.stringify(payload) });
      const json = JSON.parse(resp.getContentText());
      const text = json.candidates[0].content.parts[0].text;
      return jsonOut({ ok: true, data: JSON.parse(text) });
    }

    return jsonOut({ ok: false, error: 'Unknown action' });
  } catch (err) {
    return jsonOut({ ok: false, error: err.toString() });
  }
}

function getOrCreateFolder(name) {
  const it = DriveApp.getFoldersByName(name);
  return it.hasNext() ? it.next() : DriveApp.createFolder(name);
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}`;

  navigator.clipboard.writeText(code).then(() => {
    showToast("Apps Script 코드가 복사되었습니다!", "success");
  }).catch(() => {
    showToast("복사에 실패했습니다. HTTPS 환경에서 다시 시도하세요.", "error");
  });
}

/* ==========================================================================
   공통 유틸리티 (차트 옵션 / 드래그 스크롤 / 압축 / 모달 / 포맷터)
   ========================================================================== */
function baseLineOptions(unit, reverseY = false) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    plugins: { legend: { display: false } },
    scales: {
      x: { ticks: { color: "#94A3B8", font: { size: 10 } }, grid: { color: "rgba(51,65,85,0.25)" } },
      y: {
        reverse: reverseY,
        ticks: { color: "#94A3B8", font: { size: 10 }, callback: v => v.toLocaleString() + (unit === "원" ? "" : "") },
        grid: { color: "rgba(51,65,85,0.25)" }
      }
    }
  };
}

function bindAllDragScrolls() {
  document.querySelectorAll(".drag-scroll").forEach(el => {
    let down = false, startX = 0, scrollLeft = 0;
    el.addEventListener("mousedown", e => { down = true; startX = e.pageX - el.offsetLeft; scrollLeft = el.scrollLeft; });
    el.addEventListener("mouseleave", () => { down = false; });
    el.addEventListener("mouseup", () => { down = false; });
    el.addEventListener("mousemove", e => {
      if (!down) return;
      e.preventDefault();
      el.scrollLeft = scrollLeft - (e.pageX - el.offsetLeft - startX) * 1.3;
    });
  });
}

function compressImageToBase64(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const maxW = 1280;
      const scale = img.width > maxW ? maxW / img.width : 1;
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.78);
      resolve({ mimeType: "image/jpeg", base64: dataUrl.split(",")[1] });
    };
    img.onerror = reject;
    img.src = url;
  });
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result.split(",")[1]);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

function openModal(id) { document.getElementById(id).classList.remove("hidden"); }
function closeModal(id) { document.getElementById(id).classList.add("hidden"); }

function openConfirm(title, message, onOk) {
  document.getElementById("confirm-title").textContent = title;
  document.getElementById("confirm-message").textContent = message;
  confirmCallback = onOk;
  document.getElementById("confirm-ok-btn").onclick = async () => {
    closeModal("modal-confirm");
    if (confirmCallback) await confirmCallback();
  };
  openModal("modal-confirm");
}

function showToast(msg, type = "info") {
  const c = document.getElementById("toast-container");
  const div = document.createElement("div");
  const tone = type === "success" ? "bg-emerald-600 text-white" : type === "error" ? "bg-rose-600 text-white" : "bg-slate-800 text-slate-100 border border-slate-700";
  div.className = `px-4 py-2.5 rounded-xl text-xs font-semibold shadow-lg text-center transition ${tone}`;
  div.textContent = msg;
  c.appendChild(div);
  setTimeout(() => div.remove(), 2800);
}

function setDefaultDateInputs() {
  const d = todayStr();
  ["study-date-input", "input-weight-date", "run-date", "str-date", "crypto-date"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = d;
  });
}

function genId(prefix) { return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`; }
function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function formatTimeHM(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
function formatDateTimeShort(ms) {
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()} ${formatTimeHM(ms)}`;
}
function formatHMS(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}
function formatDurationKo(ms) {
  const mins = Math.max(0, Math.floor(ms / 60000));
  const h = Math.floor(mins / 60), m = mins % 60;
  return h > 0 ? `${h}시간 ${m}분` : `${m}분`;
}
function formatMinSec(sec) {
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${m}분 ${String(s).padStart(2, "0")}초`;
}
function formatPace(sec, km) {
  if (!km || km <= 0) return "-";
  const p = Math.round(sec / km);
  return `${Math.floor(p / 60)}'${String(p % 60).padStart(2, "0")}"/km`;
}
function formatKRW(num) {
  return Math.round(Number(num) || 0).toLocaleString("ko-KR") + "원";
}
function esc(str) {
  return String(str ?? "").replace(/[&<>"']/g, s => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[s]));
}
function escAttr(str) {
  return String(str ?? "").replace(/'/g, "\\'").replace(/"/g, "&quot;");
}

document.addEventListener("DOMContentLoaded", initApp);