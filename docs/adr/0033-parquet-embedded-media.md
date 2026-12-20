# ADR-0033 parquet 内嵌媒体的值面板预览

- 状态：已接受（2026-12-18，已验收）；布局在验收前按用户反馈修订，见 [ADR-0034](./0034-parquet-detail-resizable-split.md)
- 日期：2026-12-18
- 相关：[ADR-0005 Webview CSP](./0005-webview-csp.md)、[ADR-0032 列工作区](./0032-parquet-pinned-columns-and-visibility.md)、[ADR-0034 详情面板分栏](./0034-parquet-detail-resizable-split.md)

## 背景

`shots-00000-of-00001.parquet` 的 `inputs` 是 STRUCT，叶子 `inputs.video.bytes` 每行带一段
3–33 MB 的 MP4 视频。7.1.3 已修掉把整段二进制展开成 JSON/hex 引发的 `Maximum call stack size
exceeded`，但用户看到的仍只是占位后的摘要，不能直接看视频。用户要求：先验证可行性再实现，
支持视频、图片、音频；等验收后再发布。

### 可行性实测（真实 VS Code webview，stable 1.151，非普通浏览器）

- 从该 parquet 取第 1 行 `video.bytes`（3,176,688 字节，H.264，1920×1080）放进 `Blob` +
  `URL.createObjectURL`，在 `webview.html` 中加载：`loadedmetadata` 得到 1920×1080 /
  3.966 s，`play()` 成功，`currentTime` 到 3.81 s，`error=null`。
- `video.canPlayType('video/mp4; codecs="avc1.42E01E, mp4a.40.2"')` 返回空字符串，但上面的实际
  播放成功；**不能用 `canPlayType` 作为唯一开关**，必须以元素的 loadedmetadata/error 为准。
- 同一 webview 用临时 WAV（88,244 B，1 s）通过 `Blob` + `<audio>` 加载：`loadedmetadata` 得到
  duration=1；无用户手势的 `play()` 被策略拒绝（`NotAllowedError`），这正是播放器不自动播放、
  必须由 controls 触发的原因。PNG/JPEG/GIF/BMP 的 `Blob` 图像全部解码成功（320×180）。
- 能力探测（仅供参考，非保证）：MP3、OGG-Vorbis、FLAC 为 `probably`，WAV 为 `maybe`，AAC、Opus
  为空。最终是否可播由当前宿主 Electron 的解码器决定。

## 决定

### 1. 只在 parquet 值面板，不动 JSON/JSONL

媒体卡片只出现在 parquet 选中值的展开面板；不新增 viewer、不对 JSONL 值面板启用。采用原生
parquet BYTE_ARRAY 的 `Uint8Array`/`ArrayBuffer`，不解析 base64、data URL 或 hex 文本。

### 2. 字节魔数检测，递归列出候选

- `parquetMedia.ts` 按魔数识别：视频 MP4（含 `ftyp`）/WebM；音频 MP3/WAV/OGG/FLAC/M4A；图片仅
  PNG/JPEG/GIF/WebP/BMP。SVG/HEIC/AVIF 识别为 `supported: false` 的媒体候选，只显示“不支持”卡片
  和另存为，不交给 `<img>`；未知二进制仍按原二进制展示。不靠字段名或扩展名。
- 从当前选中值按文档顺序递归，根路径以选中列名开头；最多 20 个候选、50,000 个节点、深度 12。
  超过时停止并显示“还有更多媒体未展示”。
- 网格与值文本中，媒体叶子替换为 `[video/mp4 · 3.2 MB]` 形式占位符，不再生成 MB 级 hex；
  其他字段与 JSON 结构保留。Copy 也复制含占位符的文本，原始字节只通过另存为导出。

### 3. 值面板：媒体与文本左右分栏，点击卡片才加载

- 选中含媒体的单元格自动展开底部详情面板；面板进入文档流，高度/分栏可调，详见 ADR-0034。
- 共用 header 下方，**左侧媒体卡片、右侧 Formatted/Raw 文本**，两栏独立滚动（普通值仍是一栏全宽文本）。
- 每个候选先是一张占位卡片，显示类型、大小、路径和“另存为…”；点击“播放视频/播放音频/查看图片”
  后才为该候选创建 Blob URL（折叠、切选择、卸载时 revoke）。同一值里不自动为全部候选创建播放器。
- 视频/音频用 `<video controls>` / `<audio controls>`，**不自动播放**；用户点击原生 controls。
  加载后补时长/分辨率；失败显示“无法在此播放”并保留另存为。
- 图片加载后默认适应左栏宽度，点击在适应/原始尺寸之间切换；加载后补像素尺寸。
- 不使用 `canPlayType` 预筛选：实测它会把实际可播的 MP4 判为空。

