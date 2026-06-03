"""
个性化 Deep Research Workbench 后端。

职责：
1. 接收前端阶段一到阶段五的状态对象。
2. 调用 DeepSeek 生成研究计划、搜索计划、报告大纲和最终报告。
3. 调用 Tavily 执行真实联网搜索，并把搜索结果整理成前端可审查的证据卡片。
4. 用 Pydantic 约束每个阶段的输入/输出结构，避免前端收到不可渲染的自由文本。
"""

import json
import os
from pathlib import Path
from typing import Any, Literal

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from langchain_core.prompts import ChatPromptTemplate
from langchain_deepseek import ChatDeepSeek
from langchain_tavily import TavilySearch
from pydantic import BaseModel, Field


APP_DIR = Path(__file__).resolve().parent
DSA_ENV = Path("/Users/sponge/Desktop/DSA/Deep Research/.env")

# 优先读取当前 workbench 的 .env；如果没有，则复用用户已有 DSA 后端里的 key。
load_dotenv(APP_DIR / ".env")
if DSA_ENV.exists():
    load_dotenv(DSA_ENV)


# FastAPI 应用。CORS 放开是为了允许 file:// 打开的前端直接请求本地 API。
app = FastAPI(title="Personalized Deep Research Workbench API")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(Exception)
async def readable_exception_handler(_, exc: Exception):
    """把后端异常转成前端可读 JSON，便于实验时定位卡在哪个阶段。"""
    return JSONResponse(
        status_code=500,
        content={
            "detail": str(exc),
            "type": exc.__class__.__name__,
        },
    )


# ---------- 数据结构：阶段之间传递的核心对象 ----------
class StaticProfile(BaseModel):
    """阶段一静态画像：用户填写的相对稳定背景信息。"""
    identity: str = ""
    discipline: str = ""
    methods: str = ""
    technicalLevel: str = ""
    goal: str = ""
    timeBudget: int | float | str = ""
    riskTolerance: int | float | str = ""
    explanationStyles: list[str] = Field(default_factory=list)
    evidenceTypes: list[str] = Field(default_factory=list)


class Task(BaseModel):
    """阶段一研究任务：标题和详细描述。"""
    title: str = ""
    description: str = ""


class DynamicProfile(BaseModel):
    """动态画像：由用户在阶段二到阶段五的操作逐步形成。"""
    focus: list[str] = Field(default_factory=list)
    deprioritized: list[str] = Field(default_factory=list)
    evidencePreference: list[str] = Field(default_factory=list)
    confusionPoints: list[str] = Field(default_factory=list)
    weights: dict[str, Any] = Field(default_factory=dict)


class WorkflowStep(BaseModel):
    """阶段二研究计划中的一个步骤。"""
    id: str
    title: str
    purpose: str
    adaptation: str
    output: str
    priority: Literal["高", "中", "低"] = "中"
    depth: Literal["标准", "深入"] = "标准"
    skipped: bool = False


class QueryItem(BaseModel):
    """阶段三搜索组中的单条 query。"""
    id: str
    text: str
    reason: str
    status: str = "pending"
    cancelled: bool = False


class SearchGroup(BaseModel):
    """阶段三搜索计划：通常一组对应阶段二的一个研究计划点。"""
    id: str
    title: str
    reason: str
    queries: list[QueryItem]


class EvidenceItem(BaseModel):
    """阶段四证据卡片：由 Tavily 搜索结果标准化而来。"""
    id: str
    title: str
    source: str
    type: str
    relevance: int
    supports: str
    summary: str
    rationale: str
    limitation: str
    status: Literal["pending", "kept", "discarded"] = "pending"
    url: str | None = None


class OutlineSection(BaseModel):
    """阶段五报告大纲中的一个章节。"""
    id: str
    title: str
    claim: str
    evidenceIds: list[str]
    emphasis: str = "保持平衡"


class ReportSection(BaseModel):
    title: str
    content: str
    trace: str


class MatrixRow(BaseModel):
    dimension: str
    score: int
    reason: str


