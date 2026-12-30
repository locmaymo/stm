import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const buildRoot = join(repositoryRoot, 'build', 'npm');
const packageRoot = join(buildRoot, 'package');

await rm(buildRoot, { recursive: true, force: true });
await mkdir(packageRoot, { recursive: true });
// Found the way Node finds it: a worktree has no node_modules of its own.
run(process.execPath, [createRequire(import.meta.url).resolve('typescript/bin/tsc'), '-p', join(repositoryRoot, 'packaging', 'npm', 'tsconfig.release.json')]);
run('npm', ['run', 'panel:build']);
await cp(join(repositoryRoot, 'apps', 'manager-panel', 'dist'), join(packageRoot, 'panel'), { recursive: true });
for (const file of ['loader.mjs', 'observer.mjs', 'node-fetch-hook.mjs']) {
  await cp(join(repositoryRoot, 'packages', 'instrumentation', 'src', file), join(packageRoot, 'packages', 'instrumentation', 'src', file));
}
await cp(join(repositoryRoot, 'packaging', 'npm', 'cli.mjs'), join(packageRoot, 'cli.mjs'));
// The npm page for the package is whatever README lands beside the manifest,
// and the English one links to the Vietnamese one, so both travel together.
for (const file of ['LICENSE', 'README.md', 'README.vi.md']) {
  await cp(join(repositoryRoot, file), join(packageRoot, file));
}
const rootPackage = JSON.parse(await readFile(join(repositoryRoot, 'package.json'), 'utf8'));
const packageManifest = JSON.parse(await readFile(join(repositoryRoot, 'packaging', 'npm', 'package.json'), 'utf8'));
packageManifest.version = rootPackage.version;
await writeFile(join(packageRoot, 'package.json'), `${JSON.stringify(packageManifest, null, 2)}\n`, 'utf8');
run('npm', ['install', '--omit=dev', '--ignore-scripts', '--no-package-lock'], packageRoot);
await assertEverythingIsPacked();
run('npm', ['pack', '--pack-destination', buildRoot], packageRoot);

/**
 * The manifest names what npm packs, and a file built here that it does not
 * name is left out without a word: the package installs, and then stops at the
 * first import of it.
 */
async function assertEverythingIsPacked() {
  const windows = process.platform === 'win32';
  const listing = spawnSync(windows ? 'npm.cmd' : 'npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: packageRoot, encoding: 'utf8', shell: windows });
  if (listing.status !== 0) throw new Error(`npm pack --dry-run failed: ${listing.stderr}`);
  const packed = new Set(JSON.parse(listing.stdout)[0].files.map((file) => file.path));
  const built = (await readdir(packageRoot, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => relative(packageRoot, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .filter((name) => !name.startsWith('node_modules/'));
  const left = built.filter((name) => !packed.has(name));
  if (left.length > 0) throw new Error(`The npm package would be missing ${left.length} file(s), starting with ${left[0]}; name them under "files" in packaging/npm/package.json`);
}

function run(command, args, cwd = repositoryRoot) {
  const executableName = process.platform === 'win32' && command === 'npm' ? 'npm.cmd' : command;
  const result = spawnSync(executableName, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' && command === 'npm' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed with exit code ${result.status ?? 'unknown'}`);
}
