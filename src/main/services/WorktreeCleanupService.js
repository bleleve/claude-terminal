/**
 * What a ticket's worktree leaves running once its session is done: stopped
 * before the worktree is removed (the Autopilot's Ground crew,
 * renderer/services/AutopilotCrew.js).
 *
 *   - Processes whose working directory is in the worktree: a dev server, a
 *     watcher, a test runner a session started in the background and never
 *     stopped. Asked TERM, then KILL if still there after a grace period.
 *     Read with `lsof`, so POSIX only; on Windows nothing is found.
 *   - Docker Compose projects whose working directory is in the worktree,
 *     found by the label Compose puts on every container it starts:
 *     `docker compose -p <project> down --rmi local --remove-orphans`. Never
 *     `-v`: a volume can hold data. No Docker on the machine is no project.
 *
 * Only ever inside a directory that is clearly a worktree, never the home
 * folder, the root or one of their parents, and never this app's own process.
 */

'use strict';

const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const GRACE_MS = 3000;

/** Run a command; resolves `{ ok, stdout, stderr }`, never rejects. */
function defaultRun(cmd, args, { timeout = 20000 } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || (err && err.message) || ''), missing: err?.code === 'ENOENT' });
    });
  });
}

const norm = (p) => path.resolve(String(p)).replace(/[\\/]+$/, '');

/**
 * The forms a folder goes by: as given, and as the system resolves it. lsof
 * and Docker report real paths (/private/var/... on macOS), a worktree may be
 * named through a link (/var/..., /tmp/...).
 */
function formsOf(dir) {
  const forms = [norm(dir)];
  try {
    const real = norm(fs.realpathSync.native(dir));
    if (!forms.includes(real)) forms.push(real);
  } catch (e) { /* gone already: its own name only */ }
  return forms;
}

/** Whether `p` is `dir` or inside it. */
function inside(p, dir) {
  const a = norm(p);
  const b = norm(dir);
  return a === b || a.startsWith(b + path.sep);
}

/**
 * A directory it is safe to clean: absolute, not the root, the home folder or
 * one of its parents. A worktree is a project folder's sibling, always deeper.
 */
function safeDir(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir) || dir.includes('://')) return false;
  const d = norm(dir);
  if (d === path.parse(d).root) return false;
  return !inside(os.homedir(), d);
}

function createWorktreeCleanup({ run = defaultRun, kill = (pid, sig) => process.kill(pid, sig), alive = isAlive, wait = (ms) => new Promise((r) => setTimeout(r, ms)), platform = process.platform, selfPid = process.pid } = {}) {
  /** Processes whose working directory is in `dir`: `[{ pid, command }]`. */
  async function processesIn(dir) {
    if (platform === 'win32' || !safeDir(dir)) return [];
    // One line per field: p<pid>, c<command>, f<fd>, n<path>. -d cwd keeps the cwd only.
    // -b on macOS: lsof stat()s and readlink()s every mount point first, and a
    // network share that stopped answering (OrbStack's NFS mount does) holds
    // each call 15 s. Two of them outlast the run's timeout, lsof is killed and
    // nothing is found. On macOS the cwd paths come from the kernel either
    // way, so the listing is the same. Linux lsof builds them otherwise, and
    // -b is only known to keep them here.
    const args = ['-w', '-n', '-P', '+c', '0', '-d', 'cwd', '-F', 'pcn'];
    const res = await run('lsof', platform === 'darwin' ? ['-b', ...args] : args);
    if (!res.stdout) return [];
    const forms = formsOf(dir);
    const found = [];
    let cur = null;
    for (const line of res.stdout.split('\n')) {
      const tag = line[0];
      const value = line.slice(1);
      if (tag === 'p') { cur = { pid: Number(value), command: '' }; continue; }
      if (!cur) continue;
      if (tag === 'c') cur.command = value;
      else if (tag === 'n' && forms.some((f) => inside(value, f)) && cur.pid !== selfPid && Number.isInteger(cur.pid)) {
        if (!found.some((f) => f.pid === cur.pid)) found.push({ pid: cur.pid, command: cur.command });
      }
    }
    return found;
  }

  /** Stop them: TERM, then KILL after a grace period. */
  async function stopProcesses(dir, { graceMs = GRACE_MS } = {}) {
    if (!safeDir(dir)) return { stopped: [], failed: [], refused: true };
    const list = await processesIn(dir);
    const failed = [];
    for (const p of list) {
      try { kill(p.pid, 'SIGTERM'); } catch (e) { if (e.code !== 'ESRCH') failed.push({ ...p, error: e.message }); }
    }
    if (list.length) await wait(graceMs);
    for (const p of list) {
      if (!alive(p.pid)) continue;
      try { kill(p.pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') failed.push({ ...p, error: e.message }); }
    }
    const failedPids = new Set(failed.map((f) => f.pid));
    return { stopped: list.filter((p) => !failedPids.has(p.pid)), failed };
  }

  /** Compose projects started from inside `dir`: `[{ project, workingDir }]`. */
  async function composeProjectsIn(dir) {
    if (!safeDir(dir)) return [];
    const res = await run('docker', ['ps', '-a', '--format', '{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.project.working_dir"}}']);
    if (!res.ok) return [];
    const forms = formsOf(dir);
    const projects = [];
    for (const line of res.stdout.split('\n')) {
      const [project, workingDir] = line.split('\t');
      if (!project || !workingDir || !forms.some((f) => inside(workingDir, f))) continue;
      if (!projects.some((p) => p.project === project)) projects.push({ project, workingDir });
    }
    return projects;
  }

  /** Take them down: their containers and networks, and the images they built. Volumes stay. */
  async function composeDown(dir) {
    const projects = await composeProjectsIn(dir);
    const down = [];
    const failed = [];
    for (const { project } of projects) {
      const res = await run('docker', ['compose', '-p', project, 'down', '--rmi', 'local', '--remove-orphans'], { timeout: 120000 });
      if (res.ok) down.push(project);
      else failed.push({ project, error: res.stderr.trim().split('\n').pop() || 'docker compose down failed' });
    }
    return { projects: down, failed };
  }

  return { processesIn, stopProcesses, composeProjectsIn, composeDown, safeDir };
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

module.exports = createWorktreeCleanup();
module.exports.createWorktreeCleanup = createWorktreeCleanup;
module.exports.inside = inside;
