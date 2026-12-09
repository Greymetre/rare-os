import { cleanupRegression } from './regression-cleanup.mjs';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Snapshot the current working tree, including uncommitted changes, but never local configuration.
const root = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
const id = Date.now().toString(36) + '-' + randomBytes(4).toString('hex');
const project = 'rare-regression-' + id;
const report = join(root, '.local/regression', id);
const workspace = join(report, 'workspace');
const summary = {
  run: id,
  project,
  startedAt: new Date().toISOString(),
  steps: [],
  status: 'running',
};
mkdirSync(report, { recursive: true, mode: 0o700 });
let child,
  interrupted = false,
  composeStarted = false;
let env = { ...process.env };
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    interrupted = true;
    child?.kill('SIGTERM');
  });
// A step that stops making progress has to be killed, or a hung container keeps a machine busy
// all night. The cap is a guard against a hang, not a budget: it is per step, so a step that is
// genuinely long says so at its own call site rather than everything being given the slack.
const STEP_TIMEOUT_MS = 25 * 60 * 1000;
function command(program, args, cwd = workspace, capture = false, timeoutMs = STEP_TIMEOUT_MS) {
  return new Promise((accept, reject) => {
    const p = spawn(program, args, {
      cwd,
      env,
      stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    });
    child = p;
    let output = '';
    if (capture)
      p.stdout.on('data', (data) => {
        output += data;
      });
    const timer = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    p.once('close', (code) => {
      clearTimeout(timer);
      if (child === p) child = undefined;
      if (code === 0) accept(output.trim());
      else reject(Error(`${program} ${args.slice(0, 3).join(' ')} failed (exit ${code})`));
    });
  });
}
async function step(name, program, args, cwd = workspace, timeoutMs = STEP_TIMEOUT_MS) {
  if (interrupted) throw Error('Regression interrupted');
  console.log('\n[regression] ' + name);
  const item = { name, status: 'running', startedAt: new Date().toISOString() };
  summary.steps.push(item);
  const started = Date.now();
  try {
    await command(program, args, cwd, false, timeoutMs);
    item.status = 'passed';
  } catch (error) {
    item.status = 'failed';
    throw error;
  } finally {
    item.durationMs = Date.now() - started;
  }
}
async function freePort() {
  const server = createServer();
  await new Promise((accept, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', accept);
  });
  const port = server.address().port;
  await new Promise((accept) => server.close(accept));
  return port;
}
const secret = () => randomBytes(24).toString('hex');
try {
  await step(
    'Format, types, unit tests and production build',
    'npm',
    ['run', 'verify:quick'],
    root,
  );
  const endpoint =
    (!process.env.DOCKER_CONTEXT && process.env.DOCKER_HOST) ||
    JSON.parse(await command('docker', ['context', 'inspect'], root, true))[0].Endpoints.docker
      .Host;
  if (!endpoint.startsWith('unix://') && !endpoint.startsWith('npipe://'))
    throw Error('Regression requires a local Docker socket, not a remote Docker host.');
  mkdirSync(workspace, { mode: 0o700 });
  for (const name of [
    'apps',
    'packages',
    'db',
    'infra',
    'scripts',
    'tests',
    'package.json',
    'package-lock.json',
    'compose.yaml',
    'playwright.config.ts',
    '.dockerignore',
  ])
    cpSync(join(root, name), join(workspace, name), {
      recursive: true,
      filter: (path) =>
        !['node_modules', 'dist', '.local', '.git'].includes(basename(path)) &&
        !basename(path).startsWith('.env'),
    });
  symlinkSync(join(root, 'node_modules'), join(workspace, 'node_modules'), 'dir');
  // RCH-8: the first step below runs `verify:quick` against the **real** working tree, not this
  // frozen copy, and that step typechecks the field app. The field app is deliberately not an
  // npm workspace, so the root `npm install` does not reach it — and without its own tree its
  // tsconfig cannot resolve `expo/tsconfig.base`, which produces a hundred lines of "Cannot use
  // JSX unless the --jsx flag is provided" from code that is perfectly fine.
  //
  // Said here, in one sentence, before any of that. This is also exactly the difference between
  // a developer's machine and CI, where the tree is installed by its own line in ci.yml: a green
  // run here means nothing about CI unless both install it.
  if (!existsSync(join(root, 'apps/mobile/node_modules')))
    throw Error(
      'The field app has no node_modules, so `npm run typecheck` cannot read its tsconfig. ' +
        'Run `npm run mobile:install` first: apps/mobile is not an npm workspace, so the root ' +
        'install does not reach it.',
    );
  const ports = new Set();
  while (ports.size < 3) {
    const port = await freePort();
    if (![4310, 4311, 4312].includes(port)) ports.add(port);
  }
  const [web, auth, mail] = [...ports];
  const values = {
    APP_URL: `http://localhost:${web}`,
    AUTH_URL: `http://localhost:${auth}`,
    MAILPIT_URL: `http://localhost:${mail}`,
    WEB_PORT: web,
    KEYCLOAK_PORT: auth,
    MAILPIT_PORT: mail,
    KEYCLOAK_IMAGE: project + '-keycloak',
    DB_PASSWORD: secret(),
    APP_DB_PASSWORD: secret(),
    KEYCLOAK_DB_PASSWORD: secret(),
    SESSION_SECRET: secret(),
    OIDC_CLIENT_SECRET: secret(),
    IDENTITY_CLIENT_SECRET: secret(),
    KC_ADMIN_PASSWORD: secret(),
    SEED_ADMIN_EMAIL: 'admin@rareos.local',
    SEED_ADMIN_PASSWORD: secret(),
  };
  writeFileSync(
    join(workspace, '.env'),
    Object.entries(values)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n',
    { mode: 0o600 },
  );
  mkdirSync(join(workspace, '.local'), { mode: 0o700 });
  const nonce = secret();
  writeFileSync(
    join(workspace, '.local/regression-stack.json'),
    JSON.stringify({ project, nonce }),
    { mode: 0o600 },
  );
  // Remove inherited Compose selectors; subprocesses (including SQL/outage tests) share exactly this stack.
  for (const key of Object.keys(env))
    if (key.startsWith('COMPOSE_') || key.startsWith('RARE_E2E_') || key === 'RARE_REVIEW_DEMO')
      delete env[key];
  env = {
    ...env,
    ...Object.fromEntries(Object.entries(values).map(([k, v]) => [k, String(v)])),
    COMPOSE_PROJECT_NAME: project,
    COMPOSE_FILE: join(workspace, 'compose.yaml'),
    COMPOSE_ENV_FILES: join(workspace, '.env'),
    RARE_E2E_DISPOSABLE_STACK: 'true',
    RARE_E2E_NONCE: nonce,
  };
  await step('Validate disposable stack', 'docker', ['compose', 'config', '--quiet']);
  composeStarted = true;
  await step('Pull runtime dependencies', 'docker', ['compose', 'pull', '--ignore-buildable']);
  await step('Build disposable images from refreshed bases', 'docker', [
    'compose',
    'build',
    '--pull',
  ]);
  await step('Start disposable services', 'docker', ['compose', 'up', '-d', '--no-build']);
  await step('Repeat seed without losing existing grants or identities', 'docker', [
    'compose',
    'run',
    '--rm',
    '--no-deps',
    'seed',
  ]);
  // Arguments after the command reach Playwright, so one spec can be run while it is being
  // written (npm run test:regression -- --grep "AV-12"). CI passes none and runs everything.
  // The browser suite is one step that runs every spec, one worker at a time, so it grows with
  // each milestone and is already past the ordinary cap. Killed at 25 minutes it reported 37 of
  // 38 specs green and the last one never run, which reads like a pass to anybody skimming. It
  // gets its own, longer guard; when this one is reached as well, the suite needs splitting
  // rather than another number.
  //
  // That guard was 75 minutes and never once fired, because `verify` in ci.yml was capped at 35
  // for the whole job — install, two vulnerability scans and this run together. On 2 Dec 2026 the
  // suite finally crossed it and GitHub cancelled the job at 35m16s: no verdict line, no report
  // uploaded, nothing to read. Exactly the silent truncation this guard exists to prevent, caused
  // by the guard being larger than the cap above it. The job now allows 60 minutes and this step
  // 45, so the inner one is reached first and says so. The sentence above still stands: when 45
  // is reached, split the suite rather than raise it again. For the record, the runs either side
  // of the cliff were 32m04s (#39), 33m53s (#40) and >35m (#41).
  await step(
    'Browser and API regression suite',
    process.execPath,
    [join(root, 'node_modules/@playwright/test/cli.js'), 'test', ...process.argv.slice(2)],
    workspace,
    45 * 60 * 1000,
  );
  await step('Database isolation, privileges and indexed audit query', 'docker', [
    'compose',
    'run',
    '--rm',
    '--no-deps',
    'seed',
    'node',
    'scripts/test-db.mjs',
  ]);
  // After the browser suite: the demo company adds a second membership to the seed admin.
  await step('ABC Corp demo company seeder is repeat-safe', 'docker', [
    'compose',
    'run',
    '--rm',
    '--no-deps',
    'seed',
    'sh',
    '-c',
    'set -e; node scripts/demo-abc-corp.mjs; ' +
      'out=$(node scripts/demo-abc-corp.mjs); echo "$out" | grep -q "already present"',
  ]);
  // RCH-9: the Reach demo seeder builds ten masters that depend on each other, and a wrong
  // order shows up as an empty screen rather than an error. Run twice: the second run must write
  // nothing, which is the property that makes it safe to point at a real company.
  await step('Reach demo seeder builds a walkable day and is repeat-safe', 'docker', [
    'compose',
    'run',
    '--rm',
    '--no-deps',
    'seed',
    'sh',
    '-c',
    'set -e; ' +
      'node scripts/demo-reach.mjs --company "RARE OS Workspace" --rep-login "$SEED_ADMIN_EMAIL"; ' +
      'out=$(node scripts/demo-reach.mjs --company "RARE OS Workspace" ' +
      '--rep-login "$SEED_ADMIN_EMAIL"); echo "$out" | grep -q "already present"',
  ]);
  // The script that sets a *real* company up: the fourteen day objectives and a settings row of
  // its own. Run twice, and the second run must overturn nothing — the property that makes it
  // safe to point at a company that is already live. The dry run comes first and must write
  // nothing at all, because that is what a person checks with before touching production.
  await step('Reach defaults are written once and never overturned', 'docker', [
    'compose',
    'run',
    '--rm',
    '--no-deps',
    'seed',
    'sh',
    '-c',
    // Held in a variable rather than piped into `grep -q`. A pipeline reports the *last*
    // command's status, so a script that died halfway still read as a pass the moment grep
    // found its line -- and grep closing the pipe was itself what killed it. `$(...)` lets the
    // script finish, and the check then asks it, not grep, whether it worked.
    //
    // Holding the output also hides it, which cost a whole run: this step failed with nothing
    // printed but "exit 1". So every check prints what the script actually said before it
    // fails, and so does a script that exits non-zero.
    'set -e; ' +
      'run() { out=$(node scripts/reach-defaults.mjs --company "RARE OS Workspace" "$@") ' +
      '|| { echo "--- reach-defaults exited non-zero; it said: ---"; echo "$out"; exit 1; }; }; ' +
      'check() { echo "$out" | grep -q "$1" ' +
      '|| { echo "--- expected: $1 --- reach-defaults said: ---"; echo "$out"; exit 1; }; }; ' +
      'run --dry-run; check "Nothing was written"; ' +
      'run; check "settings row"; ' +
      // The demo seeder ran first and planted its fourteen, so this must plant none beside
      // them. The count in the sentence is the whole point: 14 means one list, 28 means the
      // picker shows every objective twice, which is what both scripts did before this. The
      // sentence names the demo seeder, because "already there" was also true of the objectives
      // the browser suite leaves behind -- and counting those is what made this step wrong.
      'check "14 day objectives from the demo seeder were already there"; ' +
      'run; check "nothing was overturned"',
  ]);
  await step('Application and identity backup/restore verification', process.execPath, [
    'scripts/backup-local.mjs',
    '--verify',
  ]);
  await step('Offsite encrypted backup, restore drill, monitoring and alerts', process.execPath, [
    'scripts/ops/ops-integration.mjs',
  ]);
  summary.status = 'passed';
} catch (error) {
  summary.status = 'failed';
  summary.error = error.message;
  console.error('[regression] ' + error.message);
  process.exitCode = 1;
} finally {
  // Export only explicit report files: never .env, MFA fixture secrets or database dumps.
  try {
    for (const name of ['playwright-report', 'test-results'])
      if (existsSync(join(workspace, name)))
        cpSync(join(workspace, name), join(report, name), { recursive: true });
    const local = join(workspace, '.local');
    if (existsSync(local))
      for (const file of readdirSync(local))
        if (file.endsWith('.png')) {
          mkdirSync(join(report, 'screenshots'), { recursive: true });
          cpSync(join(local, file), join(report, 'screenshots', file));
        }
    const backups = join(local, 'backups');
    if (existsSync(backups))
      for (const stamp of readdirSync(backups)) {
        const receipt = join(backups, stamp, 'restore-drill.json');
        if (existsSync(receipt)) {
          mkdirSync(join(report, 'restore-verification'), { recursive: true });
          cpSync(receipt, join(report, 'restore-verification', stamp + '.json'));
        }
      }
  } catch (error) {
    summary.status = 'failed';
    summary.artifactError = error.message;
    process.exitCode = 1;
  }
  if (composeStarted) {
    try {
      await cleanupRegression(project, (args, capture = false) =>
        command('docker', args, workspace, capture),
      );
      summary.cleanup = 'passed';
    } catch (error) {
      summary.status = 'failed';
      summary.cleanup = 'failed';
      process.exitCode = 1;
      console.error(
        'Cleanup failed. Retry: docker compose -p ' +
          project +
          ' -f ' +
          join(workspace, 'compose.yaml') +
          ' down --volumes --remove-orphans',
      );
    }
  }
  // Keep private workspace only if Docker cleanup failed so it can be retried safely.
  if (summary.cleanup !== 'failed') rmSync(workspace, { recursive: true, force: true });
  if (interrupted) {
    summary.status = 'interrupted';
    process.exitCode = 1;
  }
  summary.finishedAt = new Date().toISOString();
  writeFileSync(join(report, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(`[regression] ${summary.status.toUpperCase()} — reports: ${report}`);
}
