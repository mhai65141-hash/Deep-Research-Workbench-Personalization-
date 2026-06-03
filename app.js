// ==============================
// 前端总入口：研究工作台状态机
// ==============================
// 这个文件没有使用 React/Vue，而是用原生 JS 维护一个全局 state。
// 每次用户操作都会修改 state，然后调用 render() 重新绘制当前页面。
// 这样做的好处是原型轻量、便于本地实验；代价是所有状态流转都集中在本文件中。

// 真实后端地址。前端通过这些 API 调用 DeepSeek + Tavily 后端。
const API_BASE = "http://127.0.0.1:8765";
const USE_REAL_API = true;
const ALLOW_MOCK_FALLBACK = false;

// 六个实验阶段。左侧时间轴、主按钮文案、阶段解锁逻辑都依赖这个数组。
const STAGES = [
  { id: "onboarding", name: "任务输入", caption: "画像与研究任务" },
  { id: "plan", name: "研究计划", caption: "选择和编辑路径" },
  { id: "search", name: "搜索执行", caption: "确认搜索方向" },
  { id: "evidence", name: "证据审查", caption: "保留或排除来源" },
  { id: "outline", name: "报告大纲", caption: "调整分析框架" },
  { id: "report", name: "终稿生成", caption: "个性化报告" },
];

// 全局应用状态。
// 静态画像 staticProfile：阶段一由用户填写，主要用于初始计划、解释风格和报告组织。
// 动态画像 dynamicProfile：用户在后续阶段点击、保留、排除、调整重点后逐步形成。
// workflowSteps/searchGroups/evidencePool/outline/report：分别对应阶段二到阶段六的中间产物。
// actionLog：记录 user study 所需的过程性行为。
const state = {
  currentStage: "onboarding",
  unlockedStageIndex: 0,
  loading: null,
  feedback: null,
  apiMode: "待连接",
  flashContext: false,
  lastChanged: null,
  hasSavedProgress: false,
  selectedEvidenceId: null,
  staticProfile: {
    identity: "",
    discipline: "",
    methods: "",
    technicalLevel: "",
    goal: "",
    timeBudget: "",
    riskTolerance: "",
    explanationStyles: [],
    evidenceTypes: [],
  },
  task: {
    title: "",
    description: "",
  },
  dynamicProfile: {
    focus: [],
    deprioritized: [],
    evidencePreference: [],
    confusionPoints: [],
    weights: {
      learningCost: 25,
      contribution: 25,
      publication: 25,
      interest: 25,
    },
  },
  workflowSteps: [],
  searchGroups: [],
  evidencePool: [],
  outline: [],
  report: null,
  actionLog: [],
  undoStack: [],
};

// ---------- 通用状态工具 ----------
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function setState(patch) {
  Object.assign(state, patch);
  render();
}

// 记录用户行为。这里不是系统日志，而是实验数据：用户点击了什么、何时点击、携带哪些上下文。
function logUserAction(actionType, data = {}) {
  state.actionLog.unshift({
    actionType,
    data,
    time: new Date().toLocaleTimeString("zh-CN", { hour12: false }),
  });
  state.actionLog = state.actionLog.slice(0, 24);
}

// 页面右上角的短反馈，用来避免“按钮点了但不知道有没有成功”的问题。
function notify(message, type = "success") {
  state.feedback = { message, type };
  render();
  window.clearTimeout(notify.timer);
  notify.timer = window.setTimeout(() => {
    state.feedback = null;
    render();
  }, 2200);
}

// 给刚发生变化的卡片添加短暂高亮。
function markChanged(type, id) {
  state.lastChanged = { type, id };
  window.clearTimeout(markChanged.timer);
  markChanged.timer = window.setTimeout(() => {
    state.lastChanged = null;
    render();
  }, 900);
}

function isChanged(type, id) {
  return state.lastChanged?.type === type && state.lastChanged?.id === id;
}

// 撤销栈。只保存局部操作的反向函数，不依赖 Git，也不会改文件系统。
function pushUndo(label, apply) {
  state.undoStack.push({ label, apply });
  state.undoStack = state.undoStack.slice(-20);
}

function undoLast() {
  const item = state.undoStack.pop();
  if (!item?.apply) return;
  item.apply();
  logUserAction("undo", { label: item.label });
  notify(`已撤销：${item.label}`, "info");
  flashDynamicProfile();
  render();
}

// 右侧动态画像面板的短暂闪烁，用于提示“这次操作改变了动态画像”。
function flashDynamicProfile() {
  state.flashContext = true;
  render();
  setTimeout(() => {
    state.flashContext = false;
    render();
  }, 520);
}

