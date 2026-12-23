# ADR-0051 Stage 2 收口：删遗留编辑面、英文宿主弹窗与重审平台下限

- 状态：已接受并实现（2026-12-23）
- 日期：2026-12-23
- 相关：[ADR-0007 平台下限 1.125](./0007-platform-floor-1-125.md)、[ADR-0010 功能边界](./0010-feature-boundary.md)、[ADR-0015 三种格式](./0015-narrow-to-three-viewers.md)、[ADR-0029 两个 viewer](./0029-narrow-to-two-viewers.md)、[ADR-0050 个人精密仪器](./0050-personal-precision-instrument.md)、[Stage 2 审查清单](../reviews/2026-12-22-grill-trust-before-features.md)

## 背景

[ADR-0050](./0050-personal-precision-instrument.md) 把产品收口为维护者自己的个人精密仪器，并要求
边界诚实：README 与 PRODUCT 说的随包能力必须与 manifest、运行时和闸门一致。审查发现三处仍在漂移：
包内仍注册 YAML 大纲/导航与 XML 格式化（XML 还是会改写文本的编辑面），还贡献 Material 图标主题；
`l10n/` 与 `package.json.l10n` 没有任何真实 `i18n()` 调用，配套测试对空集合也能绿；
`scripts.publish` 用 `vsce publish && ovsx publish` 绕过 OIDC 与 release 预检，而 release 重跑没有
最低宿主 smoke。

平台下限 `^1.125.0` 的理由来自 [ADR-0007](./0007-platform-floor-1-125.md) 的
`puppeteer-core@25` 与 `file-type@22` 运行时依赖。那两条依赖已经不再出现在 `dependencies` 中
（`puppeteer-core` 只是构建/测试的 devDependency；`file-type` 已删除），旧论证失效，不能继续拿它
顶着下限。需要按当前依赖与 API 事实重新决定，而不是默默沿用。

## 决定

1. **删除 YAML/XML 语言服务与图标主题，而不是把它们继续列为随包工具。** 删除
   `src/provider/yaml/**`、`src/provider/xml/**`、`src/service/icon/**`、`icons/**`、`theme/**`，
   以及运行时依赖 `yaml`、`xml-formatter`；manifest 删除 `contributes.iconThemes`；`extension.ts`
   与 `ReactApp` 不再初始化或传入图标配置。`image/logo.png` 是当前扩展图标，不是图标主题，保留。
   XML formatter 属于会修改文档的编辑路径，与两个只读 Viewer 的承诺冲突；YAML/XML 与图标主题
   交还 VS Code 和用户已有的扩展。UI 未使用运行时图标映射，删除不会改变已定截图中的界面。
2. **宿主弹窗保持英文，删除没有实际调用的 `l10n` 空壳。** 删除 `l10n/**`、`package.json.l10n`
   与 `src/common/global.ts` 的 `i18n()` 辅助及 `vscode.l10n` 路径；宿主侧字符串（清缓存、
   另存失败、重载提示等）仍为英文。webview 有自己的十个 locale 目录，不受影响。不再在 PRODUCT、
   README 或 release 文档里声称宿主侧本地化。若将来真要做宿主 l10n，必须连同真实调用、每个
   用户可见宿主字符串与回归断言重新提出，不能只恢复一个空 bundle。
3. **重新审计后保留平台下限 `^1.125.0`。** 删掉 yaml/xml-formatter 后，仍声明 `engines.node` 的
   运行时依赖只有 `@ant-design/icons`（>=8）、`marked`（>=20）、`react`（>=0.10）；VS Code 1.100
   的宿主 Node 20.18.1 也能满足它们，因此旧的“依赖挡住 1.100”已不是保留 1.125 的理由。但
   `engines.vscode` 与 `@types/vscode ~1.125.0`、`@types/node ^24`、ES2024 及 `smoke-min = 1.125.0`
   是同一套只实测过的最低基线；按 ADR-0050，更老宿主不是成功标准，下调只会引入另一套未测试的
   API/类型面，不给维护者增加能力。**决定：保留 `^1.125.0`，理由是“这是唯一被执行的基线且与
   类型一致”，不是旧依赖事实。** 1.100 是否可编译/运行不作为承诺；要下调须另立 ADR 并真正跑
   该宿主的 smoke。