class FinalReport(BaseModel):
    """阶段六最终报告。"""
    sections: list[ReportSection]
    matrix: list[MatrixRow]
    pathReview: str


class WorkflowPlanOutput(BaseModel):
    steps: list[WorkflowStep]


class SearchGroupsOutput(BaseModel):
    groups: list[SearchGroup]


class OutlineOutput(BaseModel):
    sections: list[OutlineSection]


class PlanRequest(BaseModel):
    """阶段一 -> 阶段二的请求体。"""
    task: Task
    staticProfile: StaticProfile


class SearchQueryRequest(BaseModel):
    """阶段二 -> 阶段三的请求体。"""
    task: Task
    staticProfile: StaticProfile
    dynamicProfile: DynamicProfile
    workflowSteps: list[WorkflowStep]


class SearchRequest(BaseModel):
    """阶段三 -> 阶段四的请求体。"""
    searchGroups: list[SearchGroup]
    dynamicProfile: DynamicProfile


class OutlineRequest(BaseModel):
    """阶段四 -> 阶段五的请求体。"""
    task: Task
    staticProfile: StaticProfile
    dynamicProfile: DynamicProfile
    evidencePool: list[EvidenceItem]


class ReportRequest(BaseModel):
    """阶段五 -> 阶段六的请求体。"""
    task: Task
    staticProfile: StaticProfile
    dynamicProfile: DynamicProfile
    evidencePool: list[EvidenceItem]
    outline: list[OutlineSection]
    actionLog: list[dict[str, Any]] = Field(default_factory=list)


def get_model(max_tokens: int = 5000):
    """创建 DeepSeek chat model。max_tokens 在最终报告阶段会调大。"""
    api_key = os.getenv("DEEPSEEK_API_KEY")
    if not api_key:
        raise HTTPException(status_code=503, detail="DEEPSEEK_API_KEY is not configured")
    return ChatDeepSeek(model="deepseek-chat", temperature=0.2, max_tokens=max_tokens)


def profile_text(profile: StaticProfile) -> str:
    """把静态画像转成格式化 JSON，直接放入 prompt。"""
    return json.dumps(profile.model_dump(), ensure_ascii=False, indent=2)


def dynamic_text(profile: DynamicProfile) -> str:
    """把动态画像转成格式化 JSON，直接放入 prompt。"""
    return json.dumps(profile.model_dump(), ensure_ascii=False, indent=2)


@app.get("/api/health")
def health():
    """前端启动时用来显示真实后端是否可用。"""
    return {
        "ok": True,
        "deepseek": bool(os.getenv("DEEPSEEK_API_KEY")),
        "tavily": bool(os.getenv("TAVILY_API_KEY")),
    }


@app.post("/api/generate-plan", response_model=list[WorkflowStep])
def generate_plan(req: PlanRequest):
    """阶段一 -> 阶段二：根据任务和静态画像生成可编辑研究计划。"""
    model = get_model()
    prompt = ChatPromptTemplate.from_messages(
        [
            (
                "system",
                """
你是一个 HCI 研究原型中的 Personalized Deep Research Workflow Planner。
你的任务不是写报告，而是把用户的研究任务拆成可检查、可编辑的工作流步骤。

要求：
- 输出 4 到 7 个步骤。
- 每一步必须体现用户静态画像如何影响工作流。
- 不要生成搜索词。
- 步骤必须服务于“用户能在中间阶段做决策”。
- priority 只能是 高 / 中 / 低。
- depth 只能是 标准 / 深入。
""",
            ),
            (
                "human",
                """
研究任务：
标题：{title}
描述：{description}

用户静态画像：
{profile}

    请输出 JSON 对象：
    {{
      "steps": [
        {{"id": "...", "title": "...", "purpose": "...", "adaptation": "...", "output": "...", "priority": "高", "depth": "标准", "skipped": false}}
      ]
    }}
""",
            ),
        ]
    )
    chain = prompt | model.with_structured_output(WorkflowPlanOutput)
    result = chain.invoke(
        {
            "title": req.task.title,
            "description": req.task.description,
            "profile": profile_text(req.staticProfile),
        }
    )
    return result.steps


