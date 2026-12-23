# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

**主要用户：维护者本人** —— 一个做数据处理的工程师，在 Windows 上的 VS Code 里打开自己管线产出的本地文件：
Hugging Face 数据集导出的 parquet（ZSTD 压缩、带 list 与 JSON 字符串字段）、JSONL/NDJSON 记录，以及
API/导出产出的 10–100 MB、minified 的 `.json` 顶层数组。他要回答的问题很具体：这份文件有哪些列、某个值到底
是什么类型、某个字符串在哪一行、文件有多大。做这件事时他不想写脚本，也不想离开编辑器。

**外部读者（非目标用户）**：2026-12-22 的 grill 把产品收口为「个人精密仪器」：不再以 Marketplace
增长、安装量、兼容更老宿主或被假想的外部用户为目标；外部支持不进入验收承诺。README 与 Release
说明仍可让偶然路过的读者看懂，但只为维护者的主路径负责。历史版本曾把少量外部 VS Code 用户列为次要
受众、要求文案兼顾首次使用者；该方向已被 [ADR-0050](./docs/adr/0050-personal-precision-instrument.md)
取代。

## Product Purpose

一个 VS Code 扩展，只预览两件事——parquet 与 JSONL/NDJSON——并且能打开上游打不开的那些文件。另有一个
命令式只读 JSON 检查器：它不注册 `.json`、不接管默认编辑器，只服务原生文本编辑器不擅长的 10–100 MB /
minified 顶层数组。

它存在的原因是两个具体的缺口：上游的 parquet 视图不挂 decompressor，ZSTD 文件直接报
`parquet unsupported compression codec: ZSTD`；而「一行一个 JSON」不是表格，硬塞进网格就丢了结构。
成功的样子是：这两类文件双击就开、在真实体积下照样能用、不需要另开一个独立应用。

## Positioning

相邻选择无法诚实复制的一点：**它是「上游那个 VS Code 预览 + 全部 codec + 懒读」的组合，而不是三者之一。**

- 上游的 parquet 预览（同一个扩展、同一套 webview）在 ZSTD 上直接失败——它引用 `hyparquet` 却不加载
  `hyparquet-compressors`。
- 专门的 parquet 桌面工具能开，但它们是另一个应用，呆在编辑器之外。
- 通用数据插件覆盖面更广，但不会为一个 377 MB、1M 行、60 列的文件只解码当前 50 行。

本仓库是把这个组合做到位的那一个，并且用「只保留两种格式」换取每一种都做完整。7.0.0 删掉了表格
（`.xls/.xlsx/.xlsm/.csv/.tsv/.ods` 的可编辑预览，ADR-0029）：`.csv/.tsv` 回到 VS Code 自己的文本编辑器，
`.xlsx` 系列交给 Office/WPS，本扩展不再维护第二份解析器、渲染器与保存通道。

## Operating Context

- **宿主只有 VS Code desktop**。`engines.vscode` 下限 `^1.125.0`，用 `pnpm test:smoke:min` 在下限上真跑一遍；
  web extension host 已放弃（ADR-0008）。
- **文件是本地文件**；parquet 与 JSONL 都按窗口读，JSON 预览整份读入内存后扫描记录边界。
- **真实体积是常态，不是压力测试**：377 MB parquet、1M 行、60 列；1M 行 JSONL；91.6 MB 的 JSON 顶层数组。
  任何「小文件能跑」的实现都不算完成。
- **验收靠机器看，不靠眼睛看**：单元测试（纯逻辑）、真实 VS Code 里的激活与路由 smoke、无头浏览器的
  DOM 断言 + 截图 + 交互帧间隔、大文件字节数与耗时预算。四层各管一件事，互不替代。
- **发版节奏**：积累若干改进后**一次性发布**，不为单个改动单独发版；发布物是 GitHub Release 上的 VSIX，
  tag 与打包版本号由 `check:release` 对齐。
- **语言**：webview 界面文案有英文与九个语言包；**宿主侧弹窗一律英文**，不随 VS Code 语言切换，也不再
  随包提供没有实际调用的 `l10n` 空壳。README 有英 / 简中 / 繁中三份；仓库内部文档（ADR、
  GLOSSARY、AGENTS）是中文。

## Capabilities and Constraints

**已确认能力（两个 viewer + 一个命令，且都被闸门看守）**

