# 2026-12-22 Grill 记录：先修可信读数，再做更多界面

状态：**已拍板方向；Stage 0（2026-12-22）、Stage 1（2026-12-23）、Stage 2（2026-12-23）
均已实现并验证**。
本文是 2026-12-22 挑刺审阅与两轮产品访谈的产出；
决策见 [ADR-0048](../adr/0048-trustworthy-readings.md)、
[ADR-0049](../adr/0049-find-in-data.md)、
[ADR-0050](../adr/0050-personal-precision-instrument.md)。

## 审查范围与证据

- 基线：`main` @ `4883f1c2`，工作树干净；只读审查。
- 运行 `pnpm test`（通过 bundled Node）：**748 个单测通过**。另外抽查三组
  `verify:ui` 场景均通过：`parquet-zstd`、`parquet-profile-panel`、
  `json-record-search-highlight`。
- 逐张阅读 9 张 `docs/screenshots` 截图与若干错误/空态截图；之后重跑了上述三个 UI 场景对照
  当前渲染，并按当前核心函数在内存里复现了 Compare 的两种 `same`。
- 只读审计覆盖 host / service / common / React 三层与现有单测，但**没有**在真实 VS Code 宿主
  完整跑「外部改写 Parquet」和「无头浏览器点击 Markdown 外链」两条链路；相关结论来自调用链
  证据（文中均给出代码位置），列为 Stage 0 必须先写成真实集成测试的修复项。

这份记录不是“功能愿望清单”。它先列出已确认的硬伤，再记录用户拍板的方向与分阶段验收口径。

## 总评

这个仓库的工程纪律高于它的产品成熟度：host/webview 类型边界清楚，纯逻辑单测直接调用真实
实现，47 篇 ADR 记录了真实取舍；**但绿色闸门还没有证明用户读到的值可信、屏幕上的数字
自洽、改变文件后界面会跟着变。**

当前最贵的债不是“缺一个功能”，而是三类：

1. 只读检查器把舍入或解码替换后的值当成原件；
2. 交互模型通过不断叠加控件长大，页内/全文件、搜索/筛选/字段过滤彼此纠缠，状态已经断链；
3. 证据层会用假宿主、空调用和缺失的发布检查制造安全感。

先把读数做可信，再把查找模型收成一个，最后补真接缝与发布闸门；在此之前不新增格式或
Viewer。

## 已确认的问题

级别是审阅判断，不是现有闸门输出。P1 = 会让用户读到错误结论、或让承诺失效；P2 = 明显伤害
主路径体验/证据可信度；P3 = 债务与一致性。

### A. 数据保真与生命周期

