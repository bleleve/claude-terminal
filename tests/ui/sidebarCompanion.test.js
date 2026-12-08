/**
 * The companion at the foot of the sidebar: the "your move" board in one
 * line, fed by MoveBoard.updateBadges whatever the screen.
 */

jest.mock('../../src/renderer/ui/components/TerminalManager', () => ({ revealTab: jest.fn(), confirmCloseTopic: jest.fn() }));

const Companion = require('../../src/renderer/ui/components/SidebarCompanion');
const Board = require('../../src/renderer/ui/components/MoveBoard');
const TerminalManager = require('../../src/renderer/ui/components/TerminalManager');
const { terminalsState } = require('../../src/renderer/state/terminals.state');

const project = { id: 'p1', name: 'acme-web' };
const topic = { id: 'tp1', name: 'Checkout redesign', color: 'blue' };
let openBoard;

function tabs(entries) {
  terminalsState.set({ terminals: new Map(entries), activeTerminal: null });
}

beforeEach(() => {
  jest.clearAllMocks();
  Board._reset();
  Companion._reset();
  window.electron_api = { app: { setBadgeCount: jest.fn() }, git: {} };
  document.body.innerHTML = '<nav class="nav-tab" data-tab="dashboard"></nav><div id="sidebar-companion"></div>';
  openBoard = jest.fn();
});

test('something waits: awake, the count, and the first of them with its topic', () => {
  tabs([
    [1, { project, mode: 'chat', status: 'ready', name: 'Signup', topic, pendingPermission: { tool: 'ExitPlanMode', requestId: 'r1', since: Date.now() } }],
    [2, { project, mode: 'chat', status: 'ready', name: 'Docs', unseenResultAt: Date.now() }],
  ]);
  const host = document.getElementById('sidebar-companion');
  Companion.mount(host, { openBoard });
  expect(host.dataset.state).toBe('awake');
  expect(host.querySelector('.sidebar-companion-badge').textContent).toBe('2');
  expect(host.querySelector('.sidebar-companion-line').textContent).toBe('2 waiting on you');
  expect(host.querySelector('.sidebar-companion-top').textContent).toBe('Plan to approve · Checkout redesign');
  // The app's own mascot: the accent colour, no agent's.
  expect(host.querySelector('.companion').hasAttribute('data-topic-color')).toBe(false);

  host.querySelector('.sidebar-companion-top').click();
  expect(TerminalManager.revealTab).toHaveBeenCalledWith(1);
  host.querySelector('.sidebar-companion-line').click();
  host.querySelector('.sidebar-companion-face').click();
  expect(openBoard).toHaveBeenCalledTimes(2);
});

test('nothing waits: thinking while agents work, asleep when nothing runs', () => {
  tabs([[1, { project, mode: 'chat', status: 'working', name: 'Signup' }], [2, { project, mode: 'chat', status: 'loading', name: 'Docs' }]]);
  const host = document.getElementById('sidebar-companion');
  Companion.mount(host, { openBoard });
  expect(host.dataset.state).toBe('thinking');
  expect(host.querySelector('.sidebar-companion-line').textContent).toBe('Agents working: 2');
  expect(host.querySelector('.sidebar-companion-badge')).toBeNull();
  expect(host.querySelector('.sidebar-companion-top')).toBeNull();

  tabs([[1, { project, mode: 'chat', status: 'ready', name: 'Signup' }]]);
  Board.updateBadges();
  expect(host.dataset.state).toBe('asleep');
  expect(host.querySelector('.sidebar-companion-line').textContent).toBe('Nothing waits on you');
  expect(host.querySelector('.cp-z')).not.toBeNull();
});

test('follows the board from the tabs, and redraws only what changed', () => {
  tabs([]);
  const host = document.getElementById('sidebar-companion');
  Companion.mount(host, { openBoard });
  const before = host.firstElementChild;
  Board.updateBadges();
  expect(host.firstElementChild).toBe(before); // same words, same nodes

  tabs([[1, { project, mode: 'chat', status: 'ready', name: 'Signup', pendingPermission: { tool: 'AskUserQuestion', requestId: 'r2', since: Date.now() } }]]);
  Board.updateBadges();
  expect(host.querySelector('.sidebar-companion-top').textContent).toBe('Question for you · Signup');
});
