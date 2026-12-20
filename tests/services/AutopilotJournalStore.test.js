/**
 * The decision journal on disk (main/services/AutopilotJournal.js): one line
 * per event, appended; rewritten only to prune, and never when what was read
 * is not clearly the file.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { AutopilotJournal } = require('../../src/main/services/AutopilotJournal');
const J = require('../../src/shared/autopilot-journal');

const DAY = 24 * 60 * 60 * 1000;
let dir;
let file;
let sent;

const open = (opts = {}) => {
  sent = [];
  const j = new AutopilotJournal();
  j.init({ file, send: (channel, payload) => sent.push([channel, payload]), ...opts });
  return j;
};
const lines = () => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const event = (over = {}) => ({ projectId: 'p1', agentId: 'navigator', kind: 'question', event: 'proposed', decisionId: 'r1', ...over });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-journal-'));
  file = path.join(dir, 'autopilot-journal.jsonl');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

test('an event is one line appended, and sent to the renderer', () => {
  const j = open();
  j.append(event());
  j.append(event({ event: 'unchanged', by: 'confirm' }));
  expect(lines().map((e) => e.event)).toEqual(['proposed', 'unchanged']);
  expect(sent.map(([channel, e]) => [channel, e.event])).toEqual([['autopilot-journal-event', 'proposed'], ['autopilot-journal-event', 'unchanged']]);
  expect(open().events).toHaveLength(2);
});

test('a "waits" repeating its decision is dropped, in memory and across a restart', () => {
  const j = open();
  expect(j.append(event({ event: 'waiting', decisionId: 'crew:k' }))).not.toBeNull();
  expect(j.append(event({ event: 'waiting', decisionId: 'crew:k' }))).toBeNull();
  expect(open().append(event({ event: 'waiting', decisionId: 'crew:k' }))).toBeNull();
  expect(lines()).toHaveLength(1);
});

test('the first time, what autopilot.json held comes over', () => {
  const j = open({ legacy: [{ at: Date.now() - 1000, projectId: 'p1', agentId: 'navigator', event: 'proposed', subject: 'Q' }] });
  expect(j.events).toHaveLength(1);
  expect(lines()[0].decisionId).toMatch(/^legacy:/);
  // Present already: never migrated again.
  expect(open({ legacy: [{ at: 1, projectId: 'p1', agentId: 'x', event: 'proposed' }] }).events).toHaveLength(1);
});

test('older than a month is pruned by rewriting the file', () => {
  const now = Date.now();
  fs.writeFileSync(file, [J.toLine(J.normalizeEvent({ ...event(), at: now - 40 * DAY })), J.toLine(J.normalizeEvent({ ...event({ decisionId: 'r2' }), at: now - DAY }))].join('\n') + '\n');
  const j = open();
  expect(j.events.map((e) => e.decisionId)).toEqual(['r2']);
  expect(lines().map((e) => e.decisionId)).toEqual(['r2']);
});

test('a file that reads as garbage is appended to, never rewritten', () => {
  const now = Date.now();
  const old = J.toLine(J.normalizeEvent({ ...event(), at: now - 40 * DAY }));
  fs.writeFileSync(file, `${old}\nnot json\nnor this\nnor that`);
  const j = open();
  j.append(event({ decisionId: 'r3' }));
  const text = fs.readFileSync(file, 'utf8');
  expect(text).toContain('not json');
  expect(text).toContain(old);
  // The cut-off last line did not swallow the next one.
  expect(text.split('\n').filter(Boolean).at(-1)).toContain('"r3"');
});

test('a tab is labelled once, and again only when it changes', () => {
  const j = open();
  j.append(event({ tabId: 't7' }));
  expect(j.label({ tabId: 't7', name: 'ENG-12', cliSessionId: 'c1' })).toBe(true);
  expect(j.label({ tabId: 't7', name: 'ENG-12', cliSessionId: 'c1' })).toBe(false);
  expect(j.label({ tabId: 't7', name: 'ENG-12 renamed', cliSessionId: 'c1' })).toBe(true);
  expect(open().labels.t7.name).toBe('ENG-12 renamed');
});