4. **发布只留一条 OIDC 路径。** 删除 `package.json.scripts.publish`（不再有本地双 registry 快捷
   脚本）。`.github/workflows/release.yml` 在 `check:full` 后显式运行 `pnpm test:smoke:min`，再
   做 `check:release --tag=`、打包、OIDC 发布与 GitHub Release。`scripts/check-release.mjs` 拒绝
   `l10n`/`publish` 重新出现，并要求 release workflow 真的含有 `test:smoke:min`。main CI 与
   release workflow 都执行稳定宿主与最低宿主 smoke。
5. **防止“空集合绿色”的断言。** webview i18n parity 测试保留真实 `$t` 调用扫描并加英文目录与
   调用点的下限；新的宿主边界测试断言 `l10n/`、`package.json.l10n`、宿主 `i18n()` /
   `vscode.l10n` 调用及已删除的依赖/贡献不再出现。
6. **假宿主与截图同批收口。** UI 假宿主的列画像 top-N/count、null/empty 统计与搜索总数/行数由
   fixture 的真实内容推导，不再按列下标造数；新增回归断言；在最终构建上 `verify:ui --docs`
   重拍全部文档截图，过期图不再作为证据引用。真实宿主 smoke 固定包含激活、host cache 与
   dataTrust 三个 suite。

## Consequences

- 扩展的随包面只剩两个只读 Viewer（Parquet、JSONL/NDJSON）与命令式只读 JSON 检查器，加清缓存
  命令；没有 YAML/XML 语言服务、XML 编辑、图标主题或宿主 l10n bundle。README/PRODUCT 的
  “只做两件事”在此之后才是真的。
- 用户若需要 YAML 大纲、XML 格式化或 Material 图标，继续用 VS Code/其他扩展；本扩展不覆盖。
- 包少两个运行时依赖和一组资源，`pnpm-lock.yaml` 同步；`check-baseline` 仍断言运行时依赖的
  Node 要求被最低宿主满足（当前为 3 个有 `engines.node` 声明的依赖）。
- 英文宿主弹窗是明确契约；中文 webview 依然完整。l10n 空壳及其假绿测试被替换为防回归断言。
- release 会在 tag 上跑两次真实宿主（stable + 1.125.0）；本地 `check:full` 仍只跑 stable，
  最低宿主由 CI 和 release 的显式步骤保证。没有 manifest `publish` 后门。
- 平台下限仍为 1.125；未来若需要下调，必须按本 ADR 的审计格式重新论证并执行该下限。

## 验证记录（2026-12-23）

- `pnpm check`：format、lint 0/0、baseline、typecheck、self-test 与 **814 单测**全过；
  `scripts/check-release.mjs` 对 7.5.0 通过；`pnpm build` 与 `check-bundled-imports` 通过。
- 真实宿主：`pnpm test:smoke` 在 stable 1.151.1 **13 passing**；`pnpm test:smoke:min` 在
  VS Code **1.125.0 13 passing**。release.yml 会在 tag 上重跑最低宿主，CI main.yml 也跑两者。
- UI：`pnpm verify:ui --workers=2` **129/129**；`verify:ui --docs --workers=2` 129/129 并重拍
  9 张文档图；`verify:perf` **14/14**。默认 4 worker 在本机负载下曾只有 3 个 frame-gap
  场景超时（无功能断言失败），2 worker 重跑通过，未改 ceiling/retry。
- 假宿主新增 `stats.parquet` 真实 missing/partial 数据、top-N/count/搜索计数回归断言与
  `ui-harness-parquet-host.test.ts`；`verify:ui` 场景从 127 增至 129。