@app.post("/api/generate-search-queries", response_model=list[SearchGroup])
def generate_search_queries(req: SearchQueryRequest):
    """阶段二 -> 阶段三：把用户确认后的计划转成分组搜索 query。"""
    model = get_model()
    step_budgets = [
        {
            "id": step.id,
            "title": step.title,
            "query_count": query_budget(step),
            "priority": step.priority,
            "depth": step.depth,
        }
        for step in req.workflowSteps
        if not step.skipped
    ]
    prompt = ChatPromptTemplate.from_messages(
        [
            (
                "system",
                """
你是 Deep Research Search Planner。
你需要根据用户确认后的 workflow steps 生成搜索方向。

要求：
- 输出按 workflow step 分组的搜索 query。
- 每个 group 对应一个研究步骤。
- 每组 query 数量必须尽量遵守用户给出的 query_count。
- query 可以是英文，因为 Tavily 搜索英文资料更稳定。
- 不要为 skipped=true 的步骤生成 query。
- 每个 query 要有 reason。
""",
            ),
            (
                "human",
                """
研究任务：
{task}

静态画像：
{profile}

动态画像：
{dynamic}

用户确认后的步骤：
{steps}

每个步骤的搜索预算：
{budgets}

请输出 JSON 对象：
    {{
      "groups": [
        {{
          "id": "...",
          "title": "...",
          "reason": "...",
          "queries": [
            {{"id": "...", "text": "...", "reason": "...", "status": "pending", "cancelled": false}}
          ]
        }}
      ]
    }}
""",
            ),
        ]
    )
    chain = prompt | model.with_structured_output(SearchGroupsOutput)
    result = chain.invoke(
        {
            "task": req.task.model_dump_json(),
            "profile": profile_text(req.staticProfile),
            "dynamic": dynamic_text(req.dynamicProfile),
            "steps": json.dumps([s.model_dump() for s in req.workflowSteps if not s.skipped], ensure_ascii=False),
            "budgets": json.dumps(step_budgets, ensure_ascii=False),
        }
    )
    return result.groups


def query_budget(step: WorkflowStep) -> int:
    """把用户在阶段二设置的优先级/深度转成每个计划点的 query 数量预算。"""
    score = 2
    if step.priority == "高":
        score += 1
    elif step.priority == "低":
        score -= 1
    if step.depth == "深入":
        score += 1
    return max(1, min(4, score))


@app.post("/api/search", response_model=list[EvidenceItem])
def search(req: SearchRequest):
    """阶段三 -> 阶段四：执行 Tavily 搜索，并转成证据卡片。"""
    if not os.getenv("TAVILY_API_KEY"):
        raise HTTPException(status_code=503, detail="TAVILY_API_KEY is not configured")

    search_tool = TavilySearch(max_results=5, topic="general", search_depth="basic")
    evidence: list[EvidenceItem] = []
    count = 0
    seen_urls: set[str] = set()

    for group in req.searchGroups:
        if count >= 20:
            break
        for query in group.queries:
            if query.cancelled:
                continue
            if count >= 20:
                break
            count += 1
            try:
                result = search_tool.invoke({"query": query.text})
            except Exception as exc:
                evidence.append(
                    EvidenceItem(
                        id=f"ev-error-{count}",
                        title=f"搜索失败：{query.text}",
                        source="Tavily",
                        type="搜索错误",
                        relevance=30,
                        supports=group.title,
                        summary=str(exc),
                        rationale="该条目记录搜索失败，便于实验中保留过程透明度。",
                        limitation="未获得可用来源。",
                        status="discarded",
                    )
                )
                continue

            added_for_query = 0
            for item in normalize_tavily_result(result):
                url = item.get("url")
                normalized_url = normalize_url(url)
                if should_skip_result(item) or (normalized_url and normalized_url in seen_urls):
                    continue
                if normalized_url:
                    seen_urls.add(normalized_url)
                added_for_query += 1
                evidence.append(
                    EvidenceItem(
                        id=f"ev-{len(evidence) + 1}",
                        title=clean_text(item.get("title") or query.text, max_chars=140),
                        source=source_label(item.get("url")),
                        type=infer_source_type(item),
                        relevance=infer_relevance(item),
                        supports=group.title,
                        summary=clean_text(item.get("content") or item.get("snippet") or "该来源未提供摘要。"),
                        rationale=f"该证据来自搜索词“{query.text}”，用于支持工作流步骤“{group.title}”。",
                        limitation="自动检索摘要可能不完整，需要用户在证据审查阶段决定是否采用。",
                        status="pending",
                        url=item.get("url"),
                    )
                )
                if added_for_query >= 3:
                    break

    return evidence


