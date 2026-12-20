# ADR-0038 共享媒体保存：分块协议与值动作

- 状态：已接受（2026-12-20，P1 第一片）
- 日期：2026-12-20
- 相关：[ADR-0033 parquet 内嵌媒体](./0033-parquet-embedded-media.md)、[ADR-0037 JSONL/JSON 内嵌图片](./0037-jsonl-inline-image-preview.md)

## 背景

P0 为 parquet 内嵌媒体增加了另存为：webview 把字节按 1 MB 分块发送，宿主校验、组装后再走
保存对话框。与此同时，JSONL/JSON 的内嵌 data URL 图片只有预览，没有另存为；两边的值面板
都在处理“选中的媒体值”，但保存动作、大小上限与错误反馈没有共享，继续加动作会复制更多
协议与校验代码。

## 决定

1. **协议与类型共享**：`src/common/mediaSaveTypes.ts` 定义 `mediaSave` / `mediaSaveChunk` /
   `mediaSaveResult`、1 MB 块与 256 MB 单值上限；`src/service/mediaSave.ts` 的
   `MediaSaveAssembler` 负责顺序、base64、长度和总字节校验。
   `src/common/mediaValue.ts` 同时成为媒体元数据、大小格式与位图集合的唯一来源；parquet 的
   魔数嗅探与 JSONL/JSON 的 data URL 解析都读它，避免两套 MIME/大小规则漂移。
2. **宿主入口共享**：`src/provider/mediaSaveHost.ts` 持有每个 panel 的 assembler、保存对话框与
   `workspace.fs.writeFile`；parquet、JSONL 与 JSON 预览三个 provider 只注册消息与释放生命周期。
3. **webview 发送共享**：`src/react/util/mediaSave.ts` 的 `sendMediaSave` 负责分块编码、让出事件
   循环与 256 MB 上限；parquet 媒体和 JSONL/JSON 内嵌图片都调用它，各自只负责取得原始字节。
4. **来源适配仍留在各自格式**：parquet 的媒体叶子已有 `Uint8Array`；JSONL/JSON 只在显式
   Save As 时解码 data URL 正文（`embeddedImageBytes`），选中时只解析头部。
5. **反馈留在值面板**：JSONL/JSON 图片保存的成功、失败、超限在值面板的 meta 行显示；parquet
   继续使用现有消息条。CSP、网络请求与只读承诺不变。
6. **预览与保存分开限额**：parquet 候选超过 128 MB 时只显示“仍可另存”的卡片，不创建 Blob；
   保存上限仍为 256 MB。JSONL/JSON 的 data URL 在 Save As 时按实际解码字节检查保存上限。

## 后果

- 新增一个共享保存协议而不是第二套 parquet 专用实现；JSONL/JSON 内嵌图片获得与 parquet 相同的
  分块与上限保护。
- `EntryDetail` / `EntryValuePanel` 增加 Save as… 与内联反馈；JSONL/JSON provider 增加相同的
  消息接线。
- 本轮没有统一两套值面板的原始字节 vs data URL 来源识别，也没有把 parquet 解码移出 webview
  主线程；解码已由 ADR-0039 处理，Markdown 内容识别由 ADR-0041 共享，媒体来源适配仍各自保留。
  data URL 的音频/视频 MIME 元数据由 ADR-0043 扩展到与 parquet 字节嗅探同一张表，但来源适配仍分开。

## 验证

- `test/unit/media-save.test.ts`：组装、顺序、非法 base64、长度、超限与文件名清洗。
- `test/unit/media-save-send.test.ts`：发送器的分块边界与字节往返。
- `test/unit/embedded-image.test.ts`：data URL 只在显式保存时解码，坏 base64 失败关闭。
- UI：`jsonl-embedded-image`、`json-preview-embedded-image` 断言 Save as… 发出的通用请求；
  `parquet-media` 断言同一协议下的 parquet 保存与复制。