- parquet：SNAPPY/GZIP/BROTLI/ZSTD/LZ4 全解；一次一页；2 字节探针决定 ranged 还是整份读取；按行号跳转；
  类型感知单元格（数字右对齐、时间戳按主题着色、`BYTE_ARRAY` 显十六进制、空值显示 `NULL`）；列表与 JSON
  字符串按 token 着色；整值是 `http(s)` 的单元格是链接；点 schema 字段横向跳到该列；schema 侧栏按列给出
  空值率（读 row-group statistics，不解码列；未写统计、部分行组、嵌套列三种状态各自明说）。侧栏有
  具名的 `Column profile (i)` 按钮，点它或按字段上的 `i`/点徽标可看该列的 top-N 与基数——扫描只解
  这一列、默认前 20 万行，并标明覆盖范围。这两层都由宿主侧接缝回答（ADR-0020）。
- parquet 值检查：选中值在文档流内的详情面板读全文（普通值 Formatted/Raw，含媒体值左右分栏，窄窗切
  Media/Text 标签；高度与分栏比例按文件记住）；原始二进制媒体按魔数识别为视频/音频/图片，卡片按需
  创建 Blob、不自动播放，另存为以 1 MB 分块写回（单值上限 256 MB）；Markdown 字符串按内容识别，
  marked + DOMPurify 渲染，链接限 http(s)、远程图片变链接，渲染上限 100,000 字符；重文件按行组自适应
  分块，推测预取受 48 MB 未压缩预算限制（ADR-0033 至 ADR-0036）。
- parquet 行解码在专用 Web Worker 中执行，主线程保留 Range 缓存与字节计数；Worker 不可用或失败时
  自动回退主线程。超过 4,000,000 字符的字符串由 worker 拆成 1,000,000 字符分块回传，主线程用
  占位符显示有界预览，只有显式 Copy 才拼接完整文本（ADR-0039、ADR-0045）。
- parquet Find in data：一个查询框加可见的列范围（全部 / 当前列 / 可见列）在整个文件中查找、高亮并
  导航命中；显式 `Only matching rows` 只显示命中行（一律全文件；页只是导航窗口，不再有页内筛选或
  「本页 / 全文件」范围切换）。按列值操作符筛选时，用顶栏 `Filter rules` 或列头漏斗展开按需规则面板
  （contains / equals / notContains / empty / notEmpty，多列 AND），仍走同一宿主全文件扫描与原始
  页导航，最多 50,000 个命中行号。查询、开关与规则都是临时状态：重开、打开另一文档或 Clear cache
  回到完整文件；旧持久化 `rowFilters` 忽略不迁移，并在下次保存时消失。行号 / 搜索跳转若与隐藏行的
  规则冲突，会清除规则、关闭 Only matching rows 并给出可见消息，不再静默清筛选（ADR-0049）。
- 两套值面板共享 Markdown 内容识别与渲染：parquet 详情面板和 JSONL/JSON 值面板用同一套前缀检测、
  marked + DOMPurify 净化、http(s) 外链与远程图片改写、100,000 字符预算；JSONL/JSON 的 Markdown
  字符串可切 Markdown/Raw，错误行与普通文本保持原路径（ADR-0041）。
- 两套值面板共享 JSON 语法 tokenizer：JSONL/JSON 的对象、数组和 JSON 字符串默认 Formatted（最多
  20,000 字符着色），Raw 保留分块全文；大型 JSON 默认 Raw，避免先只看到截断预览（ADR-0042）。
- JSONL/JSON 的 data URL 媒体与 parquet 共享 MIME/扩展名元数据：除光栅图片外，音频与视频也可在
  值面板里预览（按需解码为 Blob，不自动播放）并另存为；超过 128 MB 只保留另存（ADR-0043）。
  parquet 容器的嵌套媒体收集同时识别原始字节和 data URL，data URL 只在卡片激活/另存时解码
  （ADR-0046）。
- JSONL：左目录右详情；字节留在宿主，webview 只拿摘要加当前一条；全文件搜索按批流式返回并带上下文。
  目录优先显示身份标签（顶层身份键；该键是对象时再读一层）；摘要只有一个数 `SUMMARY_CHARS = 120`（建树、
  详情头、Raw 默认、目录标签与搜索片段同一口径，超出补 `… (N chars)`），没有 wrap 模式，所有条目固定
  行高虚拟列表；选中值在树的下沿停靠值面板里读全文——按行虚拟化、预算 4,000,000 字符、可展开铺满右栏、
  复制始终是整值；`invalid` / `too-large` 的错误原文也走这个面板。单行解析上限 8 MB；原文上限 1,000,000
  字符（明确标出截断）；目录窗口按 4 MB 预算加载，填不满一屏时末尾留一行显式 Load more；选中的
  `data:image/...;base64,...` 叶子可在值面板里切 Image/Raw，只解码当前叶子，并可另存为原始图片
  （与 parquet 媒体共用 1 MB 分块协议，ADR-0037）。
