# 个性化深度调研工作台

这是一个本地部署的 mini Deep Research workbench，用来展示：

```text
task/profile input
generate and edit research plan
generate and review search queries
execute web search
review evidence cards
generate and edit report outline
generate final report with trace notes
```

## 当前实现

当前版本采用静态前端 + 本地 FastAPI 后端：

```text
index.html
app.js
styles.css
api_server.py
```

前端可以直接打开：

```text
index.html
```

也可以用任意静态服务器运行。正式测试时需要同时启动本地后端。

## 接入真实后端

当前前端已经默认请求本地真实后端：

```text
http://127.0.0.1:8765
```

启动后端：

```bash
cd "/Users/sponge/Documents/New project/deep-research-workbench"
./start_backend.sh
```

后端会优先读取：

```text
/Users/sponge/Documents/New project/deep-research-workbench/.env
/Users/sponge/Desktop/DSA/Deep Research/.env
```

需要的环境变量：

```text
DEEPSEEK_API_KEY
TAVILY_API_KEY
```

当前实验/演示模式要求真实后端可用。`app.js` 中 `ALLOW_MOCK_FALLBACK=false`，因此后端未启动、API key 缺失或接口失败时，前端会显示真实后端错误，不会自动回退到 mock。

## 核心能力

```text
三栏研究工作台布局
左侧工作流时间线
中间阶段操作区
右侧静态画像与动态画像面板
计划卡片编辑
搜索 query 分组与取消
证据卡片审查
报告大纲编辑
最终报告与追溯说明
撤销
用户操作日志导出
真实 DeepSeek + Tavily 后端调用
```

本项目当前按产品化 workbench 方向实现，不在界面中内置被试编号、SUS、Likert 量表或访谈问题。用户研究中的被试序号、问卷和访谈记录建议使用外部问卷工具和研究者记录表单单独管理。

## API 对接位置

在 `app.js` 顶部：

```js
const API_BASE = "http://127.0.0.1:8765";
const USE_REAL_API = true;
```

已实现以下接口：

```text
POST /api/generate-plan
POST /api/generate-search-queries
POST /api/search
POST /api/generate-outline
POST /api/generate-report
```

代码中保留 mock 函数用于开发调试，但当前默认不会回退到 mock。若需要离线前端演示，可在 `app.js` 中显式修改 `ALLOW_MOCK_FALLBACK`。

## 动态阶段数量

左侧 6 个大阶段用于保持产品工作流清晰，阶段二到阶段五内部的交互卡片数量不应写死：

```text
研究计划卡片数量来自 /api/generate-plan
搜索词分组数量来自 /api/generate-search-queries
证据卡片数量来自 /api/search
报告大纲章节数量来自 /api/generate-outline
```

这些列表应根据 Deep Research 的规划、搜索和整合结果动态生成。

## 用户研究使用方式

建议采用外部问卷工具单独收集：

```text
前测问卷：背景、AI 工具使用经验、研究经验、证据偏好
后测问卷：SUS、感知个性化、控制感、认知负荷、信任、使用意愿
访谈记录：半结构访谈问题与研究者笔记
```

建议研究者手工维护被试序号与日志文件的对应关系，例如：

```text
P01 -> deep-research-study-log-xxxx.json
P02 -> deep-research-study-log-yyyy.json
```

这样可以保持产品界面简洁，同时满足用户研究的数据管理需求。

## 下一步建议

```text
1. 为最终报告增加更稳定的证据引用跳转与来源追溯。
2. 优化阶段四证据审查的来源质量标记。
3. 允许阶段五拖拽调整大纲顺序。
4. 将导出的 actionLog 整理成更便于分析的研究日志格式。
5. 补充一份独立的用户研究问卷与访谈模板。
```
