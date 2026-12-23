# Paseo Windows 个人补丁构建

每天从 [getpaseo/paseo](https://github.com/getpaseo/paseo) 的最新正式版取源码，应用个人补丁并构建 Windows x64 安装包。Android 使用官方客户端，不再构建个人 APK。

当前补丁：

- 桌面输入框的思考深度入口复用手机原生分段滑杆：拖动预览，松手切换；无序选项保留列表。Codex 的 Max 与 Ultra 分为两档。

- Pi 的 Speed 由 daemon 通过原生选项提供，Agent 配置、草稿和会话共用同一入口。仅限 `ws-crs/` 下的 `gpt-6.3-astra`、`gpt-6.1-terra`（Normal / Fast）及 `gpt-6.2-sol`、`gpt-6.2-astra`（另有 Ultrafast）。沿用配置中的 `service_tier` 和旧会话的分模型选择；按配置新建或委派时携带该选项。会话中切换从下一次请求生效。

Windows 盘符链接和侧栏翻页偏移已由上游修复，本仓只保留回归测试。

## 使用

Pi 档位需要更新运行 Pi 的主机 daemon，不能只换客户端。更新后请停用或卸载独立的 `paseo-pi-speed`，避免重复入口；保留 Pi 的 `ws-crs-transport` 扩展，由它在请求前读取会话记录并写入 `service_tier`（Normal 为 `default`，Fast 为 `priority`，Ultrafast 为 `ultrafast`）。实际档位由上游决定。

从本仓库 [Releases](https://github.com/zhaoxinbeizhucele/paseo-windows/releases/latest) 下载 `Paseo-Setup-*-x64.exe`。保存工作、正常退出 Paseo 后运行安装包。保留原有 Paseo 应用标识和用户数据目录，便于覆盖安装；首次覆盖安装和真实会话点击仍需人工验收。

后续使用 Paseo 自带更新入口。打包时更新源改为本仓库，应用继续提示更新、下载更新，由用户决定安装。安装包没有官方代码签名，Windows 可能显示未知发布者提示。

每次成功发布后，也会在本仓库的“Paseo Windows 更新提醒”issue 中通知并提及仓库拥有者，附上下载链接。GitHub 收件箱可查看；是否收到邮件或手机推送取决于用户的 GitHub 通知设置。关闭该 issue 可停用此渠道，应用内提示继续保留。

## 同步和发布

- 每天北京时间 09:23 检查最新官方稳定版，GitHub 调度可能延迟；也可手动运行 Actions。
- 每次规划都重新查询官方最新稳定版，只在本次构建内固定标签和提交 SHA。若上游变化导致补丁冲突，构建失败并保留上一个已发布版本，不自动退回旧源码或跳过未适配补丁。
- 仅在缺少对应个人版本时构建；不会追踪上游 main 或 beta。
- 每次从稳定标签解析出的固定提交检出干净源码，再应用仓库内的固定补丁。不依赖持续累积的合并分支。
- 补丁已完整进入上游时自动跳过；补丁冲突、测试、类型检查、构建、打包运行检查或更新元数据验证失败时停止发布。
- 只发布完整、校验通过的安装包及 `latest.yml`、blockmap、源码、差异和构建出处；构建过程没有生产凭据，不会操作用户机器。
- 使用 GitHub Actions 默认 `GITHUB_TOKEN`，无需个人 Token 或 npm 发布权限。

版本号使用 `MAJOR.MINOR.(PATCH * 100 + revision)`，例如官方 `0.15.3` 的修订 1 为 `0.15.301`。这是有效的稳定版号，保证同一上游版本增加补丁及上游升级时，应用更新器都能正确比较版本。每次修改补丁或重新发布同一上游版本，必须增加 `config.json` 的 revision（1–99）。GitHub Release 正文记录对应的官方版本。

GitHub Actions 失败会保留运行记录和诊断文件。定时工作流每 30 天记录一次上游检查状态，防止公开仓库因 60 天无活动被 GitHub 自动停用调度。应用内更新提醒从首次安装本仓库版本后生效。

## 维护补丁

把规则、状态处理和测试放在独立文件里，官方文件只保留必要的调用。优先用官方接口，避免依赖构造参数顺序、无关的 import 或私有字段排列。不要为绕过冲突放宽 `git apply` 校验。

- Pi 档位的接入点在 `patches/pi-profile-speed.patch`；实现与测试在 [patches/pi-speed/](patches/pi-speed/)，按上游目录组织。改模型和档位时只改 [service-tier.ts](patches/pi-speed/packages/server/src/server/agent/providers/pi/service-tier.ts) 与对应测试，另核对主机的 `ws-crs-transport`。
- `config.json` 中的 `overlay` 只新增文件，不覆盖上游同名文件；每个文件的哈希和内容分别进入构建出处和发布差异。维护接入点时，在前一可用版和目标版上验证同一份补丁，并核对每处定位上下文能唯一匹配。

## 本地检查与追溯

`npm test` 检查版本顺序及输入边界，无需安装依赖。`node scripts/plan.mjs` 解析官方最新稳定版；`.upstream` 中须检出 plan.json 指定的提交，然后运行 `node scripts/prepare.mjs .upstream`。

**本地验证 / CI 顺序**：运行上游文件链接回归前，先在 `.upstream` 安装依赖并执行 `npm run build:protocol`，再到 `.upstream/packages/app` 运行 [Windows 工作流](.github/workflows/windows.yml) 中的 Vitest 命令。`@getpaseo/protocol/link-classification` 导出指向生成的 `dist` 文件；报模块不存在时先查构建顺序。浏览器回归还需先构建 Server 和 CLI（测试结束时使用 CLI 关闭隔离 daemon）。此步骤不影响本仓库的 `npm test`。

安装包的 `SHA256SUMS.txt` 可用于校验；`provenance.json` 记录上游提交、补丁哈希和 Actions 运行。`upstream-source.zip` 解压后应用 `applied-changes.patch` 即为修改后的构建源码；上游许可保留在源码归档内。

官方合并并发布修复后，可以撤掉相应补丁；恢复官方更新源需安装官方包，不会在后台自动切换。