- 全文件搜索：parquet 1M 行约 1.3 s、JSONL 20 万行 0.3–0.5 s，都是被性能闸门守住的不变量。
- 对比：命令式（Comparison preview，ADR-0021）打开两个 parquet，一张表只比较 footer 的四组读数
  （列名与类型、空值计数/比例、区间），分组为新增/消失/类型变化/变化/无法比较/相同；状态只在分组
  标题出现，不重复占列。只读两边 footer、不解码任何一列、不比较行数据；行数差是结论而不是错误。null
  计数与比例、区间都逐项精确比较（无容差），任一侧缺统计就是无法比较；差值显示精确计数与按实际精度
  给出的百分比。长列名、类型与 `min … max → min … max` 可换行，每格有全文，每行可复制完整 TSV。

**命令式只读检查器（不进入 Viewer 格式集合）**

- JSON：命令面板、资源管理器右键和 JSON 编辑器标题三处入口打开一个只读 webview 面板；不写
  `contributes.customEditors`、不注册 `.json`、不改默认编辑器。左侧虚拟记录列表（`[index]` + 身份标签，
  无身份时回退原始 JSON 头），右侧选中记录的树与底部值面板；沿用 JSONL 的 Splitter、树、值面板与键盘，
  左栏宽度可拖并记住。顶层数组按记录流式索引，10–100 MB 不整份 parse；对象根上限 20 MB；全文件记录级
  搜索（数组根按记录，对象根按路径），结果列表带片段与命中数，选中记录后树展开并高亮首个命中；严格 JSON，
  注释/尾逗号给解析错误与文本编辑器出口；编辑器有未保存修改时读 buffer 并标明。超过 100 MB 的数组或
  20 MB 的对象根显示 too-large，并在文本编辑器中打开。摘要与值面板契约与 JSONL 相同（ADR-0030）。

**硬约束**

- **全部预览面只读**：parquet、JSONL 与 JSON 预览都不写回文件；没有保存路径、没有编辑态、没有脏标记
  （GLOSSARY: Read-only preview）。只读不是「缺功能」，是另一种承诺。
- **格式集合已关闭**（interview 确认）：两个 Viewer 的格式与默认接管是上限，不会新增第三种 viewer；
  7.0.0 删掉表格是反向操作，不构成「新增格式」的判据。JSON 只作为命令式只读检查器存在：不写
  `contributes.customEditors`、不注册 `.json`、不改 `.json` 的默认编辑器、不编辑、不校验 schema、
  不支持 JSONC。
- **不占别人的编辑器功能**：包内不再注册 YAML 语言服务、XML 格式化或图标主题；这些交还 VS Code
  与既有扩展。扩展只提供两个只读 Viewer 与只读 JSON 检查器。
- **交互与无障碍（ADR-0023）**：parquet 的翻页/搜索/选中 live region 与键盘路径已落地，动效令牌覆盖
  JSONL/JSON；没有成文的 WCAG 等级目标，也没有做过真实读屏验证。
- **身份独立、可与上游共存**：`GaussAA.office-viewer-plus`，不覆盖 `cweijan.vscode-office`；上游是只读
  参考资料，不 merge、不 rebase（ADR-0002）。
- **严格跟随 VS Code 主题**，包括 antd 组件；没有自带的明暗开关。
- **零遥测**；上游的 telemetry 已被整体移除。
- **webview 里的东西一律不可信**：字节、URL、文件系统读取都留在扩展宿主。外部链接只有一个判据函数
  `normalizeExternalUrl`（只认完整 `http(s)`、拒绝 userinfo 与控制字符、限长 2048），webview 用它决定
  显示，宿主在 `vscode.env.openExternal` 之前再验一次。
- **闸门 fail-closed**：typecheck 基线已清空，任何类型错误都会让构建失败；UI 验收断言主题感知对比度
  ≥ 4.5:1；性能预算按 `pnpm verify:perf`，交互帧预算按 `verify:ui` 的帧场景。
- **发布**：当前版本与发布记录见 `package.json`、`CHANGELOG.md` 与 `docs/agents/release.md`；7.0.0 起
  产品名是 `Data File Viewer (Parquet, JSONL)`。