### 4. 另存为走宿主保存对话框

卡片上的“另存为…”始终可用，默认文件名 `<列>-row<N>-<相对媒体路径>.<扩展名>`（如
`inputs-row8-video.mp4`）。Webview 先通过共享的 `mediaSave` 发送 `{requestId, fileName, totalBytes,
chunkCount}`，再按序通过 `mediaSaveChunk` 发送 1 MB 原始字节/块的 base64；宿主在
`MediaSaveAssembler` 中校验顺序、解码长度与 256 MB 单值上限，只接受 basename（清洗目录
分隔符/控制字符），由 `vscode.window.showSaveDialog` 决定目标，再用 `workspace.fs.writeFile` 写
原始字节。Webview 不能指定目录。取消不提示；成功/失败用现有消息条。

### 5. CSP 只加回 `media-src blob:`

图片继续用现有 `img-src blob:`；音视频需要 `media-src blob:`。不加 `data:`、webview 资源源或远程
源，不加 `frame-src`/`worker-src`。`webview-csp.test.ts` 明确断言精确值，并保留后两者缺席的回归。
ADR-0005 记录此次有意的例外回归。

## Considered Options

- **网格内直接放播放器/缩略图**：一页 10 个 3–33 MB 视频会同时进 DOM，滚动/内存不可控；拒绝。
- **展开时立即加载所有候选**：多候选/多视频时内存峰值大；改为点击卡片后按需加载。
- **自动播放**：扫表突然出声/解码；拒绝。
- **只识别顶层二进制或固定字段名**：当前 `inputs.video.bytes` 是嵌套 STRUCT；固定字段名也不适用于
  任意数据；拒绝。
- **识别 base64/data URL/字符串/hex**：误判与额外解码成本高；本轮只认原生二进制。
- **SVG/HEIC/AVIF 也尝试**：安全/兼容性不稳；用户选择只做光栅图 PNG/JPEG/GIF/WebP/BMP。
- **浏览器下载锚点 / 外部播放器**：VS Code webview 下载行为不稳定，外部播放器需要临时文件；
  统一走宿主保存对话框，不提供外部打开。
- **媒体卡片置顶、文本在下**（首版 7.2.0 本地候选）：媒体和文本上下分掉同一高度，视频显得狭长；
  用户验收前反馈后改成左右分栏并允许调宽/调高，见 ADR-0034。

## 后果与已知边界

- 实际可播取决于 VS Code Electron 的解码器；常见 MP4/H.264 当前实测可行，音频仅对能解码的容器/
  编码可播；不支持时仍可另存原始字节。
- 单个候选超过 128 MB 时不再创建 Blob/播放器，只保留另存（上限 256 MB）；避免为了播放再复制一份
  巨大字节。
- 选中含媒体的值不再把媒体字节展开为 hex；这是有意的可读性/内存取舍，Copy 也遵循同一表示。
- 媒体卡片的真实播放、图片解码和另存为需要在真实 VS Code 中验收；无头浏览器只证明 DOM 与
  系统 Chrome 的编解码器，不替代真实宿主 smoke/验收。
- 发布必须等用户验收；在此之前只产出本地代码/VSIX，不 push/tag/发布。

## 实施记录

- `src/react/view/parquet/parquetMedia.ts`：魔数嗅探、递归收集（20 个上限）、占位符、文件名、
  base64（不把 MB 级 Uint8Array 展开进 `String.fromCharCode` 参数）。
- `src/react/view/parquet/parquetPreview.ts`：有界 JSON 序列化把媒体字节写成占位符。
- `src/react/view/parquet/useParquetInspection.ts`：媒体候选、占位全文、选中媒体自动展开。
- `src/react/view/parquet/ParquetMediaCards.tsx`：按需 Blob 卡片、原生 controls、图片缩放。
- `src/react/view/parquet/ParquetDetailPanel.tsx`：文档流内详情面板、左右分栏/窄窗标签、可调高度与宽度（布局见 ADR-0034）。
- `src/react/view/parquet/ParquetInspector.tsx`：底栏选择摘要与开合切换（展开的详情面板已拆到 detail 组件）。
- `src/react/view/parquet/Parquet.tsx`：详情与表格/底栏的文档流关系、另存为消息与尺寸持久化。
- `src/provider/officeViewerProvider.ts`、`src/provider/mediaSaveHost.ts`、`src/common/mediaSaveTypes.ts`：
  宿主保存对话框（P1 起与 JSONL/JSON 内嵌图片共享同一协议与组装器）。
- `src/common/webviewCsp.ts`、`test/unit/webview-csp.test.ts`：`media-src blob:`。
- `test/unit/parquet-media.test.ts`、`test/unit/parquet-preview.test.ts`：魔数、递归/上限、占位、
  文件名、base64。