**A1 · P1 · JSON 数值在显示与 Copy 时被静默改写。**
[`classifyEntry`](../../src/service/entryClassifier.ts#L195-L199) 用 `JSON.parse` 解析整行/整条
记录，[`EntryDetail.copyValue`](../../src/react/view/entry/EntryDetail.tsx#L263-L265) 复制的
是解析结果，[`jsonText`](../../src/react/view/entry/entryFormat.ts#L370-L376) 再用
`JSON.stringify` 输出。`{"id":9007199254740993}` 会显示并复制成 `9007199254740992`；
`1e400` 变成 `Infinity` 后还会被序列化成 `null`。搜索直接查原文所以「搜得到」，并不能证明树
和 Copy 的值是对的。Parquet 的 JSON 字符串列与 JSON 注解列也走解析路径，受同一契约约束。

**A2 · P1 · Parquet 外部变更后不再 reload。**
[`Handler.on`](../../src/common/handler.ts#L22-L27) 对非 `init` 事件会移除该事件已有的第一个
监听器。[`handleCommonEvent`](../../src/provider/commonHandler.ts#L43-L45) 先注册
`fileChange → 重新 open`，随后
[`officeViewerProvider.ts`](../../src/provider/officeViewerProvider.ts#L104-L118) 注册
`fileChange → clearSearchCache`，于是前者被覆盖。外部重写 Parquet 后宿主只清扫描缓存，
webview 收不到新的 `open`；旧 schema/profile/已缓存页留在屏幕上，继续翻页还可能用旧 metadata
解新字节。

**A3 · P1 · Compare 的 `same` 可以覆盖真实差异。**
[`sameStatistics`](../../src/service/parquetCompare.ts#L45-L54) 只在
`nullRatioDelta !== undefined` 时检查 null 比例；一侧 `nullRatio` 为 50%、另一侧缺 null
统计（undefined）时，只要 min/max 相同就返回 `same`。`NULL_RATIO_TOLERANCE = 0.001` 又把
100 万行里 0 与 999 个 null 的差异判成 `same`。当前函数对这两种输入都复现了 `same`。
此外，表格[把 null 比例四舍五入到整百分比](../../src/react/view/compare/Compare.tsx#L32-L37)：
按 exact 口径修掉容差后，可能出现状态为 `changed` 但显示为 `0% → 0%` 的不可见差异，显示精度
必须一起改。

**A4 · P1 · 同一个 `BYTE_ARRAY` 在表格与宿主扫描里不是同一个值。**
表格走 worker 的 [`utf8:false`](../../src/react/view/parquet/parquetWorkerClient.ts#L101)，
保留原始字节并按[二进制格式](../../src/common/parquetCellFormat.ts#L17-L23)显示为十六进制；
宿主搜索/筛选的 [`parquetRead`](../../src/service/parquetColumnScan.ts#L56-L60) 与
[列画像的 `parquetReadObjects`](../../src/service/parquetProfile.ts#L231-L241) 没传
`utf8:false`，[`readParquetRows` 默认也是 `true`](../../src/common/parquetReader.ts#L100-L109)。
非 UTF-8 的普通 BYTE_ARRAY（如 `FF FE 80`）会被替换为 `���`，于是全文件搜索、筛选、画像
与表格对不上，甚至搜替换字符反而命中。

**A5 · P2 · 并发与生命周期有几处旧结果覆盖新状态。**

- JSON Preview 的 [reload](../../src/provider/jsonPreviewHandlers.ts#L151-L165) `await` 读取后
  无条件 dispose 当前 session 并替换；较旧读取若较晚返回，会把较新的会话 dispose 掉并展示
  旧文本。现有单测只按顺序 await。
- [`readWithCache`](../../src/provider/jsonPreview.ts#L47-L62) 先读文本再 stat，把新指纹贴给
  旧文本；缓存范围被旧文本校验通过后，可能切错记录或按新指纹写入错误范围。
- JSONL 的 [clearJsonlCaches](../../src/provider/jsonlViewerProvider.ts#L169-L175) 只清磁盘并
  广播消息，不取消或隔离正在建索引的任务；reload 会加入同一个
  [`inflightSessions`](../../src/provider/jsonlViewerProvider.ts#L84-L91)，完成后仍把旧索引
  写回，清除等于没发生。

**A6 · P2 · 筛选状态的两处断链。**
[`parquetUiState.rowFilters`](../../src/react/view/parquet/parquetUiState.ts#L49) 会持久化，
但没有 `filterScope`；恢复时 [`restoreRowFilters`](../../src/react/view/parquet/useParquetRowFilters.ts#L151-L155)
把范围固定写回 `page`。全文件筛选重开后会悄悄变成页内筛选，当前页可能直接显示零命中。
另一方面，[`clearParquetCache` 处理器](../../src/react/view/parquet/Parquet.tsx#L570-L598)
手写一套重置却没有调用 `resetRowFilters()`，当前视图的筛选仍然生效，和确认框的
“open views reset”不符。ADR-0049 会删除页内范围，但 Clear cache 的重置缺口必须照样修。

**A7 · P2 · 缓存指纹只叫指纹，不是内容证明。**
[`sameFileFingerprint`](../../src/common/fileFingerprint.ts#L14-L20) 只比较 `size + mtimeMs`；
[`JsonPreviewRangeCache`](../../src/service/jsonPreviewRangeCache.ts#L49-L62)、JSONL 索引与
Parquet 扫描/布局缓存都以它判定“同一份字节”。管线以相同大小重写并保留 mtime（例如
`rsync -t` / `touch -r` / 解包）时，旧记录范围、行索引或画像会被当成新文件的答案。至少应把
ctime 等更强元数据纳入，或在磁盘缓存前做便宜的内容校验；不能继续在注释里把 mtime 等同内容。

**A8 · P2 · JSONL / JSON 值面板的 Markdown 外链点了没反应。**
[`MarkdownContent`](../../src/react/view/shared/MarkdownContent.tsx#L33-L40) 点击链接后
`preventDefault()` 并发 `openExternal`；只有
[`officeViewerProvider`](../../src/provider/officeViewerProvider.ts#L85) 调用
`handleCommonEvent` 注册该监听。JSONL provider 与
[JSON Preview 的 handler 绑定](../../src/provider/jsonPreview.ts#L143-L166) 都没有接
`openExternal`，消息被静默丢弃。Parquet 详情正常不代表共享组件在另两个面正常。

**A9 · P2 · 嵌套 Parquet 数值与 MAP 键的保真边界。**
顶层 `NaN` / `Infinity` 由 [`displayText`](../../src/common/displayText.ts#L21-L24) 显示原字面量，
容器内的非有限数与 `-0` 经 [`JSON.stringify`/scalar formatter](../../src/common/parquetCellFormat.ts#L96-L105)
会变成 `null` / `0`；同一个 DOUBLE 在不在 LIST/STRUCT 里读法不同。MAP 键 `"__proto__"` 则在
hyparquet 1.32.0 的组装阶段写入普通对象时丢失（依赖层根因）；当前夹具没有 MAP 边界测试。
这类数据不常见，但发生就是静默丢值，应列入 Stage 0 的测试矩阵而不是当边角料略过。

### B. 交互、视觉与证据

**B1 · P1 · `Only selected` 的键盘路径断在“多选”和“隐藏列”上。**
多选只存在于带 Ctrl/Cmd/Shift 的[点击处理](../../src/react/view/parquet/Parquet.tsx#L265-L290)；
[`ParquetSchema` 的键盘处理](../../src/react/view/parquet/ParquetSchema.tsx#L175-L212) 只有方向
键、Home/End 与 `i`，没有键盘多选，`aria-selected` 表示的是当前高亮列，已勾选列只有视觉
对勾。[`useParquetKeyboard`](../../src/react/view/parquet/useParquetKeyboard.ts#L63-L75) 仍按
`fileInfo.columns.length` 遍历全部列，但表格只渲染
[`visibleColumns`](../../src/react/view/parquet/parquetColumns.tsx#L97-L101)；向右/Enter 可以
落到一个不可见的列，底栏与检查面板读的是隐藏列的值。

**B2 · P2 · 首屏有三套“找东西”的控件，而且文档图已经落后于当前界面。**
当前 `parquet-zstd` 重跑渲染出常驻筛选条：`Filter scope / This page / Whole file / 列 /
操作符 / 输入 / Filter`，其上还有 `All columns / Find in file`，左边再有 `Filter fields`；
列头额外有漏斗。三者分别改字段列表、发高亮/跳转、隐藏行，提交方式与范围都不同。
[文档的 ZSTD 图](../screenshots/parquet-zstd.png) 没有这条筛选栏——截图最后更新于 11 月，
[当前渲染](../../src/react/view/parquet/Parquet.tsx#L756-L783) 却已有它。用文档图证明当前
首屏、拿旧截图保持“仪器感”都不可信。

**B3 · P2 · 假宿主会把自相矛盾的数据断言成绿灯。**
[UI harness](../../scripts/ui-verify/harness.mjs#L861-L878) 在非 nested 路径对任何列都返回
`service-a-0` / `service-b-1` 的 top-N；[`parquet-profile-panel` 场景](../../scripts/ui-verify/scenarios/parquet-basics.mjs#L838-L876)
一边断言面板名是 `id`，一边断言 value 是 `service-a-0`，并把这张矛盾截图写进
[docs/screenshots/parquet-profile.png](../screenshots/parquet-profile.png)。JSON 搜索也类似：
[顶部“N matches”按命中记录数](../../src/react/view/json/JsonPreview.tsx#L331-L337) 计数，
真实适配器的 `count` 是[命中出现次数](../../src/service/jsonArrayAdapter.ts#L125-L142)，
[假宿主](../../scripts/ui-verify/harness.mjs#L645-L652) 却恒为 1；文档图于是显示“2 matches”
但第一条记录里有 2 个高亮、右边计数却是 1。绿色场景只证明 UI 能渲染假消息，不能证明协议
语义或宿主接线正确。

**B4 · P2 · Compare 是“能跑的原型”级可读性。**
页面下半部闲置，模板却用 10–12px 小字、固定列宽、
[`text-overflow: ellipsis` 且无展开/复制入口](../../src/react/view/compare/Compare.less#L111-L156)。
长列名、日期/字符串区间（`min … max → min … max`）被截断后，用户无法确认到底哪边不同。
每行右侧的 `added/removed/same` 徽标重复分组标题，还挤占精确值空间。既然选择 exact 口径，
精确值必须可读、可展开、可复制，状态徽标不能替代证据。

**B5 · P2 · “唯一全文通道”收起时看起来像状态栏。**
[`EntryValuePanel` 收起态](../../src/react/view/entry/EntryValuePanel.tsx#L155-L177) 只显示路径、
120 字符摘要、类型/字数和 11px chevron；写着 `Expand` 的按钮
[只有展开后才渲染](../../src/react/view/entry/EntryValuePanel.tsx#L285-L292)。文档里的
[JSONL 值面板图](../screenshots/jsonl-value-panel.png) 恰好只拍收起态：用户选了长值却仍只看到
截断的一行，很容易把摘要当全文。选中值旁应常驻一个可被看见、可被读屏叫出的
“Read full value / Expand value”动作；文档图至少有一张真正展开的全态。

**B6 · 其他已记录的小刺。**
[静态 `Modal.confirm`](../../src/react/view/entry/EntryDetail.tsx#L272-L284) 不继承
`ConfigProvider` 主题（深色下可能弹浅色框，按主题验收时补测）；JSONL/JSON 底部动作行
在窄窗/德语下可能被裁切；列画像的鼠标入口只是 9.5px 的只读感数字徽标，`i` 无可见提示；
`min … max` 在画像头部 `flex-shrink: 0`，长值可能挤掉关闭按钮。这些归入 Stage 1 的
“不增加新控件，先把现有交互做完整”。

### C. 工程、发布与产品边界

**C1 · P1 · 发布重跑漏最低宿主；manifest 里的 `publish` 还绕过 OIDC 与预检。**
[日常 CI](../../.github/workflows/main.yml#L27-L33) 同时跑 stable 与 1.125 下限 smoke；tag 上的
[release](../../.github/workflows/release.yml#L59-L63) 调 [`check:full`](../../package.json#L123)，
该链只有 `test:smoke`。最老受支持宿主上的回归不影响发布绿灯。
[`package.json` 的 `publish` 脚本](../../package.json#L110) 又不带 `--oidc` /
`--trusted-publishing`、不先打包同一个 VSIX、不跑 `check:release`，并让两个 registry 串在
一次版本消耗上；和“发布走 OIDC、两个 registry 独立”的工作流原则相反。

**C2 · P2 · 宿主 l10n 是空壳。**
[`i18n()`](../../src/common/global.ts#L19-L21) 除定义外没有任何调用；[`bundle.l10n.json`](../../l10n/bundle.l10n.json#L1-L5)
只有 `ext.common.*` 与 `ext.git.*` 四个已删 Git 功能的 key。真正给用户看的 Clear cache 确认、
文件选择器、比较/打开错误全是硬编码英文；“九套语言 bundle”只是文件数。

**C3 · P2 · 对外定位与包内实际面互相打架。**
README 说只预览两样东西、扩展“没有可编辑面”，但每次激活都注册
[YAML/XML 提供者](../../src/extension.ts#L18-L19)，贡献 iconThemes，XML formatter 还会替换
整篇文本；三份 README 中英/简中/繁中对 Sponsor 的处理不同（简中/繁中仍保留上游广告）。
[Logo](../../image/logo.png) 还是表格图标。它们不都是 bug；在“个人精密仪器、边界诚实”的口径下，
保留就如实列出，删就成组删，不能再一边说“只做两件”一边随包带着。

**C4 · P3 · `^1.125.0` 下限的原始理由已随 PDF / puppeteer 移除而失效。**
[ADR-0007](../adr/0007-platform-floor-1-125.md#L7-L15) 的依据是运行时
`puppeteer-core@25` / `file-type@22`；现在它们分别进了 devDependencies / 已删除。当前运行时
依赖里最高声明是 `marked >= 20`。不是说今天就能直接降回 1.100（tsconfig 与 API 还要实测），
而是继续保留一个很新的下限需要重新论证，不能继续引用已失效的 ADR 当理由。

## 两轮拍板的结果

| 主题     | 已拍板                                                                                                                 |
| -------- | ---------------------------------------------------------------------------------------------------------------------- |
| 产品身份 | **个人精密仪器，边界诚实**：不再以外部增长、兼容更老宿主或假想用户为目标。                                             |
| 值保真   | **任何显示/复制舍入都是发布阻断缺陷**；扩展内所有 JSON 数值路径统一无损，包含 Parquet 的 JSON 字符串列与 JSON 注解列。 |
| 文件变更 | Parquet 外部修改后**自动重载**，尽量保留当前行、筛选与搜索；给短暂状态反馈，失败可重试。                               |
| 对比口径 | **exact footer 统计**：逐项精确相等才 `same`；缺任一统计即 `uncomparable`；界面明确“仅比 footer 统计，不比较行”。      |
| 查找模型 | **一个 Find in data**：搜索高亮/跳转 + 显式 `Only matching rows`；**删除页内筛选**，过滤一律全文件。                   |
| 查询记忆 | **不记住查询与 Only matching rows**；重开/清缓存/重进回到完整文件；布局照旧持久化。                                    |
| 无障碍   | **关键路径必须全键盘可达**：先补 `Only selected` 的键盘多选、ARIA 与可见列光标；不承诺 WCAG AA，不编造读屏验收。       |
| 证据层   | **至少一条真 host + 真 webview 的主路径集成测试**；假宿主数据必须与真实语义一致，过期截图重拍。                        |
| 先做哪条 | **数据保真与生命周期先做**，做可信前不加新格式/Viewer。                                                                |
| 本轮交付 | **只写决策记录与分阶段清单，不改产品代码**。                                                                           |

这些选择的理由与被否决的备选写在 ADR-0048 / 0049 / 0050，不在此重复。

## 分阶段修复清单

阶段之间是顺序关系：Stage 0 完成前不开始新功能；Stage 1 是已拍板的模型统一；Stage 2 把
“绿色”重新接到真实世界。每一步的完成口径都包含测试，不以手测截图代替。

### Stage 0 — 先让读数可信（本轮焦点）

1. **无损 JSON 数值（所有路径）。**
   统一一个精确数值表示（原词素或等价的无损类型），修改树/值面板/Copy 的格式化；覆盖
   JSONL、JSON Preview、Parquet JSON 字符串列与 JSON 注解列。验收用
   `9007199254740993`、`9223372036854775807`、`-9223372036854775808`、`1e400`、`1e-400`、
   `-0`、合法的小数尾零与转义字符串，断言树/值面板/Copy 与原文逐值一致；`Raw` 可核对。
   搜索仍查原文；不能用搜索命中证明显示正确。
2. **修好 Parquet 外部变更重载。** 恢复 `fileChange → open`（或把清缓存与重载合并成一条
   生命周期），加去抖、取消、session generation；重载后保留当前逻辑行，以及新的
   Find in data 搜索/过滤状态（若仍适用），失败要显示原因与重试。必须通过一条真实 VS Code
   宿主 + 真实 webview 的集成场景：打开 Parquet → 外部覆盖同名文件 → 面板自动更新且旧请求
   不覆盖新会话。
3. **Compare 收紧到 exact 口径。** 删除 `NULL_RATIO_TOLERANCE`；一侧缺 null 统计/不可比较时
   标 `uncomparable`；测试“左侧 50% null、右侧无统计”“100 万行 0 vs 1 个 null”“0 vs 999
   个 null”。界面标题/说明写明只比 footer 统计；null 用精确计数或自适应小数显示，任何
   `changed` 行都必须能看出差在哪；同时为后面的布局重做留出可展开/复制入口。
4. **统一 BYTE_ARRAY 的解码投影。** 选择原始字节或统一解码口径，表格、宿主搜索、筛选、
   画像至少在同一列上读同一份值；用非 UTF-8 的普通 BYTE_ARRAY 夹具断言四者一致，不再把
   `�` 当搜索键。顺带处理嵌套 `NaN` / `±Infinity` / `-0` 的显示与复制保真，并给 MAP 的
   `"__proto__"` 键加保真夹具（若依赖层无法修，至少 fail loud，不静默丢键）。
5. **补并发与缓存防护。** JSON Preview reload 增加 generation/取消（较旧读取不得 dispose 新
   session）；文本读取与 stat/指纹成为一致快照，缓存范围只对同一份文本生效；JSONL 清缓存
   取消/隔离在途索引，旧任务结果不得写回；缓存指纹加入 ctime 或内容校验，至少覆盖同大小
   保 mtime 的重写。每项加一个竞态/篡改回归测试，不只加顺序测试。
6. **接上 JSONL / JSON 的 Markdown 外链。** 共享的 `openExternal` 监听接到这两个 provider
   （或在公共绑定处统一挂），宿主仍用 `normalizeExternalUrl` 复验；加一条真实点击消息 →
   宿主调用的断言。顺手清掉 `Modal.confirm` 的主题缺口并补深色验收。

**Stage 0 退出条件**：没有已知会静默改写数值/字节的路径；真实宿主里外部改写 Parquet 会
自动重载且不串会话；Compare 的 `same` 只有逐项统计相等才会出现；BYTE_ARRAY 在四个读取面
一致；上述竞态测试与 Markdown 外链测试通过。

### Stage 1 — 一个查找模型与键盘闭环

1. **按 ADR-0049 落地 Find in data。** 一个查询入口，列范围（全部/当前/可见）作为可见参数；
   `Only matching rows` 复用全文件扫描，删除页内范围开关、页内空态与页内分页映射（页只是
   导航窗口）；查询词和开关不持久化，Clear cache 连同它们一起重置；旧的持久化
   `rowFilters` 迁移/丢弃策略写清；搜索/跳转不再静默清筛选。替换 `Filter fields` /
   `Find in file` / filter bar 的三套话术；更新 i18n、README、PRODUCT、GLOSSARY 与 UI 场景。
2. **补齐 `Only selected` 的键盘与读屏闭环。** 在字段列表上提供与鼠标等价的键盘多选/取消、
   清晰的选中语义（`aria-checked` 或等效的 listbox 多选模型）、可见的 Only selected 开关；
   键盘光标与 Enter/Copy 只遍历 `visibleColumns`。回归断言要覆盖：键盘选中 1 列→开 Only
   selected→方向键/Enter 不会落到隐藏列、底栏/面板与可见单元格一致。
3. **把全文入口与 Compare 做成可读的仪器。**
   - 收起的值面板常驻可见的 `Read full value` 动作；文档截图至少一张展开态。
   - Compare 去掉重复的状态徽标列，把空间还给列名/类型/区间；长值可展开/悬停全文/复制，
     `min … max → min … max` 与日期区间不能静默截断。精确差值优先显示计数与足够精度。
   - 窄窗与德语等长文案下，底部动作行不溢出/不被裁切；画像、空态、Compare 这些不缺空间的
     表面不再用 9.5–10.5px 显示关键读数；画像入口做成有名字的 Profile 按钮并让 `i` 可发现。

**Stage 1 退出条件**：首屏只有一个 `Find in data` 值查找入口；没有页内范围/幽灵查询；键盘用户
能完成 Only selected 全流程且读屏语义不撒谎；全文入口一眼可见；Compare 的每个 changed 值都
能读到完整证据。

### Stage 2 — 让闸门、发布与文档说真话

1. **真接缝测试进入 CI**：把 Stage 0 的真实宿主 + 真实 webview 主路径集成测试作为 `test:smoke`
   的固定项目；修正假宿主/协议：每列 top-N 按列名生成、`count` 等于实际出现次数、搜索总数
   与行计数语义一致；修好后用 `verify:ui --docs` 重拍全部截图，过期图不再引用。
2. **发布闸门补齐**：让 tag/release 重跑包含 `test:smoke:min`（可直接并进 `check:full`，或
   release workflow 显式加一步）；删除/改写 manifest 里的双 registry `publish` 脚本，使其
   与 OIDC、单一 VSIX、预检一致。添加 `i18n()` 调用数下限之类的断言，防止“空集合也能过”的
   测试继续制造绿色。
3. **对外口径一次收干净（先逐项拍板再改）**：
   - 三份 README / package 描述的“只做两件事 / 没有可编辑面”与随包 YAML/XML、iconThemes、
     Sponsor 段、Logo、过时功能说明对齐；要么删遗留物，要么如实列为随包工具。
   - 宿主 l10n：补齐真实宿主字符串的本地化，或删掉空壳 l10n bundle 与“宿主侧走 l10n”的
     描述；不要保留两套说法。
   - 在真实依赖/API 审计后重新论证 `^1.125.0` 下限；结论写进新的 ADR，不能拿 ADR-0007 的
     已失效理由顶着。

**Stage 2 退出条件**：真接缝测试能在 CI 里抓住 A2/A4/B3 这类问题；release 重跑会执行最低
宿主 smoke；文档、截图、包内功能与 l10n 描述一致；没有一条 `publish` 后门能绕过预检。

## 还没拍板的事（不假装已经决定）

- `engines.vscode` 是否下调、下调到哪个版本：需要按现存 API、tsconfig 与依赖重新实测。
- YAML/XML 提供者、iconThemes、上游 Sponsor/致谢与旧 Logo 是删除还是如实保留：属于产品边界
  清理，需在 Stage 2 逐项决定。
- 宿主弹窗是真正做本地化，还是只保留英文并删掉空壳 l10n：两种都可接受，不能继续现状。
- Compare 精确差值的最终排版（计数 + 小数百分比 / 仅计数 / 展开面板）与 Only selected 的最终
  键位：方向已定，交互稿在实现前确认。
- `Only matching rows` 生效时如果用户做行号跳转或打开搜索命中：在命中集合内导航，还是显式
  清除并给撤销入口；只确定“不得静默清筛选”，具体交互未定。
- Stage 0 之后是否继续做 Stage 1、2 以及对应版本号：由维护者另行认领，本轮不改产品代码。

## 一句话

**这不是一个缺功能的产品，而是一个该开始对自己读数负责的产品。先让“看到的值就是文件里的
值、文件变了画面会变、键盘能到的地方和眼睛看到的一致”，再谈下一层界面。**

## 实施后记：Stage 0（2026-12-22）

上面的审查发现是历史记录，不因实现而改写。Stage 0 的完成情况如下（对应
[ADR-0048](../adr/0048-trustworthy-readings.md) 的实现结果）：

- **完成**：无损 JSON 数值（统一 `RawJsonNumber` 信封，覆盖 JSONL/JSON 与 Parquet JSON 字符串
  列、JSON 注解列；Copy/值面板/树/搜索）；Parquet 外部覆盖自动重载（多播监听、150ms 去抖、
  宿主/webview generation、保留逻辑行与仍适用的筛选/查询；并修复 workspace 外文件的 watcher
  pattern）；Compare exact 口径与精确 null 显示；BYTE_ARRAY 一致解码；嵌套 NaN/Infinity/-0 与
  MAP `"__proto__"` 保真；JSON Preview reload 与缓存快照、JSONL 清缓存隔离；缓存指纹加入
  ctime；JSONL/JSON Markdown 外链；真实 VS Code 宿主 + webview 的 Parquet 自动重载与 JSONL
  大整数 Copy 测试。
- **验证**：`pnpm test` → 814 pass；`pnpm lint` / `pnpm typecheck` / `pnpm format:check` /
  `pnpm build` 通过；stable 真宿主 `pnpm test:smoke` → 13 pass（含新增 `dataTrust.test.ts`）；
  `pnpm verify:ui` → 120/120；`pnpm verify:perf` → 14/14。
- **按计划留到后续**：Stage 1 的 Find in data、Only selected 键盘闭环、Compare 布局与值面板
  全文入口；Stage 2 的假宿主/截图修正、release 加入最低宿主 smoke、manifest `publish` 清理、
  宿主 l10n、文档与产品边界收口；`smoke:min` 本轮未在本机执行。`Modal.confirm` 的主题缺口
  不在本次数据信任修复内，仍待清。重载后搜索只保留查询词，不自动重跑搜索（清掉旧字节的命中是
  有意的）；缓存指纹用 ctime 强化，仍不是内容哈希。

## 实施后记：Stage 1（2026-12-23）

- **完成**：按 [ADR-0049](../adr/0049-find-in-data.md) 把顶栏收敛为一份 `Find in data` 查询 +
  可见列范围 + `Only matching rows` 开关；高级操作符与多列 AND 留在按需展开的 `Filter rules`
  面板（顶栏或列头漏斗），不再有常驻 filter bar 或本页/全文件范围。没有规则时开关直接使用
  当前查询的全文件命中；规则由同一宿主扫描产生。搜索与规则都按原文件页导航，表格只投影命中行；
  查询、开关、规则与规则面板均为瞬态，Clear cache / 重开 / 打开另一文档会清空，同一文档自动
  重载保留查询与仍适用的规则；旧持久化 `rowFilters` 被忽略，不迁移，下一次保存删除。搜索或
  行号跳转若与隐藏行的规则冲突，清除规则并关闭 Only matching rows，同时显示可见消息；不再静默
  清筛选。列头漏斗仍可打开规则并预选该列。
- **键盘与语义**：Schema 列表是 `aria-multiselectable` 的 listbox；`Space` 切换 picked、
  `Shift+Space` 从锚点扩展，`aria-selected` 表示 picked、`aria-current` 表示 active，方向键
  移动 active。Only selected 打开后，表格键盘光标、Enter/Copy 只遍历 `visibleColumns`；隐藏列
  时把旧光标收拢到下一可见列。`Column profile (i)` 是具名可聚焦按钮并指向当前/聚焦字段；
  值面板收起态有可见 `Show full value`。
- **读数界面**：Compare 删除每行重复状态列，状态放回分组标题；列名/类型/空值/区间四列用
  13px 关键读数，长值换行、全文 `title`、每行复制完整 TSV；null 计数/比例与区间继续按精确口径，
  缺统计仍无法比较。值面板与 Expand all 弹层使用 `Modal.useModal()` 继承主题；700/480px 德语
  长文案下 JSONL 底部动作行会换行、不被裁切。画像面板关键读数至少 11.5px 且区间可换行。
- **验证（本机，Windows）**：`pnpm check` 通过（format、lint 0 warnings/errors、baseline、
  typecheck 0 new、self-test、814 单测全部通过）；`pnpm build`、`check-bundled-imports` 通过；
  `pnpm test:smoke` → 13 passing（stable VS Code；`smoke:min` 仍未跑）；`pnpm verify:ui` →
  **127/127**（较 Stage 0 的 120 增加 7 个场景，覆盖查询过滤、规则、可见清除、瞬态状态、
  Compare 可读性、值面板常驻入口、主题弹层与德语窄窗）；`pnpm verify:perf` → **14/14**。
- **实现时确定的细节**：键位取 `Space`/`Shift+Space`（Enter 仍是跳转/查看）；行号跳转或搜索
  命中与规则隐藏冲突时，直接清除规则 + 关闭 Only matching rows + 显示消息（不做撤销）；高级
  操作符规则是 Find in data 内按需打开的区域，不算独立入口。旧持久化 `rowFilters` 的处置是
  忽略并随后清除，不迁移。这些是 Stage 1 的实现记录，不改变上面的历史审阅正文。
- **按计划留到 Stage 2**：假宿主 top-N/计数与真实数据形状、全量重拍文档截图（当前 docs 截图
  可能早于本次界面）、release/tag 加入 `test:smoke:min`、manifest `publish`、宿主 l10n 去留、
  YAML/XML/图标主题/广告/旧名字与 `engines.vscode` 下限复议。Stage 1 未触碰这些项，
  也未实现“真实读屏”验收（只验证了键盘路径与 ARIA 状态）。

## 实施后记：Stage 2（2026-12-23）

- **假宿主与真实接缝**：parquet profile、column scan、empty-share 不再硬编码，直接调用真实
  `readParquetProfile` / `scanParquetColumn` / `scanEmptyShares` 计算 fixture；top-N 按真实列值、
  count 等于真实出现次数；`mixed` 四列恢复到真实的 300 行 / 全 available / null 0%，新增
  `stats.parquet` 覆盖真实 missing 与 partial。JSON/JSONL 搜索的 count、matches、scanned/total、
  byteSize 与 cursor 语义按真实适配器修正；搜索/过滤的成功与失败载荷补齐 `cancelled`、
  `rowCount`、`capped`、`scanned` 等协议字段。新增
  `test/unit/ui-harness-parquet-host.test.ts` 的 6 个 adapter 断言，场景内也钉住真实值。
  `.vscode-test.mjs` 的固定 suite 仍为 activation、hostCache、dataTrust；stable 与 1.125.0
  两个真实宿主 smoke 都通过。
- **发布闸门**：`.github/workflows/release.yml` 在 `check:full` 后显式运行
  `pnpm test:smoke:min`；`scripts/check-release.mjs` 现在拒绝 `l10n/` 与 `package.json.l10n`、
  拒绝 `scripts.publish`，并要求 release workflow 真正含 `test:smoke:min`。manifest 的双
  registry `publish` 脚本删除，发布只剩 OIDC workflow。i18n parity 增加英文目录与真实 `$t`
  调用点下限；新增 `host-boundary.test.ts` 防宿主 l10n 空壳与已删遗留物回归。
- **边界诚实（ADR-0051）**：删除 YAML/XML 语言服务（XML formatter 是编辑面）与运行时
  `yaml` / `xml-formatter`、删除 Material 图标主题贡献/代码/资源、删除没有任何调用的
  `l10n/**` 与 `i18n()` 辅助；`image/logo.png` 保留。宿主弹窗明确为英文，webview 十个
  locale 目录保留。平台下限在依赖/API 重审后仍为 `^1.125.0`：旧的 puppeteer/file-type
  依据已失效，当前 `engines.node` 最高的运行时依赖是 `marked >=20`；保留原因改为“唯一被
  执行且与 `@types/vscode` 一致的基线”，不是旧依赖故事。结论写入
  [ADR-0051](../adr/0051-stage2-boundary-and-platform-floor.md)，ADR-0007/0010/0015/0029
  加历史说明。
- **对外文档**：README 三份完整重写并对齐（CN/TW 补上 Stage 0/1/2 全部能力、删除旧
  Sponsor 段与 Material 致谢）；PRODUCT、GLOSSARY、DESIGN、NOTICE、CHANGELOG 的
  `[Unreleased]`、release/trusted-publishing/manual-publish 与 ui-verify 文档同步当前包内
  面、英文宿主弹窗、无本地 publish 与 `test:smoke:min`。9 张 `docs/screenshots` 由
  `verify:ui --docs` 在最终构建上重拍；`.ui-verify` 里的 FAILED 截图不在文档引用里。
- **最终验证（2026-12-23，Windows）**：`pnpm check` 通过（format、lint 0 warnings/errors、
  baseline 3 个运行时依赖 engine 约束满足、typecheck 0 new、self-test、**814 单测全部通过**）；
  `pnpm build`、`check-bundled-imports`、`check:release`（v7.5.0）通过；
  `pnpm verify:ui --workers=2` → **129/129**；`pnpm verify:ui --docs --workers=2` → 129/129
  并重拍 9 张文档图；`pnpm verify:perf` → **14/14**；`pnpm test:smoke` → **13 passing**
  （stable 1.151.1）；`pnpm test:smoke:min` → **13 passing（VS Code 1.125.0）**。
  在同时有其他工作的负载机上，默认 4 worker 的 `verify:ui` 曾只让 3 个既有 frame-gap
  场景超时（JSON preview record、JSONL expand、parquet scroll；无功能断言失败），以
  `--workers=2` 重跑 129/129 全绿；没有放宽 ceiling 或加 retry。这是剩余的执行波动，
  不是 Stage 2 新引入的 UI 回归。
- **剩余边界**：假宿主仍不发送 parquet 搜索/过滤的中间 progress 事件；Compare 的假载荷是
  自洽的合成 100 万行数据，不是从真实 parquet 计算；JSON 假搜索未模拟 I/İ 的特殊折叠。
  这些是传输层/夹具差异，分别由真实宿主 smoke、Compare 精确服务和既有 JSON 搜索单测覆盖；
  Stage 2 没有新增产品范围。
