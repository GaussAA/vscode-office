# ADR-0048 可信读数优先：无损 JSON、精确对比与文件变更自动重载

- 状态：已接受（2026-12-22，方向已定；Stage 0 实现已落地，见文末实现结果）
- 日期：2026-12-22
- 相关：[ADR-0021 两文件对比](./0021-two-file-compare.md)、[ADR-0047 前端编排边界](./0047-frontend-orchestration-boundaries.md)、[审查记录](../reviews/2026-12-22-grill-trust-before-features.md)

## 背景

只读只承诺「不写回文件」，不等于读到、复制到的就是原值。2026-12-22 的挑刺审阅确认了几条会破坏
这项承诺的路径：

- JSONL 与 JSON 预览用 `JSON.parse` 解析整条记录，树、值面板与 `Copy value` 都从解析结果出发；
  `{"id":9007199254740993}` 因此会显示并复制成 `9007199254740992`。
- 两文件对比在任一侧缺 null 统计时仍可能判 `same`；0.1pp 容差不把 100 万行里 999 个 null
  的差异算作变化。
- Parquet 详情页打开期间外部改写文件时，后注册的 `fileChange` 监听覆盖了重新 open 的监听，
  页面不会刷新；表格与宿主搜索/画像对非 UTF-8 `BYTE_ARRAY` 也采用了不同的解码。

这些问题的共同点不是缺一个功能，而是检查器给出的读数与原件不一致。对一个用来回答
「这个值到底是什么」的只读工具，这必须排在新增能力之前。

## 决定

1. **值保真是一票否决的正确性契约。** 凡是显示、展开或复制的 JSON 数值与原文不同，都算正确性
   缺陷，阻断发布。JSONL、JSON 预览以及 Parquet 的 JSON 字符串列、JSON 注解列共用同一保真口径：
   超出 JS 安全范围的整数、超大/超小指数等数值必须保留原词素或等价的精确表示；树、值面板与
   `Copy value` 不得静默舍入。为排版可做视觉缩写，但不能改变数值；`Raw` 保留原文，作为兜底和
   核对入口。
2. **同一个值在所有读取面必须一致。** `BYTE_ARRAY` 是否按 UTF-8 解码不能在表格、宿主搜索、
   全文件筛选与列画像之间分叉；不能把无法解码的字节替换成 `�` 后再拿去匹配。
3. **对比的 `same` 只表示 footer 统计逐项精确相等。** 删除 `NULL_RATIO_TOLERANCE`；任一侧缺
   所比较的统计（例如 null 计数为 undefined）就标 `uncomparable`，不得判 `same`；类型、null
   统计、可比较的 min/max 都相等才标 `same`。界面标题与列说明必须写明「只比 footer 统计，
   不比较行内容」，并且显示精度必须足以看见被判为 `changed` 的差异——不能出现状态是
   `changed`、数值却显示为两个相同的 `0%`。
4. **Parquet 外部修改后自动重载。** 外部写入稳定后重新读取文件，尽量保留当前逻辑行、当前
   Find in data 查询与结果条件；用去抖、取消和 generation 防护防止旧请求覆盖新会话。重载
   完成给短暂状态反馈，失败给原因与重试。绝不允许旧 schema 配新字节，或新页配旧 metadata。
5. **真实接缝上证明。** 至少补一条真实 VS Code 宿主 + 真实 webview 的主路径集成测试（打开
   Parquet、外部覆盖、自动重载并保留位置；打开 JSONL、大整数显示与复制与原文一致）。假宿主
   可以提供协议回放，但数据必须与真实语义一致；错误的计数和「任意列返回同一组 top-N」不能
   被断言成绿色，过期截图不能继续作为当前证据。

## Considered Options

- **仅对近似值加警告，`Copy` 仍复制解析结果**：代码改动最小，但用户仍会拿到被改写的数；
  只读检查器不能把核对责任推给用户。
- **Compare 保留容差，把 `same` 改名为「统计相似」**：可保留“安静”的看板，但不能回答
  「有没有变」，与这次选择的 exact 口径不符；作为近似筛查工具重新立项前不再采用。
- **文件变更时弹确认或只显示横幅**：适合担心读取半写文件的场景，但维护者的工作流就是管线
  反复覆盖同一路径，默认自动重载更符合主路径；半写风险交给失败提示、退避与重试处理。
