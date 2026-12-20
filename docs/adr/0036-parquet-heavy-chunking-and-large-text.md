# ADR-0036 parquet 重行分片的读取预算与超大文本安全

- 状态：已接受（2026-12-18，随 7.3.3 发布）
- 日期：2026-12-18
- 相关：[ADR-0033 内嵌媒体](./0033-parquet-embedded-media.md)、[ADR-0034 详情面板](./0034-parquet-detail-resizable-split.md)、[ADR-0035 Markdown](./0035-parquet-markdown-preview.md)

## 背景

`hf-data-crawl/data/enrich/preview.parquet`（882 MB、77,609 行、78 个 row group）在 7.3.2 中能打开，但交互极卡：

- 视图按固定的 `PARQUET_CHUNK_SIZE = 5_000` 行读缓存块；page 0 读 chunk 0（rows 0–4999，跨 5 个 row group），
  `schedulePrefetch` 随后立刻在 idle 中预取 chunk 1（rows 5000–9999）。该块覆盖 group 5–9：
  未压缩约 1.5 GB、压缩约 325 MB，ZSTD 解码在 webview 主线程上阻塞几十秒，点击/翻页排队。
- 文件 `rows` 列总未压缩约 4.65 GB（平均 ~60 KB/行）；单个 row group 从 2.8 MB 到 769 MB 不等。
  部分 `rows` 单元是数百 MB 的 JSON 字符串（最大约 458 MB）。
- 现有 `jsonPreviewText()` 对以 `[`/`{` 开头的字符串先做完整 `JSON.parse`；`normalizeExternalUrl()` 先
  `trim()` 再检查长度；详情面板 `size.bytes` 对完整值 `TextEncoder.encode()`。这些在大单元上都会
  扫描/复制数百 MB，即便只需显示 2,048 字符摘要。
- UI 验证 harness 的 Range 服务器此前每次请求都 `readFileSync` 整个 fixture；882 MB 文件每次请求读整份，
  掩盖/放大了真实性能测量，需要改成真正按字节区间读取。

## 决定

### 1. 自适应 chunk 大小

`chooseParquetChunkSize(metadata, rowCount)`（`parquetChunking.ts`）：

- 轻文件保持默认 **5,000 行**。
- 平均每行未压缩字节 × 5000 > 8 MB 时视为重文件：若 row group 的中位行数 ≤5000，
  chunk 取该中位数（即一块约一个 row group）；否则按 8 MB 字节目标计算并限制在 256–5000 行。
- `rowCount ≤ 5000` 直接取全部行；无 metadata 或零字节时退回默认。
- 对 `preview.parquet`：中位 group 1000 行 → chunk 1000；打开只读 group 0（约 8.8 MB），不再附带 5 个组。

### 2. 推测预取按字节预算放行

`ParquetSession` 新增可选 `shouldPrefetchChunk(start, end)`；`warmChunk` 只在返回 true 时启动预取。
`createPrefetchBudget(metadata, 48 MB)` 累加重叠 row group 的 `total_byte_size`，超过 48 MB 直接拒绝。
**显式 `showPage()` 不受此限制**，它仍按需读取当前页所在 chunk；预取只是性能优化，不能改变正确性。
preview 首屏只预取小 group（如 group 1 约 5 MB），不会预取 90 MB/394 MB/660 MB 的后续组；当读者真的
翻到重页时，单次读取仅承担该页所在的组，而不是 5 个组。

### 3. 大文本的安全边界

- `parquetPreview.parseJsonContainer`: 字符串长度 > **2,000,000** 时不做 `JSON.parse`，按普通文本
  截断显示；避免为摘要解析数百 MB。
- `normalizeExternalUrl`: 先检查 `value.length > MAX_URL_LENGTH * 4` 返回 null，再 `trim()`；避免
  每个单元格渲染时复制巨大字符串。
- 详情 `size.bytes`：`full.length > 1,000,000` 时用字符数作有界近似，不 `TextEncoder.encode(full)`；
  小值仍精确。Copy 仍取完整原值。
- 既有 Markdown 识别只看 64 KiB 前缀、Markdown 渲染只取前 100k；媒体叶子按魔数嗅探，不解析正文。

### 4. 验证与测试基础设施

- `harness.mjs` 的 Range 请求改为 `openSync/readSync` 只读请求区间（完整请求仍 readFileSync）；否则
  882 MB fixture 每个请求都被整份读一遍，得到的是 harness 的耗时而不是查看器的耗时。
- 单测：`parquet-chunking.test.ts` 覆盖轻文件、preview 形态、100 行 group、超大 group、预算阈值、
  session 预取 gate 与显式页读取；`parquet-preview.test.ts` 覆盖巨大 JSON 字符串不解析；
  `external-link.test.ts` 覆盖超大值提前拒绝。
- `verify:perf` 新增 `parquet-heavy-first-paint-bytes`（2026-12-20）：合成的 2 组 / 200 行文件，首组
  100 小行，次组 100 × ~500 KB 随机字符串；首屏必须 ≤8 MB 且 <25% 文件，实测 0.50 MB / 48.8 MB。
  这把自适应 chunk 与 48 MB 预取预算变成 CI 不变量。
- 实测（efficient harness，1500×850）：首屏 ready 1.67s → **1.47s**，点击单元格 2.19s → **0.23s**；
  真实 VS Code 扩展 webview 打开 preview.parquet：ready **3.55s**、点击 rows 单元格 **77ms**。
  跳到 55,000 行重 group 约 2.4s（单次显式读取），不再伴随后台预取阻塞。
- 不改写用户这份 882 MB 数据文件；它的单个超大行（最高 ~458 MB）决定了重页的固有解码成本。若需要
  全范围更顺滑，应在生成端降低单行文本大小或重写，而查看器不再 speculative 解码整段重数据。
- 2026-12-20：行解码进一步移入 Web Worker，显式重页解码不再占用 webview 主线程；见
  [ADR-0039](./0039-parquet-worker-decode.md)。

## Considered Options

- **继续固定 5,000 行 chunk，只加速解码**：prefetch chunk 1 的 1.5 GB 解压无论多快都会阻塞主线程/吃内存；拒绝。
- **只在 metadata 层拦截重文件**：会再次出现“整个文件打不开”；拒绝，必须让首屏可用。
- **预取失败后吞掉**：预取已占用主线程/内存，吞掉错误不解决卡顿；改为事前预算 gate。
- **重写当前文件为 100 行 group**：实测 777 个 group、885 MB，但单个 458 MB 的 `rows` 行仍形成
  544 MB group；收益有限且改动用户数据，不作为本轮修复。查看器的自适应 chunk 对 100 行 group 也会自动取 100。
- **始终关闭预取**：轻文件会失去跨页缓存收益；改为按预算放行。
- **把超大 JSON 当作结构化渲染**：JSON.parse 数百 MB 是卡顿来源；显示有界纯文本前缀，保留 Copy 原文。
