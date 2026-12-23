import { constants, copyFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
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
  // Keep standalone TS modules out of the diff against upstream. Never overwrite an
  // upstream file, and include every new file in the downloadable git diff.
  function installOverlay(directory, state) {
    const base = resolve(root, directory);
    const files = {};
    for (const entry of readdirSync(base, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const from = resolve(entry.parentPath, entry.name);
      const path = relative(base, from).split(sep).join('/');
      const to = resolve(source, path);
      if (state === 'applied') {
        copyFileSync(from, to, constants.COPYFILE_EXCL);
      } else if (!readFileSync(from).equals(readFileSync(to))) {
        throw new Error(`Upstream module differs: ${path}`);
      }
      files[path] = createHash('sha256').update(readFileSync(to)).digest('hex');
    }
    if (!Object.keys(files).length) throw new Error(`Empty overlay: ${directory}`);
    if (state === 'applied') git(['add', '--intent-to-add', '--', ...Object.keys(files)]);
    return files;
  }

  const patches = config.patches.map(patch => {
    const patchPath = resolve(root, patch.file);
    const sha256 = createHash('sha256').update(readFileSync(patchPath)).digest('hex');
    let state;
    if (git(['apply', '--reverse', '--check', patchPath], true).status === 0) {
      state = 'already-in-upstream';
    } else {
      git(['apply', '--check', patchPath]);
      git(['apply', '--index', patchPath]);
      state = 'applied';
    }
    const files = patch.overlay ? installOverlay(patch.overlay, state) : undefined;
    console.log(`${patch.file}: ${state}`);
    return { ...patch, sha256, state, files };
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
