# 数据文件查看器（Parquet、JSONL）

[English](README.md) | 简体中文 | [繁體中文](README-TW.md)

## 简介

这个扩展在 VS Code 里预览**两样东西**：

| 格式                                | 你能得到什么                                                                            |
| ----------------------------------- | --------------------------------------------------------------------------------------- |
| Parquet：`.parquet`                 | ZSTD/GZIP/BROTLI/LZ4 列、懒加载分页、宿主端限定范围搜索、列边缘固定与仅显示选中列、只读 |
| JSONL / NDJSON：`.jsonl`、`.ndjson` | 左侧是条目目录，右侧把选中条目显示为树或原始文本                                        |

就这些。这个 fork 从上游继承的其余格式——Word、PowerPoint、PDF、ePub、字体、图片、PSD、ICNS、XMind、HTML、Java `.class`、压缩包——都在 **6.0.0** 中移除了：其中一些 VS Code 已经自带，剩下的则有更合适的专用查看器（[ADR-0015](docs/adr/0015-narrow-to-three-viewers.md)）。可编辑的表格查看器（`.xls`、`.xlsx`、`.xlsm`、`.csv`、`.tsv`、`.ods`）在 **7.0.0** 中移除（[ADR-0029](docs/adr/0029-narrow-to-two-viewers.md)）：`.csv`/`.tsv` 直接用 VS Code 自带的文本编辑器打开，工作簿格式交给 Office/WPS，本扩展不再另做一套解析器。

