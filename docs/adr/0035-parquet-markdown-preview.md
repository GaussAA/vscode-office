# ADR-0035 parquet 详情面板的 Markdown 值预览

- 状态：已接受（2026-12-18，随 7.3.0 发布）
- 日期：2026-12-18
- 相关：[ADR-0034 详情面板分栏](./0034-parquet-detail-resizable-split.md)、[ADR-0018 parquet 外部链接](./0018-parquet-external-links.md)

## 背景

`hf-data-crawl/data/enrich/readme.parquet` 的 `text` 列与
`hf-data-crawl/data/exports/datasets.parquet` 的 `readme` 列存的是 README/README 风格自由文本，
绝大多数带 YAML front matter、ATX 标题、GFM 表格、代码围栏、粗体/斜体、链接，有的还夹带
远程图片和原始 HTML。此前详情面板把它们当普通字符串显示：可读，但标题/表格/代码都只是源码。

用户希望 mini 优化：在预览详情时识别这些 Markdown 文本并渲染出来。没有专门的 Markdown
列类型，文件名/列名也不是通用契约，所以识别必须基于内容；渲染必须保持只读、安全，且不能
破坏普通纯文本、JSON 字符串或媒体值的现有体验。

## 决定

### 1. 按内容识别，只作用于 parquet 的字符串值

`parquetMarkdownDetect.ts` 的 `looksLikeMarkdown(value)` 只看前缀 64 KiB：

- 强信号（单独成立）：YAML front matter（首尾 `---` 闭合）、ATX 标题、代码围栏、表格分隔行、
  块引用、Markdown 链接或图片。
- 弱信号（至少累计 2 分）：两条以上无序列表项、有序列表、粗体、行内代码、水平分隔线；一条
  单独的无序列表项只有 1 分。

普通句子、单独的 URL、`Taken from: …`、`#hashtag`、一个反引号或一个破折号不会被误判。
实测两列确定性抽样各 2,500 条：`readme.parquet.text` 命中 99%，`datasets.parquet.readme`
命中 96%；漏掉的样本都是没有 Markdown 结构的纯文本/链接。识别不是靠列名，也不应用于
JSON/JSONL 值面板（本轮范围只有 parquet）。

### 2. 用 `marked`（GFM）+ DOMPurify 渲染

- `MarkdownView.tsx` 用 `marked` 18 解析 GFM（标题、粗体、表格、代码围栏、列表、任务列表、
  链接、图片、块引用等）；默认 `Markdown` 模式，标题按钮显示当前模式，点击切到 `Raw` 显示
  Markdown 原文（不做 JSON 转义）；再点回 Markdown。普通字符串的 Formatted/Raw 行为不变。
- HTML 只保留 DOMPurify HTML profile 的白名单；禁止 `script/style/iframe/frame/object/embed/
  form/button/textarea/select/option/link/meta/base/video/audio/source/track/canvas/dialog`
  以及 `style/srcset/formaction/ping` 属性。原文里的 XSS 测试（`<script>`、`onerror`）被剥离。
- 链接只接受已有 `normalizeExternalUrl` 的 http(s) 规则；`javascript:`、`data:`、相对/锚点
  链接去掉 `href` 变成普通文本；合法链接点击走宿主 `openExternal`，不在 webview 内导航。
- 受严格 CSP（`img-src` 只有资源源/data:/blob:，没有远程源）约束，Markdown 里的远程图片
  **不发起加载**，改成可点击的 `[Image: alt]` 链接；内联 data/blob 图片保留并懒加载。
  本轮不放宽 CSP。
- YAML front matter 从渲染视图剥离（它只是数据集元数据，不属于 Markdown 正文）；只含 front
  matter 的值回退显示其原文；Raw 和 Copy 仍保留完整源码。

### 3. 预算与呈现

- 渲染最多取前 100,000 字符（尽量在换行处截断），显示提示“Markdown 仅渲染前 N 个字符；
  完整内容请用 Copy”；Raw 仍受既有 20,000 字符检查面板上限，Copy 始终给完整值。
- Markdown 渲染在现有详情面板的文本栏/单栏全宽里；标题、表格、代码块、链接沿用 `--pv-*`
  主题变量；`overflow-wrap: anywhere`，表格/代码块横向可滚，不撑破面板。
- 底部选择条摘要限制到 320 字符（之前 README 字符串会把整段塞进按钮）；面板、Raw、Copy
  仍是全文通道。
- 详情面板开合状态修正为独立 `open`：打开状态下选另一个普通值继续显示；关闭后普通选择不
  自动打开；选中新媒体值自动打开。媒体/普通值布局（ADR-0034）不变。

## Considered Options

- **固定列名（`text`/`readme`）才渲染**：实现最小，但换个列名/文件名就失效，也把数据约定的
  名字硬编码进查看器；拒绝，选择内容启发式并保留可解释测试。
- **始终把字符串交给 Markdown 渲染**：普通文本/URL/日志会被误当成 Markdown（换行、下划线、
  表格符号）；拒绝，采用强/弱信号识别。
- **使用外部远程图片**：需要放宽 `img-src` 到远端，增加跟踪/网络依赖；拒绝，远程图片变链接。
- **允许原始 HTML/脚本**：README 是不可信数据；拒绝，DOMPurify + 禁止标签/属性。
- **把渲染后的 HTML 当普通文本输出**：用户看不到标题/表格/代码；拒绝。
- **全量渲染 1 MB README**：极端值拖慢 webview；限制 100k 并明确提示，Copy 仍可拿全文。

## 实施记录

- `src/react/view/parquet/parquetMarkdownDetect.ts`：前缀启发式、front matter 长度；单测
  `test/unit/parquet-markdown.test.ts`。
- `src/react/view/parquet/MarkdownView.tsx`：marked + DOMPurify、链接/远程图片策略、100k
  预算提示；`ParquetDetailPanel.tsx` 在 Markdown 渲染/Raw 源码之间切换。
- `src/react/view/parquet/useParquetInspection.ts`：`markdown` 标记、Raw 对 Markdown 显示
  源码、选择条 320 字预算、独立 `open` 状态。
- `src/react/view/parquet/Parquet.less`：`.parquet-viewer__markdown*` 排版、表格/代码/链接。
- `package.json`/lock：运行时依赖 `marked@18.4.2`、`dompurify@3.5.1`。
- `scripts/ui-verify/scenarios/parquet-media.mjs` 的 `parquet-markdown`：标题/粗体/表格/代码/
  链接渲染、front matter 隐藏、javascript/XSS 剥离、远程图片变链接、Raw 往返、普通 URL 保持
  文本；`fixtures.mjs` 的 `markdown.parquet`。
- 真实文件 UI harness 验证：`readme.parquet` 第 1 行（1,495 字符）渲染出 5 个标题和 1 张表；
  `datasets.parquet` 第 109 行（0-based 108，1,946 字符）渲染出 9 个标题、表格和行内代码。
- 全量闸门：unit、verify:ui、smoke、verify:perf 在发布前通过；版本 7.3.0。
