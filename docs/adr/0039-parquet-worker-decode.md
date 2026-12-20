# ADR-0039 Parquet 行解码移入 Web Worker

- 状态：已接受（2026-12-20，P1c）
- 日期：2026-12-20
- 相关：[ADR-0036 重行分片](./0036-parquet-heavy-chunking-and-large-text.md)、[ADR-0038 共享媒体保存](./0038-shared-media-save.md)

## 背景

ADR-0036 用自适应 chunk 和 48 MB 预取预算解决了“首屏之后后台预取把主线程冻结”的问题，但显式跳到
重 row group 时，hyparquet 仍会在 webview 主线程同步解码；真实 882 MB 文件上单次约 2.4 秒。
chunk 与预算是成本闸门，不会把 CPU 工作移出 UI 线程。

## 决定

1. **主线程保留字节与范围缓存**：`openParquetFile` 仍在主线程建立 footer/metadata 和 `AsyncBuffer`；
   range 请求、缓存与首屏字节计数都留在主线程，性能闸门的口径不变。
2. **Worker 只负责行解码**：`parquetWorker.ts` 在 worker 内用 `readParquetRows` 解码请求的行区间。
   主线程的 `ParquetWorkerClient` 把 worker 的 `sliceRequest` 转成对主线程 `file.slice()` 的调用，再把
   结果送回 worker；worker 返回 `rows` 或 `error`。
3. **不 transfer 缓存本体**：主线程在把 slice 交给 worker 前先 `buffer.slice(0)` 复制，再 transfer
   副本，避免把 RangeCache 持有的 ArrayBuffer detach。代价是每个请求多一次主线程复制。
4. **失败回退**：`createParquetRowsReader` 在 Worker 不可用、构造失败或请求失败时自动退回主线程
   `readParquetRows`，并 `console.warn`。回退保证 CSP 受限宿主或 worker 初始化失败时仍能打开文件。
5. **生命周期**：`Parquet.tsx` 在切文件、重新打开和卸载时 dispose reader；worker 随面板销毁。
   CSP 不加 `worker-src`；worker 资产由同一 webview 源加载，若宿主策略阻止则走第 4 条回退。

## 验证

- `test/unit/parquet-worker-client.test.ts`：主线程 slice 代理、worker 错误回退、构造失败回退。
- UI 新增 `parquet-worker-decode`，用 Puppeteer `page.workers()` 断言专用 worker 资产确实加载；
  全量 UI 114/114 通过。
- `verify:perf` 14/14 通过（首屏字节、重值首屏、搜索等口径不变）。
- `test:smoke:min` 在 VS Code 1.125.0 上通过；无 CSP 改动。

## 后果与边界

- 行解码的 CPU 时间不再占 webview 主线程；首屏/翻页的 UI 响应更好。
- 解码后的行仍复制回主线程；单个数百 MB 的字符串由后续
  [ADR-0045](./0045-large-text-chunked-transfer.md) 拆成有界消息分块传输。范围缓存到 worker 的
  slice 复制仍有额外成本，需由后续性能测量观察。
- 未统一两个值面板的内容识别，也未实现按列值筛行；这些仍属于后续方向。
