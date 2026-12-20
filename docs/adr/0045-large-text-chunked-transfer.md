# ADR-0045 大字符串分块跨线程传输

- 状态：已接受（2026-12-20，P1c 后续切片）
- 日期：2026-12-20
- 相关：[ADR-0039 Worker 解码](./0039-parquet-worker-decode.md)

## 背景

ADR-0039 把行解码移到了 Web Worker，但 worker 仍把整页行一次性 `postMessage` 回主线程。单个
数百 MB 的字符串在 structured clone 时可能让主线程卡顿数秒，即使解码本身已经不在主线程。

## 决定

1. **大文本阈值与占位符**：`src/common/largeText.ts` 定义 4,000,000 字符阈值、20,000 字符预览、
   1,000,000 字符分块。worker 在回传前用 `splitLargeTextRows` 把超过阈值的字符串替换为
   `LargeText` 占位符（`__parquetLargeText`、id、length、preview、chunkCount、空 chunks）；
   嵌套的普通数组/对象覆盖到深度 4，二进制值和 Date 不处理。
2. **分块消息**：worker 先发送只含占位符的小 `rows` 消息和 `largeTexts` 清单，再逐条发送
   `textChunk`（readId、textId、index、chunk）。客户端只有在全部块到达后才 resolve 该次
   `readRows`，并按 index 把块写入占位符的 chunks，形成 rope，不在读取时拼接。
3. **显示与复制**：表格单元格与值面板显示有界 preview；`useParquetInspection` 对大文本跳过 JSON/
   Markdown/媒体收集，字符数取精确 length、字节数报告下界；只有显式 Copy 才 `chunks.join("")`。
   页内筛选按块扫描 contains/notContains，并处理跨块边界；equals 利用查询最长 200 字符直接判定
   多 MB 文本不可能相等。宿主全文件筛选仍直接读取列值，不受占位符影响。
4. **回退**：worker 构造失败或运行失败仍回退主线程 `readParquetRows`，该路径没有分块，保持原行为。

## 后果

- 单个大字符串不再作为一个巨大的 structured clone 消息阻塞主线程；传输被拆成有界的小消息。
- 主线程仍保留完整文本的 chunks（内存成本不变），Copy 时 join 仍可能是一次长同步操作；这是显式动作。
- 超过阈值且嵌套深度超过 4 的字符串、以及 worker 回退路径不在分块保护范围内。
- 分块消息数量随文本大小增长（约每 1,000,000 字符一条），换来主线程在块之间可以处理渲染/输入。

## 验证

- `test/unit/large-text.test.ts`：占位符/分块、嵌套替换、页内筛选按块匹配与边界。
- `test/unit/parquet-worker-client.test.ts`：worker 先回占位符行、乱序分块到达后才 resolve，
  chunks 拼接回原文。
- 现有 worker 回退、页内筛选、值面板检查回归通过。
