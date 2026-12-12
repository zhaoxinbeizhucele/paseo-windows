import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildVersion, config, outputs } from '../scripts/common.mjs';
import { prepareSource } from '../scripts/prepare-source.mjs';

const applicationId = 'sh.paseo.personal';
const appName = 'Paseo Personal';
const scheme = 'paseo-personal';
const abi = 'arm64-v8a';
const upstreamTag = 'v0.19.1';
const upstreamSha = 'a9a803be528e84971cfd31ea960f9bd9c1ee2c6d';
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const writeJson = (path, data) => writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);

export function versionCode(tag, revision) {
  buildVersion(tag, revision);
  const [major, minor, patch] = tag.slice(1).split('.').map(Number);
  const code = (((major * 1000) + minor) * 1000 + patch) * 100 + revision;
  if (minor > 999 || patch > 999 || code > 2_100_000_000) {
    throw new Error('Android versionCode exceeds component or platform limits');
  }
  return code;
}

export function androidPlan(windows) {
  const input = windows ?? {
    upstream: config.upstream,
    upstreamTag,
    upstreamSha,
    revision: config.revision,
    version: buildVersion(upstreamTag, config.revision),
  };
  const { upstream, upstreamTag: tag, upstreamSha: sha, revision, version } = input;
  if (upstream !== config.upstream || revision !== config.revision ||
      !/^[0-9a-f]{40}$/.test(sha) || (tag === upstreamTag && sha !== upstreamSha) ||
      version !== buildVersion(tag, revision) || (windows && windows.tag !== `v${version}`)) {
    throw new Error('Android plan does not match the pinned upstream, maintenance config or Windows version');
  }
  return { upstream, upstreamTag: tag, upstreamSha: sha, revision, version, tag: `v${version}`,
    versionCode: versionCode(tag, revision), applicationId, appName, scheme };
}

function replaceOnce(text, before, after) {
  const count = typeof before === 'string' ? text.split(before).length - 1
    : [...text.matchAll(new RegExp(before.source, `${before.flags}g`))].length;
  if (count !== 1) throw new Error(`Upstream changed; expected one ${before}`);
  return text.replace(before, typeof after === 'function' ? after : () => after);
}

export function personalConfig(text, plan) {
  const replacements = [
    ['const variant = variants[appVariant] ?? variants.production;',
      `const variant = { name: ${JSON.stringify(appName)}, packageId: ${JSON.stringify(applicationId)} };`],
    ['const nativeReleaseVersion = getNativeReleaseVersion(pkg.version);',
      `const nativeReleaseVersion = { ...getNativeReleaseVersion(${JSON.stringify(plan.upstreamTag.slice(1))}), appVersion: pkg.version, androidVersionCode: ${plan.versionCode} };`],
    [/    slug: "voice-mobile",/, `    slug: ${JSON.stringify(scheme)},`],
    [/    scheme: "paseo",/, `    scheme: ${JSON.stringify(scheme)},`],
    [/      eas: \{\r?\n        projectId: "[0-9a-f-]+",\r?\n      \},\r?\n/, ''],
    [/    owner: "getpaseo",\r?\n/, ''],
  ];
  return replacements.reduce((config, [before, after]) => replaceOnce(config, before, after), text);
}