## Brand Commitments

- **名字**：Data File Viewer (Parquet, JSONL)（Marketplace 显示名，全仓库统一；曾用名 "Office Viewer Plus"
  在 Marketplace 上被拒为已占用；6.4.5–6.x 的显示名带 Excel，7.0.0 起去掉）。发布者 `GaussAA`；扩展 id
  `GaussAA.office-viewer-plus`。JSON 预览是命令式检查器，不进入显示名。
- **署名与许可**：MIT，fork 自 `cweijan/vscode-office`（固定来源 `forkedFrom: cweijan.vscode-office@4.2.2`），
  `NOTICE.md` 记录来源。
- **语气**：具体、机制优先、不自夸。README 先说清楚上游哪里坏、我们改了什么机制，并且**主动列出
  Non-goals 与 Known gaps**，而不是省略它们。
- **证据形态**：`docs/screenshots/` 下的截图即对外证据，由 `pnpm verify:ui --docs` 从真实 webview 重新生成，
  不手工修图。

## Evidence on Hand

- `docs/screenshots/*.png` —— 三份 README 引用的真实渲染截图（ZSTD、类型、浅色主题、JSONL 两栏、JSON
  记录/搜索、值面板）。
- `scripts/ui-verify/` —— 无头浏览器场景与 fixture（含构造的 parquet/JSONL 文件）；断言 DOM 与交互帧间隔。
- `scripts/perf/` —— 字节数与耗时预算；大文件缓存在本地。
- `test/unit/`、`test/smoke/` —— 纯逻辑与真实宿主两层。
- `docs/adr/0001`–`0051`、`GLOSSARY.md`、`CHANGELOG.md` —— 决策、术语与逐版说明。
- **没有的**（未来工作不得编造）：用户评价、安装量、Marketplace 评分、外部基准对比、用户研究、付费/商业
  承诺；以及未经闸门与截图验证的能力（本文件只记录证据在手的东西）。

## Product Principles

1. **体积是需求本身。** 一个只在示例文件上好看的预览不算做完；每个 viewer 都要在维护者真实打开的体量上
   验证过。
2. **能力边界要明说。** 只读就说只读、没写就说没写——Non-goals 与 ADR 里的「不做」、Known gaps 里的
   「还没做到」，与做出来的功能同等重要。
3. **用机器判断，而不是用眼睛判断。** UI 改动靠 DOM 断言 + 字节/耗时/帧预算决定去留，截图只是记录结果。
4. **边界上收，内部放开。** 跨到宿主之外的东西（文件字节、外部链接、系统调用）都必须经过一个可测试的
   收口点；收口之后的内部实现可以大胆。
5. **窄而完整 > 宽而将就。** 两种格式，每种做到底；多出来的格式不是能力，是维护债。命令式检查器可以存在，
   但它不扩大 Viewer 的格式集合，同样要窄而完整。

## Accessibility & Inclusion

- **关键路径必须全键盘可达**（interview 确认的硬要求）：新增交互必须同时给出键盘路径与可见焦点。现有实现：
  parquet 的 Schema 列表是多选 listbox：`Space` 切换 picked、`Shift+Space` 从锚点扩展、方向键移动 active，
  隐藏列不会进入键盘光标；`Column profile (i)` 是具名的可聚焦按钮，值面板收起态有可见的
  `Show full value` 按钮；Compare 每行的复制按钮可 Tab 到达。
  JSONL 的 `←`/`→` 展开与收起、`Space` 切换、`Enter` 打开或收起值面板、`Ctrl+C` 复制值、
  `Ctrl+Shift+C` 复制路径、`Esc` 收起值面板；链接单元格 `Enter`/`Space` 打开，按钮式列表项带
  `aria-pressed` 与 `:focus-visible`。JSON 预览复用同一组键：记录列表 `↑`/`↓` 选择、`Enter` 打开记录、
  `←`/`→`/`Space` 收展、`Enter` 切值面板、`Ctrl+C` / `Ctrl+Shift+C`、`Esc` 清搜索或收面板；命令面板、
  资源管理器右键与编辑器标题入口都可用键盘到达。表格删除后，JSONL 的值面板多了一个「展开读」按钮，
  它必须按 Tab 可达。
- **对比度**：UI 验收按主题断言链接色与 JSON token 色 ≥ 4.5:1，不得为了好看放宽。
- **未承诺**：没有成文的 WCAG 等级目标，也没有做过屏幕阅读器验证——不要对外声称达标。