@app.post("/api/generate-outline", response_model=list[OutlineSection])
def generate_outline(req: OutlineRequest):
    """阶段四 -> 阶段五：基于用户保留的证据生成报告大纲。"""
    model = get_model()
    kept = [e for e in req.evidencePool if e.status == "kept"] or req.evidencePool
    prompt = ChatPromptTemplate.from_messages(
        [
            (
                "system",
                """
你是 Deep Research Report Architect。
你需要在最终报告前生成可检查的大纲，让用户可以调整重点。

要求：
- 输出 6 到 10 个章节。
- 默认生成“领域深度调研”结构，优先解释研究任务本身：背景、概念、研究脉络、代表性工作、方法路线、关键争议、证据综合、开放问题。
- 静态画像只用于调整解释深度、术语桥接和材料组织，不要默认把大纲写成项目加入风险分析。
- 只有当用户任务明确要求判断项目加入/选择方向时，才把风险和适配度放入靠后的短章节。
- 每节要包含 claim。
- 每节 evidenceIds 必须来自给定证据 id。
- emphasis 从以下选项中选一个：保持平衡、更通俗、更偏技术路线、强调学习成本、强调项目风险、强调可贡献空间。
""",
            ),
            (
                "human",
                """
研究任务：
{task}

静态画像：
{profile}

动态画像：
{dynamic}

可用证据：
{evidence}

    请输出 JSON 对象：
    {{
      "sections": [
        {{"id": "...", "title": "...", "claim": "...", "evidenceIds": ["..."], "emphasis": "保持平衡"}}
      ]
    }}
""",
            ),
        ]
    )
    chain = prompt | model.with_structured_output(OutlineOutput)
    payload = {
        "task": req.task.model_dump_json(),
        "profile": profile_text(req.staticProfile),
        "dynamic": dynamic_text(req.dynamicProfile),
        "evidence": json.dumps([e.model_dump() for e in kept], ensure_ascii=False),
    }
    result = chain.invoke(payload)
    if result and result.sections:
        return result.sections
    return fallback_outline(req, kept)


