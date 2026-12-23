# ADR-0040 Parquet 页内筛选：列值 AND、不改分页

- 状态：已接受（2026-12-20，P2 第一片）；**页内筛选与范围持久化被
  [ADR-0049](./0049-find-in-data.md) 决定删除（2026-12-22），并已于 2026-12-23 实现删除；
  操作符与原始行号语义保留**
- 日期：2026-12-20
- 相关：[ADR-0020 列画像方向](./0020-column-profile-direction.md)、[ADR-0032 列工作区](./0032-parquet-pinned-columns-and-visibility.md)

## 背景

ADR-0032 把按值筛行列进下一轮，但 ADR-0020 已指出：筛选与按窗口读的分页语义冲突——第 3 页
是文件第 3 页，还是结果第 3 页？在没有全文件索引/扫描设计前，直接做“看起来像全文件”的筛选
会静默漏行。因此先落一个语义明确的切片：**只筛当前已加载页面**，分页器仍描述文件行区间。

## 决定

1. **页内包含筛选**：顶部新增 filter bar（列选择 + `Contains…` 输入 + Add）。同一列再次添加会替换
   原条件；不同列之间 AND；匹配针对当前页每格的显示文本，大小写不敏感。空条件/无效持久化项丢弃。
2. **不改文件分页**：页脚继续显示文件页区间，表格 `aria-rowcount` 仍是文件总行数；filter bar 明确
   显示 `Showing N of M rows on this page`。切页时筛选保留并应用到新页；清除筛选立即恢复。
3. **行号与交互用原始行号**：筛选结果同时携带 page-local indexes；表格的 `#`、选择、键盘光标、
   搜索/跳转高亮都用 `loadedStart + index` 映射回文件行号，不能把筛选后第 1 行误当成文件第 1 行。
   筛选变化会清空当前选择/光标，避免把旧行号挂到新结果上。
4. **按文件持久化**：`parquetUiState.rowFilters` 保存条件；加载时校验列名、去重、限制查询长度。
5. **搜索与行号跳转清筛选**：搜索跳转和底部行号跳转必须看到目标行，所以调用点先清空 row filters；
   普通翻页保留筛选。
6. **超大文本的匹配**：当前页每格先 `formatCellValue`；超过 1,000,000 字符的字符串走不复制整串的
   正则扫描（`i`），短文本仍走 `.toLowerCase().includes()`。这仍会扫描长文本，但不额外分配一份
   完整小写副本。
7. **列头漏斗与 filter bar 共用一套条件**：每个列头有漏斗按钮，点击把 filter bar 的列切到该列并
   聚焦输入；不新增第二套条件，语义仍是页内筛选。
8. **操作符**：每个条件带 `contains` / `equals` / `notContains` / `empty` / `notEmpty`。`equals`
   仍大小写不敏感；`empty` / `notEmpty` 按显示文本 trim 后是否为空判断，忽略查询文本；旧持久化项
   没有 `operator` 时按 `contains` 读取。filter bar 的运算符选择器与 chip 显示同一个操作符，不改变
   AND 和页内语义。

## 后果

- 用户能在当前页内快速收窄宽表，且不会误以为筛选覆盖了整份文件。
- 全文件筛选由后续 [ADR-0044](./0044-parquet-whole-file-filter.md) 实现；本 ADR 的默认范围仍是
  页内，整文件是显式切换的独立范围。
- 筛选条件按文件记住，但不跨文件；列显隐/列宽/搜索范围与 row filters 仍是独立状态。

## 验证

- `test/unit/parquet-page-filter.test.ts`：无筛选、大小写、AND、无效列/形状、长文本回退。
- 操作符：`equals`、`notContains`、`empty`、`notEmpty`、非法操作符丢弃与空操作符持久化。
- `test/unit/parquet-ui-state.test.ts`：row filters 往返、去重与非法项丢弃。
- UI `parquet-page-filter`：列头漏斗选中列并聚焦输入、筛选后只显示一行、原始行号保持 1、两列
  AND（其中一列为 `equals`）、移除 chip、零匹配显示明确空态、行号跳转清筛选；全量 UI 通过。
