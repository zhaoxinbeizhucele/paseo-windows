import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { config, root } from './common.mjs';
import { prepareSource } from './prepare-source.mjs';

const source = resolve(process.argv[2] ?? '.upstream');
const plan = JSON.parse(readFileSync(resolve(root, 'plan.json'), 'utf8'));
const { patches, git } = prepareSource(source, plan);

// Expo evaluates native version codes even for a desktop-only web export.
// Personal desktop patch numbers can exceed native's 999-component limit.
const appConfigPath = resolve(source, 'packages/app/app.config.js');
const appConfig = readFileSync(appConfigPath, 'utf8');
const nativeVersionLine = 'const nativeReleaseVersion = getNativeReleaseVersion(pkg.version);';
if (appConfig.split(nativeVersionLine).length !== 2) throw new Error('Native version configuration changed; review required');
writeFileSync(appConfigPath, appConfig.replace(nativeVersionLine,
  `// Personal Windows build: native-only version codes retain the upstream version.\nconst nativeReleaseVersion = getNativeReleaseVersion(${JSON.stringify(plan.upstreamTag.slice(1))});`));

const builderPath = resolve(source, 'packages/desktop/electron-builder.yml');
let builder = readFileSync(builderPath, 'utf8');
const originalFeed = /publish:\r?\n  provider: github\r?\n  owner: getpaseo\r?\n  repo: paseo(?=\r?\n)/g;
if ([...builder.matchAll(originalFeed)].length !== 1) throw new Error('Upstream update feed changed; review required');
const [owner, repo] = config.repository.split('/');
builder = builder.replace(originalFeed, `publish:\n  provider: github\n  owner: ${owner}\n  repo: ${repo}`);
writeFileSync(builderPath, builder);

// Keep notifications/downloads inside Paseo; installation stays a user action.
const updaterPath = resolve(source, 'packages/desktop/src/features/auto-updater.ts');
let updater = readFileSync(updaterPath, 'utf8');
if (!updater.includes('autoUpdater.autoInstallOnAppQuit = false;')) {
  throw new Error('Upstream install behavior changed; review required');
}
mkdirSync(resolve(root, 'release'), { recursive: true });
const provenance = {
  ...plan,
  repository: config.repository,
  automationSha: process.env.GITHUB_SHA ?? 'local-preview',
  patches,
  buildRun: process.env.GITHUB_RUN_ID
    ? `https://github.com/${config.repository}/actions/runs/${process.env.GITHUB_RUN_ID}` : null,
};
writeFileSync(resolve(root, 'release/provenance.json'), `${JSON.stringify(provenance, null, 2)}\n`);
writeFileSync(resolve(root, 'release/applied-changes.patch'), git(['diff', '--binary', 'HEAD']).stdout);
writeFileSync(resolve(root, 'release/RELEASE-NOTES.md'), [
  `Paseo Windows ${plan.upstreamTag}，补丁修订 ${plan.revision}（应用版本 ${plan.version}）。`,
  '',
  `上游：[${plan.upstreamTag}](${plan.upstreamRelease})，源码提交 \`${plan.upstreamSha}\`。`,
  '',
  '包含 Windows 盘符链接修复 [#7711](https://github.com/getpaseo/paseo/pull/7711)。',
  '修复输入框按 PgUp/PgDn 时整个左侧栏横向偏移：将标题栏顶部缩放区域固定在容器左边界。',
  '桌面思考深度改用原生分段滑杆；Codex 的 Max、Ultra 分档显示。',
  'Pi 的 WS-CRS Speed 由主机原生提供。主机升级后停用独立的 paseo-pi-speed 插件，保留 ws-crs-transport 扩展。',
  '更新源为本仓库，保留 Paseo 的更新提示和手动安装行为。Windows 安装包为 x64。',
  '',
  '此为个人维护的非官方版本，安装包没有官方代码签名，Windows 可能显示未知发布者提示。',
  '自动验证包括文件链接回归测试、输入框翻页与侧栏位置的浏览器回归、类型检查、构建及 Windows 打包运行检查；真实会话点击和覆盖安装需要人工验收。',
  '',
  '首次使用：下载 Paseo-Setup-*.exe，保存工作后退出 Paseo，再运行安装包。后续使用应用内更新入口。',
  'upstream-source.zip + applied-changes.patch 提供本次构建的源码；SHA256SUMS.txt 提供文件校验。',
  '',
].join('\n'));