@app.post("/api/generate-report", response_model=FinalReport)
def generate_report(req: ReportRequest):
    """阶段五 -> 阶段六：基于大纲、证据、画像和操作日志生成最终报告。"""
    model = get_model(max_tokens=12000)
    kept = [e for e in req.evidencePool if e.status == "kept"] or req.evidencePool
    prompt = ChatPromptTemplate.from_messages(
        [
            (
                "system",
                """
你是一个严肃的 Deep Research 报告写作者。你的任务是根据用户问题、已保留证据和用户确认的大纲，写出具体、信息密集、可读的中文研究报告。

绝对禁止：
- 禁止输出“该研究任务需要被放回语境中理解”这类空泛模板句。
- 禁止只罗列证据标题，不做综合分析。
- 禁止把报告写成个性化建议、实验说明或系统说明。
- 禁止编造证据中没有的信息；不确定时要明确写“公开证据中尚未确认”。

必须做到：
- 严格围绕用户研究任务写，不要套用医学 AI、HCI 或项目加入模板。
- 优先使用保留证据中的具体标题、机构、课题组、论文、项目、课程、实验室、摘要内容和 URL。
- 每个章节都要回答大纲中的具体问题，并尽量引用多个证据进行交叉综合。
- 对每条证据做解释：它说明了什么，它不能说明什么，它和用户问题的关系是什么。
- 如果 evidenceIds 指向证据，就优先使用这些证据；如果某节 evidenceIds 为空，可以使用全部保留证据中最相关的内容。
- 所有基于证据的事实判断后面必须写证据编号，例如 [ev-1]、[ev-4]。不要编造不存在的证据编号。
- 用户画像只影响解释风格和阅读路径，不应覆盖研究任务本身。

输出要求：
- 只输出一个合法 JSON 对象，不要 Markdown 代码块。
- sections 数量应与用户确认的大纲基本一致。
- 每节 content 至少 350 个中文字符；证据较多时应更长。
- content 中使用 [ev-x] 作为引用标记，前端会把它链接到文末参考来源。
- trace 用一句话说明本节主要依据哪些证据或用户选择。
- matrix 4 到 6 行，用于评价证据充分性、来源可信度、主题覆盖度、后续调研优先级等，不要评价“个性化相关性”。
- pathReview 简短说明用户在计划、搜索、证据审查和大纲阶段如何影响了本报告。
""",
            ),
            (
                "human",
                """
研究任务：
{task}

静态画像：
{profile}

动态画像：
{dynamic}

用户确认的大纲：
{outline}

保留证据：
{evidence}

用户操作日志：
{log}

请根据以上材料写一份真正的 Deep Research 报告。JSON 格式如下：
{{
  "sections": [{{"title": "...", "content": "...", "trace": "..."}}],
  "matrix": [{{"dimension": "...", "score": 1-5, "reason": "..."}}],
  "pathReview": "..."
}}
""",
            ),
        ]
    )
    chain = prompt | model
    payload = {
        "task": req.task.model_dump_json(),
        "profile": profile_text(req.staticProfile),
        "dynamic": dynamic_text(req.dynamicProfile),
        "outline": json.dumps([o.model_dump() for o in req.outline], ensure_ascii=False),
        "evidence": json.dumps([e.model_dump() for e in kept], ensure_ascii=False),
        "log": json.dumps(req.actionLog[-20:], ensure_ascii=False),
    }
    message = chain.invoke(payload)
    parsed = parse_final_report(message.content)
    if parsed:
        return parsed
    return fallback_report(req, kept)


def parse_final_report(raw: Any) -> FinalReport | None:
    """解析模型返回的 JSON 文本。解析失败时返回 None，再进入证据驱动兜底。"""
    if isinstance(raw, list):
        raw = "\n".join(str(part) for part in raw)
    text = str(raw or "").strip()
    if not text:
        return None
    if text.startswith("```"):
        text = text.strip("`")
        if text.lower().startswith("json"):
            text = text[4:].strip()

    candidates = [text]
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end != -1 and end > start:
        candidates.append(text[start : end + 1])

    for candidate in candidates:
        try:
            data = json.loads(candidate)
            return FinalReport.model_validate(data)
        except Exception:
            continue
    return None


def fallback_outline(req: OutlineRequest, evidence: list[EvidenceItem]) -> list[OutlineSection]:
    """结构化大纲生成失败时的兜底，保证 user study 流程不中断。"""
    ids = [e.id for e in evidence] or []
    sections = [
        ("out-1", "研究任务定义与范围", "明确这次调研要回答的核心问题、边界和不覆盖的内容。", "保持平衡"),
        ("out-2", "领域背景与发展脉络", "解释该任务所在领域为什么重要，以及问题如何演化至今。", "更通俗"),
        ("out-3", "核心概念与术语解释", "把理解任务所需的概念、指标和基本机制讲清楚。", "更通俗"),
        ("out-4", "代表性方法、系统与论文路线", "梳理主流方法、代表性工作和它们之间的差异。", "更偏技术路线"),
        ("out-5", "证据综合与关键发现", "综合保留证据，说明目前信息支持哪些判断。", "保持平衡"),
        ("out-6", "开放问题、限制与争议", "指出领域中尚未解决的问题和证据不确定性。", "保持平衡"),
        ("out-7", "与用户背景相关的理解桥接", "结合静态画像解释哪些知识需要桥接、哪些能力可以迁移。", "强调可贡献空间"),
        ("out-8", "下一步阅读与调研路线", "给出继续深入所需的资料类型、检索方向和验证问题。", "强调学习成本"),
    ]
    return [
        OutlineSection(
            id=sid,
            title=title,
            claim=claim,
            evidenceIds=ids[:3],
            emphasis=emphasis,
        )
        for sid, title, claim, emphasis in sections
    ]


