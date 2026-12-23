# 发布链路：受信发布配置清单

面向**只能由人完成**的步骤。仓库侧能自动检查的部分（图标、版本号格式、没有 `l10n`/`publish`
后门、工作流里的 OIDC 与最低宿主 smoke、tag 与 `package.json` 是否一致）已经做成
`pnpm check:release`，CI 在打 tag 后、打包前会跑一遍。这里只写浏览器里点出来的东西。

截止压力：**Azure DevOps 全局 PAT 于 2026-12-01 退役**。之后靠 PAT 发布的路子整体消失。

**如果来不及在截止前完成配置**，损失的是「CI 自动发布到 Marketplace」，不是「无法发布」——
见文末 [F. 来不及配置怎么办](#f-来不及配置怎么办)。这份清单目前处于**挂起**状态：需要在
一台已登录相关账号的机器上操作；过渡做法见 [manual-publish.md](./manual-publish.md)。

## 已经查过的现状（2026-11-06）

| 事实                                                | 怎么查的                                                  | 结论                                                                                                                           |
| --------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Marketplace 上没有 `GaussAA.office-viewer-plus`     | Gallery `extensionquery` API，`filterType: 7`             | 未发布过                                                                                                                       |
| 同一个查询能查到上游 `cweijan.vscode-office` v4.2.3 | 同上                                                      | 说明查询本身有效，上一条的"查不到"是有意义的                                                                                   |
| Open VSX 上没有 `GaussAA/office-viewer-plus`        | `GET https://open-vsx.org/api/GaussAA/office-viewer-plus` | 404                                                                                                                            |
| Open VSX 没有 `GaussAA` 命名空间                    | `GET https://open-vsx.org/api/GaussAA`                    | **400/404 才是缺失**；`200` 表示存在。不要用 `/api/namespace/<ns>` —— 该端点不存在，对 `cweijan` 也返回 404，是假阴性（见 B1） |
| 仓库里没有任何发布用 secret                         | `gh secret list`                                          | 空（符合设计：两边都不存 secret）                                                                                              |
| 仓库是**公开**的                                    | `gh repo view`                                            | 公开 —— Open VSX 的私有仓库注册码流程用不上                                                                                    |

所以这不是"把已有的 PAT 发布改成 OIDC"，而是**两个仓库的首次发布**。这降低了风险：
没有已存在的版本会被占用，首次失败也不会留下半个版本。

## A. VS Code Marketplace（OIDC 受信发布）

### A1. 确认 publisher `GaussAA` 存在

打开 <https://marketplace.visualstudio.com/manage>，用发布扩展的 Microsoft 账号登录。

- 左侧能看到 `GaussAA` → 直接进入 A2。
- 看不到 → 点 **Create publisher**，**ID 必须是 `GaussAA`**（与 `package.json` 的
  `publisher` 一致，创建后不可改），Name 可以随便填一个展示名。

**验证**：刷新后左侧列表出现 `GaussAA`。

### A2. 创建受信发布策略

在 publisher 页面 → **Trusted Publishing** → 展开 **Create**，填：

| 字段             | 值                 | 注意                                                |
| ---------------- | ------------------ | --------------------------------------------------- |
| Policy name      | `Release workflow` | 只是给人看的                                        |
| Repository owner | `GaussAA`          | 精确的 GitHub 登录名                                |
| Repository       | `vscode-office`    | 不带 owner                                          |
| Workflow         | `release.yml`      | `.github/workflows` 下的文件名                      |
| Environment      | **留空**           | 我们的 workflow 没有 `environment:`；填了就会对不上 |

点 **Create**。

**验证**：策略出现在列表里，五个字段与上表逐字一致。任何一处拼写错误都会让 token 交换被拒，
而错误信息只说"策略不匹配"。

> 私有仓库需要在创建策略后 **48 小时内**跑一次工作流完成激活；本仓库是公开的，没有这个限制。

### A3. 可选：确认没有残留 PAT

`gh secret list` 现在是空的，`release.yml` 也不引用 `VSCE_PAT`。这一项由 `check:release`
自动拦（会屏蔽注释后再匹配，避免命中文件里解释 PAT 退役的说明文字）。

## B. Open VSX（trusted publishing）

### B1. 建命名空间并拿到所有权

`ovsx` 用 `package.json` 的 `publisher` 作为命名空间，所以命名空间必须叫 `GaussAA`。

1. 用 Eclipse 账号登录 <https://open-vsx.org>。
2. 用访问令牌创建命名空间（令牌在 <https://open-vsx.org/user-settings/tokens>）：

   ```bash
   npx ovsx create-namespace GaussAA --pat <token>
   ```

3. **主张所有权**。只建命名空间不会给你独占发布权——按
   [Namespace Access](https://github.com/eclipse/openvsx/wiki/Namespace-Access) 的流程提出主张。

**验证**：`curl -s -o /dev/null -w '%{http_code}' https://open-vsx.org/api/GaussAA` 返回 `200`
（返回体里 `verified` 为 `true`、`extensions` 为空即「命名空间已就绪、尚无扩展」）。

> `/api/namespace/cweijan`（一个确定存在、有 6 个扩展的命名空间）同样返回 404，所以它永远
> 报「缺失」，是假阴性。正确路径是 `/api/<namespace>`。

### B2. 注册受信发布者

打开 <https://open-vsx.org/user-settings/trusted-publishers>，为命名空间 `GaussAA` 注册：

- **仓库**：`GaussAA/vscode-office`
- **工作流**：`release.yml`

**验证**：条目出现在 trusted publishers 列表。

> **公开仓库**（我们）不需要注册码。私有仓库会在注册时给一个 7 天有效的一次性
> `--registrationCode`，首次发布时通过 `OVSX_REGISTRATION_CODE` 传入；后续不再需要。

## B3. 打开自动发布的开关

配置完成前，工作流的两个发布步骤是**关着的**：tag 只会跑闸门、打包、上传 artifact，不会去
碰任何 registry。这样 tag 不会因为"还没配置"而变红 —— 红色只代表真的出问题。

两个 registry 都配置好之后，开这个开关，tag 才会自动发布：

```bash
gh variable set PUBLISH_ENABLED --repo GaussAA/vscode-office --body true
```

想临时关掉就把变量删掉（`gh variable delete PUBLISH_ENABLED --repo GaussAA/vscode-office`）。
`workflow_dispatch` 的两个输入不受这个开关约束 —— 补发某一次失败的那一半时仍然可以直接勾选。

## C. 首次真实发布

### C1. 本地预检

```bash
pnpm check:release -- --tag=v4.4.2
```

（`check:release` 不带 `--tag` 时跳过 tag 比对。）

### C2. 打 tag

先确认 `package.json` 的 `version` 与 tag 一致——`check:release` 会在 CI 里再比一次。

```bash
git tag v4.4.2
git push origin v4.4.2
```

### C3. 看两条发布步骤

`Release` 工作流会依次：跑 `check:full` → `test:smoke:min`（最低支持 VS Code）→
`check:release` → 打包 → 传 artifact → Marketplace（`vsce publish --oidc`）→ Open VSX
（`ovsx publish --trusted-publishing`）。

**验证**（两个都要）：

```bash
# 应该返回一个 hit，版本是 4.4.2
curl -s -X POST 'https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery' \
  -H 'Accept: application/json;api-version=7.2-preview.1' -H 'Content-Type: application/json' \
  --data '{"filters":[{"criteria":[{"filterType":7,"value":"GaussAA.office-viewer-plus"}],"pageNumber":1,"pageSize":1}],"assetTypes":[],"flags":914}'

# 应该返回 200 和版本号
curl -s https://open-vsx.org/api/GaussAA/office-viewer-plus | head -c 200
```

## D. 一半成功怎么办

版本号不能被复用，所以"Marketplace 成功、Open VSX 失败"之后重跑整个 job 会卡在 Marketplace
的 _already exists_。为此 `workflow_dispatch` 提供了两个开关：

**Actions → Release → Run workflow**，把 `publish_marketplace` 取消勾选、`publish_openvsx` 保持勾选，
用**同一个 tag** 重跑。

反过来（Open VSX 成功、Marketplace 失败）同理，勾选相反的那个。

> 前提是 workflow 跑在 tag 上。`workflow_dispatch` 从 `main` 触发时，`github.ref` 不是 tag，
> 两个 `if` 都退化成"看输入"。所以恢复时必须**在 tag 上**重新 dispatch：
> `gh workflow run release.yml --ref v4.4.2`。

## E. 哪些是自动的，哪些只能人做

| 项目                                                                          | 谁负责          |
| ----------------------------------------------------------------------------- | --------------- |
| 图标是 PNG 且 ≥128px                                                          | `check:release` |
| `version` 是 `major.minor.patch`（Marketplace 不接受 semver 预发布后缀）      | `check:release` |
| tag 与 `version` 一致                                                         | `check:release` |
| `README` / `LICENSE` / `CHANGELOG` 存在、`license` 字段存在                   | `check:release` |
| `CHANGELOG.md` 里有与 `version` 对应的、带日期的 `## [x.y.z] - YYYY-MM-DD` 段 | `check:release` |
| 没有 `l10n` 宿主空壳，也没有 `package.json.scripts.publish` 本地后门          | `check:release` |
| 工作流有 `id-token: write`、`--oidc`、`--trusted-publishing`，且不引用 PAT    | `check:release` |
| 工作流重跑 `test:smoke:min`，不只依赖 main 的历史结果                         | `check:release` |
| **Marketplace 受信策略存在且字段匹配**                                        | 人（A2）        |
| **Open VSX 命名空间存在、已主张所有权**                                       | 人（B1）        |
| **Open VSX 受信发布者已注册**                                                 | 人（B2）        |

最后三项无法在仓库里验证——需要登录态。它们的失败信息分别是
"trusted publishing policy not found"（Marketplace）和 "no matching trusted publisher"（Open VSX），
两种都只会在打 tag 之后才出现，所以 A2/B1/B2 务必在 C2 之前完成。

## F. 来不及配置怎么办

截止日期只影响**一条**路径，值得说清楚，免得把 2026-12-01 理解成"之后就不能发布了"。

| 路径                                 | 2026-12-01 之后                                                |
| ------------------------------------ | -------------------------------------------------------------- |
| `vsce publish` + PAT（本地或 CI）    | **失效** —— Marketplace 的认证就是 Azure DevOps，全局 PAT 退役 |
| `vsce publish --oidc`（本仓库的 CI） | 可用，前提是 A2 配好                                           |
| **手动上传 vsix**                    | **仍然可用** —— 浏览器会话，不涉及 PAT                         |

手动上传的操作：本地 `pnpm run package`，打开
<https://marketplace.visualstudio.com/manage>，在扩展页面选择上传 vsix。代价是每次发布都要人做，
且拿不到 CI 的 `check:full` 作为发布前的闸门（本地得自己跑一遍）。

**Open VSX 完全不受这个日期影响**：它用 Eclipse 账号和 Open VSX 自己的访问令牌，与 Azure DevOps
无关。所以 B1/B2 可以慢慢来，只有 Marketplace 的 A2 有真实的时间压力。

结论：即使挂起到截止日之后，也只是"每次发布手动上传"，不会失去发布能力。

## G. 实测记录：第一次真正跑通时踩的三个坑

2026-11-11，两个注册表第一次都走 trusted publishing 发到了同一个版本（6.4.6），过程中踩了三处，
都写在这里，因为每一个都会以「看起来像配置坏了」的形式出现。

### G1. 删掉的版本会被永久占用，不能重发

`6.4.5` 曾在 Open VSX 上发布过又被删除。再发同一个版本号时得到的是：

```
❌ Extension GaussAA.office-viewer-plus 6.4.5 is already published and was removed.
   Extension versions are immutable, so this version's identity stays permanently
   reserved and cannot be republished.
```

注意此时 `GET /api/GaussAA/office-viewer-plus` 是 **200**、`allVersions` 里却没有 6.4.5 ——
**墓碑不出现在版本列表里**，只看列表会以为版本号还空着。唯一可行的补救是**升版本号重发**
（我们发了 6.4.6，代码与 6.4.5 相同），或者请 Open VSX 管理员 purge。

**推论**：任何一次「发布成功后又在网页上删除」都会烧掉一个版本号。想撤回，用
`ovsx unpublish <ns>.<name>@<version>` 之前先确认这是最后手段。

> 本次实测：6.4.6 在 Open VSX 上约 **1 分钟**可见（latest 从 6.4.3 变为 6.4.6），
> 在 Marketplace 上约 **6 分钟**（gallery API 才把 6.4.6 列出来）。发布步骤 success 之后别马上断言失败——
> 两个注册表都有传播延迟，Open VSX 还会先经历一段「已发布但 404」。

### G2. 受信发布者的三个字段必须逐字匹配

`repository` = `GaussAA/vscode-office`，`workflow file` = **`release.yml`**（只是文件名），
`environment` **留空**（job 里没有 `environment:`；填了就必须两边同时加，否则永远匹配不上）。

成功时日志里先出现这一行，之后才是上传：

```
🔐  Trusted publishing token issued for GaussAA.office-viewer-plus, expires at ...
```

**看到这一行就说明登记是对的**，后续失败与 trusted publishing 无关 —— 分清这点能省掉一次
「把配置改坏」的排查。

### G3. 发布顺序：严格的那个先发

两个注册表都不可撤回，所以顺序的唯一标准是**失败时烧掉几个版本号**。

Marketplace 是验证更严的一方（6.4.4 就因为图标「太相似」被它拒了，同样的包 Open VSX 照收），
也就会更早失败：

| 顺序               | 失败位置    | 代价                                                                                     |
| ------------------ | ----------- | ---------------------------------------------------------------------------------------- |
| **Marketplace 先** | Marketplace | 什么都没发出去，改完重试同一个版本号即可                                                 |
| Marketplace 先     | Open VSX    | 两个都烧了，必须升版本 —— 但只在 Marketplace 已接受、Open VSX 才出问题时发生             |
| Open VSX 先        | Open VSX    | 无损失，可重试                                                                           |
| Open VSX 先        | Marketplace | Open VSX 已发出、Marketplace 被拒 → 一边有 6.4.6、一边没有，且版本号在 Open VSX 上已用掉 |

所以工作流按 **Marketplace → Open VSX** 的顺序执行（`.github/workflows/release.yml`），
让最可能被拒的一步先跑。补发其中一半时用 `workflow_dispatch` 的两个输入分别控制，不要重跑整个
job —— 已成功的注册表会因为「版本号已被占用」而红。

## 参考

- [Publishing Extensions — Secure automated publishing](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#secure-automated-publishing-to-visual-studio-marketplace)
- [`vscode-vsce` — Trusted publishing](https://github.com/microsoft/vscode-vsce#trusted-publishing)
- [`ovsx` CLI — Trusted Publishing](https://github.com/eclipse-openvsx/openvsx/blob/master/cli/README.md)
- [Azure DevOps 全局 PAT 退役公告](https://devblogs.microsoft.com/devops/retirement-of-global-personal-access-tokens-in-azure-devops/)
