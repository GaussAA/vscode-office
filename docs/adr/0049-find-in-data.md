# ADR-0049 Find in data：一个查询模型，删除页内筛选

- 状态：已接受，2026-12-23 已按本 ADR 实现并验证（Stage 1；见文末实现记录）
- 日期：2026-12-22
- 相关：[ADR-0032 列工作区](./0032-parquet-pinned-columns-and-visibility.md)、[ADR-0040 页内筛选](./0040-parquet-page-filter.md)、[ADR-0044 全文件筛选](./0044-parquet-whole-file-filter.md)

## 背景

Parquet 首屏现在同时存在三个「找数据」入口：Schema 下的 `Filter fields`（只筛列名）、顶部
`Find in file`（按文本查找并高亮/跳转）、以及常驻筛选条（按列值与操作符隐藏行）。筛选条
又分「本页 / 全文件」两种范围；页的大小随视口高度变化，打开详情面板或拖动窗口就会重排。

这套模型让用户必须先学会三个入口的提交方式、作用域与结果差异；状态也已经开始断链：
`filterScope` 没有进入按文件持久化，重开文件后全文件筛选会悄悄变回页内，而页内条件又可能让
当前页显示零命中；`Clear cache` 也漏掉当前视图的行筛选重置。页内筛选原本作为过渡切片引入，
现在全文件扫描已经可用，继续保留它只会留下两套作用域与更多状态。

## 决定

1. **Parquet 只有一个值查找入口：`Find in data`。** 一份查询文本负责查找与高亮；显式的
   `Only matching rows` 开关决定是否隐藏不匹配的行。列范围（全部 / 当前列 / 可见列）若保留，
   必须是这个入口里可见、可解释的参数；Schema 的字段名过滤仍只服务字段列表，不叫 Find。
2. **删除页内筛选；`Only matching rows` 一律作用在全文件。** 复用现有宿主扫描能力（按被筛选
   的列扫描、支持取消、最多 50,000 个命中行号、按包含命中的原始页导航）；不再有「本页 /
   全文件」范围开关。页只表示导航窗口，不再改变筛选所面对的数据集合；视口变高变矮只改一屏
   显示多少行。
3. **查询不跨会话记忆。** 查询词与 `Only matching rows` 开关是临时交互状态；重开文件、从
   Clear cache 恢复或重新进入视图时回到完整文件。列宽、布局、冻结列、列选择等文件布局状态
   仍按既有规则持久化。Clear cache 的「open views reset」必须涵盖查找状态。
4. **不再静默清筛选。** 行号跳转、搜索结果跳转或选中行与当前 `Only matching rows` 冲突时，
   要么在命中集合内跳到对应命中，要么给出用户可见的清除动作或撤销入口；不能像旧模型那样在
   搜索/跳转时无声删掉筛选条件让用户猜发生了什么。
5. **旧页内语义退场。** 操作符与匹配口径（`contains` / `equals` / `notContains` / `empty` /
   `notEmpty`、多个条件 AND、显示文本匹配、原始文件行号）保留；页内范围、页内结果分页与
   `Showing N of M rows on this page` 的过渡话术随实现删除。旧持久化的 `rowFilters` 不
   自动迁移为 Find 状态；迁移或清理策略必须在实现时写明。

## Considered Options

- **保留三个入口，只修文案、布局和状态持久化**：改动最小，但首屏仍要用户分清三套语义，
  并继续维护页内/全文件两套范围；这次明确不走。
- **保留可见范围切换，默认全文件**：灵活，但仍需要解释、测试和持久化两种作用域；不是
  「一个模型」。
- **默认页内，需要时切全文件**：首屏最快，代价是重新引入今天「以为没命中，其实只在页内找」
  的误判。
- **按文件记住查询和 Only matching rows**：省去重新输入，但会把用户带回一个隐藏了部分行的
  视图；这次选择重开即完整文件。若未来要恢复查询，必须重新提出并配显式恢复入口。

## 后果

- 取代 [ADR-0040](./0040-parquet-page-filter.md) 的页内筛选与范围持久化部分；其操作符、显示
  文本匹配、原始行号语义继续有效。取代 [ADR-0044](./0044-parquet-whole-file-filter.md) 中
  「本页 / 全文件范围切换」部分；宿主全文件扫描与命中页机制保留。
- 界面、i18n、PRODUCT、README、GLOSSARY 与 UI 场景在实现时一起改口径。2026-12-23 已实现并改口径；
  在此之前本 ADR 只是方向，不能宣称页内筛选已经删除。
- 旧的「搜索/行号跳转清筛选」要从成文契约中移除；这是搜索与筛选共用一个模型后的必要修复，
  不是新的可选偏好。

## 实现记录（2026-12-23）

- **界面**：顶栏只有一个 `Find in data` 查询框，旁边可见列范围（全部 / 当前列 / 可见列）与
  `Only matching rows` 开关。高级条件不再常驻：顶栏 `Filter rules` 或列头漏斗按需展开规则面板
  （列 + 五个操作符 + AND chips），没有本页/全文件范围开关，也没有 "on this page" 计数。
- **两条行来源，一个可见模型**：没有规则时，开关使用当前查询完成后的全文件命中集合（在开关打开
  或查询/范围改变时防抖 300ms 发起搜索，可取消）；有规则时使用宿主 `parquetFilter` 规则扫描的真实
  行号。两者都按包含命中的原始文件页导航，表格只投影当前原始页里的命中行，页脚仍是原始文件行号。
  规则重新扫描期间与搜索进行中先不隐藏行，不为旧的页内结果保留过渡状态。
- **临时状态与迁移**：查询、开关、规则与规则面板都只存在组件实例里。`parquetUiState` 不再读写
  `rowFilters`；旧值被忽略，不是迁移成新 Find，下一次保存（或 Clear cache）就消失。同一文档自动
  重载会在内存中捕获规则（列消失的规则按已删除列丢弃），保留查询文字与开关并重算命中；打开另一文档、
  重进视图或 Clear cache 会清空查询、开关、规则与面板。布局、列宽、列选择、列范围仍按文件持久化。
- **不再静默清筛选**：带规则时，行号跳转或搜索首次命中若可能落在被规则隐藏的行上，清除规则、关闭
  Only matching rows、收起规则面板，并显示 `Row filters cleared to show the target row.` 消息。
  纯查询过滤时搜索跳转天然在命中集合内；清空查询会在触发清空的事件里顺手关闭开关。切换列范围仍会使
  旧查询结果失效并重新搜索。
- **代码落点**：`Parquet.tsx` 的瞬态 Find 状态与冲突回执；`useParquetSearch` 增加「当前查询已结束
  （包括零命中）」结果标记；`useParquetRowFilters` 只负责规则宿主扫描，新 `useParquetRowVisibility`
  统一规则/查询的命中页与显示投影；`ParquetTopBar.tsx`、`ParquetFilterBar.tsx`、`parquetPageFilter.ts`
  与 `ParquetChrome.less` 更新界面与纯函数；`parquetUiState.ts`、`useParquetFileOpen.ts` 更新持久化
  边界。`test/unit/parquet-page-filter.test.ts`、`parquet-ui-state.test.ts`、`handler-parquet-file-open.test.ts`
  与 UI 场景 `parquet-find-rules` / `parquet-find-only-matching-rows` / `parquet-find-transient` 覆盖
  规则、查询过滤、零命中、清缓存/重开与可见清除回执。i18n 十条 locale 把原 `findInFile`
  文案改为 Find in data，并同步新增 `Only matching rows`、`Filter rules`、清除回执与键盘提示。