def fallback_report(req: ReportRequest, evidence: list[EvidenceItem]) -> FinalReport:
    """模型 JSON 解析失败时的证据驱动兜底，避免退回空泛模板。"""
    outline = req.outline or fallback_outline(
        OutlineRequest(
            task=req.task,
            staticProfile=req.staticProfile,
            dynamicProfile=req.dynamicProfile,
            evidencePool=evidence,
        ),
        evidence,
    )
    sections: list[ReportSection] = []
    for index, section in enumerate(outline, start=1):
        related = [item for item in evidence if item.id in section.evidenceIds] or evidence[:5]
        sections.append(
            ReportSection(
                title=f"{index}、{section.title}",
                content=build_evidence_driven_section(req.task, section, related),
                trace=f"依据阶段五大纲“{section.title}”和 {len(related)} 条已保留证据生成。",
            )
        )

    if not sections:
        sections.append(
            ReportSection(
                title="一、当前证据不足",
                content=(
                    f"当前任务是“{req.task.title}”。系统没有收到可用于写作的保留证据，因此不能生成可靠的 Deep Research 报告。"
                    "请回到阶段四保留可信来源，或回到阶段三补充更准确的搜索词。"
                ),
                trace="缺少阶段四保留证据。",
            )
        )

    return FinalReport(
        sections=sections,
        matrix=[
            MatrixRow(dimension="证据数量", score=min(5, max(1, len(evidence) // 3)), reason=f"当前报告使用了 {len(evidence)} 条保留证据。"),
            MatrixRow(dimension="来源可核查性", score=4 if any(e.url for e in evidence) else 2, reason="带 URL 的来源可直接回到阶段四打开核查。"),
            MatrixRow(dimension="主题覆盖度", score=4 if len(outline) >= 6 else 3, reason=f"报告覆盖了 {len(outline)} 个用户确认的大纲节点。"),
            MatrixRow(dimension="后续调研需求", score=3, reason="当前内容仍主要基于搜索摘要，深入结论需要继续阅读原文。"),
        ],
        pathReview="本报告依据用户确认的大纲和阶段四保留证据生成；用户在计划、搜索和证据审查阶段的选择决定了报告覆盖范围。",
    )


def build_evidence_driven_section(task: Task, section: OutlineSection, evidence: list[EvidenceItem]) -> str:
    """兜底写作也必须围绕证据展开，避免退回通用模板。"""
    lines = [
        f"本节围绕“{section.title}”展开，服务于用户任务“{task.title}”。大纲中给出的核心判断是：{section.claim}",
        "",
        "已保留证据显示：",
    ]
    for item in evidence[:6]:
        url = f"（{item.url}）" if item.url else ""
        lines.append(
            f"- [{item.id}]《{item.title}》来自 {item.source}{url}。其摘要显示：{item.summary} 这条材料支持“{item.supports}”，但局限是：{item.limitation}"
        )
    lines.extend(
        [
            "",
            "综合来看，这些材料可以帮助确认该章节的基本事实边界：哪些信息来自学校或机构页面，哪些来自课程、项目、论文或实验室材料，哪些只是搜索摘要中出现的线索。报告应优先把这些线索整理成可核查的研究地图，而不是直接下确定结论。",
            "因此，本节的可靠结论应限于上述保留证据已经明确支持的内容；对于没有被证据覆盖的学者、论文、项目进展或未来方向，需要在下一轮搜索中补充更精确的关键词，并打开原始链接核查。"
        ]
    )
    return "\n".join(lines)


def clean_text(value: Any, max_chars: int = 520) -> str:
    """清洗 Tavily snippet：去控制字符、压缩空白、限制长度，避免前端出现大段乱码。"""
    text = str(value or "").replace("\x00", " ")
    text = "".join(ch if ch == "\n" or ch == "\t" or ord(ch) >= 32 else " " for ch in text)
    text = " ".join(text.split())
    if not text:
        return "该来源未提供摘要。"
    if len(text) <= max_chars:
        return text

    clipped = text[:max_chars]
    sentence_end = max(clipped.rfind("。"), clipped.rfind("."), clipped.rfind("；"), clipped.rfind(";"))
    if sentence_end > max_chars * 0.55:
        clipped = clipped[: sentence_end + 1]
    else:
        space = clipped.rfind(" ")
        if space > max_chars * 0.65:
            clipped = clipped[:space]
    return clipped.rstrip(" ,，;；") + "..."


def normalize_tavily_result(result: Any) -> list[dict[str, Any]]:
    """兼容 Tavily 返回的不同形态，把结果统一成 list[dict]。"""
    if isinstance(result, dict):
        if isinstance(result.get("results"), list):
            return result["results"]
        if isinstance(result.get("answer"), str):
            return [{"title": "Tavily Answer", "content": result["answer"], "url": ""}]
    if isinstance(result, list):
        return [x for x in result if isinstance(x, dict)]
    if isinstance(result, str):
        return [{"title": "Tavily Result", "content": result, "url": ""}]
    return [{"title": "Tavily Result", "content": str(result), "url": ""}]


def normalize_url(url: str | None) -> str:
    """URL 去重用：去掉 query/hash 和末尾斜杠，减少同一网页重复出现。"""
    if not url:
        return ""
    try:
        from urllib.parse import urlparse, urlunparse

        parsed = urlparse(url)
        host = parsed.netloc.lower().removeprefix("www.")
        path = parsed.path.rstrip("/")
        return urlunparse((parsed.scheme.lower() or "https", host, path, "", "", ""))
    except Exception:
        return str(url).strip().lower()


def should_skip_result(item: dict[str, Any]) -> bool:
    """过滤明显不适合作为研究证据的结果，例如社交媒体、短视频、电商等。"""
    url = str(item.get("url") or "")
    host = source_label(url).lower().removeprefix("www.")
    blocked_domains = (
        "facebook.com",
        "instagram.com",
        "x.com",
        "twitter.com",
        "tiktok.com",
        "youtube.com",
        "linkedin.com",
        "pinterest.com",
        "reddit.com",
        "amazon.",
        "taobao.",
        "jd.com",
    )
    if any(domain in host for domain in blocked_domains):
        return True

    title = str(item.get("title") or "").strip()
    content = str(item.get("content") or item.get("snippet") or "").strip()
    return not title and not content


def source_label(url: str | None) -> str:
    """从 URL 中提取域名，显示在证据卡片顶部。"""
    if not url:
        return "Web"
    try:
        from urllib.parse import urlparse

        return urlparse(url).netloc or "Web"
    except Exception:
        return "Web"


def infer_source_type(item: dict[str, Any]) -> str:
    """根据标题/URL/摘要粗略推断证据类型，用于前端标签和动态画像。"""
    text = " ".join(str(item.get(k, "")) for k in ("title", "url", "content")).lower()
    if "review" in text or "survey" in text:
        return "综述论文"
    if "arxiv" in text or "doi" in text or "paper" in text:
        return "代表性论文"
    if "tutorial" in text or "guide" in text:
        return "教程材料"
    return "网络来源"


def infer_relevance(item: dict[str, Any]) -> int:
    """把 Tavily score 转成 45-98 的相关性分数，供前端圆形数字展示。"""
    score = item.get("score")
    if isinstance(score, (int, float)):
        return max(45, min(98, int(score * 100 if score <= 1 else score)))
    return 78
