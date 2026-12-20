# ADR-0046 嵌套媒体收集同时识别原始字节与 data URL

- 状态：已接受（2026-12-20，P1f 后续切片）
- 日期：2026-12-20
- 相关：[ADR-0033 parquet 内嵌媒体](./0033-parquet-embedded-media.md)、[ADR-0043 data URL 媒体元数据](./0043-shared-embedded-media-metadata.md)

## 背景

parquet 的媒体卡片收集器原来只识别 `Uint8Array` / `ArrayBuffer`；容器里嵌套的 base64 data URL
（例如 JSON 结构列中的图片/音频字符串）不会出现在媒体卡片里。ADR-0043 已经为顶层 JSONL/JSON
叶子提供了共享 data URL MIME 表，但嵌套收集仍是两条路径。

## 决定

1. `src/react/view/parquet/parquetMedia.ts` 的 `collectMedia` 在遍历容器时同时检查字符串：
   用共享 `parseEmbeddedMedia` 识别受支持的 data URL 媒体，不重新解析或解码 base64。
2. `MediaCandidate` 增加 `dataUrl` 与 `byteLength`：原始字节候选保留 `bytes`；data URL 候选只带
   原始字符串和按头部估算的 `byteLength`。`candidateBytes` 在用户激活卡片或另存时才解码。
3. 媒体卡片用 `byteLength` 判断预览上限/大小；激活时通过 `candidateBytes` 创建本地 Blob；
   另存先检查 256 MB 上限，再走共享分块保存协议。JSONL/JSON 的嵌套 data URL 仍通过树摘要与
   值面板逐叶预览（已有 ADR-0043 路径），不新增第二套卡片面板。

## 后果

- parquet 容器内的 data URL 图片/音频/视频现在与原始字节媒体一样进入媒体卡片（受 20 个候选、
  50,000 节点、12 层上限约束），且选中时不解码大 data URL。
- 媒体收集器覆盖两种来源；JSONL/JSON 通过树和值面板覆盖嵌套 data URL，两种值面板的布局仍不合并。
- 普通 base64 文本、非受支持 MIME、远程 URL 仍按文本处理。

## 验证

- `test/unit/parquet-media.test.ts`：嵌套 data URL 与原始字节混合收集、路径/类型顺序、按需解码。
- `test/unit/embedded-image.test.ts`：共享 MIME 解析与非法输入。
- 现有 `parquet-media`、`jsonl-audio-value`、`jsonl-embedded-image` UI 场景回归通过。