export function unsignedGradle(text) {
  // Expo prebuild signs release with the template debug config by default.
  const release = /(\brelease[ \t]*\{\r?\n(?:[ \t]*\/\/[^\r\n]*\r?\n)*[ \t]*)signingConfig signingConfigs\.debug\b/;
  return replaceOnce(text, release, (_, prefix) => `${prefix}signingConfig null`);
}

export function verifyManifest(badging, manifest, plan) {
  const match = /^package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'/m.exec(badging);
  if (!match || match[1] !== applicationId || match[2] !== String(plan.versionCode) || match[3] !== plan.version ||
      !badging.split(/\r?\n/).includes(`application-label:'${appName}'`) ||
      !new RegExp(`^native-code: '${abi}'[ \\t\\r]*$`, 'm').test(badging) || /^application-debuggable\b/m.test(badging)) {
    throw new Error(`Unexpected APK package, version, label, ABI or debuggable status:\n${badging}`);
  }
  const attributes = name => [...manifest.matchAll(new RegExp(`^[ \\t]+A: android:${name}\\(0x[0-9a-f]+\\)="([^"]+)"`, 'gm'))]
    .map(match => match[1]);
  const authorityAttributes = attributes('authorities');
  const authorities = authorityAttributes.flatMap(value => value.split(';'));
  const providerCount = [...manifest.matchAll(/^[ \t]+E: provider\b/gm)].length;
  if (!providerCount || authorityAttributes.length !== providerCount ||
      authorities.some(value => !value.startsWith(`${applicationId}.`)) || new Set(authorities).size !== authorities.length) {
    throw new Error(`Missing or non-personal/duplicate provider authorities: ${authorities.join(', ')}`);
  }
  // Keep custom VIEW intent schemes exclusive to this package. Package visibility
  // queries (e.g. for HTTPS) are not handlers and are excluded.
  const application = /^([ \t]+)E: application\b[^\r\n]*\r?\n((?:\1[ \t][^\r\n]*\r?\n?)*)/m.exec(manifest)?.[2] ?? '';
  const schemes = [...new Set([...application.matchAll(/^[ \t]+A: android:scheme\(0x[0-9a-f]+\)="([^"]+)"/gm)]
    .map(match => match[1]))];
  if (!schemes.includes(scheme) || schemes.some(value => ![scheme, applicationId, `exp+${scheme}`].includes(value))) {
    throw new Error(`Missing personal scheme or unexpected intent scheme: ${schemes.join(', ')}`);
  }
  return { authorities, schemes };
}

export function verifyUnsigned(result) {
  const report = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (result.error) throw result.error;
  if (result.status !== 1 || !/^DOES NOT VERIFY\s*$/m.test(report) ||
      !/^ERROR: Missing META-INF\/MANIFEST\.MF\s*$/m.test(report)) {
    throw new Error(`Expected an unsigned APK, not signed or malformed:\n${report}`);
  }
  return report;
}

function collect(apk, plan, out, tools) {
  const aapt = resolve(tools, process.platform === 'win32' ? 'aapt.exe' : 'aapt');
  const dump = (...args) => execFileSync(aapt, ['dump', ...args], { encoding: 'utf8' });
  const badging = dump('badging', apk);
  const manifest = dump('xmltree', apk, 'AndroidManifest.xml');
  const identity = verifyManifest(badging, manifest, plan);
  const aligned = spawnSync(resolve(tools, process.platform === 'win32' ? 'zipalign.exe' : 'zipalign'),
    ['-c', '-P', '16', '4', apk], { stdio: 'inherit' });
  if (aligned.error) throw aligned.error;
  if (aligned.status !== 0) throw new Error('APK failed 16 KiB ZIP alignment verification');
  const signer = resolve(tools, process.platform === 'win32' ? 'lib/apksigner.jar' : 'apksigner');
  const args = ['verify', '--verbose', apk];
  const result = process.platform === 'win32'
    ? spawnSync('java', ['-jar', signer, ...args], { encoding: 'utf8' })
    : spawnSync(signer, args, { encoding: 'utf8' });
  const signature = verifyUnsigned(result);
  const name = `Paseo-Personal-${plan.version}-android-arm64-unsigned.apk`;
  copyFileSync(apk, resolve(out, name));
  writeFileSync(resolve(out, 'apk-inspection.txt'), `${badging}\n${manifest}\n${signature}\n`);
  const names = [name, 'provenance.json', 'apk-inspection.txt'];
  writeFileSync(resolve(out, 'SHA256SUMS.txt'), names.map(file =>
    `${createHash('sha256').update(readFileSync(resolve(out, file))).digest('hex')}  ${file}\n`).join(''));
  console.log(`Verified ${applicationId} ${plan.version} (${plan.versionCode}), unsigned`, identity);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, first, second, third, fourth] = process.argv.slice(2);
  if (command === 'plan' && first) {
    const plan = androidPlan(second ? json(second) : undefined);
    writeJson(first, plan);
    outputs({ upstreamSha: plan.upstreamSha, version: plan.version });
  } else if (command === 'prepare' && first && second && third) {
    const source = resolve(first);
    const plan = androidPlan(json(second));
    const { patches } = prepareSource(source, plan);
    const path = resolve(source, 'packages/app/app.config.js');
    writeFileSync(path, personalConfig(readFileSync(path, 'utf8'), plan));
    const diagnostics = resolve(source, 'packages/app/src/diagnostics/app-diagnostic-report.ts');
    writeFileSync(diagnostics, replaceOnce(readFileSync(diagnostics, 'utf8'), 'paseo:\\/\\/\\S+', 'paseo(?:-personal)?:\\/\\/\\S+'));
    mkdirSync(third, { recursive: true });
    writeJson(resolve(third, 'provenance.json'), { ...plan, patches, signed: false, abi,
      automationSha: process.env.GITHUB_SHA ?? null, windowsRunId: process.env.WINDOWS_RUN_ID || null });
  } else if (command === 'unsigned-gradle' && first) {
    writeFileSync(first, unsignedGradle(readFileSync(first, 'utf8')));
  } else if (command === 'collect' && first && second && third && fourth) {
    collect(resolve(first), androidPlan(json(second)), resolve(third), resolve(fourth));
  } else {
    throw new Error('Usage: build.mjs plan <plan> [windows-plan] | prepare <source> <plan> <out> | unsigned-gradle <app/build.gradle> | collect <apk> <plan> <out> <build-tools>');
  }
}