// ---------- 后端 API 调用 ----------
// 所有真实后端请求都走这里。ALLOW_MOCK_FALLBACK=false 时，真实后端失败会直接提示错误，
// 防止实验被试误以为自己正在体验真实 Deep Research，但其实进入 mock。
async function callApi(path, payload, mockFn) {
  if (!USE_REAL_API) {
    await wait(500);
    state.apiMode = "Mock";
    return mockFn(payload);
  }

  try {
    const response = await fetch(`${API_BASE}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      let detail = `API ${path} failed`;
      try {
        const body = await response.json();
        detail = body.detail || detail;
      } catch (_) {}
      throw new Error(detail);
    }
    const data = await response.json();
    state.apiMode = "真实后端";
    return data;
  } catch (error) {
    console.warn("API fallback:", error);
    if (!ALLOW_MOCK_FALLBACK) {
      state.apiMode = "真实后端错误";
      throw error;
    }
    state.apiMode = "Mock 回退";
    notify(`真实后端失败：${error.message}，已回退 mock`, "warning");
    await wait(450);
    return mockFn(payload);
  }
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// 页面加载时检测后端是否在线，以及 DeepSeek/Tavily key 是否配置。
async function checkBackendHealth() {
  if (!USE_REAL_API) {
    state.apiMode = "Mock";
    render();
    return;
  }
  try {
    const response = await fetch(`${API_BASE}/api/health`);
    if (!response.ok) throw new Error("health check failed");
    const data = await response.json();
    state.apiMode = data.deepseek && data.tavily ? "真实后端就绪" : "后端缺少配置";
  } catch (error) {
    state.apiMode = "Mock 回退";
  }
  render();
}

// ---------- 阶段动作：阶段一到阶段六 ----------
// 阶段一 -> 阶段二：根据任务和静态画像生成“可编辑研究计划”。
async function generatePlan() {
  if (!state.task.title.trim() || !state.task.description.trim()) return;
  state.loading = "正在根据静态画像生成个性化研究计划";
  render();
  try {
    const workflowSteps = await callApi("/api/generate-plan", {
      task: state.task,
      staticProfile: state.staticProfile,
    }, mockGeneratePlan);
    state.workflowSteps = workflowSteps;
    state.unlockedStageIndex = Math.max(state.unlockedStageIndex, 1);
    state.currentStage = "plan";
    logUserAction("generate_plan", { count: workflowSteps.length, apiMode: state.apiMode });
  } catch (error) {
    notify(`真实后端失败：${error.message}`, "warning");
  } finally {
    state.loading = null;
    render();
  }
}

// 阶段二 -> 阶段三：把用户确认后的计划转成按计划分组的搜索 query。
async function generateSearchQueries() {
  state.loading = "正在把用户确认的计划转换为搜索方向";
  render();
  try {
    const searchGroups = await callApi("/api/generate-search-queries", {
      task: state.task,
      staticProfile: state.staticProfile,
      dynamicProfile: state.dynamicProfile,
      workflowSteps: state.workflowSteps.filter((step) => !step.skipped),
    }, mockGenerateSearchQueries);
    state.searchGroups = searchGroups;
    state.unlockedStageIndex = Math.max(state.unlockedStageIndex, 2);
    state.currentStage = "search";
    logUserAction("generate_search_queries", { groups: searchGroups.length, apiMode: state.apiMode });
  } catch (error) {
    notify(`真实后端失败：${error.message}`, "warning");
  } finally {
    state.loading = null;
    render();
  }
}

// 阶段三 -> 阶段四：执行 Tavily 搜索，把网页结果转成可审查证据卡片。
async function executeSearch() {
  state.loading = "正在执行真实搜索计划，请耐心等待。系统会按你确认的搜索方向收集证据。";
  render();
  markQueriesRunning();
  await wait(700);
  try {
    const evidencePool = await callApi("/api/search", {
      searchGroups: state.searchGroups,
      dynamicProfile: state.dynamicProfile,
    }, mockExecuteSearch);
    state.evidencePool = evidencePool;
    state.searchGroups.forEach((group) => {
      group.queries.forEach((query) => {
        if (!query.cancelled) query.status = "done";
      });
    });
    state.unlockedStageIndex = Math.max(state.unlockedStageIndex, 3);
    state.currentStage = "evidence";
    state.selectedEvidenceId = evidencePool[0]?.id || null;
    logUserAction("execute_search", { evidenceCount: evidencePool.length, apiMode: state.apiMode });
  } catch (error) {
    notify(`真实后端失败：${error.message}`, "warning");
  } finally {
    state.loading = null;
    render();
  }
}

// 阶段四 -> 阶段五：只把用户保留的证据传给后端，生成可编辑报告大纲。
async function generateOutline() {
  state.loading = "正在基于保留证据与动态画像生成可检查报告大纲";
  render();
  try {
    const outline = await callApi("/api/generate-outline", {
      task: state.task,
      staticProfile: state.staticProfile,
      dynamicProfile: state.dynamicProfile,
      evidencePool: state.evidencePool.filter((item) => item.status === "kept"),
    }, mockGenerateOutline);
    state.outline = outline;
    state.unlockedStageIndex = Math.max(state.unlockedStageIndex, 4);
    state.currentStage = "outline";
    logUserAction("generate_outline", { sections: outline.length, apiMode: state.apiMode });
  } catch (error) {
    notify(`真实后端失败：${error.message}`, "warning");
  } finally {
    state.loading = null;
    render();
  }
}

// 阶段五 -> 阶段六：根据大纲、保留证据、画像和用户操作日志生成最终报告。
async function generateReport() {
  state.loading = "正在生成终稿，并写入用户过程性选择的影响说明";
  render();
  try {
    const report = await callApi("/api/generate-report", {
      task: state.task,
      staticProfile: state.staticProfile,
      dynamicProfile: state.dynamicProfile,
      evidencePool: state.evidencePool.filter((item) => item.status === "kept"),
      outline: state.outline,
      actionLog: state.actionLog,
    }, mockGenerateReport);
    state.report = report;
    state.unlockedStageIndex = Math.max(state.unlockedStageIndex, 5);
    state.currentStage = "report";
    logUserAction("generate_final_report", { sections: report.sections.length, apiMode: state.apiMode });
  } catch (error) {
    notify(`真实后端失败：${error.message}`, "warning");
  } finally {
    state.loading = null;
    render();
  }
}

// ---------- 用户操作如何改变动态画像 ----------
function markQueriesRunning() {
  state.searchGroups.forEach((group) => {
    group.queries.forEach((query) => {
      if (!query.cancelled) query.status = "running";
    });
  });
  render();
}

// 阶段一输入：更新静态画像。
function updateProfileField(field, value) {
  state.staticProfile[field] = value;
  logUserAction("edit_static_profile", { field, value });
  render();
}

// 阶段一输入：更新研究任务。
function updateTaskField(field, value) {
  state.task[field] = value;
  logUserAction("edit_task", { field });
  render();
}

// 阶段一多选偏好：解释风格、证据类型。
function toggleArrayValue(target, value) {
  const values = state.staticProfile[target];
  if (values.includes(value)) {
    state.staticProfile[target] = values.filter((item) => item !== value);
  } else {
    state.staticProfile[target] = [...values, value];
  }
  logUserAction("toggle_static_preference", { target, value });
  render();
}

// 阶段二计划编辑：跳过、深入、提高权重、降低权重。
// 这些动作不仅改变 workflowSteps，也会写入 dynamicProfile，影响后续搜索和报告。
function updateWorkflowStep(id, action) {
  const step = state.workflowSteps.find((item) => item.id === id);
  if (!step) return;
  const before = clone(step);

  if (action === "skip") {
    step.skipped = !step.skipped;
    updateDynamicFocus(step.title, step.skipped ? "deprioritize" : "focus");
  }
  if (action === "deepen") {
    step.depth = step.depth === "深入" ? "标准" : "深入";
    updateDynamicFocus(step.title, "focus");
  }
  if (action === "increase") {
    step.priority = increasePriority(step.priority);
    updateDynamicFocus(step.title, "focus");
  }
  if (action === "reduce") {
    step.priority = decreasePriority(step.priority);
    updateDynamicFocus(step.title, "deprioritize");
  }

  pushUndo("恢复计划步骤", () => Object.assign(step, before));
  logUserAction("edit_plan_step", { id, action, title: step.title });
  markChanged("plan", id);
  notify(planActionMessage(step, action), "success");
}

function increasePriority(priority) {
  if (priority === "低") return "中";
  if (priority === "中") return "高";
  return "高";
}

function decreasePriority(priority) {
  if (priority === "高") return "中";
  if (priority === "中") return "低";
  return "低";
}

function planActionMessage(step, action) {
  const map = {
    skip: step.skipped ? "已跳过该研究步骤" : "已恢复该研究步骤",
    deepen: step.depth === "深入" ? "已提高该步骤的分析深度" : "已恢复为标准深度",
    increase: "已提高该步骤优先级",
    reduce: "已降低该步骤优先级",
  };
  return map[action] || "计划已更新";
}

function updateDynamicFocus(value, mode) {
  if (mode === "focus" && !state.dynamicProfile.focus.includes(value)) {
    state.dynamicProfile.focus = [value, ...state.dynamicProfile.focus].slice(0, 6);
  }
  if (mode === "deprioritize" && !state.dynamicProfile.deprioritized.includes(value)) {
    state.dynamicProfile.deprioritized = [value, ...state.dynamicProfile.deprioritized].slice(0, 6);
  }
}

// 阶段三 query 编辑：取消或恢复某个搜索词。
function cancelQuery(groupId, queryId) {
  const group = state.searchGroups.find((item) => item.id === groupId);
  const query = group?.queries.find((item) => item.id === queryId);
  if (!query) return;
  query.cancelled = !query.cancelled;
  logUserAction("toggle_query", { query: query.text, cancelled: query.cancelled });
  if (query.cancelled) updateDynamicFocus(group.title, "deprioritize");
  markChanged("query", queryId);
  notify(query.cancelled ? "已取消该搜索词" : "已恢复该搜索词", "info");
}

// 阶段三 query 编辑：手动增加搜索词，作为用户动态意图的一部分。
function addQuery(groupId) {
  const group = state.searchGroups.find((item) => item.id === groupId);
  if (!group) return;
  const text = prompt("添加搜索词");
  if (!text?.trim()) return;
  group.queries.push({
    id: `q-${Date.now()}`,
    text: text.trim(),
    reason: "用户手动添加，用于补充当前研究方向。",
    status: "pending",
    cancelled: false,
  });
  logUserAction("add_query", { group: group.title, text });
  updateDynamicFocus(group.title, "focus");
  markChanged("query", group.queries[group.queries.length - 1].id);
  notify("已添加自定义搜索词", "success");
}

// 阶段四证据审查：只有 kept 证据会进入后续大纲和报告。
function setEvidenceStatus(id, status) {
  const evidence = state.evidencePool.find((item) => item.id === id);
  if (!evidence) return;
  const before = evidence.status;
  evidence.status = status;
  state.selectedEvidenceId = id;

  if (status === "kept") {
    addUnique(state.dynamicProfile.evidencePreference, evidence.type);
    updateDynamicFocus(evidence.supports, "focus");
  }
  if (status === "discarded") {
    updateDynamicFocus(evidence.supports, "deprioritize");
  }

  pushUndo("恢复证据状态", () => {
    evidence.status = before;
  });
  logUserAction("review_evidence", { id, title: evidence.title, status });
  markChanged("evidence", id);
  notify(status === "kept" ? "已保留证据，后续大纲会优先使用" : "已排除证据，后续报告不会使用", status === "kept" ? "success" : "warning");
}

// 阶段四批量操作：适合“先全部保留，再排除不满意来源”的审查方式。
function keepAllEvidence() {
  const before = state.evidencePool.map((item) => ({
    id: item.id,
    status: item.status,
  }));
  state.evidencePool.forEach((item) => {
    if (item.type !== "搜索错误") {
      item.status = "kept";
      addUnique(state.dynamicProfile.evidencePreference, item.type);
      updateDynamicFocus(item.supports, "focus");
    }
  });
  pushUndo("恢复批量证据状态", () => {
    before.forEach((snapshot) => {
      const item = state.evidencePool.find((candidate) => candidate.id === snapshot.id);
      if (item) {
        item.status = snapshot.status;
      }
    });
  });
  logUserAction("keep_all_evidence", { count: state.evidencePool.length });
  notify("已全部保留，您可以继续排除不满意来源", "success");
  render();
}

function addUnique(array, value) {
  if (!array.includes(value)) array.unshift(value);
}

// 阶段五大纲编辑：标题和 emphasis 会影响最终报告的组织方式。
function updateOutline(id, patch) {
  const section = state.outline.find((item) => item.id === id);
  if (!section) return;
  Object.assign(section, patch);
  if (patch.emphasis) updateDynamicFocus(patch.emphasis, "focus");
  logUserAction("edit_outline", { id, patch });
  markChanged("outline", id);
  notify("报告大纲已更新", "success");
}

// ---------- 阶段导航与解锁 ----------
function moveStage(direction) {
  const currentIndex = STAGES.findIndex((item) => item.id === state.currentStage);
  const nextIndex = currentIndex + direction;
  if (nextIndex < 0 || nextIndex > state.unlockedStageIndex) return;
  state.currentStage = STAGES[nextIndex].id;
  render();
}

function goToStage(stageId) {
  const index = STAGES.findIndex((item) => item.id === stageId);
  if (index > state.unlockedStageIndex) return;
  state.currentStage = stageId;
  logUserAction("navigate_stage", { stageId });
  render();
}

function stageIndex() {
  return STAGES.findIndex((item) => item.id === state.currentStage);
}

// 当前阶段能否点击底部主按钮。
// 注意：阶段四要求至少保留一条证据，避免报告基于未确认来源生成。
function canContinue() {
  if (state.currentStage === "onboarding") {
    return state.task.title.trim().length > 0 && state.task.description.trim().length > 20;
  }
  if (state.currentStage === "plan") return state.workflowSteps.length > 0;
  if (state.currentStage === "search") return state.searchGroups.length > 0;
  if (state.currentStage === "evidence") return state.evidencePool.some((item) => item.status === "kept");
  if (state.currentStage === "outline") return state.outline.length > 0;
  return false;
}

async function primaryAction() {
  if (state.currentStage === "onboarding") return generatePlan();
  if (state.currentStage === "plan") return generateSearchQueries();
  if (state.currentStage === "search") return executeSearch();
  if (state.currentStage === "evidence") return generateOutline();
  if (state.currentStage === "outline") return generateReport();
}

function primaryActionLabel() {
  if (state.currentStage === "onboarding") return "生成个性化研究计划";
  if (state.currentStage === "plan") return "确认计划并生成搜索方向";
  if (state.currentStage === "search") return "执行搜索";
  if (state.currentStage === "evidence") return "基于保留证据生成大纲";
  if (state.currentStage === "outline") return "生成最终报告";
  return "已完成";
}

// ---------- 渲染入口 ----------
// render() 是前端唯一的重绘入口。它根据 state.currentStage 决定显示哪个阶段页面。
function render() {
  state.hasSavedProgress = Boolean(localStorage.getItem("deepResearchWorkbenchState"));
  const app = document.getElementById("app");
  app.innerHTML = `
    ${renderTopbar()}
    <div class="layout">
      ${renderWorkflowNav()}
      <main class="main-stage">
        ${state.loading ? renderLoadingState() : renderStage()}
      </main>
      ${renderContextPanel()}
    </div>
    ${renderFixedActions()}
  `;
  bindEvents();
}

// ---------- 各阶段主界面 ----------
function renderTopbar() {
  return `
    <header class="topbar">
      <div class="brand">
        <div class="brand-mark">DR</div>
        <div>
          <div class="brand-title">个性化深度调研工作台</div>
          <div class="brand-subtitle">Inspectable workflow adaptation prototype</div>
        </div>
      </div>
      <div class="topbar-actions">
        <span class="api-badge">${escapeHtml(state.apiMode)}</span>
        ${state.feedback ? `<div class="feedback-toast ${state.feedback.type}">${escapeHtml(state.feedback.message)}</div>` : ""}
        <button class="btn small" data-action="undo" ${state.undoStack.length ? "" : "disabled"}>撤销</button>
        <button class="btn small" data-action="restore-progress" ${state.hasSavedProgress ? "" : "disabled"}>恢复进度</button>
        <button class="btn small" data-action="export-log">导出日志</button>
      </div>
    </header>
  `;
}

function renderWorkflowNav() {
  const current = stageIndex();
  return `
    <aside class="workflow-nav">
      <div class="section-label">工作流</div>
      <div class="timeline">
        ${STAGES.map((stage, index) => {
          const locked = index > state.unlockedStageIndex;
          const cls = [
            "timeline-item",
            state.currentStage === stage.id ? "active" : "",
            index < current || index < state.unlockedStageIndex ? "done" : "",
            locked ? "locked" : "",
          ].join(" ");
          return `
            <button class="${cls}" data-stage="${stage.id}" ${locked ? "disabled" : ""}>
              <span class="step-dot">${index < state.unlockedStageIndex ? "✓" : index + 1}</span>
              <span>
                <span class="step-name">${stage.name}</span>
                <span class="step-caption">${stage.caption}</span>
              </span>
            </button>
          `;
        }).join("")}
      </div>
    </aside>
  `;
}

function renderStage() {
  if (state.currentStage === "onboarding") return renderOnboarding();
  if (state.currentStage === "plan") return renderPlanEditor();
  if (state.currentStage === "search") return renderSearchConsole();
  if (state.currentStage === "evidence") return renderEvidenceReview();
  if (state.currentStage === "outline") return renderOutlineArchitect();
  return renderFinalReport();
}

function stageShell(kicker, title, description, body, actions = "") {
  return `
    <section class="stage-card">
      <div class="stage-header">
        <div>
          <div class="stage-kicker">${kicker}</div>
          <h1 class="stage-title">${title}</h1>
          <p class="stage-description">${description}</p>
        </div>
        <div class="button-row">${actions}</div>
      </div>
      <div class="stage-body">${body}</div>
    </section>
  `;
}

// 阶段一：任务与静态画像输入。
function renderOnboarding() {
  const p = state.staticProfile;
  const t = state.task;
  return stageShell(
    "阶段一",
    "任务与静态画像输入",
    "先建立研究任务和静态画像。系统会基于这些信息生成第一版个性化研究路径。",
    `
      <div class="grid-2">
        <div class="form-group">
          <label class="form-label">任务标题 <span class="required">*</span></label>
          <input class="input" data-input="task.title" value="${escapeAttr(t.title)}" placeholder="例如：调研某个跨学科研究方向的核心知识与可行路径" />
        </div>
        <div class="form-group">
          <label class="form-label">当前身份</label>
          <select class="select" data-input="profile.identity">
            ${optionalOptionList(["研一学生", "研二学生", "博士生", "研究助理", "产品研究者"], p.identity)}
          </select>
        </div>
        <div class="form-group full">
          <label class="form-label">研究任务描述 <span class="required">*</span></label>
          <textarea class="textarea" data-input="task.description" placeholder="建议包含：你要理解什么、为什么需要调研、最后要做什么判断。">${escapeHtml(t.description)}</textarea>
          <div class="hint">任务标题和研究任务描述为必填项，其余画像字段可留空。</div>
        </div>
        <div class="form-group">
          <label class="form-label">学科背景</label>
          <input class="input" data-input="profile.discipline" value="${escapeAttr(p.discipline)}" />
        </div>
        <div class="form-group">
          <label class="form-label">熟悉的方法</label>
          <input class="input" data-input="profile.methods" value="${escapeAttr(p.methods)}" />
        </div>
        <div class="form-group">
          <label class="form-label">技术水平</label>
          <input class="input" data-input="profile.technicalLevel" value="${escapeAttr(p.technicalLevel)}" />
        </div>
        <div class="form-group">
          <label class="form-label">当前目标</label>
          <select class="select" data-input="profile.goal">
            ${optionalOptionList(["理解陌生领域", "判断是否加入项目", "准备组会汇报", "写 Research Proposal", "比较多个方向"], p.goal)}
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">时间预算</label>
          <input class="input" type="number" min="1" max="200" data-input="profile.timeBudget" value="${escapeAttr(p.timeBudget)}" placeholder="可选，例如 8" />
        </div>
        <div class="form-group">
          <label class="form-label">风险偏好</label>
          <select class="select" data-input="profile.riskTolerance">
            ${optionalOptionList(["保守", "中等", "高挑战"], p.riskTolerance)}
          </select>
        </div>
        <div class="form-group full">
          <label class="form-label">解释风格偏好</label>
          <div class="toggle-grid">
            ${["类比解释", "技术细节", "案例驱动", "概念地图", "论文路线"].map((item) => `
              <button class="toggle-chip ${p.explanationStyles.includes(item) ? "active" : ""}" data-toggle-array="explanationStyles" data-value="${item}">${item}</button>
            `).join("")}
          </div>
        </div>
        <div class="form-group full">
          <label class="form-label">证据类型偏好</label>
          <div class="toggle-grid">
            ${["综述论文", "代表性论文", "案例研究", "教程材料", "数据报告"].map((item) => `
              <button class="toggle-chip ${p.evidenceTypes.includes(item) ? "active" : ""}" data-toggle-array="evidenceTypes" data-value="${item}">${item}</button>
            `).join("")}
          </div>
        </div>
      </div>
    `
  );
}

// 阶段二：用户可编辑的研究计划。
function renderPlanEditor() {
  const body = state.workflowSteps.length ? `
    <div class="plan-list">
      ${state.workflowSteps.map((step, index) => `
        <article class="plan-card ${isChanged("plan", step.id) ? "is-updated" : ""}" style="${step.skipped ? "opacity:0.48" : ""}">
          <div class="drag-handle">⋮</div>
          <div>
            <div class="card-meta">
              <h3 class="card-title">${index + 1}. ${escapeHtml(step.title)}</h3>
              <div class="tag-row">
                <span class="tag primary">${step.priority}优先级</span>
                <span class="tag ${step.depth === "深入" ? "amber" : "teal"}">${step.depth}</span>
              </div>
            </div>
            <p class="card-desc">${escapeHtml(step.purpose)}</p>
            <div class="tag-row">
              <span class="tag violet">适配依据：${escapeHtml(step.adaptation)}</span>
              <span class="tag">预期产出：${escapeHtml(step.output)}</span>
            </div>
            <div class="button-row" style="margin-top:12px">
              <button class="btn small" data-plan-action="skip" data-id="${step.id}">${step.skipped ? "恢复" : "跳过"}</button>
              <button class="btn small" data-plan-action="deepen" data-id="${step.id}">${step.depth === "深入" ? "标准深度" : "深入细节"}</button>
              <button class="btn small" data-plan-action="increase" data-id="${step.id}" ${step.priority === "高" ? "disabled" : ""}>提高权重</button>
              <button class="btn small" data-plan-action="reduce" data-id="${step.id}">降低权重</button>
            </div>
          </div>
        </article>
      `).join("")}
    </div>
  ` : `<div class="empty-state">请先完成任务输入并生成研究计划。</div>`;

  return stageShell(
    "阶段二",
    "个性化研究计划",
    "计划不是搜索词列表，而是系统对研究过程的初始理解。用户可以在搜索前纠偏。",
    body,
    `<button class="btn small" data-action="regenerate-plan">重新生成</button>`
  );
}

// 阶段三：按研究计划分组的搜索 query。
function renderSearchConsole() {
  const activeQueries = state.searchGroups
    .flatMap((group) => group.queries.map((query) => ({ ...query, groupTitle: group.title })))
    .filter((query) => !query.cancelled);
  const body = state.searchGroups.length ? `
    <section class="active-search-box">
      <div>
        <strong>当前将执行的搜索词</strong>
        <div class="hint">取消或新增搜索词后，这里会立即更新，确保用户知道系统接下来会搜什么。</div>
      </div>
      <div class="active-query-list">
        ${activeQueries.length ? activeQueries.map((query) => `
          <span class="active-query-chip ${isChanged("query", query.id) ? "is-updated" : ""}">${escapeHtml(query.text)}</span>
        `).join("") : `<span class="tag red">当前没有启用的搜索词</span>`}
      </div>
    </section>
    <div class="query-groups">
      ${state.searchGroups.map((group) => `
        <section class="query-group">
          <div class="query-group-header">
            <div>
              <strong>${escapeHtml(group.title)}</strong>
              <div class="hint">${escapeHtml(group.reason)}</div>
            </div>
            <button class="btn small" data-add-query="${group.id}">添加搜索词</button>
          </div>
          ${group.queries.map((query) => `
            <article class="query-card ${isChanged("query", query.id) ? "is-updated" : ""}" style="${query.cancelled ? "opacity:0.42" : ""}">
              <div>
                <strong>${escapeHtml(query.text)}</strong>
                <div class="hint">${escapeHtml(query.reason)}</div>
              </div>
              <div class="button-row">
                <span class="status-pill ${query.status === "done" ? "done" : query.status === "running" ? "running" : ""}">
                  ${query.cancelled ? "取消" : statusText(query.status)}
                </span>
                <button class="btn small" data-cancel-query="${query.id}" data-group="${group.id}">${query.cancelled ? "恢复" : "取消"}</button>
              </div>
            </article>
          `).join("")}
        </section>
      `).join("")}
    </div>
  ` : `<div class="empty-state">确认研究计划后，系统会生成按工作流分组的搜索方向。</div>`;

  return stageShell(
    "阶段三",
    "搜索计划与执行",
    "搜索方向由用户确认后的研究计划驱动。用户可以取消不相关方向，也可以补充自己的 query。",
    body
  );
}

// 阶段四：证据审查。这里是用户校准信任和控制证据进入报告的核心节点。
function renderEvidenceReview() {
  const body = state.evidencePool.length ? `
    <div class="evidence-grid">
      ${state.evidencePool.map((item) => `
            <article class="evidence-card ${state.selectedEvidenceId === item.id ? "selected" : ""} ${isChanged("evidence", item.id) ? "is-updated" : ""}" data-select-evidence="${item.id}">
          <div class="evidence-top">
            <div>
              <h3 class="card-title">${renderEvidenceTitle(item)}</h3>
              <div class="tag-row" style="margin-top:8px">
                ${renderSourceTag(item)}
                <span class="tag ${item.status === "kept" ? "teal" : item.status === "discarded" ? "red" : "primary"}">${evidenceStatus(item.status)}</span>
              </div>
            </div>
            <div class="score">${item.relevance}</div>
          </div>
          <p class="card-desc">${escapeHtml(item.summary)}</p>
          <div class="tag-row">
            <span class="tag support-tag ${supportTone(item.supports)}">支持：${escapeHtml(item.supports)}</span>
            <span class="tag amber">${escapeHtml(item.type)}</span>
          </div>
          <div class="button-row" style="margin-top:12px">
            <button class="btn small" data-evidence-status="kept" data-id="${item.id}">保留</button>
            <button class="btn small danger" data-evidence-status="discarded" data-id="${item.id}">排除</button>
          </div>
        </article>
      `).join("")}
    </div>
  ` : `<div class="empty-state">执行搜索后，证据会以可审查卡片展示。</div>`;

  return stageShell(
    "阶段四",
    "证据审查",
    "这是打破黑盒的关键页面。用户在证据进入报告前决定保留或排除来源。",
    body,
    state.evidencePool.length ? `<button class="btn small" data-action="keep-all-evidence">全部保留</button>` : ""
  );
}

// 阶段五：报告大纲。用户可调整章节标题和每节侧重点。
function renderOutlineArchitect() {
  const body = state.outline.length ? `
    <div class="outline-list">
      ${state.outline.map((section) => `
        <article class="outline-card ${isChanged("outline", section.id) ? "is-updated" : ""}">
          <div class="outline-header">
            <div style="flex:1">
              <input class="outline-title-input" data-outline-title="${section.id}" value="${escapeAttr(section.title)}" />
              <p class="card-desc">${escapeHtml(section.claim)}</p>
            </div>
            <select class="select" style="width:170px" data-outline-emphasis="${section.id}">
              ${optionList(["保持平衡", "更通俗", "更偏技术路线", "强调学习成本", "强调项目风险", "强调可贡献空间"], section.emphasis)}
            </select>
          </div>
          <div class="linked-evidence">
            ${section.evidenceIds.map((id) => {
              const ev = state.evidencePool.find((item) => item.id === id);
              return `<span class="tag">${escapeHtml(ev?.title || id)}</span>`;
            }).join("")}
          </div>
        </article>
      `).join("")}
    </div>
  ` : `<div class="empty-state">保留至少一条证据后，系统会生成可检查报告大纲。</div>`;

  return stageShell(
    "阶段五",
    "报告大纲",
    "在最终写作前检查分析框架。用户选择重点后，系统再生成终稿。",
    body
  );
}

// 阶段六：最终报告。包含报告正文、决策矩阵和路径回顾。
function renderFinalReport() {
  if (!state.report) {
    return stageShell(
      "阶段六",
      "最终报告",
      "生成终稿后，这里会展示个性化报告、决策矩阵和研究路径回顾。",
      `<div class="empty-state">请先完成报告大纲并生成终稿。</div>`
    );
  }

  const body = `
    <div class="report-sections">
      ${state.report.sections.map((section) => `
        <section class="report-block">
          <h3>${escapeHtml(section.title)}</h3>
          <p>${renderRichText(section.content)}</p>
          <div class="tag-row">
            <span class="tag primary">追溯：${escapeHtml(section.trace)}</span>
          </div>
        </section>
      `).join("")}
      <section class="report-block">
        <h3>决策矩阵</h3>
        <table class="decision-matrix">
          <thead><tr><th>维度</th><th>评分</th><th>依据</th></tr></thead>
          <tbody>
            ${state.report.matrix.map((row) => `
              <tr><td>${escapeHtml(row.dimension)}</td><td>${row.score}/5</td><td>${escapeHtml(row.reason)}</td></tr>
            `).join("")}
          </tbody>
        </table>
      </section>
      <section class="report-block">
        <h3>研究路径回顾</h3>
        <p>${escapeHtml(state.report.pathReview)}</p>
      </section>
      ${renderReferenceList()}
    </div>
  `;

  return stageShell(
    "阶段六",
    "最终个性化报告",
    "报告不仅呈现结论，也说明用户在过程中的选择如何影响了内容。",
    body
  );
}

function renderLoadingState() {
  return `
    <section class="stage-card">
      <div class="stage-header">
        <div>
          <div class="stage-kicker">系统处理中</div>
          <h1 class="stage-title">${escapeHtml(state.loading)}</h1>
          <p class="stage-description">系统不会直接跳到最终报告，而是在生成下一个可检查的中间状态。</p>
        </div>
      </div>
      <div class="stage-body">
        <div class="loading-panel">
          <div class="skeleton loading-line"></div>
          <div class="skeleton loading-line"></div>
          <div class="skeleton loading-line short"></div>
          <div class="hint">当前动作会被记录到 user study 日志中。</div>
        </div>
      </div>
    </section>
  `;
}

// 右侧画像面板：始终展示静态画像、动态画像、适配理由和操作日志。
function renderContextPanel() {
  const selectedEvidence = state.evidencePool.find((item) => item.id === state.selectedEvidenceId);
  return `
    <aside class="context-panel">
      <section class="context-section">
        <div class="section-label">静态画像摘要</div>
        <div class="profile-summary">
          ${kv("身份", state.staticProfile.identity)}
          ${kv("学科", state.staticProfile.discipline)}
          ${kv("目标", state.staticProfile.goal)}
          ${kv("技术", state.staticProfile.technicalLevel)}
        </div>
      </section>
      <section class="context-section">
        <div class="section-label">动态画像实时监控</div>
        <div class="dynamic-box ${state.flashContext ? "flash" : ""}">
          <div class="hint" style="margin-bottom:8px">当前关注点</div>
          <div class="tag-row">${state.dynamicProfile.focus.map((item) => `<span class="tag teal">${escapeHtml(item)}</span>`).join("")}</div>
          <div class="hint" style="margin:12px 0 8px">降低优先级</div>
          <div class="tag-row">${state.dynamicProfile.deprioritized.map((item) => `<span class="tag red">${escapeHtml(item)}</span>`).join("")}</div>
          <div class="hint" style="margin:12px 0 8px">决策权重</div>
          ${weightRow("学习成本", state.dynamicProfile.weights.learningCost)}
          ${weightRow("可贡献", state.dynamicProfile.weights.contribution)}
          ${weightRow("发表潜力", state.dynamicProfile.weights.publication)}
          ${weightRow("兴趣匹配", state.dynamicProfile.weights.interest)}
        </div>
      </section>
      <section class="context-section">
        <div class="section-label">适配理由</div>
        <div class="adapt-card">${renderAdaptationReason(selectedEvidence)}</div>
      </section>
      ${selectedEvidence ? `
        <section class="context-section">
          <div class="section-label">当前证据如何支持流程</div>
          <div class="mini-card" style="padding:11px">
            <strong>${escapeHtml(selectedEvidence.title)}</strong>
            <p class="card-desc">${escapeHtml(selectedEvidence.rationale)}</p>
            <div class="tag-row">
              <span class="tag">${escapeHtml(selectedEvidence.type)}</span>
              <span class="tag amber">局限：${escapeHtml(selectedEvidence.limitation)}</span>
            </div>
          </div>
        </section>
      ` : ""}
      <section class="context-section">
        <div class="section-label">User Study 日志</div>
        <div class="activity-log">
          ${state.actionLog.length ? state.actionLog.map((log) => `
            <div class="log-item"><strong>${escapeHtml(log.actionType)}</strong> · ${log.time}<br>${escapeHtml(JSON.stringify(log.data))}</div>
          `).join("") : `<div class="hint">用户操作会记录在这里。</div>`}
        </div>
      </section>
    </aside>
  `;
}

function renderAdaptationReason(selectedEvidence) {
  if (state.currentStage === "plan") {
    return `基于您的 ${state.staticProfile.discipline} 背景，系统先安排概念桥接和可迁移能力分析，再进入技术与证据审查。`;
  }
  if (state.currentStage === "search") {
    return "搜索方向会根据您保留和降低权重的计划步骤动态调整，不再只依赖原始研究问题。";
  }
  if (state.currentStage === "evidence" && selectedEvidence) {
    return `这条证据被选入是因为它支持“${selectedEvidence.supports}”，并符合当前动态画像中的证据偏好。`;
  }
  if (state.currentStage === "outline") {
    return "大纲优先使用您保留的证据，并把被您强调的关注点放到更靠前的位置。";
  }
  if (state.currentStage === "report") {
    return "终稿中的追溯标记会说明哪些结论受到您的画像或过程性选择影响。";
  }
  return "系统会把静态画像用于初始计划，把后续点击、保留、排除和强调动作转化为动态画像。";
}

// 底部固定操作栏：上一阶段、保存进度、执行当前阶段主动作。
function renderFixedActions() {
  const isFinal = state.currentStage === "report";
  return `
    <footer class="fixed-actions">
      <button class="btn" data-action="prev-stage" ${stageIndex() === 0 ? "disabled" : ""}>上一步</button>
      <div class="button-row">
        <button class="btn" data-action="save-progress">保存进度</button>
        ${isFinal ? `<button class="btn primary" data-action="export-log">导出研究日志</button>` : `<button class="btn primary" data-action="primary" ${canContinue() ? "" : "disabled"}>${primaryActionLabel()}</button>`}
      </div>
    </footer>
  `;
}

// ---------- 事件绑定 ----------
// 每次 render() 后 DOM 都会重建，所以事件也必须重新绑定。
function bindEvents() {
  document.querySelectorAll("[data-stage]").forEach((el) => {
    el.addEventListener("click", () => goToStage(el.dataset.stage));
  });
  document.querySelectorAll("[data-action]").forEach((el) => {
    el.addEventListener("click", async () => {
      const action = el.dataset.action;
      if (action === "primary") await primaryAction();
      if (action === "prev-stage") moveStage(-1);
      if (action === "undo") undoLast();
      if (action === "save-progress") saveProgress();
      if (action === "restore-progress") restoreProgress();
      if (action === "export-log") exportLog();
      if (action === "regenerate-plan") generatePlan();
      if (action === "keep-all-evidence") keepAllEvidence();
    });
  });
  document.querySelectorAll("[data-input]").forEach((el) => {
    el.addEventListener("change", () => {
      const key = el.dataset.input;
      const value = el.type === "range" ? Number(el.value) : el.value;
      if (key.startsWith("task.")) updateTaskField(key.replace("task.", ""), value);
      if (key.startsWith("profile.")) updateProfileField(key.replace("profile.", ""), value);
    });
  });
  document.querySelectorAll("[data-toggle-array]").forEach((el) => {
    el.addEventListener("click", () => toggleArrayValue(el.dataset.toggleArray, el.dataset.value));
  });
  document.querySelectorAll("[data-plan-action]").forEach((el) => {
    el.addEventListener("click", () => updateWorkflowStep(el.dataset.id, el.dataset.planAction));
  });
  document.querySelectorAll("[data-cancel-query]").forEach((el) => {
    el.addEventListener("click", () => cancelQuery(el.dataset.group, el.dataset.cancelQuery));
  });
  document.querySelectorAll("[data-add-query]").forEach((el) => {
    el.addEventListener("click", () => addQuery(el.dataset.addQuery));
  });
  document.querySelectorAll("[data-select-evidence]").forEach((el) => {
    el.addEventListener("click", (event) => {
      if (event.target.closest("button") || event.target.closest("a")) return;
      state.selectedEvidenceId = el.dataset.selectEvidence;
      logUserAction("select_evidence", { id: state.selectedEvidenceId });
      render();
    });
  });
  document.querySelectorAll("[data-evidence-status]").forEach((el) => {
    el.addEventListener("click", () => setEvidenceStatus(el.dataset.id, el.dataset.evidenceStatus));
  });
  document.querySelectorAll("[data-outline-title]").forEach((el) => {
    el.addEventListener("change", () => updateOutline(el.dataset.outlineTitle, { title: el.value }));
  });
  document.querySelectorAll("[data-outline-emphasis]").forEach((el) => {
    el.addEventListener("change", () => updateOutline(el.dataset.outlineEmphasis, { emphasis: el.value }));
  });
  document.onkeydown = handleKeydown;
}

function handleKeydown(event) {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
    event.preventDefault();
    undoLast();
  }
}

// 保存进度到 localStorage。它只保存浏览器本地状态，不写入后端数据库。
function saveProgress() {
  localStorage.setItem("deepResearchWorkbenchState", JSON.stringify(serializeState()));
  state.hasSavedProgress = true;
  logUserAction("save_progress", { stage: state.currentStage });
  notify("进度已保存，刷新后可点击“恢复进度”继续", "success");
  render();
}

function serializeState() {
  const snapshot = clone({
    currentStage: state.currentStage,
    unlockedStageIndex: state.unlockedStageIndex,
    selectedEvidenceId: state.selectedEvidenceId,
    staticProfile: state.staticProfile,
    task: state.task,
    dynamicProfile: state.dynamicProfile,
    workflowSteps: state.workflowSteps,
    searchGroups: state.searchGroups,
    evidencePool: state.evidencePool,
    outline: state.outline,
    report: state.report,
    actionLog: state.actionLog,
  });
  return snapshot;
}

function restoreProgress() {
  const raw = localStorage.getItem("deepResearchWorkbenchState");
  if (!raw) {
    notify("没有可恢复的保存进度", "warning");
    return;
  }
  try {
    const saved = JSON.parse(raw);
    Object.assign(state, saved, {
      loading: null,
      feedback: null,
      flashContext: false,
      lastChanged: null,
      hasSavedProgress: true,
      undoStack: [],
    });
    logUserAction("restore_progress", { stage: state.currentStage });
    notify("已恢复上次保存的进度", "success");
    render();
  } catch (error) {
    console.error(error);
    notify("恢复失败：保存数据格式异常", "warning");
  }
}

function exportLog() {
  const payload = {
    exportedAt: new Date().toISOString(),
    task: state.task,
    staticProfile: state.staticProfile,
    dynamicProfile: state.dynamicProfile,
    workflowSteps: state.workflowSteps,
    searchGroups: state.searchGroups,
    evidencePool: state.evidencePool,
    outline: state.outline,
    report: state.report,
    actionLog: state.actionLog,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `deep-research-study-log-${Date.now()}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

// ---------- Mock 数据 ----------
// 真实后端关闭时可用于展示交互，但当前 ALLOW_MOCK_FALLBACK=false，实验默认不回退 mock。
function mockGeneratePlan() {
  return [
    {
      id: "translate",
      title: "将项目转译成用户熟悉的研究语言",
      purpose: "先把医学 AI 项目的任务目标、对象和产出转化为 HCI / 设计研究者能理解的问题框架。",
      adaptation: "由学科背景触发",
      output: "一段跨学科解释",
      priority: "高",
      depth: "标准",
      skipped: false,
    },
    {
      id: "knowledge-map",
      title: "建立最小必要知识地图",
      purpose: "区分必须立即理解、可以边做边学、暂时不用深究的概念，避免过度学习。",
      adaptation: "由时间预算和技术水平触发",
      output: "知识分层地图",
      priority: "高",
      depth: "标准",
      skipped: false,
    },
    {
      id: "evidence",
      title: "寻找代表性证据与综述",
      purpose: "收集综述、代表系统和案例，判断领域成熟度与项目可行性。",
      adaptation: "由证据偏好触发",
      output: "证据池",
      priority: "高",
      depth: "深入",
      skipped: false,
    },
    {
      id: "strength",
      title: "识别可迁移能力",
      purpose: "分析用户已有方法如何转化为项目贡献，例如用户研究、临床工作流分析和系统评估。",
      adaptation: "由熟悉方法触发",
      output: "可贡献空间",
      priority: "中",
      depth: "标准",
      skipped: false,
    },
    {
      id: "risk",
      title: "评估风险与加入条件",
      purpose: "结合学习成本、发表潜力、导师依赖和数据风险形成决策矩阵。",
      adaptation: "由研究目标和风险偏好触发",
      output: "项目适配判断",
      priority: "高",
      depth: "标准",
      skipped: false,
    },
  ];
}

function mockGenerateSearchQueries(_, payload = {}) {
  const activeSteps = state.workflowSteps.filter((step) => !step.skipped);
  return activeSteps.slice(0, 4).map((step, index) => ({
    id: `group-${step.id}`,
    title: step.title,
    reason: `该搜索组服务于计划步骤“${step.title}”，并结合了当前动态画像中的关注点。`,
    queries: [
      {
        id: `q-${index}-1`,
        text: queryTextForStep(step.id, 1),
        reason: "用于建立该步骤的基础证据。",
        status: "pending",
        cancelled: false,
      },
      {
        id: `q-${index}-2`,
        text: queryTextForStep(step.id, 2),
        reason: "用于补充代表性案例或高层综述。",
        status: "pending",
        cancelled: false,
      },
    ],
  }));
}

function queryTextForStep(stepId, variant) {
  const map = {
    translate: ["medical AI dementia screening explained for HCI researchers", "clinical workflow AI dementia screening user experience"],
    "knowledge-map": ["dementia screening AI key concepts sensitivity specificity validation", "multimodal AI dementia screening review"],
    evidence: ["multimodal dementia screening AI systematic review", "early dementia detection AI representative systems"],
    strength: ["HCI contribution to medical AI clinical decision support", "human centered AI evaluation healthcare workflow"],
    risk: ["medical AI project risks data availability external validation", "AI healthcare research publication feasibility early stage researchers"],
  };
  return map[stepId]?.[variant - 1] || "interdisciplinary research project evaluation";
}

function mockExecuteSearch() {
  return [
    {
      id: "ev-1",
      title: "Multimodal AI for dementia screening: a systematic review",
      source: "Journal / Review",
      type: "综述论文",
      relevance: 92,
      supports: "寻找代表性证据与综述",
      summary: "综述多模态数据在早期痴呆筛查中的应用，强调数据异质性、外部验证和临床落地仍是主要挑战。",
      rationale: "该证据帮助用户快速获得领域全貌，并判断项目是否处于成熟可参与阶段。",
      limitation: "综述通常不提供具体实验资源条件。",
      status: "kept",
    },
    {
      id: "ev-2",
      title: "Sensitivity, specificity, and external validation in clinical AI",
      source: "Tutorial / Clinical AI",
      type: "教程材料",
      relevance: 88,
      supports: "建立最小必要知识地图",
      summary: "解释医学 AI 中敏感性、特异性、AUC、外部验证等核心指标，适合作为跨学科入门材料。",
      rationale: "该证据直接回应用户动态画像中的困惑点。",
      limitation: "偏概念解释，不能替代项目领域论文。",
      status: "kept",
    },
    {
      id: "ev-3",
      title: "Human-centered evaluation of AI systems in clinical workflows",
      source: "Conference Paper",
      type: "代表性论文",
      relevance: 84,
      supports: "识别可迁移能力",
      summary: "讨论临床 AI 系统如何通过用户研究、工作流分析和可解释性评估提升实际使用价值。",
      rationale: "该证据把用户 HCI 背景与医学 AI 项目连接起来。",
      limitation: "可能与痴呆筛查任务不是完全同一应用场景。",
      status: "pending",
    },
    {
      id: "ev-4",
      title: "Transformer architectures for multimodal clinical prediction",
      source: "Technical Paper",
      type: "代表性论文",
      relevance: 66,
      supports: "高级模型架构细节",
      summary: "介绍多模态 Transformer 在临床预测任务中的模型结构和融合机制。",
      rationale: "可作为技术背景，但当前用户已降低高级架构细节优先级。",
      limitation: "技术门槛高，可能增加认知负担。",
      status: "pending",
    },
  ];
}

function mockGenerateOutline() {
  const kept = state.evidencePool.filter((item) => item.status === "kept");
  return [
    {
      id: "out-1",
      title: "项目在你的背景下意味着什么",
      claim: "把医学 AI 筛查项目转译为数据、临床场景、用户决策和系统评估共同构成的问题。",
      evidenceIds: kept.slice(0, 2).map((item) => item.id),
      emphasis: "更通俗",
    },
    {
      id: "out-2",
      title: "必须补齐的最小知识地图",
      claim: "优先理解临床评估指标和外部验证，暂时不需要深入高级模型架构。",
      evidenceIds: kept.slice(0, 2).map((item) => item.id),
      emphasis: "强调学习成本",
    },
    {
      id: "out-3",
      title: "你的可贡献空间与项目风险",
      claim: "用户研究和工作流分析是可迁移贡献，但核心算法与数据资源依赖需要向导师确认。",
      evidenceIds: kept.map((item) => item.id),
      emphasis: "强调项目风险",
    },
  ];
}

function mockGenerateReport() {
  return {
    sections: [
      {
        title: "一、执行摘要：这个项目是否值得进入下一步",
        content:
          "基于你的 HCI 背景、基础 Python 能力、每周约 8 小时投入限制，以及你当前“判断是否加入项目”的目标，这个多模态 AI 早期痴呆筛查项目不应被理解为一个单纯的深度学习算法项目。更准确的理解是：它是一个由临床问题定义、数据质量约束、模型评估指标、医疗工作流和人机协作落地共同构成的跨学科研究项目。\n\n初步结论是：建议谨慎进入下一步沟通，而不是立即承诺加入。原因有三点。第一，你的 HCI 背景在临床需求分析、医生/患者工作流理解、AI 解释界面、模型输出可用性评估方面有真实贡献空间。第二，你目前的算法能力不足以独立承担核心模型开发，因此必须确认团队是否已有算法合作者、数据工程支持和医学顾问。第三，该项目的关键风险不是“能否读懂几篇论文”，而是数据可获得性、临床标注质量、外部验证、伦理审批和发表周期是否可控。\n\n因此，最合理的下一步不是大量学习 Transformer 架构，而是围绕项目边界向导师确认：数据是否已经存在、你的角色是否偏 HCI/评估/系统设计、算法部分由谁负责、临床合作是否稳定、预期产出是系统论文、方法论文还是应用验证论文。",
        trace: "受静态画像中的学科背景、技术水平、时间预算和研究目标影响。",
      },
      {
        title: "二、领域调研：早期痴呆筛查与多模态 AI 的研究背景",
        content:
          "早期痴呆筛查的研究目标通常不是直接替代医生诊断，而是在临床诊断之前或早期评估阶段识别高风险个体。它涉及认知量表、语音/语言表现、行为轨迹、医学影像、电子健康记录、可穿戴设备数据等多种信息源。所谓“多模态 AI”，就是尝试把这些不同来源的信息整合起来，提高筛查的敏感性、稳定性和可解释性。\n\n从研究价值来看，多模态方法的吸引力在于：单一数据源往往不稳定。例如，仅靠问卷或量表可能受到教育水平、语言能力和测试情境影响；仅靠影像数据可能成本高、可及性差；仅靠语音或行为数据又可能受设备、环境和文化差异影响。多模态系统试图通过互补信号降低单一模态的脆弱性。\n\n但这一领域的挑战也非常明显。第一，数据来源异质，采集成本高，不同医院或研究队列之间差异大。第二，标注质量高度依赖临床标准，而临床诊断本身可能存在不确定性。第三，模型在一个数据集上表现好，不代表能在另一家医院、另一种语言或另一类人群中稳定工作。第四，即使模型指标较好，也不等于医生愿意在真实工作流中使用。\n\n对你来说，这个背景意味着：你不需要一开始就掌握所有多模态模型细节，但必须理解该领域为什么需要多模态、临床筛查和最终诊断有什么区别、模型评估为什么必须重视外部验证和临床可用性。",
        trace: "由证据审查阶段保留的综述论文与临床 AI 教程材料支撑。",
      },
      {
        title: "三、最小必要知识地图：你需要先补什么，不需要先补什么",
        content:
          "必须立即理解的知识包括：\n\n• 敏感性与特异性：在筛查场景中，敏感性通常非常重要，因为漏掉高风险患者的代价较高；但特异性过低会带来大量误报，增加临床负担。\n• AUC、准确率、召回率等指标的区别：不能只看一个总分，必须知道指标如何影响实际使用。\n• 外部验证：模型是否只在训练数据附近有效，还是能迁移到新医院、新设备、新人群。\n• 多模态融合的基本思想：早期融合、晚期融合、特征级融合、决策级融合各自意味着什么。\n• 临床工作流：模型输出在什么时候出现、谁看、如何解释、如何影响下一步决策。\n\n可以边做边学的知识包括：\n\n• 具体模型架构，例如多模态 Transformer、cross-attention、contrastive learning。\n• 医学影像或语音特征的底层处理细节。\n• 复杂统计校准方法。\n\n暂时不用深究的知识包括：\n\n• 从零实现模型训练框架。\n• 所有深度学习优化细节。\n• 大规模医学数据平台建设。\n\n这个分层很重要，因为你的目标不是短期内成为医学 AI 算法专家，而是判断自己是否能以 HCI / 设计研究者身份在项目中形成稳定贡献。",
        trace: "受用户降低高级模型架构优先级、强调学习成本的动态画像影响。",
      },
      {
        title: "四、证据综合：目前证据支持什么，仍然缺什么",
        content:
          "当前证据池支持三个判断。\n\n第一，多模态 AI 在早期痴呆筛查中确实是一个活跃方向。综述类证据显示，研究者普遍认为单一模态存在局限，多源数据融合可能改善筛查稳定性。因此，这不是一个凭空拼接出来的伪交叉方向。\n\n第二，外部验证和临床可用性仍是短板。很多研究停留在公开数据集或单中心数据上，模型在真实临床环境中的泛化能力、医生接受度和工作流整合仍然不足。这意味着项目如果只强调模型指标，可能难以形成强贡献；如果能加入临床工作流、解释性和用户评估，反而可能形成更清晰的 HCI 贡献。\n\n第三，你保留的证据更支持“系统评估与临床落地”路线，而不是“纯算法创新”路线。当前证据中，教程和综述帮助你建立基本概念，HCI 与临床 AI 工作流相关论文则说明你的方法背景可以连接到该项目。\n\n仍然缺失的证据包括：项目团队是否已有真实数据、数据规模与标注标准、合作医院是否稳定、导师期待的论文类型、算法部分是否已有基础模型。这些信息无法完全靠公开搜索得到，必须通过导师沟通确认。",
        trace: "受证据审查阶段保留/排除证据的操作影响。",
      },
      {
        title: "五、你的可迁移能力：HCI 背景如何转化为项目贡献",
        content:
          "你的访谈、问卷、可用性测试、设计研究和基础统计能力，可以转化为四类贡献。\n\n第一，临床需求与工作流分析。医学 AI 项目常见问题是模型指标不错，但不知道如何嵌入真实工作流程。你可以通过访谈医生、患者或护理人员，分析筛查发生的场景、决策节点、信息负担和解释需求。\n\n第二，AI 输出解释与界面设计。早期筛查系统的输出不能只是一个风险分数。用户需要知道风险来自哪些信号、模型不确定性在哪里、下一步应该做什么。你可以参与解释界面、信息层级和交互流程设计。\n\n第三，用户信任与风险沟通评估。临床 AI 的使用不是越信任越好，而是需要校准信任。你可以设计实验研究医生或用户如何理解模型建议、是否过度依赖、是否能识别模型局限。\n\n第四，系统可用性与接受度评估。即使算法由他人完成，你仍然可以围绕系统部署前后的可用性、工作量变化、决策信心和风险感知建立研究问题。\n\n这些贡献路径比“短期内负责核心算法创新”更符合你的当前能力，也更能形成你的论文身份。",
        trace: "受计划阶段保留“识别可迁移能力”步骤影响。",
      },
      {
        title: "六、技术与项目可行性：需要向团队确认的核心条件",
        content:
          "该项目是否可行，主要取决于四个条件。\n\n第一，数据是否真实可用。医学 AI 项目常常在 proposal 阶段看起来清楚，但真正开始时才发现数据权限、清洗、标注、伦理审批都存在问题。你需要确认数据是否已经获得，是否可以被学生访问，是否有清晰的数据字典和标签标准。\n\n第二，算法负责人是否明确。以你当前背景，独立完成多模态模型开发风险较高。如果团队没有算法合作者，你可能会被迫承担不匹配的技术任务，导致学习成本和毕业风险增加。\n\n第三，临床合作者是否稳定。痴呆筛查高度依赖医学解释和临床场景。如果没有稳定临床顾问，项目可能只能停留在技术 demo，缺少真实问题定义。\n\n第四，论文贡献是否清楚。如果导师期待的是算法 SOTA，那么你需要谨慎；如果期待的是 AI 系统评估、临床工作流适配、解释性界面或人机协同筛查流程，那么你的背景更匹配。",
        trace: "受动态画像中对项目风险、数据可获得性和协作依赖的关注影响。",
      },
      {
        title: "七、学习路径：3 天、2 周、2 个月分别应该达到什么程度",
        content:
          "3 天目标：建立判断所需的概念框架。\n\n• 阅读 1 篇早期痴呆筛查综述。\n• 阅读 1 篇多模态 AI 医疗应用综述。\n• 搞清敏感性、特异性、AUC、外部验证、临床工作流这五个概念。\n• 写出项目的一句话解释和三个主要风险。\n\n2 周目标：形成能和导师讨论的项目判断。\n\n• 精读 2-3 篇代表性论文。\n• 整理项目可能使用的数据类型和评估指标。\n• 画出临床筛查流程草图。\n• 列出你可以贡献的 HCI 研究问题。\n• 准备导师沟通问题清单。\n\n2 个月目标：如果决定加入，形成个人研究切入点。\n\n• 明确你的角色是工作流研究、解释界面、用户评估还是系统设计。\n• 完成小规模文献矩阵。\n• 与临床或算法成员确认合作边界。\n• 形成一个可投稿或可作为毕业论文一部分的研究问题。",
        trace: "受时间预算和“判断是否加入项目”的目标影响。",
      },
      {
        title: "八、风险、加入建议与导师问题清单",
        content:
          "综合判断：谨慎加入，前提是项目角色清晰、数据可用、算法支持存在，并且允许你以 HCI / 人机协同角度形成研究贡献。\n\n主要风险：\n\n• 学习风险：医学 AI 概念可补，但深度算法开发不宜由你单独承担。\n• 数据风险：如果没有真实数据或伦理审批，项目可能长期停滞。\n• 协作风险：医学、算法、HCI 三方边界不清会导致任务漂移。\n• 发表风险：如果贡献点被定义为“做出更高准确率”，对你不利；如果贡献点是“临床可用性与解释性评估”，更匹配。\n\n建议向导师确认的问题：\n\n1. 项目目前是否已有可访问数据？数据规模、模态和标签是什么？\n2. 算法模型由谁负责？我是否需要独立训练模型？\n3. 项目预期论文贡献是什么：算法、系统、用户研究、临床验证还是交叉评估？\n4. 是否有稳定临床合作者？我能否访谈医生或接触真实工作流？\n5. 如果我加入，三个月内可交付的最小成果是什么？\n6. 这个项目与我的毕业论文方向如何连接？\n\n最终建议：先不要承诺长期加入。建议先以 2 周探索期参与，完成概念学习、论文速读和导师沟通。如果上述关键条件得到确认，再进入正式参与阶段。",
        trace: "受动态画像中对项目风险和学习成本的高权重影响。",
      },
      {
        title: "九、本报告如何由你的过程性选择塑造",
        content:
          "本报告不是通用医学 AI 综述。它被你的静态画像和过程性选择显著塑造。\n\n静态画像方面，你的 HCI 背景使报告优先解释临床工作流、用户评估、解释性和系统落地，而不是直接深入模型结构。你的基础 Python 水平和有限时间预算使报告将知识分为“必须立即理解、可以边做边学、暂时不用深究”。\n\n动态画像方面，你在研究计划中保留了知识地图、证据综述、可迁移能力和风险评估，降低了高级模型架构细节权重。因此最终报告更强调项目适配、学习成本、协作边界和导师问题，而不是生成一份普通的多模态深度学习技术综述。\n\n这种路径体现了系统的核心目标：不是替用户完成一个黑盒调研，而是在调研过程中逐步暴露计划、证据和大纲，让用户通过多次决策塑造最终报告。",
        trace: "受完整工作流中的计划编辑、证据审查和大纲强调操作影响。",
      },
    ],
    matrix: [
      { dimension: "学习成本", score: 3, reason: "核心概念可在短期补齐，但算法细节需要长期协作学习。" },
      { dimension: "可贡献空间", score: 4, reason: "HCI 方法能贡献临床工作流、评估和解释设计。" },
      { dimension: "发表潜力", score: 3, reason: "取决于数据资源、临床合作和评价设计质量。" },
      { dimension: "兴趣匹配", score: 4, reason: "适合希望进入 AI + 健康交叉方向的研究者。" },
    ],
    pathReview:
      "本报告先根据静态画像生成研究计划；随后用户保留了知识地图、证据综述和风险评估相关步骤，降低了高级模型架构细节权重；证据审查阶段保留了综述与临床 AI 评估材料。因此最终报告更强调学习成本、可迁移能力和项目加入条件。",
  };
}

function kv(key, value) {
  const display = value === "" || value == null ? "未填写" : String(value);
  return `<div class="kv"><span class="kv-key">${key}</span><span class="kv-val">${escapeHtml(display)}</span></div>`;
}

function weightRow(label, value) {
  return `
    <div class="weight-row">
      <span class="hint">${label}</span>
      <div class="bar"><div class="bar-fill" style="width:${value}%"></div></div>
      <span class="hint">${value}</span>
    </div>
  `;
}

function optionList(options, selected) {
  return options.map((item) => `<option value="${escapeAttr(item)}" ${item === selected ? "selected" : ""}>${escapeHtml(item)}</option>`).join("");
}

function optionalOptionList(options, selected) {
  return `<option value="" ${selected === "" ? "selected" : ""}>未填写</option>${optionList(options, selected)}`;
}

function renderEvidenceTitle(item) {
  if (!item.url) return escapeHtml(item.title);
  return `<a class="evidence-link" href="${escapeAttr(item.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.title)}</a>`;
}

function renderSourceTag(item) {
  if (!item.url) return `<span class="tag">${escapeHtml(item.source)}</span>`;
  return `<a class="tag source-link" href="${escapeAttr(item.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.source)}</a>`;
}

function renderReferenceList() {
  const references = state.evidencePool.filter((item) => item.status === "kept");
  if (!references.length) return "";
  return `
    <section class="report-block reference-block">
      <h3>参考来源</h3>
      <ol class="reference-list">
        ${references.map((item) => `
          <li id="ref-${escapeAttr(item.id)}" class="reference-item">
            <div class="reference-id">[${escapeHtml(item.id)}]</div>
            <div>
              <strong>${escapeHtml(item.title)}</strong>
              <div class="reference-meta">${escapeHtml(item.source)} · ${escapeHtml(item.type)} · 支持：${escapeHtml(item.supports)}</div>
              <p>${escapeHtml(item.summary)}</p>
              ${item.url ? `<a class="reference-url" href="${escapeAttr(item.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.url)}</a>` : ""}
            </div>
          </li>
        `).join("")}
      </ol>
    </section>
  `;
}

function supportTone(value) {
  const tones = ["tone-0", "tone-1", "tone-2", "tone-3", "tone-4", "tone-5"];
  let hash = 0;
  for (const char of String(value || "")) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  }
  return tones[hash % tones.length];
}

function riskLabel(value) {
  if (value === "" || value == null) return "未填写";
  if (typeof value === "string" && Number.isNaN(Number(value))) return value;
  if (value < 35) return "保守";
  if (value < 70) return "中等";
  return "高挑战";
}

function statusText(status) {
  if (status === "running") return "搜索中";
  if (status === "done") return "完成";
  return "待执行";
}

function evidenceStatus(status) {
  if (status === "kept") return "已保留";
  if (status === "discarded") return "已排除";
  return "待审查";
}

function renderRichText(value) {
  return escapeHtml(value)
    .replace(/\[(ev-[\w-]+)\]/g, '<a class="citation-link" href="#ref-$1">[$1]</a>')
    .replaceAll("\n", "<br>");
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function escapeAttr(value) {
  return escapeHtml(value);
}

render();
checkBackendHealth();
