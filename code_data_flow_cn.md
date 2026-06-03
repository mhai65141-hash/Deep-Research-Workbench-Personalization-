# 个性化深度调研工作台：代码结构与数据流说明

这份文档用于帮助你从产品、实验和代码三个角度理解当前原型。系统的核心不是一次性生成报告，而是把 Deep Research 拆成多个可检查、可干预的节点：

`任务输入 -> 研究计划 -> 搜索计划 -> 证据审查 -> 报告大纲 -> 最终报告`

前端文件是 `app.js`，后端文件是 `api_server.py`。

## 1. 前端整体结构

前端是一个无框架的单页应用。所有状态都集中在 `app.js` 的 `state` 对象中。

关键状态包括：

| 字段 | 含义 | 来源 |
|---|---|---|
| `staticProfile` | 静态画像，例如身份、学科背景、方法、技术水平、目标、证据偏好 | 阶段一用户填写 |
| `task` | 研究任务标题和描述 | 阶段一用户填写 |
| `dynamicProfile` | 动态画像，例如当前关注点、降低优先级、证据偏好 | 阶段二到阶段五用户操作生成 |
| `workflowSteps` | 个性化研究计划 | 后端 `/api/generate-plan` 生成 |
| `searchGroups` | 按研究计划分组的搜索词 | 后端 `/api/generate-search-queries` 生成 |
| `evidencePool` | 搜索结果转成的证据卡片 | 后端 `/api/search` 生成 |
| `outline` | 可编辑报告大纲 | 后端 `/api/generate-outline` 生成 |
| `report` | 最终报告 | 后端 `/api/generate-report` 生成 |
| `actionLog` | 用户研究日志 | 前端每次关键点击记录 |

前端的基本运行方式是：

1. 用户操作触发事件。
2. 事件函数修改 `state`。
3. 调用 `render()` 重新绘制界面。
4. 如果需要真实生成内容，则通过 `callApi()` 请求后端。

## 2. 后端整体结构

后端使用 FastAPI，主要负责两件事：

1. 调用 DeepSeek 生成计划、大纲和报告。
2. 调用 Tavily 执行真实联网搜索，并把搜索结果整理成证据卡片。

后端用 Pydantic 定义每个阶段的输入输出结构，避免模型自由输出导致前端无法渲染。

主要 API：

| API | 输入 | 输出 | 对应阶段 |
|---|---|---|---|
| `/api/health` | 无 | 后端与 key 配置状态 | 页面初始化 |
| `/api/generate-plan` | `task`, `staticProfile` | `workflowSteps` | 阶段一到阶段二 |
| `/api/generate-search-queries` | `task`, `staticProfile`, `dynamicProfile`, `workflowSteps` | `searchGroups` | 阶段二到阶段三 |
| `/api/search` | `searchGroups`, `dynamicProfile` | `evidencePool` | 阶段三到阶段四 |
| `/api/generate-outline` | `task`, `staticProfile`, `dynamicProfile`, `evidencePool` | `outline` | 阶段四到阶段五 |
| `/api/generate-report` | `task`, `staticProfile`, `dynamicProfile`, `evidencePool`, `outline`, `actionLog` | `report` | 阶段五到阶段六 |

## 3. 阶段一：任务与静态画像输入

前端位置：`renderOnboarding()`

用户填写：

- 任务标题，必填
- 研究任务描述，必填
- 当前身份，选填
- 学科背景，选填
- 熟悉方法，选填
- 技术水平，选填
- 当前目标，选填
- 时间预算，选填
- 风险偏好，选填
- 解释风格偏好，选填
- 证据类型偏好，选填

点击“生成个性化研究计划”后，前端调用：

```js
generatePlan()
```

它会把 `task` 和 `staticProfile` 发给：

```text
POST /api/generate-plan
```

静态画像的作用不是硬编码规则，而是作为结构化 JSON 进入 prompt。模型会据此决定：

- 先解释哪些背景知识
- 计划里是否需要概念桥接
- 是否强调学习成本、技术路线、案例、论文路线
- 研究计划的初始优先级和深度

生成结果是 `workflowSteps`。

## 4. 阶段二：研究计划

前端位置：`renderPlanEditor()`

每个 `WorkflowStep` 包含：

| 字段 | 含义 |
|---|---|
| `id` | 步骤 ID |
| `title` | 步骤标题 |
| `purpose` | 为什么需要这一步 |
| `adaptation` | 该步骤为什么与用户画像有关 |
| `output` | 这一步预期产出 |
| `priority` | 高 / 中 / 低 |
| `depth` | 标准 / 深入 |
| `skipped` | 是否跳过 |

用户可以：

- 跳过步骤
- 恢复步骤
- 深入细节
- 提高权重
- 降低权重

这些操作会同时影响两处：

1. 修改 `workflowSteps`
2. 写入 `dynamicProfile.focus` 或 `dynamicProfile.deprioritized`

点击“确认计划并生成搜索方向”后，前端调用：

```text
POST /api/generate-search-queries
```

## 5. 阶段三：搜索计划

前端位置：`renderSearchConsole()`

后端会把阶段二的每个未跳过研究步骤变成一个 `SearchGroup`。

