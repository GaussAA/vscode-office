# ADR-0041 两套值面板共享 Markdown 内容识别与渲染

- 状态：已接受（2026-12-20，P1 后续切片）
- 日期：2026-12-20
- 相关：[ADR-0038 共享媒体保存](./0038-shared-media-save.md)、[ADR-0033 parquet 内嵌媒体](./0033-parquet-embedded-media.md)

## 背景

ADR-0038 把媒体保存协议、大小规则和 MIME 识别共享之后，仍留下“两套值面板的内容识别不统一”：
parquet 的值检查会把 Markdown 字符串渲染成 GFM，并在 Formatted/Raw 之间切换；JSONL/JSON 的值面板
虽然已经有 Image/Raw 和分块全文，但 Markdown 字符串仍只显示原始字符。Markdown 检测、净化和链接
路由都留在 parquet 目录里，JSONL 要用只能复制一份。

## 决定

1. **检测共享**：`looksLikeMarkdown` / `leadingFrontmatterLength` 移到
   `src/common/markdownDetect.ts`；parquet 的 `useParquetInspection` 与 JSONL/JSON 的 `EntryDetail`
   调用同一套前缀启发式，不再各写一份。
2. **渲染共享**：`renderMarkdownHtml`、`MARKDOWN_PREVIEW_LIMIT` 移到
   `src/react/util/markdown.ts`；新增 `src/react/view/shared/MarkdownContent.tsx` 统一负责
   marked → DOMPurify → 链接/远程图片改写、http(s) 外链路由和 100,000 字符截断提示。parquet 的
   `MarkdownView` 只剩主题 class 的包装。
3. **JSONL/JSON 值面板接入**：仅对 `selection.source === "value"` 的字符串、且不是内嵌图片、且
   `looksLikeMarkdown` 为真时，默认显示渲染后的 Markdown，并提供 Markdown/Raw 标签；Raw 继续走原有
   分块全文。`invalid` / `too-large` 的原始行文本不当作 Markdown。
4. **只统一 Markdown 识别**：JSON 容器的格式化/着色、原始字节媒体与 data URL 的来源差异仍各自保留；
   本轮不把两个面板强行改成同一个布局。
5. **文案归位**：截断提示从 `parquet.markdownTruncated` 移到 `common.markdownTruncated`，10 个语言
   一起迁移，避免共享组件引用 parquet 命名空间。

## 后果

- JSONL/JSON 中的 Markdown 字符串获得与 parquet 相同的渲染、净化、外链和截断语义；普通字符串、
  对象和错误行仍走原来的全文路径。
- `marked` 与 `DOMPurify` 从 parquet 专属依赖变成值面板共享依赖；构建里它们落在共享 chunk，JSONL/JSON
  路由也会加载这份共享代码。JSON 语法着色随后由 ADR-0042 共享，Markdown 与 JSON 的识别保持独立。
- 远端图片仍只变成链接，CSP 不放宽、不发网络请求；Markdown 渲染上限仍为 100,000 字符，Raw 与 Copy
  保留完整来源。

## 验证

- `test/unit/parquet-markdown.test.ts` 改为引用共享检测模块，原有检测用例不变。
- 新增 UI `jsonl-markdown-value`：JSONL 的 Markdown 值渲染标题/加粗/安全链接，`javascript:` 链接和
  `onclick` 被净化，远程图片变 `[Image: remote]`，Raw 标签回到 Markdown 源码。
- 回归：`parquet-markdown`、`jsonl-long-value-panel`、`jsonl-embedded-image` 均通过；全量 UI 通过。
