# Office Viewer fork

我们 fork 自 [cweijan/vscode-office](https://github.com/cweijan/vscode-office)（MIT），在它的基础上继续开发自己的版本。这个上下文管的是：一个文件该由哪个预览面呈现、用什么单元去数它、以及我们与上游的关系。

## Language

**Extension（扩展）**:
一个 VS Code 安装单元，由一个 `publisher.name` 标识。我们只有一个扩展，它是上游的 fork。
_Avoid_: 插件, viewer

**Viewer（视图）**:
扩展内为某一类文件注册的预览入口（一个 `viewType` 加它的文件选择器）。一个扩展有多个 viewer；JSONL 是新增的 viewer，不是新增的扩展。
_Avoid_: 预览器, 面板, 功能

**Preview surface（预览面）**:
某个 viewer 呈现内容的具体形态：树、网格、纯文本。一个 viewer 只给一个形态，形态是选择而不是选项。
_Avoid_: 界面, UI

**Command preview（命令预览）**:
由命令而不是文件关联打开的 Preview surface。它不改变 Format 的呈现权归属，因此不参与 Native preview 的去重裁决；去重管的是 Viewer 与默认接管。JSON Preview 是第一个 Command preview，Comparison preview 是第二个。
_Avoid_: 临时预览、弹窗（它可以是完整的 webview 面板）；也别把它叫 Viewer

**Comparison preview（对比预览）**:
由命令打开、同时读两个 parquet 文件的 Command preview。它比较的是**元数据与画像**，不是行；
因此它的单位是「列」而不是「行」，行数差只是它的一条结论。
_Avoid_: diff 工具、合并、三方对比（本轮都不做）

**Read-only preview（只读预览）**:
一个不写回文件的预览面。现在所有 viewer 与命令预览都是这一种：没有保存路径、没有编辑态、没有脏标记。
只读不是「缺功能」，而是这个扩展对数据文件的全部承诺。
_Avoid_: 可编辑面、Editable surface（那个术语随表格预览在 7.0.0 删除）

**Format（格式）**:
由文件名决定的文件种类（parquet、jsonl、json…），决定用哪个 viewer；不在集合里的格式交给宿主自己的编辑器。
_Avoid_: 把 codec 混进 format

**Native preview（原生预览）**:
不装任何第三方扩展时，宿主自己就能呈现的内容——core 与随 VS Code 捆绑分发的内置扩展都算在内。它是「去重」的唯一判据：原生能顺手看的格式，我们不做第二份，已经在做的那份也要删。「成熟」看的是不装扩展时有没有一条顺手路径，不看是否默认双击。按我们承诺的宿主下限判，不按最新版判。
_Avoid_: 用「支持得好」代替「有没有」；也别把命令级的面板与编辑器级的预览混为一谈

**De-duplication（去重）**:
把一个格式的呈现权交还宿主的过程。它不是砍功能，而是承认「原生已经能做，不值得维护第二份」；判据见 Native preview，逐格式的裁决记录在 [ADR-0014](./docs/adr/0014-deduplicate-native-formats.md)。
_Avoid_: 精简、瘦身（那说的是代码量，不是呈现权的归属）

**Takeover（默认接管）**:
我们的 viewer 成为双击某格式后的默认面，而不是只在「用其他方式打开」里可选。接管与「支持」是两件事：一个格式可以被支持而没有被我们接管。
_Avoid_: 用「支持」同时表达这两件事

**Codec（压缩编码）**:
parquet 列内部用的压缩算法（SNAPPY、ZSTD、GZIP…）。codec 是格式内部的细节，不是一种格式。
_Avoid_: 把 zstd 说成「一种格式」

**Parquet Row（行）**:
parquet 的一条记录，全部行共享同一 schema。

**Pinned column（冻结列）**:
schema 点击选中的那一列在横向滚动时贴在视口边缘，直到用户把它滚回可见区。一次一列；这是位置状态，不是选中态。点击单元格不会冻结。
_Avoid_: 固定列、sticky 列（说实现，不说概念）、多列冻结（未实现）

**Only-selected（只看选中）**:
左栏用 Ctrl/Cmd/Shift 勾出的列集合，加一个「只看选中」开关把表格收窄到这些列。选择集与开关按文件持久化；隐藏只影响显示，不改变搜索的默认全量范围。
_Avoid_: 列过滤（那是按名字过滤字段列表）、隐藏列 = 退出搜索

**Media value（媒体值）**:
parquet 值里按字节魔数识别为视频、音频或光栅图片的二进制叶子（`Uint8Array` / `ArrayBuffer`），
不是文本形式的 base64、data URL 或 `0x` 十六进制。视图用类型和大小占位，不把它展开成 hex。
_Avoid_: 多媒体列、附件（它们是字段语义，不是字节事实）；把任意 BYTE_ARRAY 叫媒体

**Media candidate（媒体候选）**:
从当前选中值递归找到的一个媒体值，带从列名开始的路径（如 `inputs.video.bytes`）。
一次最多列 20 个，按文档顺序；是否真的可解码由卡片激活后的结果决定。
_Avoid_: 媒体文件（文件只有一个，候选是行内嵌的值）、播放器（候选不是 UI）

**Detail panel（详情面板）**:
parquet 表格与底部选择条之间的文档流面板，用于读当前值的 Formatted/Raw 全文与媒体；
默认高 55vh、可调宽高，打开会压缩表格视口。普通值一栏全宽；含媒体值时内部左右分栏。
_Avoid_: 右侧栏（整块面板并不在表格右侧）、浮层、弹窗；把“值”只当成文本

**Markdown preview（Markdown 预览）**:
parquet 详情面板与 JSONL/JSON 值面板对看起来是 Markdown 的字符串值（README、`text`/`readme` 等）
给出的渲染视图：不靠列名，按内容强/弱信号识别；默认显示渲染后的标题/表格/代码，Raw 切回源码，
前端消毒并不外载远程图片。普通纯文本、错误行原文仍按原文处理，不当作 Markdown（ADR-0041）。
_Avoid_: Markdown 查看器（不是新 viewer/新格式）、把任意字符串都叫 Markdown

**Media preview（媒体预览）**:
parquet 值面板里的媒体卡片与按需创建的播放器/图片；卡片先显示类型、大小、路径和另存为，
用户激活后才创建该候选的 Blob URL。JSONL/JSON 值面板里的图片/音频/视频 data URL 也属于这一
类内容：图片直接用 data URL，音频/视频进入预览时才解码为本地 Blob，且不自动播放（ADR-0043）。
parquet 容器的嵌套媒体收集同时识别原始字节和 data URL，data URL 只在卡片激活或另存时解码
（ADR-0046）。
它是值面板的一种内容，不是新的 viewer 或 Format。
_Avoid_: 视频查看器、媒体格式支持

**Search scope（搜索范围）**:
搜索框旁的下拉：全部列 / 当前列 / 可见列。它是搜索参数，不是筛选；改范围会清空当前结果。
_Avoid_: 搜索过滤、搜索模式

**Hit match（命中）**:
搜索在某一行某列找到的文本。界面用三层表达：文本 mark、命中行、命中列（首个命中列）；命中的列被列显隐隐藏时仍然算命中，只提示并提供一键显示。
_Avoid_: 高亮行（那是结果的一层，不是全部）

**JSONL Line（行）**:
jsonl 的一行就是一个自包含的 JSON 值，键可以与其他行完全不同。它是树的节点，不是表格里的一行；因此「行数」在两个格式里不是同一个概念。
_Avoid_: 把 jsonl 的 line 叫 row，把 jsonl 做成表格

**JSON Document（JSON 文档）**:
一个 `.json` 文件里的单一 JSON 值（对象、数组或标量）。它是 JSON 预览的读取单位；JSONL 文件的每一行虽然也是 JSON 值，但不是这里的读取单位，也没有文件级文档边界。
_Avoid_: JSON 行；把 JSONL Line 当成 JSON Document

**JSON Record（JSON 记录）**:
一个 JSON Document 的顶层数组中的一个元素。它是 JSON 预览记录列表的导航单位；记录可以不是对象，也不是表格的一行或 JSONL 的一行。
_Avoid_: row、line、条目（太泛）

**JSON Preview（JSON 预览）**:
由命令显式打开的只读 JSON 检查面：记录列表 + 记录树 + 值面板。它不注册文件选择器、不接管 `.json`、不属于两种 Viewer 的格式集合。
_Avoid_: JSON viewer、把它当成 Viewer

**Summary（摘要）**:
一个值在列表行或树行里的一行表示：单行省略、固定 `SUMMARY_CHARS`（120）个字符，超出补 `… (N chars)`。
它是读数的入口，不是全文；全文只在值面板里读。
_Avoid_: 预览、截断显示（那是结果，不是概念）

**Value panel（值面板）**:
详情树下沿停靠的只读全文通道：当前选中值的完整文本、路径、类型与字符数，可展开铺满右栏。它是这个扩展里
唯一的全文通道，`invalid` / `too-large` 的错误原文也走它。
_Avoid_: 实况窗（维护者的口语别名）、tooltip、弹窗、详情面板

**Record index（记录索引）**:
JSON Record 在顶层数组中的零基位置，是记录列表的稳定地址；不是文件行号，也不是表格行号。
_Avoid_: line number、row number

**Session（会话）**:
一个 viewer 与 host 之间、跨多次消息存活的唯一状态所有者（`ParquetSession`、`JsonlSession`）。它既不认识 React 也不认识 `vscode`；组件只通过它读写状态，因此分页、预取、过期保护可以被单元测试直接覆盖。
_Avoid_: store, state（太泛，且暗示全局单例）

**Byte source（字节来源）**:
打开文件时选定的读取原语（`fileByteSource` 走 `fs`，`memoryByteSource` 走内存副本），决定这个文件是「按窗口读」还是「整份在内存」。JSONL 与 parquet 共用这层抽象；JSON 预览不使用 Byte source，整份读入内存后扫描记录边界。
_Avoid_: loader, reader（本仓库的 reader 指解析器）

**Provider glue（provider 胶水层）**:
host 侧把 webview 消息翻译成 service 调用、再把结果发回去的那一层（`src/provider/*.ts`）。它应当只做翻译，不含业务规则；`openByteSource` 的 scheme 分支是它唯一的选择逻辑。
_Avoid_: 把解析或状态放进 provider

**Entry kind（条目种类）**:
一条 JSONL 记录的四种互斥状态：`empty` / `invalid` / `too-large` / `value`。它是判别联合的判别式，不是一组布尔标记；这个判断只在一处做出。
_Avoid_: flags, status

**Node model（节点模型）**:
JSONL 详情树的纯数据表示（`NodeModel` / `EntryModel`）：不含 JSX，也不含 antd。渲染由唯一适配器 `toAntdNodes` 承担，深度、宽度、截断与换行都在模型里决定。
_Avoid_: tree data（那是 antd 的类型名，指的不是这一层）

**Highlight run（高亮片段）**:
搜索命中切分后的文本片段，带 `hit` 标记。两个视图共用一个切分函数；各自只决定用哪个 `<mark>` 类名。
_Avoid_: match, span

**Link cell（链接单元格）**:
一个值恰好是完整 `http(s)` URL 的表格单元格。它仍然属于原列的类型（通常是 `STRING`）；点击交给宿主 `openExternal`，不在 webview 内导航。列名、是否以 `url` 结尾都不参与判断。
_Avoid_: 链接列、hyperlink column（列没有被重新类型化）

**Field jump（字段跳转）**:
点击 parquet schema 字段后，把表格水平滚动到该列并留下列高亮；再次点击同一字段取消高亮，导航本身是幂等的。它不改变筛选、分页或行选择，只是导航。
_Avoid_: 筛选、定位行（那是 jump-to-row）

**Column profile（列画像）**:
一份 parquet 文件里每一列的统计摘要：空值数与占比、取值范围、基数与 top-N。它先用 row-group
statistics 回答，不为了显示一行摘要去解码整列；它不是筛选，也不改变当前页或行选择。
答案有四种状态且不可互相替代：完整（available）、只有部分行组带统计（partial）、writer
没写统计（missing）、结构列没有行级统计（nested，叶子统计不是一行的值）。nested 的
`null ?` 是可扫描的入口：按需扫描单列后，侧栏显示 `empty N%`（把 null、空字符串、空
list、空二进制、空 map 都算作「没有数据」；只扫描前缀时标 `~`）。侧栏还有一个显式批量
入口，一次请求、逐列分块扫描所有尚无答案的结构列（跳过 top-N、受 20 万行上限约束）。
扫描结果按文档指纹缓存，重开同一文件不再扫描；这仍然不是整文件解码，也不改变分页。
口径见 [ADR-0020](./docs/adr/0020-column-profile-direction.md)。
_Avoid_: 概览、统计报告、profiling（太泛，且暗示要整份扫）

**Page filter（页内筛选）**:
对当前已加载页的列值做匹配（包含 / 等于 / 不包含 / 为空 / 不为空），多列 AND；它不是搜索。
这是已经删除的过渡模型：**2026-12-22 拍板，2026-12-23 按 ADR-0049 实现删除**。保留此条只作
历史与迁移参照；不要再在界面或文档里承诺它。旧实现把条件按文件持久化，搜索与行号跳转清筛选，
默认范围是页内；这些语义都已退出。
_Avoid_: 过滤搜索（它是筛选，不是搜索）；在新模型里继续使用「页内筛选」这个概念

**Whole-file filter（全文件筛选）**:
宿主只扫描被筛选的列，返回升序命中行号（最多 50,000 个），webview 按包含命中的原始页分页，
再在页内只显示命中行。页脚页码是命中页序号，行号仍是文件原始行号；稀疏命中时一个命中页可能
只有少量行。**2026-12-22 起定为 Only matching rows 唯一的作用范围；旧的「本页 / 全文件」切换
已在 2026-12-23 按 ADR-0049 实现删除**。现在这不再是一个独立开关，而是 Only matching rows 与
Filter rules 共用的全文件扫描机制。见 [ADR-0044](./docs/adr/0044-parquet-whole-file-filter.md)。
_Avoid_: 把页内筛选说成全文件筛选；把全文件扫描说成新的可选范围

**Find in data（统一查找）**:
Parquet 唯一的值查找模型：一份查询默认高亮并导航命中；显式开启 `Only matching rows` 时只显示
全文件中的命中行。列范围（全部 / 当前列 / 可见列）是这个入口里可见的参数；页只是导航窗口，
不是筛选作用域。查询与开关不跨会话记忆：重开文件、打开另一文档或 Clear cache 回到完整文件。
需要按列值操作符筛选时，从顶栏或列头漏斗展开按需的 **Filter rules** 面板，仍属同一个 Find in
data 入口，规则与查询一样是临时的；搜索或行号跳转若会落在被规则隐藏的行上，必须清除规则并给出
可见消息，不能静默丢弃。（2026-12-22 拍板，2026-12-23 已实现；见
[ADR-0049](./docs/adr/0049-find-in-data.md)。）
_Avoid_: 搜索过滤、页内 / 全文件范围切换、把 Schema 的字段名过滤也叫 Find in data

**Typecheck baseline（类型闸门基线）**:
`scripts/typecheck-baseline.json` 里记录的已知类型错误，只许减不许增。它现在是空的，所以规则退化为：任何类型错误都会让 `pnpm check` 失败。
_Avoid_: whitelist（它曾经是白名单；现在只是一个已清空的棘轮）

**Platform baseline（平台基线）**:
扩展对外承诺的宿主下限，与它编译时实际使用的类型定义，构成的整体：`engines.vscode`、`@types/vscode`、`@types/node` 三者必须互相自洽，**并且每一个运行时依赖自己声明的 `engines.node` 都必须被宿主 Node 满足**。它回答的唯一问题是「我们敢用哪些 API、敢依赖什么」，不是几个可以各自漂移的版本号——一旦 `engines` 落后于 `@types`，编译通过就只是假象；一旦某个依赖要求的 Node 高于宿主，那条功能在承诺的下限上根本跑不起来。
_Avoid_: 引擎版本、最低支持版本（只提 `engines` 会掩盖另外几项）

**Vendored copy（拷贝）**:
几乎原样搬进仓库的第三方代码，我们只是它的宿主：我们的改动量**远小于**原项目。判据是增量比例，不是「有没有改动过」。处置是回到 npm，或者删掉。
_Avoid_: 把它和 fork 一起叫「vendored」

**Fork（分叉）**:
我们已经在上面写了大量自己的代码、构成独立演进线的第三方项目的副本。判据是增量与原项目**同数量级**。处置是认领：登记进 `NOTICE.md`、当自己的代码维护、把「rebase 到上游」冻结为非目标。
_Avoid_: 把 fork 叫「vendored」；也别拿「上游还在发版」当作「我们不用管」的理由

**Gate coverage（闸门覆盖面）**:
一组闸门（lint / typecheck / test / smoke / UI）各自实际读到的文件集合。它是显式清单，不是「大概都覆盖了」的直觉——`src/**/*.js` 与 `test/` 都曾经落在全部闸门之外，而一次真实的静默回归正好发生在那里面。
_Avoid_: 把「闸门存在」等同于「代码被看守」

**Upstream（上游）**:
我们 fork 的来源仓库 `cweijan/vscode-office`。它是**只读参考资料**，不是合并来源：需要上游的修复时读它的 diff 自己重写（见 [ADR-0002](./docs/adr/0002-independent-evolution.md)）。
_Avoid_: 原版, 官方, 作者版；也别说「合并上游」

**Non-goals（非目标）**:
产品明确永不做的事：每条都带理由，并在 ADR 里留底。它与 Known gaps 的差别不是严重程度，
而是「有没有改主意的一天」。
_Avoid_: 已知限制、暂不支持（那会把两种东西混成一个词）

**Known gaps（已知缺口）**:
承认还没做到、且将来可能被认领的缺口。每条都要能被下一步认领，也要能被性能闸门或 ADR 的
判据检验——写不出判据的，只是抱怨。
_Avoid_: bug 列表、TODO（那些是执行层的东西，不是对外的承诺）

**recordConstants（记录常量）**:
JSON 与 JSONL 共享的记录限制、摘要与搜索参数（`RECORD_MAX_BYTES` 8MB、`MAX_TEXT_CHARS` 1,000,000、
`SUMMARY_CHARS` 120、`VALUE_PANEL_MAX_CHARS` 4,000,000、`SEARCH_BATCH` 200、`SEARCH_MAX_MATCHES` 10,000）。
两种格式的类型文件从这里派生各自的命名导出，确保值只在一处定义。
_位置_: `src/common/recordConstants.ts`
_Avoid_: 常量重复、magic number