除了这两个 viewer，还有一个通过命令打开的只读 JSON 检查器，用来处理大型 `.json` 数组，既不注册 `.json`，也不改变默认编辑器；详见 [JSON 数组](#json-arrays-inspect-without-the-text-editor)。

## 本 fork

本仓库 fork 自 [cweijan/vscode-office](https://github.com/cweijan/vscode-office)（MIT，见 [NOTICE.md](NOTICE.md)），以 `GaussAA.office-viewer-plus` 构建，可与原版并存安装。这个 fork 只为一个人的数据工作维护，所以只保留这类工作会用到的格式。

### Parquet：上游打不开的文件

上游打包 `hyparquet` 时没有带上解压器，所以 ZSTD 压缩的文件会报错 `parquet unsupported compression codec: ZSTD`。本 fork 传入 `hyparquet-compressors` 提供的 `compressors`，因此 SNAPPY、GZIP、BROTLI、ZSTD 和 LZ4 都能解码。

![ZSTD 压缩的 parquet](docs/screenshots/parquet-zstd.png)

读取是懒加载的，大文件也能保持可用：

- **一次只读一页。** 只解码当前可见的 50 行，377 MB 的文件不再需要把整张表加载进内存。
- **宿主支持时使用 Range 请求。** 先用 2 字节探测，再决定是按 Range 读取（只读 footer 和你看的那些页），还是一次性完整拉取；控制台会输出 `[parquet] source: ranged|full`。
- **百万行也能导航。** 可以跳到任意行号；页脚会显示当前可见区间（`239,951–240,000 of 250,000`）。
- **按类型显示单元格。** 数字右对齐并使用等宽数字，字符串、布尔值和时间戳按主题着色，普通 `BYTE_ARRAY` 值以十六进制显示，null 显示为 `NULL`，点击单元格可打开完整值。
- **结构化单元格有结构感。** JSON 数组/对象——包括 Polars 存成 JSON _字符串_ 的 list 字段——会按 token 着色，而不是糊成一整段纯文本。
- **URL 可直接点击。** 整个值就是一个 `http(s)` URL 的单元格，会通过扩展宿主在浏览器中打开；其他协议以及带凭据的 URL 永远不会被打开。
- **点击 schema 字段跳到对应列。** 表格水平滚动到该列，并留下淡淡的高亮，不改变行或筛选。该列即将滚出视野时会贴住那一侧边缘，并显示固定标记和阴影；滚回去后恢复正常滚动。点击单元格只会着色，不会固定列。
- **选中列，然后只显示这些列。** Ctrl/Cmd 点击可加选列，Shift 点击选择一段范围，也可以聚焦多选 schema 列表中的字段，用 Space / Shift+Space 勾选。侧栏的“仅显示选中列”开关会收窄表格，但不改变列宽。点击被隐藏的字段即可恢复它，键盘光标也不会落到隐藏的列上。勾选集合按文件保存。
- **侧栏里的列画像。** 每个字段都会给出空值行占比，数据来自文件的 row-group statistics——即 footer 元数据，绝不为此解码列数据。没有写入统计信息的文件会直接说明，而不是显示 `0%`；只有部分结果时会标为 partial；嵌套列不做画像，因为叶子统计描述不了一整行。schema 栏里有一个清晰可见的 **Column profile (i)** 按钮，可以为当前活动或聚焦的字段打开画像（也可以在该字段上按 `i`，或点击它的徽标），查看出现最多的值及次数：扫描只解码该列，处理 200,000 行后停止，面板会说明覆盖了多少。
- **值面板在行内展开。** 点击单元格或底栏，即可在文档流内可调整大小的面板里读取完整值。折叠后的底栏仍保留清晰可见的 **Show full value** 操作。普通值提供 Formatted/Raw 文本；含媒体的值会在文本旁显示媒体面板，窗口较窄时切换为 Media/Text 标签。复制拿到的仍是完整值，而且只在你主动请求时才生成。
- **Parquet 值里的内嵌媒体。** 通过魔数识别出的原始二进制叶子值——MP4/WebM、WAV/MP3/OGG/FLAC/M4A、PNG/JPEG/GIF/WebP/BMP——只有在选中该值时才变成媒体卡片。播放和图片解码都是懒加载的，绝不自动播放；**Save as…** 会按 1 MB 分块写出原始字节（单个值最大 256 MB）。不支持的容器仍保留为仅可另存的卡片。
- **Markdown 值按文档呈现。** 在 parquet 详情面板和 JSONL/JSON 值面板中，具有 Markdown 结构的字符串值都会渲染为 GFM：HTML 经过清理，链接仅允许 `http(s)`，不加载远程图片；Raw 和复制保留源文本。渲染在 100,000 个字符处停止，超大值在预览中始终有上限。
- **行解码在 Web Worker 中运行。** Range 缓存和字节计数留在主线程；worker 在 UI 线程之外解码行数据块。如果 worker 无法启动，查看器会回退到主线程解码。超过 4,000,000 个字符的字符串会按 1,000,000 字符分块流式传回，并带有有界预览；Copy 按需拼接完整的 rope。
- **Find in data（在数据中查找）。** 一次查询即可搜索整个文件，可在搜索框旁选择全部列、当前列或可见列。开启 **Only matching rows** 后只保留与已完成查询匹配的行；分页器随后只会在包含命中的原始文件页之间翻页。要按列值设置规则，可打开按需出现的 **Filter rules** 构建器（顶栏或列头漏斗）：`contains`、`equals`、`not contains`、`empty`、`not empty`，多列之间按 AND 组合。规则和简单查询都在宿主中运行；没有页内筛选，也没有页/文件范围切换。查询、开关和规则都是临时的：重新打开文件、打开另一个文档或执行 Clear cache 都会回到完整文件。旧的持久化 `rowFilters` 值会被忽略，不做迁移。如果行号跳转或搜索会落在被规则隐藏的行上，查看器会清除这些规则、关闭 Only matching rows，并通过可见消息明确说明；它绝不会悄悄清除。
- **JSON 值带语法着色。** 在 JSONL/JSON 值面板中，容器和看起来像 JSON 的字符串会在 Formatted 视图中打开，使用与 parquet 相同的 tokenizer，最多处理 20,000 个字符；Raw 保留完整的分块文本。大值会先以 Raw 打开。

![Parquet 类型](docs/screenshots/parquet-types.png)

**Find in data** 在扩展宿主中运行，所以大文件下界面仍能保持响应。在搜索框旁选择 **all columns**、**current column** 或 **visible columns**；一个 139 MB、26.9 万行且含 122 MB 文本列的文件，搜索一列约需 0.4 秒，而搜索全部列需要 12–17 秒。命中会得到三层提示——高亮文本、标记行以及匹配的列——而被“仅显示选中列”隐藏的列中的命中会报告出来，并支持一键显示。

查看器跟随 VS Code 主题——包括以前在深色视图下仍保持浅色的 antd 控件。没有单独的明/暗切换开关。

![浅色主题下的 parquet](docs/screenshots/parquet-light.png)

![列画像](docs/screenshots/parquet-profile.png)

### 对比两个 parquet 文件

两个文件，一张表。命令会让你选择左侧和右侧文件，并显示每一列在两侧的类型、空值统计与范围，再按比较结果分组：新增、移除、类型变化、有变化、无法比较、相同。状态写在分组标题中，而不是重复一列徽标。过长的名称、类型和范围会换行，每个单元格都带有完整文本，每一行复制出来都是完整 TSV。它只读取每个文件的 footer——不解码任何列，也不比较任何行——所以两个 377 MB 的文件依然能瞬间打开。空值计数/占比和范围按精确值比较；任意一侧缺少统计信息都判为“无法比较”，而不是“相同”。

行数差异会作为头部的一条结论给出，而不是报错；某一侧没有写入统计信息时会显示“无法比较”，而不是假装一切未变。

![对比两个 parquet 文件](docs/screenshots/parquet-compare.png)

### JSONL / NDJSON：是目录，不是表格

一行一个 JSON 值并不适合做成表格，所以这个 fork 提供了一个双栏查看器：左栏列出条目，右栏把选中的条目渲染成树（或原始文本）。

![JSONL 双栏查看器](docs/screenshots/jsonl-two-pane.png)

- **字节留在扩展宿主里。** webview 只会收到可见条目的摘要，以及选中条目的一份完整值——永远拿不到整个文件。
- **搜索覆盖整个文件**，结果分批流式返回，命中位置附带上下文片段并高亮关键词。长值内部的命中也会体现在树摘要中：摘要以第一个命中为中心，而不是总从第 0 个字符开始。
- **目录读取的是身份标识**，而不只是原始开头：条目有顶层身份键时会使用它，身份键的值是对象时会再向下看一层（`id: { query }`）。
- **摘要只有一个数：120 个字符。** 每条值摘要都是单行，最长 120 个字符，并标注 `… (N chars)`——树行、详情头、Raw 标签、目录标签和搜索片段读取的都是同一个常量。没有换行模式；无论条目多大，都使用固定行高的虚拟列表，所以再异常的长行也卡不住界面。
- **值面板是唯一的全文通道。** 选中一个值后，树下方会打开一个停靠面板，显示全文、路径、类型和字符数。它按行渲染，最多显示该值的前 4,000,000 个字符，可以展开到整个栏的高度，`Copy value` 始终复制完整值。无法解析（`invalid`）或超过 8 MB 解析上限（`too-large`）的行，也会在同一个面板里显示原始文本，而不是把正文撑爆。
- **内嵌媒体可预览、可另存。** 选中的图片、音频和视频 data-URL 叶子值与 parquet 媒体共用同一套 MIME/扩展名元数据，并提供 Preview/Raw 标签。图片直接使用 data URL；音频/视频只在 Preview 时解码为本地 Blob，绝不自动播放。**Save as…** 按需解码，并走与 parquet 媒体相同的分块另存对话框路径写出原始字节（1 MB 分块，最大 256 MB）。
- **达到上限会明确说明。** 超过 8 MB 的行会显示为原始文本，而不是解析成树；原始文本上限为 1,000,000 个字符并附有提示；树达到 20,000 个节点的上限时也会报告出来，而不是默不作声地结束。
- 键盘：`←`/`→` 折叠/展开，`Space` 切换，`Enter` 打开或关闭值面板，`Ctrl+C` 复制值，`Ctrl+Shift+C` 复制路径，`Esc` 关闭面板。

![JSONL 值面板](docs/screenshots/jsonl-value-panel.png)

<a id="json-arrays-inspect-without-the-text-editor"></a>

### JSON 数组：不用文本编辑器也能查看

只读检查器，适用于顶层值是数组或对象的 `.json` 文件。它是一个命令，不是 viewer：不注册 `.json`，不接管默认编辑器，也永远不会出现在 `contributes.customEditors` 中。可以从命令面板（**Data File Viewer: Preview JSON**）、资源管理器右键菜单或 JSON 编辑器标题栏打开。

![JSON 预览](docs/screenshots/json-records.png)

- **大数组只建索引，不整份解析。** 顶层数组最大 100 MB，会扫描记录边界；webview 只为可见行请求 `[index]` 标签，并且一次只请求一条记录。对象根（最大 20 MB）会整份解析。
- **先找记录，再找键。** 全文件搜索返回命中的记录，附片段和计数；选中一条结果后会加载该记录，并展开、高亮第一个命中的键。对象根的结果则是路径。
- **只接受严格 JSON。** 注释和尾随逗号都会明确报解析错误，带行列号，并提供 **Open in Text Editor** 出口。编辑器中有未保存的缓冲区时以它为准，并在工具栏中注明。
- **只读是明确的约定。** 没有编辑路径，没有 schema 校验，也不支持 JSONC；所有操作最终都回到文本编辑器。
- **摘要和值面板与 JSONL 相同。** 120 字符摘要、作为唯一全文通道的停靠值面板（4,000,000 字符）、以命中为中心的摘要。
- 键盘：记录列表中用 `↑`/`↓`/`Home`/`End`；记录树中用 `←`/`→`/`Space` 展开和折叠；`Enter` 切换值面板；`Ctrl+C` / `Ctrl+Shift+C` 复制值/路径；`Esc` 清空搜索或关闭值面板。

![JSON 搜索结果](docs/screenshots/json-search.png)

上限：数组 100 MB、对象根 20 MB、单条记录 8 MB（超过则按原始文本显示）、每条记录的原始文本 1,000,000 个字符、值面板 4,000,000 个字符、每次搜索最多 10,000 个命中。记录列表是虚拟列表；树复用 JSONL 的上限（20,000 个节点、每层 200 个子项、12 层）。

### 验证

```bash
pnpm test        # unit tests for the parsing logic (node:test, no extra framework)
pnpm verify:ui   # headless DOM scenarios; screenshots land in .ui-verify/shots
pnpm verify:perf # byte/time budgets on large files
```

CI 会在每次 push 时运行这三项，同时运行 `pnpm build`、`pnpm run package`，以及在 stable 和受支持的最低版本 VS Code 上运行的真实宿主 smoke 测试。Release workflow 会在带 tag 的提交上重新运行这两个宿主基线版本。给 `verify:ui` 加上 `--docs` 可以刷新上面的截图。

### 非目标

- Parquet 始终只读：没有写入器。
- JSONL 搜索匹配原始文本，不匹配 JSON 路径。
- 宿主弹窗只有英文，且不随扩展发布任何 VS Code `l10n` 语言包。webview 界面有十套语言目录（`en`、`zh-cn`、`zh-tw`、`ja`、`ko`、`de`、`fr`、`es`、`pt-br`、`ru`）。
- 不做电子表格或 Office 预览：本扩展不会打开 `.xls`、`.xlsx`、`.xlsm`、`.ods`、`.csv` 和 `.tsv`（CSV/TSV 回落到 VS Code 的文本编辑器）。
- 不会替换或捆绑其他扩展的 YAML/XML 服务，也不会捆绑图标主题。

### 已知缺口

- 在非常大的文件上做 parquet 全文件搜索受 I/O 限制，因为它会读取访问到的每个 row group。
- 超过 8 MB 的 JSONL 行会显示为原始文本，而不是解析后的树；原始文本上限为 1,000,000 个字符（并给出提示），而不是整行。
- 内嵌的 parquet 媒体只有在 VS Code webview 能解码其容器/编码时才能播放；不支持的格式仍可另存。parquet 值中嵌套的 data URL 会和原始字节媒体一样进入媒体卡片。保存单个媒体值（parquet 或内联图片）的上限是 256 MB；超过 128 MB 的 parquet 候选会保持为仅可另存的卡片，而不会创建媒体 Blob。
- 大字符串分块覆盖超过 4,000,000 个字符、嵌套深度不超过 4 的字符串；主线程回退路径仍然会复制完整字符串，Copy 也仍然会在一次同步操作中拼接所有分块。
- `Only matching rows` 和高级 `Filter rules` 最多返回 50,000 个匹配行号，并按包含匹配项的原始页分页；因此稀疏的匹配集在某个筛选页上可能只显示几行。
- JSONL 树有上限：20,000 个节点、每层 200 个子项、12 层。树停止时会有提示；剩余的内容请用值面板读取。
- 目录窗口按字节（4 MB）限制，所以由超长行组成的文件在选中位置附近只显示较少的条目，而不会解析一整块数据。可以用条目编号输入框跳转；窗口只会向下追加，如果窗口太短填不满面板，会有一行明确的“Load more entries”。
- JSON 预览对顶层数组的上限是 100 MB，对对象根是 20 MB；单条记录超过 8 MB 就按原始文本处理，值面板在 4,000,000 字符处停止，搜索在 10,000 个命中处停止，JSONC/尾随逗号会被拒绝。它是通过命令打开的面板，因此重新加载窗口不会恢复上次预览的文档；请再次执行该命令。
- 电子表格完全不预览：`.xlsx/.xlsm/.xls/.ods` 在 VS Code 中没有回退路径，`.csv/.tsv` 会以文本打开。

上游遥测已完全移除。

## 开发

```bash
pnpm install
pnpm build        # production build into out/
pnpm run package  # create the .vsix (build first)
pnpm check        # format + lint + baseline + typecheck + unit tests
pnpm check:full   # check + build + smoke + verify:ui + verify:perf
```

在 VS Code 中按 `F5`，选择 **Extension** 运行本地构建。

Release workflow 还会额外运行 `pnpm test:smoke:min`；发布仅通过 `.github/workflows/release.yml` 以 OIDC 进行，manifest 中没有 `publish` 脚本。

## 致谢

- Parquet：[hyparquet](https://github.com/hyparam/hyparquet) 和 [hyparquet-compressors](https://github.com/hyparam/hyparquet-compressors)

原项目由 [Database Client](https://database-client.com/)（Weijan Chen）资助，所以上游会在每个查看器里显示一条浮动的“Supported by Database Client”横条。这个 fork 在 6.6.0 中移除了那条横条——它原本会盖在 parquet 的分页器上——改为只在本文和 [NOTICE.md](NOTICE.md) 中保留致谢。
