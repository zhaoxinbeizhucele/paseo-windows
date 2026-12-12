import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { config, root } from './common.mjs';

export function prepareSource(source, plan) {
  function git(args, optional = false) {
    const result = spawnSync('git', args, { cwd: source, encoding: 'utf8' });
    if (result.error) throw result.error;
    if (result.status !== 0 && !optional) throw new Error(result.stderr || `git ${args[0]} failed`);
    return result;
  }
  if (git(['rev-parse', 'HEAD']).stdout.trim() !== plan.upstreamSha) {
    throw new Error('Source checkout does not match planned upstream commit');
  }
  if (git(['status', '--porcelain', '--untracked-files=no']).stdout.trim()) {
    throw new Error('Refusing to prepare a source checkout with existing tracked changes');
  }
  const patches = config.patches.map(patch => {
    const patchPath = resolve(root, patch.file);
    const sha256 = createHash('sha256').update(readFileSync(patchPath)).digest('hex');
    let state;
    if (git(['apply', '--reverse', '--check', patchPath], true).status === 0) {
      state = 'already-in-upstream';
    } else {
      git(['apply', '--check', patchPath]);
      git(['apply', patchPath]);
      state = 'applied';
    }
    console.log(`${patch.file}: ${state}`);
    return { ...patch, sha256, state };
  });
  // Keep all shipped workspaces on the personal release version.
  const rootPackagePath = resolve(source, 'package.json');
  const rootPackage = JSON.parse(readFileSync(rootPackagePath, 'utf8'));
  rootPackage.version = plan.version;
  writeFileSync(rootPackagePath, `${JSON.stringify(rootPackage, null, 2)}\n`);
  const sync = spawnSync(process.execPath, ['scripts/sync-workspace-versions.mjs'], { cwd: source, encoding: 'utf8' });
  if (sync.status !== 0) throw new Error(sync.stderr || 'Workspace version sync failed');
  const lockPath = resolve(source, 'package-lock.json');
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  lock.version = plan.version;
  for (const workspace of ['', ...rootPackage.workspaces]) {
    const pkg = JSON.parse(readFileSync(resolve(source, workspace, 'package.json'), 'utf8'));
    const locked = lock.packages[workspace];
    if (!locked) throw new Error(`Missing workspace lock entry: ${workspace}`);
    locked.version = pkg.version;
    for (const section of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      if (pkg[section]) locked[section] = pkg[section];
    }
  }
  writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);

  return { patches, git };
}
