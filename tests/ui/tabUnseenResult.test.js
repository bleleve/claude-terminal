/**
 * A turn that ends where the user cannot see it leaves a result to read:
 * the dashboard's board counts it as the user's move. "Cannot see" includes
 * the active tab while another screen covers the Claude view, which is
 * exactly when the board is the thing on screen.
 */

jest.mock('../../src/renderer/ui/components/Modal', () => ({
  showConfirm: () => Promise.resolve(false),
  showPrompt: () => Promise.resolve(null),
  showModal: () => {},
  closeModal: () => {},
}));

jest.mock('../../src/renderer/services/TerminalSessionService', () => ({
  saveTerminalSessions: jest.fn(),
  loadTerminalSessions: jest.fn(),
  isChatServiceHandle: (id) => typeof id === 'string' && id.startsWith('chat-'),
}));

function makeApiMock() {
  const ns = () => new Proxy({}, {
    get: (_t, method) => (...args) => (typeof method === 'string' && method.startsWith('on') ? () => {} : Promise.resolve({ success: true })),
  });
  return new Proxy({}, { get: () => ns() });
}

if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = function () {};

describe('a result nobody has read', () => {
  let manager, state;

  const seedTab = (id, data = {}) => {
    state.addTerminal(id, {
      name: 'Tab', project: { id: 'p1', name: 'Test', path: '/tmp/test' }, projectIndex: 0, mode: 'chat', status: 'working', ...data,
    }, { activate: false });
    const tab = document.createElement('div');
    tab.className = 'terminal-tab';
    tab.dataset.id = id;
    tab.innerHTML = '<span class="status-dot"></span><span class="tab-name">Tab</span>';
    document.getElementById('terminals-tabs').appendChild(tab);
    const wrapper = document.createElement('div');
    wrapper.className = 'terminal-wrapper';
    wrapper.dataset.id = id;
    document.getElementById('terminals-container').appendChild(wrapper);
  };

  beforeEach(() => {
    jest.resetModules();
    window.electron_api = makeApiMock();
    document.body.innerHTML = `
      <button class="nav-tab" data-tab="claude"></button>
      <div id="terminals-tabs"></div>
      <div id="terminals-container"></div>
      <div id="empty-terminals"></div>
      <div id="terminals-filter"><span id="filter-project-name"></span></div>
    `;
    document.body.dataset.activeTab = 'claude';
    state = require('../../src/renderer/state/terminals.state');
    const { TerminalManager } = require('../../src/renderer/ui/components/TerminalManager');
    manager = new TerminalManager();
  });

  afterEach(() => {
    try { state.clearAllTerminals(() => {}); } catch (_) { /* best effort */ }
  });

  test('a background tab that finishes leaves one', () => {
    seedTab('t1'); seedTab('t2');
    state.setActiveTerminal('t2');
    manager.updateTerminalStatus('t1', 'ready');
    expect(state.getTerminal('t1').unseenResultAt).toEqual(expect.any(Number));
  });

  test('the tab on screen does not', () => {
    seedTab('t1');
    state.setActiveTerminal('t1');
    manager.updateTerminalStatus('t1', 'ready');
    expect(state.getTerminal('t1').unseenResultAt).toBeUndefined();
  });

  test('the active tab does, while another screen covers the Claude view', () => {
    seedTab('t1');
    state.setActiveTerminal('t1');
    document.body.dataset.activeTab = 'dashboard';
    manager.updateTerminalStatus('t1', 'ready');
    expect(state.getTerminal('t1').unseenResultAt).toEqual(expect.any(Number));
  });

  test('showing the tab reads it', () => {
    seedTab('t1'); seedTab('t2');
    state.setActiveTerminal('t2');
    manager.updateTerminalStatus('t1', 'ready');
    manager.setActiveTerminal('t1');
    expect(state.getTerminal('t1').unseenResultAt).toBeNull();
  });

  test('back on the Claude view, the tabs on screen are read and the others are not', () => {
    seedTab('t1'); seedTab('t2');
    state.setActiveTerminal('t1');
    document.body.dataset.activeTab = 'dashboard';
    manager.updateTerminalStatus('t1', 'ready');
    manager.updateTerminalStatus('t2', 'ready');
    document.body.dataset.activeTab = 'claude';
    manager.markShownTabsSeen();
    expect(state.getTerminal('t1').unseenResultAt).toBeNull();
    expect(state.getTerminal('t2').unseenResultAt).toEqual(expect.any(Number));
  });

  test('the next turn starting clears it', () => {
    seedTab('t1'); seedTab('t2');
    state.setActiveTerminal('t2');
    manager.updateTerminalStatus('t1', 'ready');
    manager.updateTerminalStatus('t1', 'working');
    expect(state.getTerminal('t1').unseenResultAt).toBeNull();
  });

  // The same edge drops a report of work done (services/PilotReports.js): the
  // Ground crew must not close a session that took more work since.
  describe('a report of work done', () => {
    test('outlives the end of the turn that made it', () => {
      seedTab('t1', { doneReportAt: 1000 });
      manager.updateTerminalStatus('t1', 'ready');
      expect(state.getTerminal('t1').doneReportAt).toBe(1000);
    });

    test('is dropped by the next turn starting', () => {
      seedTab('t1', { status: 'ready', doneReportAt: 1000 });
      manager.updateTerminalStatus('t1', 'working');
      expect(state.getTerminal('t1').doneReportAt).toBeNull();
    });

    // So is the mark that the pilot has the turn's result (done or ready):
    // the next turn's result is new, and nobody read it.
    test('as is the mark that the pilot has the last turn\'s result', () => {
      seedTab('t1', { reportedAt: 1000 });
      manager.updateTerminalStatus('t1', 'ready');
      expect(state.getTerminal('t1').reportedAt).toBe(1000);
      manager.updateTerminalStatus('t1', 'working');
      expect(state.getTerminal('t1').reportedAt).toBeNull();
    });

    // And the pull requests it reported ready: the Ground crew reads their
    // landing as the end of its wait, which more work since is not.
    test('and the pull requests it reported ready and waited on', () => {
      seedTab('t1', { reportedAt: 1000, readyPrs: ['https://github.com/o/r/pull/50'] });
      manager.updateTerminalStatus('t1', 'ready');
      expect(state.getTerminal('t1').readyPrs).toEqual(['https://github.com/o/r/pull/50']);
      manager.updateTerminalStatus('t1', 'working');
      expect(state.getTerminal('t1').readyPrs).toBeNull();
    });
  });

  test('revealing a tab opens the Claude view and activates it; an unknown one is refused', () => {
    seedTab('t1');
    const viewClicks = jest.fn();
    document.querySelector('.nav-tab[data-tab="claude"]').addEventListener('click', viewClicks);
    const activate = jest.spyOn(manager, 'setActiveTerminal');
    expect(manager.revealTab('t1')).toBe(true);
    expect(viewClicks).toHaveBeenCalled();
    expect(activate).toHaveBeenCalledWith('t1');
    expect(manager.revealTab('missing')).toBe(false);
  });
});
