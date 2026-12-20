# ADR-0037 JSONL / JSON 值面板的内嵌图片预览

- 状态：已接受（2026-12-18，随 7.4.0 发布；2026-12-20 补另存为）
- 日期：2026-12-18
- 相关：[ADR-0030 JSONL 值面板](./0030-jsonl-value-panel.md)、[ADR-0033 parquet 内嵌媒体](./0033-parquet-embedded-media.md)

## 背景

真实 JSONL 记录（`（宋）PhysicalAI-Robotics-GR00T-Teleop-GR1_part2.jsonl`：20 条、31.4 MB）中，
图像以 `data:image/jpeg;base64,...` 字符串出现在 `messages[i].content[j].image_url.url`，同级有
`width`/`height`；全文件共 111 个 JPEG（每个约 205–216 KB，例如 1280×800、210.3 KB）。JSONL 与
JSON 命令预览共用 `EntryDetail` / `EntryValuePanel`，此前把 data URL 当普通字符串：树行与底栏显示
一长串 base64 前缀，值面板只能阅读文本，无法看图。文件本身约 31 MB、单条 1.5–2.2 MB，不能为了
预览在树里批量解码图片。

## 决定

1. **共享层实现**：在 `EntryDetail` / `EntryValuePanel` 中支持，JSONL 与 JSON 命令预览同时获得能力；
   parquet 的媒体面板不变。
2. **只识别内嵌 base64 位图字符串**：`data:image/(png|jpeg|jpg|gif|webp|bmp);base64,...`，大小写不敏感，
   `image/jpg` 归一化为 `image/jpeg`；只解析 data URL 头部，不复制/解码 base64 正文。
   SVG/AVIF/HEIC、http(s) URL、非 base64 data URL、对象/数组全部保持普通文本；不联网、不改 CSP。
3. **只渲染选中的 data URL 叶子**：`image_url` 对象、`content` 数组、`messages` 仍按 JSON 展示，不递归找图。
4. **摘要不展示 base64**：树行与底栏用 `[image/jpeg · 210.3 KB]`（MIME + base64 长度估算字节数）；
   底栏隐藏原始字符数 chip。父级/其他字符串行为不变。
5. **选中图片叶子自动展开值面板**：仅图片叶子触发；普通文本、对象、数组不自动展开；用户关闭同一
   叶子的面板后不会被强制再次打开（按 selectionKey 仅在新选中时触发）。
6. **Image / Raw 两个标签**：
   - 默认 Image；由浏览器 `<img src=dataURL>` 解码并显示，onLoad 后补真实 `宽×高` 与 MIME/大小；
   - Raw 使用既有分块文本滚动区显示完整原始 data URL；
   - 切换选中值重置回 Image；Raw/缩放/加载状态按 `viewKey` 局部保存，不跨选中持久化。
7. **尺寸与交互**：默认适应面板宽度并限制高度（默认 200px，Expand 后 70vh）；点击图片在适应尺寸与
   原始尺寸间切换，原始尺寸超出时面板内滚动；沿用 Expand 按钮和值栏键盘语义。
8. **失败可见**：支持 MIME 但 base64 损坏/浏览器无法解码时，Image 视图显示错误提示，Raw 仍可查看
   原始 data URL；不静默退回普通文本。
9. **另存为（2026-12-20 起）**：选中的内嵌图片叶子提供 **Save as…**；只在显式动作时解码 data URL
   正文，然后走与 parquet 媒体共享的 `mediaSave` 分块协议（1 MB/块、单值 256 MB 上限），由宿主
   保存对话框写原始字节。成功/失败/超限在值面板内显示；不在树里预解码 base64。

## 验证

- 单元：`embedded-image.test.ts`（格式/别名/拒绝 SVG+远程/摘要/树与底栏 preview）、`parquet-preview` 等全量单测通过。
- UI：新增 `jsonl-embedded-image` 与 `json-preview-embedded-image` 场景，使用 4×4 PNG 178 B fixture，
  覆盖树/底栏摘要、自动展开、Image 解码 4×4、点击缩放、Raw 完整文本、损坏图错误、切换选中重置、
  远程 URL 保持纯文本且不自动展开。
- 真实文件：111 个内嵌 JPEG 全部识别；真实 VS Code 扩展打开该 JSONL，展开并选中
  `messages[1].content[1].image_url.url`，自动展开 Image，解码 **1280×800**，摘要
  `[image/jpeg · 210.3 KB]`，约 3.2s（含打开、展开树、解码）。
- 影响面：JSONL UI 29/29、JSON 预览 UI 3/3 通过；未改 CSP、未新增网络请求；P1 起新增共享的
  `mediaSave` / `mediaSaveChunk` / `mediaSaveResult` 宿主消息，供 parquet 与 JSONL/JSON 共用。
