# Paseo Personal for Android

## 触发与产物

- 手动运行 **Patched Android APK**：固定 `getpaseo/paseo v0.19.1` / `a9a803be528e84971cfd31ea960f9bd9c1ee2c6d`，读取选定维护提交的 `config.json` 和补丁。
- 自动跟随同仓 `main` 的 **Patched Windows release**：仅在完整运行成功、且 `publish` 确实成功时构建。按来源运行 ID 下载 `release-plan`，检出该次 Windows 维护提交，使用其上游 SHA、revision、补丁和相同版本。定时无更新、Windows 失败或被取消均不触发实际构建。Android 不通过触发发布事件联动，也不是 Windows 发布的依赖。
- rev 6 示例：`Paseo-Personal-0.19.106-android-arm64-unsigned.apk`、`SHA256SUMS.txt`、`provenance.json`、`apk-inspection.txt`。只作为 Actions artifact 保留 14 天；不写 GitHub Release、不上传到应用商店。Artifact 访问和可见性由仓库权限决定，不视为私密存储。
- APK 是 **release 构建但未签名，不能直接安装**。仅构建 `arm64-v8a`（不支持 32 位设备；不保证非 ARM 模拟器可运行）。Android 入口按上游 `build:apk:arm64` 使用 app 依赖构建、Expo prebuild、Gradle `assembleRelease`，但不用诊断 dogfood 模式、EAS 或清单模板里的 debug 签名。没有 EAS/FCM 配置，不提供远程推送；配对 QR 和原生相机插件仍保留，实际连通待真机验证。

## 共存与更新

- Android 启动器名称 `Paseo Personal`，应用 ID `sh.paseo.personal`，链接 `paseo-personal://`；不接管官方 `sh.paseo` / `paseo://` 或 HTTPS App Links。最终 APK 逐项检查 Manifest 的 scheme 与 provider authority，provider 必须以 `sh.paseo.personal.` 开头且互不重复。共享的 Android 库命名空间不是应用 ID。
- `versionName` 沿用 Windows 编码的版本。`versionCode = (MAJOR × 1,000,000 + MINOR × 1,000 + PATCH) × 100 + revision`，rev 6 为 `1900106`。minor/patch 必须在 `0..999` 且仍符合 Windows 版本限制，revision `1..99`，结果不超 `2100000000`。只在上游稳定版本前进时才可重置 revision；同一上游交付新 APK 时必须递增 revision。重跑同一版本产生同一个 code，不是新更新；手动重建老版也不可覆盖已签发的新版。更新手动 pin 前，用对应 Windows 计划确认 tag、SHA 和版本，不用 `latest` 猜测。
- 覆盖安装要求相同应用 ID、持续使用同一可信发布证书，并分发严格递增的 `versionCode`。官方签名不能替代个人签名，debug key 也不能当发布 key。没有 Android 自动更新源或自动安装。

## 本地复验（Linux 或已有工具的隔离环境）

需要 Node 22、JDK 17、Android API 36、Build-Tools 36.0.0、NDK 27.1.12297006、CMake 3.30.5，以及已获授权使用的 Android SDK。下面在维护仓根目录执行，参数 `SOURCE`、`SCRATCH` 使用绝对路径，`SOURCE` 必须是已按计划 SHA 检出的干净、可写、一次性上游 checkout。不要用主仓或现有工作中的 checkout。

```bash
node --test scripts/common.test.mjs android/build.test.mjs
node android/build.mjs plan "$SCRATCH/plan.json"  # 或追加从 Windows 运行取出的 plan.json 作为输入
node android/build.mjs prepare "$SOURCE" "$SCRATCH/plan.json" "$SCRATCH/out"
(cd "$SOURCE" && LEFTHOOK=0 ELECTRON_SKIP_BINARY_DOWNLOAD=1 node scripts/npm-retry.mjs ci && npm run build:app-deps)
(cd "$SOURCE/packages/app" && CI=1 EXPO_NO_TELEMETRY=1 npx --no-install expo prebuild --platform android --no-install --template expo-template-bare-minimum@57.0.36)
node android/build.mjs unsigned-gradle "$SOURCE/packages/app/android/app/build.gradle"
(cd "$SOURCE/packages/app/android" && ./gradlew :app:assembleRelease --no-daemon --max-workers=2 -Dorg.gradle.parallel=false \
  -PreactNativeArchitectures=arm64-v8a)
node android/build.mjs collect "$SOURCE/packages/app/android/app/build/outputs/apk/release/app-release-unsigned.apk" \
  "$SCRATCH/plan.json" "$SCRATCH/out" "$ANDROID_HOME/build-tools/36.0.0"
(cd "$SCRATCH/out" && sha256sum --check SHA256SUMS.txt)
```

APK 是验收依据，Expo 配置/生成 Manifest 不是最终合并结果。`collect` 要求实际包名、标签、版号、arm64、非 debug、私有 scheme/authority 和 ZIP 对齐通过，并要求 `apksigner` 明确判定 unsigned；普通工具错误不当成成功。升级 Expo / RN 时若锚点、Android SDK 或模板变化，先更新预构建适配并验收，不放宽检查。

## 签名边界（本流程不签名）

如以后授权出可安装版本，先在独立可信环境审阅指定构建 run、provenance 和 SHA256；该环境只接受 APK 及校验资料，不检出/运行上游、npm 或 Gradle，也不使用构建机、工作区或缓存。可信环境以已安装的 Android Build-Tools 操作，密钥由保管方在环境外受控保存、备份并持续使用，凭据不进 GitHub 构建、项目或日志。示意命令（未在本任务执行）：

```bash
sha256sum --check SHA256SUMS.txt
zipalign -P 16 -f 4 "$UNSIGNED_APK" "$ALIGNED_APK"
apksigner sign --ks "$KEYSTORE_PATH" --out "$SIGNED_APK" "$ALIGNED_APK"
apksigner verify --verbose --print-certs "$SIGNED_APK"
zipalign -c -P 16 4 "$SIGNED_APK"
sha256sum "$SIGNED_APK"
```

由 `apksigner` 交互获取口令，禁止明文参数或日志；对照签名证书 SHA-256 指纹与既有个人版，再由人工验收官方与个人版共存、`paseo-personal://` 唤起和同证书高版本覆盖安装。首次发行应固定该指纹并保管好签名密钥，丢失后不能普通覆盖更新。签名后对最终 APK 重新生成 SHA256，禁止再改 ZIP 内容。
