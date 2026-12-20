# ADR-0047 前端编排边界：Parquet hooks 与 JSONL/JSON 请求生命周期

- 状态：已接受（2026-12-20，架构治理）
- 日期：2026-12-20
- 相关：[ADR-0039 Worker 解码](./0039-parquet-worker-decode.md)、[ADR-0044 全文件筛选](./0044-parquet-whole-file-filter.md)

## 背景

`ParquetViewer` 曾经同时持有文件会话、分页、筛选、profile/空值扫描、选择与键盘、媒体保存和值面板
等状态。JSONL 与 JSON 预览也各自维护请求 guard、窗口请求、详情请求和搜索状态。重复和集中都会
提高修改成本，但盲目抽一个“通用 viewer 状态机”会把领域差异藏进回调参数里。

## 决定

1. **Parquet 按状态所有权拆 hook**：
   - `useParquetRowFilters` 拥有持久化筛选、范围、宿主全文件扫描请求、命中页映射和筛选分页；
   - `useParquetPageData` 拥有当前页快照、加载取消和 prefetch；
   - `useParquetProfile` 拥有 profile、列扫描、空值 share 缓存、面板动作和消息监听；
   - `useParquetInspector` 拥有被检查的值、展示模型和复制回执；
   - `useParquetSelection` 拥有光标、跳转高亮、announcement 和选择清理；
     `useParquetCursorNavigation` 把光标连到当前行数据，`useParquetKeyboard` 只做按键翻译；
   - `useParquetFileHandle` 拥有文件信息、session 和 rows-reader 句柄；`useParquetFileOpen` 拥有
     open/init/openForce 握手、每文档 reset/restore、session 创建与清理。
     `ParquetViewer` 继续拥有布局、搜索/筛选/列选择的接线和 JSX 组合；不引入全局 store。
2. **宿主扫描共享实现**：`src/service/parquetColumnScan.ts` 提供平坦列按页、嵌套列按装配行的
   单一扫描器；search 和 filter 只提供自己的 predicate 与结果记账，取消类型仍由调用方持有。
3. **Entry 共享展示层拆出两个 hook**：`useEntryValuePresentation` 负责选择/媒体/Markdown/JSON/
   面板文本模型；`useEntryMediaSave` 负责另存协议、结果监听和提示计时。`EntryDetail` 只做树与
   面板组合。
4. **JSONL/JSON 前端请求循环暂不合并**：两者虽然都用 `RequestGuard`/`PendingRequests`，但
   JSONL 是行字节窗口 + 目录追加，JSON 预览是 JSON 数组记录窗口 + `useDeferredValue` 搜索 +
   单记录详情；取消时机、窗口对齐和缓存键都不同。共享的是宿主 `recordAddressableDocument` 与
   `EntryDetail`，不是前端状态机。只有出现第三个消费者或两边出现完全相同的生命周期时再抽。
5. **样式按稳定顺序拆 partial**：`Parquet.less` 只保留有序 `@import`；base/chrome/table/footer/
   detail 文件按原顺序加载，避免 cascade 变化；使用 motion token 的 partial 显式导入 `motion.less`。

## 后果

- 新增 parquet 功能优先扩展对应 hook 的接口，而不是继续给 `ParquetViewer` 加 state/effect。
- 文件打开 hook 通过显式 reset/restore 动作调用各功能 hook，不让功能 hook 反向依赖文件打开
  编排，也不让 session 句柄被多个模块直接改写。
- 搜索和筛选的扫描修复只改 `parquetColumnScan` 一处；两者仍保持各自的取消和结果上限语义。
- JSONL/JSON 的请求代码仍有表面重复，但领域差异被保留；未来若第三个查看器出现，再以真实差异
  为依据设计共享 seam。
- 样式仍是一个构建产物，但定位范围从约 2,500 行降到按组件域划分的 200–800 行 partial。