- **先上新界面，之后再补数据正确性**：新界面依赖同一套读数；在值可能被改写时继续扩张只会扩大
  返工面。

## 后果

- 这是 [ADR-0021](./0021-two-file-compare.md) 中 null 容差与 `same` 判据的收紧；命令式、只读、
  不解码任何列、不做行级 diff 的部分不变。
- 具体用无损解析库、原始 token 模型还是别的实现不在本 ADR 里定；但所有 JSON 数值路径都受
  「不得改变数值」约束，不能只修 JSONL/JSON 两个显眼入口。
- 不动手修代码前，先在审查记录里按阶段拆清保真、自动重载、对比精确性、宿主解码一致性与竞态
  防护；修复与真实宿主集成测试一起交付。
- 本轮不因修数据正确性顺带增加新的 Viewer、格式或查找能力。

## 实现结果（Stage 0，2026-12-22）

- **无损数值**：新增 `src/common/losslessJson.ts`：严格的 `parseJsonLossless` 把每个数字保留成
  `RawJsonNumber`（纯对象信封，能穿过 host → webview 的 JSON 消息传输），共用的 `jsonText` /
  `jsonTextBounded` / `displayText` / search helpers / tokenizer 与 Parquet 的 JSON 字符串和 JSON
  注解读取都识别它；Parquet JSON 注解列通过 hyparquet `jsonFromBytes` 自定义解析器接入。
- **读取面一致**：Parquet 行读取统一 `utf8:false`，表格、全文件搜索/筛选与列画像用同一份
  `formatCellValue` 投影；嵌套 `NaN` / `±Infinity` / `-0` 不再变 `null` / `0`；MAP 的
  `"__proto__"` 键通过自定义 parser + 组装后修复保留。
- **Compare**：删除 0.1pp 容差；`same` 只在双方可用的 footer 统计逐项精确相等时出现，缺 null
  或 range 任一侧即 `uncomparable`；界面写明只比 footer 统计，显示精确 null 计数与自适应精度。
- **自动重载**：`Handler.on` 恢复多播；`fileChange` 去抖 150ms、宿主与 webview 都有 generation
  防护；保留逻辑行和仍适用的 row filters 与查询词（旧命中清空，不把旧字节命中留在屏上）；
  成功/失败反馈与 Retry 闭环。顺带修了 workspace 外文件使用绝对 `fsPath` 作为 watcher pattern
  在 Windows 不匹配的问题，改用 `RelativePattern(parentUri, name)`。
- **生命周期与缓存**：JSON Preview reload 按 generation 弃旧；文本读取前后核对
  `size + mtime + ctime` 才生成指纹；JSONL 清缓存经 `JsonlSessionLoader` 隔离在途任务与缓存写入；
  各缓存指纹加入 ctime；JSONL/JSON 的 `openExternal` 接到共享的 revalidating helper。
- **真实接缝**：新增 `test/smoke/dataTrust.test.ts`，在真实 VS Code 宿主 + 真实 webview 中覆盖
  外部覆盖 Parquet 文件后的自动重载与逻辑行保持（包含 workspace 外临时文件），以及 JSONL 大整数
  的树显示与 Copy value。此前 hook/provider 单测用 mock 补了失败、重试与竞态分支。

验证：`pnpm test` 814/814；`pnpm verify:ui` 120/120；`pnpm verify:perf` 14/14；stable 的
`pnpm test:smoke` 13/13；`pnpm lint`、`pnpm typecheck`、`pnpm format:check`、`pnpm build` 通过。
Stage 1（Find in data / 键盘闭环 / 布局重做）与 Stage 2（假宿主修整、重拍截图、发布下限 smoke、
宿主 l10n 与对外文档清理）在当时尚未开始；本 ADR 不宣称它们已实现。

> **2026-12-23 后续**：Stage 1 已实现（[ADR-0049](./0049-find-in-data.md)，审查记录有实施后记）；
> Stage 2 已按 [ADR-0051](./0051-stage2-boundary-and-platform-floor.md) 收口（删遗留 YAML/XML/
> 图标主题与宿主 l10n 空壳、发布下限 smoke、假宿主与截图）。上面的 Stage 0 正文是当时快照。
