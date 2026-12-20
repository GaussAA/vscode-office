# ADR-0043 共享 data URL 媒体元数据：JSONL/JSON 音频与视频预览

- 状态：已接受（2026-12-20，P1 后续切片）
- 日期：2026-12-20
- 相关：[ADR-0037 JSONL 内嵌图片](./0037-jsonl-inline-image-preview.md)、[ADR-0038 共享媒体保存](./0038-shared-media-save.md)、[ADR-0041 共享 Markdown 值面板](./0041-shared-markdown-value-panel.md)

## 背景

parquet 的原始字节媒体已经按魔数识别图片/音频/视频，并通过共享 `mediaSave` 保存；JSONL/JSON 的
data URL 仍只识别光栅图片，`audio/wav`、`video/mp4` 等叶子在树和值面板里都按普通字符串处理。
两边的 MIME、扩展名和“哪些类型可以预览”会继续漂移。

## 决定

1. **共享 data URL MIME 表**：`src/common/mediaValue.ts` 新增 `EMBEDDED_MEDIA_TYPES`，把 data URL
   支持的图片 MIME 与 parquet 已支持的音频/视频容器映射到同一 `MediaTypeInfo`（kind、规范 MIME、
   扩展名、supported）。别名（`image/jpg`、`audio/x-wav`、`audio/mp3`、`audio/x-m4a`）归一到
   规范 MIME。
2. **解析与摘要共享**：`src/common/embeddedImage.ts` 新增 `parseEmbeddedMedia`、
   `embeddedMediaSummary`、`embeddedMediaBytes`；旧的 `parseEmbeddedImage` / `embeddedImageBytes`
   继续作为光栅图片的兼容包装。SVG/AVIF/HEIC、远程 URL、非 base64 data URL 仍不进入媒体路径。
3. **JSONL/JSON 识别接入**：`entryFormat` 与 `entrySelection` 改用 `embeddedMediaSummary`，树和
   折叠值栏显示 `[audio/wav · 52 B]` 等摘要；`EntryDetail` 对任意受支持的 data URL 媒体自动打开
   值面板，Save As 继续走共享分块协议。图片文件名保持 `image-N.ext`，音频/视频为 `media-N.ext`。
4. **预览仍走本地 Blob**：图片继续用 `img-src data:`；音频/视频在预览模式才解码 base64 并创建
   Blob URL，用 `<audio controls>` / `<video controls>` 呈现，不自动播放，不放宽 CSP 的
   `media-src blob:`。预览受 128 MB 上限约束，超过时只显示另存提示；Raw 标签保留原始 data URL。
5. **边界**：本轮先统一顶层选中字符串的 data URL 媒体识别；嵌套收集由后续
   [ADR-0046](./0046-nested-data-url-media-collection.md) 接入共享收集器，两个值面板的布局仍不合并。

## 后果

- JSONL/JSON 的音频、视频 data URL 获得与图片相同的摘要、自动打开、预览/ Raw 切换与另存为。
- data URL 预览在显式进入预览模式时才解码，和图片一样不在选中时解码整段正文；大媒体的预览上限
  与 parquet 一致。
- `mediaValue.ts` 成为图片/音频/视频 data URL 与 parquet 字节嗅探共同引用的 MIME 元数据来源。

## 验证

- `test/unit/embedded-image.test.ts`：音频/视频/别名 MIME 解析、摘要、按需解码与非法输入失败关闭。
- 新增 UI `jsonl-audio-value`：树摘要、自动打开、Blob 音频控件、无 autoplay、另存为 `media-18.wav`、
  Raw 保留 data URL。
- 回归：`jsonl-embedded-image`、`json-preview-embedded-image` 通过；全量 UI 通过。
