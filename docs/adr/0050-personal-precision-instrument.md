# ADR-0050 收口为个人精密仪器：边界诚实与键盘关键路径

- 状态：已接受（2026-12-22，方向已定）；Stage 1 与 Stage 2 均已实现并验证（2026-12-23）
- 日期：2026-12-22
- 相关：[ADR-0023 交互与无障碍](./0023-interaction-and-a11y.md)、[ADR-0029 收窄到两个 viewer](./0029-narrow-to-two-viewers.md)、[审查记录](../reviews/2026-12-22-grill-trust-before-features.md)

## 背景

这个项目已经成长为一套有 47 篇 ADR、约 2.8 万行源码、多语言和多层闸门的工具，但它的主用户
始终是维护者本人：在 Windows 的 VS Code 里打开管线产出的本地 Parquet、JSONL 与大的 JSON
数组。此前的 PRODUCT 还把「少量外部用户」列为次要受众，于是出现了为泛用户增长服务的文案、
九套宿主 l10n bundle（实际一个调用都没有）、仍保留的 YAML/XML 提供者与图标主题、上游作者
的广告，以及已经过期的对外截图。

2026-12-22 的挑刺审阅还确认了另一种落差：对外说「关键路径全键盘可达」，实际 `Only selected`
的多选只存在于 Ctrl/Cmd/Shift 点击；隐藏列不渲染，键盘光标却仍按文件列数遍历。绿色闸门也
可能把假宿主的矛盾数据、缺少最低宿主 smoke 的发布重跑当作证明。

## 决定

1. **以个人精密仪器为唯一优化对象。** 维护者本人的真实数据工作流优先于外部 Adoption：
   Marketplace 增长、安装量、兼容更老宿主、为假想的外围用户加功能都不是成功标准。README
   仍可让偶然路过的读者看懂，但不再把「首次使用的外部用户」当作设计受众或验收目标。
2. **边界诚实高于好听。** README、package 描述、CHANGELOG 与 PRODUCT 不得比实际闸门与
   包内功能承诺得更多：
   - 不再一边写「只做两件事 / 没有可编辑面」，一边随包提供 YAML/XML 提供者、会替换文本的
     XML formatter 与图标主题；保留还是删除这些遗留物要单独决定，不能再含糊。
   - 三份 README 的广告/致谢、已删除功能的残留描述、Logo 与旧名字，以及「宿主本地化」这类
     空壳承诺，要在收口阶段对齐；不再出现中文读者看得到、英文读者看不到的广告。
   - 过期截图不能当现状证据；改变 UI 后必须重拍，假宿主 fixture 不能为不可能的数据形状背书。
3. **关键路径必须全键盘可达是硬要求，但不承诺 WCAG AA。** 先修 `Only selected` 的键盘多选、
   选中语义与隐藏列光标映射，并补回归断言；高密度版式保留，但在不影响密度的 chrome 上把
   9.5–10.5px 这类接近可读性下限的字阶调回可读。没有真实读屏验证，就不写「达标」。
4. **验收读真实接缝，发布重跑要含最低宿主。** 加真实宿主 + 真实 webview 的主路径集成测试
   （见 [ADR-0048](./0048-trustworthy-readings.md)）；假宿主数据与真实计数对齐；release 和
   tag 重跑必须包含最低 VS Code 版本的 smoke，不再让只在日常 CI 跑过的下限检查缺席发布；
   未绕开预检与 OIDC 的发布脚本不能长期留在 manifest 里。
5. **顺序是先可信，再加东西。** Stage 0 的数据保真与生命周期完成前，不新增格式、不扩 Viewer、
   不做新的泛产品承诺。Find in data 是已拍板的模型统一而不是新增能力，见
   [ADR-0049](./0049-find-in-data.md)。

## Considered Options

- **转型为面向外部的通用数据查看器**：要补更老宿主的兼容、真实宿主 l10n、端到端证据、
  上手引导与长期支持；与「一个人的数据工作」相比，成本结构和决策方式都会变。否决。
- **保持双轨，但分层写清承诺**：可保留现有用户面，代价是每个功能都要先定义支持等级，且现有
  文案矛盾必须先清理；在还没清理前，它和现状一样含混。否决。
- **直接定 WCAG 2.2 AA + 真实读屏验收**：更完整，但会显著改变密度与验收成本；本次只承诺
  键盘关键路径闭环，不声称 AA。留作将来另一次决定。
- **承认鼠标优先，不再承诺键盘可达**：最省实现，但当下已经出现隐藏列被键盘光标指向的
  路径问题，且维护者本人也使用键盘；否决。

## 后果

- PRODUCT 的 Users / Positioning 要改写成「个人精密仪器」口径；不再以外部用户与安装量衡量
  成功。是否继续发布 GitHub Release/VSIX 可以照旧，但不再做增长承诺。
- 三条待收口的方向不在本 ADR 里被偷定：`engines.vscode` 是否下调（ADR-0007 的理由来自已删除
  的 PDF/puppeteer 路径，需要按现存 API 与依赖重新论证）、YAML/XML 与图标主题的去留、宿主
  弹窗是补齐本地化还是删掉空壳 l10n。它们必须在实现/清理前逐项拍板，不能默默改或默默忘。
- 无障碍、证据闸门、文档与发布脚本的清理列入审查记录的 Stage 1–2；本 ADR 只定方向，不宣称
  这些代码已经改完。

## 实施进度（2026-12-23）

- **Stage 1 已落地**：ADR-0049 的单查询 Find in data、按需 Filter rules 与全文件 Only
  matching rows（规则/查询都不跨会话持久化，搜索或行号跳转与规则冲突时给可见清除回执）；
  Schema 多选 listbox 的 `Space`/`Shift+Space` 键盘闭环、`aria-selected`（picked）与
  `aria-current`（active）分离，表格键盘光标只遍历可见列；具名 `Column profile (i)` 按钮、
  可换行的画像头部与 11.5px 读数；Compare 去掉重复状态列，长值换行、全文 `title`、逐行复制，
  精确 null 计数/比例与区间仍逐项比较；值面板收起态常驻 `Show full value`；Expand all 弹层
  继承主题；窄窗德语底部动作行可换行。UI 场景从 120 增至 127。
- **Stage 2 已落地（2026-12-23）**：假宿主/协议的列画像 top-N、count、null/empty 统计与搜索
  计数/行数改为 fixture 真值投影，并新增回归断言；`verify:ui --docs` 从最终构建重拍全部文档
  截图。release workflow 在 `check:full` 后显式运行 `test:smoke:min`，`check:release` 固定
  要求该步骤；删除 manifest `publish` 本地后门，发布只走 OIDC workflow。宿主 l10n 空壳、YAML/
  XML 语言服务（含 XML 编辑格式化）与 Material 图标主题按 ADR-0051 删除，`image/logo.png`
  保留；宿主弹窗明确为英文，webview 十个 locale 目录保留。平台下限按当前依赖/API 重新审计后
  保留 `^1.125.0`（旧依赖理由已失效），README 三语、PRODUCT、GLOSSARY、release 文档、NOTICE、
  CHANGELOG、ADR 与审查记录已对齐。新增 `host-boundary.test.ts` 与 i18n 非空下限防止假绿。
- **仍未做**：没有；Stage 2 退出条件已满足。`smoke:min` 本机执行结果与最终闸门数字见审查记录
  Stage 2 实施后记。
