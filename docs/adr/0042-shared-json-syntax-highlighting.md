# ADR-0042 两套值面板共享 JSON 语法着色

- 状态：已接受（2026-12-20，P1 后续切片）
- 日期：2026-12-20
- 相关：[ADR-0041 共享 Markdown 值面板](./0041-shared-markdown-value-panel.md)、[ADR-0030 JSONL 值面板](./0030-jsonl-value-panel-contract.md)

## 背景

ADR-0041 共享了 Markdown 内容识别后，parquet 详情面板的 JSON 容器和 JSON 字符串已经按 token
着色，JSONL/JSON 的值面板却仍只显示纯文本 pretty JSON。tokenizer 原本在 `parquetPreview.ts`
里，和 parquet 的媒体占位格式化耦合在一起；JSONL 要用只能复制一份。

## 决定

1. **tokenizer 独立共享**：`tokenizeJson`、`JsonToken` 类型、`JSON_PREVIEW_LIMIT = 20_000` 与
   `JSON_CONTAINER_PARSE_MAX_CHARS = 2_000_000` 移到 `src/react/util/jsonTokens.ts`。parquet 的
   `parquetPreview.ts` 继续负责容器/字符串的规范化和媒体占位，但只从共享模块取 tokenizer 与
   解析上限。
2. **JSON 内容识别**：`EntryDetail` 对 `selection.source === "value"` 的非图片、非 Markdown 值识别：
   对象/数组直接作为 JSON；字符串仅在不超过 2,000,000 字符、trim 后以 `{` 或 `[` 开头且能解析成
   对象/数组时作为 JSON。原始错误行、普通字符串、图片与 Markdown 不进入此路径。
3. **Formatted / Raw**：`EntryValuePanel` 对 JSON 值显示 Formatted / Raw 标签。Formatted 用共享
   tokenizer 保留空白并最多着色 20,000 字符；Raw 继续使用原有的分块全文路径。JSON 文本不超过
   20,000 字符时默认 Formatted，超过时默认 Raw，避免打开大记录时反而先只看到截断预览。JSON
   字符串的 Raw 仍是原字符串，Formatted 是解析后的 pretty JSON。
4. **样式仍归各自主题**：JSONL 的 token 颜色加到 `Entry.less`，复用 `--jl-key/string/number/...`
   主题变量；parquet 继续使用自己的 `--pv-json-*` 样式。token 分类只共享一次。
5. **不做的事**：原始字节媒体与 data URL 的来源识别仍各自保留；本轮只统一 JSON 语法着色，
   不合并两个面板的布局或全文预算。

## 后果

- JSONL/JSON 的小型对象和数组默认获得与 parquet 一致的 JSON 语法着色，并可在 Raw 中读完整
  4,000,000 字符预算内的文本；大型 JSON 默认仍先显示全文。
- `parquetPreview.ts` 不再拥有 tokenizer；新增使用方只需引用共享模块，不再复制正则和截断规则。
- token 预算仍为 20,000 字符，避免大对象一次生成过多 DOM span；超出部分由 Raw 承担。

## 验证

- `test/unit/parquet-preview.test.ts` 改为引用共享 tokenizer，原有截断、空白保留与媒体占位用例不变。
- 新增 UI `jsonl-json-value`：JSON 对象默认 Formatted、key/string token 出现、Raw 切回分块纯文本。
- 回归：`jsonl-markdown-value`、`parquet-inspector`、`parquet-inspector-json-string` 通过；全量 UI 通过。
