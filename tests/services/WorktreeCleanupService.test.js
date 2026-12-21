/**
 * What a ticket's worktree leaves running, stopped before it is removed
 * (WorktreeCleanupService). The commands are faked, except one real process
 * started in a temporary folder and stopped by its folder.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { createWorktreeCleanup } = require('../../src/main/services/WorktreeCleanupService');

const DIR = path.join(os.tmpdir(), 'acme-eng-12');

function fakeRun(outputs) {
  const calls = [];
  const run = jest.fn(async (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    const hit = outputs.find(([match]) => [cmd, ...args].join(' ').startsWith(match));
    return hit ? hit[1] : { ok: false, stdout: '', stderr: 'not found', missing: true };
  });
  return { run, calls };
}

describe('processes', () => {
  const LSOF = [
    'p101', 'cnode', 'fcwd', `n${DIR}`,
    'p102', 'cvite', 'fcwd', `n${path.join(DIR, 'web')}`,
    'p103', 'czsh', 'fcwd', `n${DIR}-other`,
    'p104', 'cnode', 'fcwd', '/elsewhere',
    `p${process.pid}`, 'cElectron', 'fcwd', `n${DIR}`,
  ].join('\n');

  test('those whose working directory is in the worktree, never this app', async () => {
    const { run } = fakeRun([['lsof', { ok: true, stdout: LSOF }]]);
    const cleanup = createWorktreeCleanup({ run, platform: 'darwin' });
    expect(await cleanup.processesIn(DIR)).toEqual([{ pid: 101, command: 'node' }, { pid: 102, command: 'vite' }]);
  });

  test('on macOS, lsof is told not to stat the mount points, so a hung network share cannot stall it', async () => {
    const mac = fakeRun([['lsof', { ok: true, stdout: LSOF }]]);
    await createWorktreeCleanup({ run: mac.run, platform: 'darwin' }).processesIn(DIR);
    expect(mac.calls).toEqual(['lsof -b -w -n -P +c 0 -d cwd -F pcn']);
    const linux = fakeRun([['lsof', { ok: true, stdout: LSOF }]]);
    await createWorktreeCleanup({ run: linux.run, platform: 'linux' }).processesIn(DIR);
    expect(linux.calls).toEqual(['lsof -w -n -P +c 0 -d cwd -F pcn']);
  });

  test('asked TERM, then KILL for those still there after the grace', async () => {
    const { run } = fakeRun([['lsof', { ok: true, stdout: LSOF }]]);
    const kill = jest.fn();
    const alive = jest.fn((pid) => pid === 102);
    const wait = jest.fn(async () => {});
    const cleanup = createWorktreeCleanup({ run, kill, alive, wait, platform: 'linux' });
    const res = await cleanup.stopProcesses(DIR);
    expect(kill.mock.calls).toEqual([[101, 'SIGTERM'], [102, 'SIGTERM'], [102, 'SIGKILL']]);
    expect(wait).toHaveBeenCalledTimes(1);
    expect(res.stopped.map((p) => p.pid)).toEqual([101, 102]);
  });

  test('never in the home folder, the root, a parent of home, a remote path; nothing on Windows', async () => {
    const { run } = fakeRun([['lsof', { ok: true, stdout: LSOF }]]);
    const kill = jest.fn();
    const cleanup = createWorktreeCleanup({ run, kill, platform: 'darwin' });
    for (const dir of [os.homedir(), path.parse(os.homedir()).root, path.dirname(os.homedir()), 'ssh-remote://box/home/x/acme-eng-12', 'relative/dir']) {
      expect(await cleanup.stopProcesses(dir)).toMatchObject({ stopped: [], refused: true });
    }
    expect(kill).not.toHaveBeenCalled();
    expect(await createWorktreeCleanup({ run, platform: 'win32' }).processesIn(DIR)).toEqual([]);
  });

  const posixWithLsof = (() => {
    if (process.platform === 'win32') return false;
    try { execFileSync('lsof', ['-v'], { stdio: 'ignore' }); return true; } catch (e) { return e.status === 0 || e.code !== 'ENOENT'; }
  })();
  (posixWithLsof ? test : test.skip)('a real process started in a folder is found by it and stopped', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-wt-'));
    const child = spawn('sleep', ['30'], { cwd: dir, stdio: 'ignore' });
    const exited = new Promise((r) => child.once('exit', r));
    try {
      const cleanup = createWorktreeCleanup();
      for (let i = 0; i < 20 && !(await cleanup.processesIn(dir)).some((p) => p.pid === child.pid); i++) await new Promise((r) => setTimeout(r, 100));
      const res = await cleanup.stopProcesses(dir, { graceMs: 200 });
      expect(res.stopped.map((p) => p.pid)).toContain(child.pid);
      await exited;
      expect(child.killed || child.exitCode !== null || child.signalCode !== null).toBe(true);
    } finally {
      try { child.kill('SIGKILL'); } catch (_) { /* gone */ }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Docker Compose', () => {
  const PS = [
    `acme-eng-12\t${DIR}`,
    `acme-eng-12\t${DIR}`,
    `acme-eng-12-db\t${path.join(DIR, 'infra')}`,
    `acme\t${path.dirname(DIR)}/acme`,
    '\t',
  ].join('\n');

  test('the projects started from inside the worktree, once each', async () => {
    const { run } = fakeRun([['docker ps', { ok: true, stdout: PS }]]);
    const cleanup = createWorktreeCleanup({ run });
    expect((await cleanup.composeProjectsIn(DIR)).map((p) => p.project)).toEqual(['acme-eng-12', 'acme-eng-12-db']);
  });

  test('taken down with the images they built, never their volumes', async () => {
    const { run, calls } = fakeRun([
      ['docker ps', { ok: true, stdout: PS }],
      ['docker compose -p acme-eng-12 ', { ok: true, stdout: '' }],
      ['docker compose -p acme-eng-12-db ', { ok: false, stdout: '', stderr: 'Error: network in use' }],
    ]);
    const res = await createWorktreeCleanup({ run }).composeDown(DIR);
    expect(calls.filter((c) => c.startsWith('docker compose'))).toEqual([
      'docker compose -p acme-eng-12 down --rmi local --remove-orphans',
      'docker compose -p acme-eng-12-db down --rmi local --remove-orphans',
    ]);
    expect(calls.join(' ')).not.toMatch(/ -v\b|--volumes/);
    expect(res).toEqual({ projects: ['acme-eng-12'], failed: [{ project: 'acme-eng-12-db', error: 'Error: network in use' }] });
  });

  test('no Docker on the machine: no project', async () => {
    const { run } = fakeRun([]);
    expect(await createWorktreeCleanup({ run }).composeDown(DIR)).toEqual({ projects: [], failed: [] });
  });
});
