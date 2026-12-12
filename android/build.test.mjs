import assert from 'node:assert/strict';
import { test } from 'node:test';
import { config } from '../scripts/common.mjs';
import { androidPlan, personalConfig, unsignedGradle, verifyManifest, verifyUnsigned, versionCode } from './build.mjs';

const plan = androidPlan();

test('manual version shares the Windows encoding; automatic plan preserves Windows inputs', () => {
  assert.equal(plan.upstreamTag, 'v0.19.1');
  assert.equal(plan.version, `0.19.${100 + config.revision}`);
  assert.deepEqual(androidPlan(plan), plan);
  const newer = { ...plan, upstreamTag: 'v0.20.0', upstreamSha: '1'.repeat(40),
    version: `0.20.${config.revision}`, tag: `v0.20.${config.revision}` };
  assert.equal(androidPlan(newer).upstreamSha, newer.upstreamSha);
  for (const drift of [{ version: '0.19.1' }, { tag: 'v0.19.1' }, { upstreamSha: '1'.repeat(40) },
    { upstream: 'other/repo' }, { revision: config.revision + 1 }]) {
    assert.throws(() => androidPlan({ ...plan, ...drift }), /does not match/);
  }
});

test('Android versionCode is monotonic across maintenance revisions and upstream bumps', () => {
  assert.equal(versionCode('v0.19.1', 6), 1900106);
  const sequence = [['v0.19.1', 6], ['v0.19.1', 99], ['v0.19.2', 1], ['v0.20.0', 1], ['v1.0.0', 1]];
  const codes = sequence.map(([tag, revision]) => versionCode(tag, revision));
  assert.ok(codes.every((code, index) => index === 0 || code > codes[index - 1]));
  for (const tag of ['v0.1000.0', 'v0.19.1000', 'v21.0.0', 'v0.19.1-beta.0']) {
    assert.throws(() => versionCode(tag, 1));
  }
});

test('personal Expo config separates identity and removes official Expo project', () => {
  const upstream = `const variant = variants[appVariant] ?? variants.production;
const nativeReleaseVersion = getNativeReleaseVersion(pkg.version);
    slug: "voice-mobile",
    scheme: "paseo",
      eas: {
        projectId: "1234-abcd",
      },
    owner: "getpaseo",
`;
  const prepared = personalConfig(upstream, plan);
  assert.match(prepared, /name: "Paseo Personal", packageId: "sh\.paseo\.personal"/);
  assert.match(prepared, /slug: "paseo-personal"/);
  assert.match(prepared, /scheme: "paseo-personal"/);
  assert.match(prepared, new RegExp(`appVersion: pkg.version, androidVersionCode: ${plan.versionCode}`));
  assert.doesNotMatch(prepared, /projectId|owner:/);
  assert.throws(() => personalConfig(upstream + upstream, plan), /Upstream changed/);
});

test('Gradle change removes release signing only and fails on template drift', () => {
  const before = 'debug {\r\n    signingConfig signingConfigs.debug\r\n}\r\nrelease {\r\n    // template comment\r\n    signingConfig signingConfigs.debug\r\n}';
  assert.equal(unsignedGradle(before), before.replace(/(release \{[\s\S]+signingConfig )signingConfigs\.debug/, '$1null'));
  assert.throws(() => unsignedGradle(before + before), /Upstream changed/);
  assert.throws(() => unsignedGradle('release { signingConfig signingConfigs.release }'), /Upstream changed/);
});

const badging = `package: name='sh.paseo.personal' versionCode='${plan.versionCode}' versionName='${plan.version}'\napplication-label:'Paseo Personal'\nnative-code: 'arm64-v8a'\n`;
const manifest = `E: manifest
  E: queries
    E: intent
      E: data
        A: android:scheme(0x01010027)="https" (Raw: "https")
  E: application
    E: activity
      E: intent-filter
        E: data
          A: android:scheme(0x01010027)="paseo-personal" (Raw: "paseo-personal")
    E: provider
      A: android:authorities(0x01010018)="sh.paseo.personal.file;sh.paseo.personal.share"
`;

test('APK inspection rejects official or unexpected schemes and colliding providers', () => {
  assert.deepEqual(verifyManifest(badging, manifest, plan), {
    schemes: ['paseo-personal'], authorities: ['sh.paseo.personal.file', 'sh.paseo.personal.share'],
  });
  for (const wrong of [manifest.replace('"paseo-personal"', '"paseo"'), manifest.replace('sh.paseo.personal.file', 'sh.paseo.files'),
    manifest.replace('personal.share', 'personal.file'), manifest.replace('android:authorities', 'android:name'),
    manifest.replace('"paseo-personal"', '"https"')]) {
    assert.throws(() => verifyManifest(badging, wrong, plan), /scheme|authorities/);
  }
  for (const wrong of [badging + 'application-debuggable\n', badging.replace('Paseo Personal', 'Paseo'),
    badging.replace('sh.paseo.personal', 'sh.paseo'), badging.replace('arm64-v8a', 'x86_64')]) {
    assert.throws(() => verifyManifest(wrong, manifest, plan), /Unexpected APK/);
  }
});

test('apksigner success and unrelated verification errors both block unsigned artifact', () => {
  const report = 'DOES NOT VERIFY\r\nERROR: Missing META-INF/MANIFEST.MF\r\n';
  assert.equal(verifyUnsigned({ status: 1, stderr: report }), report);
  for (const result of [{ status: 0, stdout: 'Verifies' }, { status: 1, stderr: 'DOES NOT VERIFY\nERROR: malformed ZIP' }, { status: null }]) {
    assert.throws(() => verifyUnsigned(result), /Expected an unsigned APK/);
  }
});