通常关系是：

```text
一个研究计划点 -> 一个搜索组 -> 1 到 4 个 query
```

query 数量由后端的 `query_budget()` 决定：

- 默认 2 个
- 高优先级 +1
- 低优先级 -1
- 深入 +1
- 最终限制在 1 到 4 个之间

用户可以：

- 取消某个 query
- 恢复某个 query
- 手动添加 query

这些操作会影响后续搜索范围，也会写入动态画像。

点击“执行搜索”后，前端调用：

```text
POST /api/search
```

## 6. 阶段四：证据审查

前端位置：`renderEvidenceReview()`

后端会调用 Tavily 搜索。当前规则是：

- 最多执行 20 个 query
- 每个 query 最多保留 3 条结果
- 按 URL 去重，减少同一网页重复出现
- 过滤明显不适合作为研究证据的域名，例如 Facebook、Instagram、Twitter/X、TikTok、YouTube、电商等
- 清洗并截断摘要，避免长乱码或异常 snippet 破坏界面

每个证据卡片包含：

| 字段 | 含义 |
|---|---|
| `title` | 搜索结果标题，前端会渲染为可点击链接 |
| `source` | 来源域名，也可点击 |
| `type` | 粗略证据类型，例如综述论文、代表性论文、教程材料、网络来源 |
| `relevance` | 相关性分数，来自 Tavily score 的转换 |
| `supports` | 支持阶段三哪个搜索组 |
| `summary` | Tavily 返回的摘要/snippet，经后端清洗截断 |
| `rationale` | 为什么这条证据进入当前流程 |
| `limitation` | 自动检索证据的局限 |
| `status` | pending / kept / discarded |
| `url` | 原始链接 |

用户可以：

- 保留单条证据
- 排除单条证据
- 全部保留，然后再排除不满意来源
- 点击标题或来源跳转原网页确认质量

重要规则：

只有 `status === "kept"` 的证据会进入阶段五和阶段六。  
既不保留也不排除的 `pending` 证据不会被用于生成报告。

### 为什么会出现同一来源？

过去同一个链接可能出现多次，原因是不同 query 可能命中同一个网页。它不代表“每个框一定是网页的一部分”，更准确地说：每个框是 Tavily 对某个 query 返回的一条搜索结果。

现在已经按规范化 URL 去重。以后同一个完整链接不会重复出现，但同一网站的不同页面仍可能出现，这是合理的。

## 7. 阶段五：报告大纲

前端位置：`renderOutlineArchitect()`

阶段四保留证据后，前端调用：

```text
POST /api/generate-outline
```

后端会生成 `OutlineSection`：

| 字段 | 含义 |
|---|---|
| `id` | 章节 ID |
| `title` | 章节标题 |
| `claim` | 本节核心论点 |
| `evidenceIds` | 本节引用哪些证据 |
| `emphasis` | 本节写作侧重点 |

当前 emphasis 选项包括：

- 保持平衡
- 更通俗
- 更偏技术路线
- 强调学习成本
- 强调项目风险
- 强调可贡献空间

这些选项不是直接改前端文案，而是随 `outline` 一起传给最终报告 API，由后端 prompt 控制生成倾向。

## 8. 阶段六：最终报告

前端位置：`renderFinalReport()`

点击“生成最终报告”后，前端调用：

```text
POST /api/generate-report
```

传入：

- 研究任务
- 静态画像
- 动态画像
- 保留证据
- 用户确认的大纲
- 用户操作日志

后端要求报告主体优先服务研究任务本身。也就是说，它应该先详细介绍领域信息、概念、方法、证据、争议和开放问题，而不是只输出“你适不适合做这个项目”。

最终报告包含：

| 字段 | 含义 |
|---|---|
| `sections` | 多节报告正文 |
| `matrix` | 决策矩阵 |
| `pathReview` | 用户路径如何影响报告 |

每个 `ReportSection` 还有一个 `trace` 字段，用来说明这部分内容受哪些画像或过程性选择影响。

## 9. 个性化是如何发生的

当前系统的个性化分为两类：

### 静态画像

来自阶段一，主要影响：

- 初始计划
- 搜索角度
- 解释深度
- 术语桥接
- 报告组织方式

### 动态画像

来自阶段二到阶段五的行为，主要包括：

- 用户提高或降低某个研究步骤权重
- 用户跳过某个步骤
- 用户取消或添加 query
- 用户保留或排除证据
- 用户调整大纲 emphasis

动态画像的研究意义是：它把用户在 Deep Research 过程中的连续决策转化为系统后续生成的依据。

## 10. 适合继续改的方向

如果要把原型继续做得更像真实产品，优先级建议是：

1. 为阶段三增加“补充搜索”按钮，让阶段四排除过多证据后可重新搜索。
2. 在阶段四增加来源质量标记，例如“论文 / 官方 / 博客 / 社交媒体”。
3. 在阶段五允许用户拖拽章节顺序。
4. 在阶段六显示引用脚注，把每段报告绑定到具体 evidenceIds。
5. 把 `actionLog` 导出格式固定成实验分析表，方便后续统计 user study 行为。
