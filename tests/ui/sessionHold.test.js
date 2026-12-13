/**
 * A session another one put on hold (ui/components/terminal/sessionHold.js).
 *
 * A pilot tells one of its sessions to stop and change nothing until it
 * writes again: the session answers and ends its turn, and its tab used to
 * read as a session at rest, or as a result to read, so the user could not
 * tell it from a session that died. The hold now goes on the tab from the
 * message that asks for it, says who it waits on and why, and lasts until the
 * next message reaches the session.
 *
 * The chat view is the real one, driven through the same `sendMessage` an
 * agent's tab_send goes through, and through its send button as the user
 * would; the tab bar is the real TerminalManager's; the tabs' state is real.
 */

jest.mock('../../src/renderer/services/TerminalSessionService', () => ({
  saveTerminalSessions: jest.fn(),
  loadTerminalSessions: jest.fn(),
  isChatServiceHandle: (id) => typeof id === 'string' && id.startsWith('chat-'),
}));
jest.mock('../../src/renderer/ui/components/Modal', () => ({
  showConfirm: () => Promise.resolve(false),
  showPrompt: () => Promise.resolve(null),
  showModal: () => {},
  closeModal: () => {},
}));

Object.defineProperty(global, 'crypto', { value: { randomUUID: require('node:crypto').randomUUID }, configurable: true });
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = function () {};

const project = { id: 'p1', name: 'acme', path: '/code/acme' };
const HOLD = { kind: 'hold', reason: 'A review reads its worktree', by: 'tab-pilot', byName: 'Checkout plan' };

function makeApi(listeners, calls) {
  return new Proxy({}, { get: (_t, ns) => new Proxy({}, {
    get: (_t, method) => (...args) => {
      if (typeof method === 'string' && method.startsWith('on')) {
        listeners[method] = args[0];
        return () => {};
      }
      calls.push({ ns, method, args });
      return Promise.resolve({ success: true, messages: [] });
    },
  }) });
}

describe('the hold itself', () => {
  const H = require('../../src/renderer/ui/components/terminal/sessionHold');

  test('kept to what it can say: a kind, one line of reason, who asked, when', () => {
    expect(H.makeHold({ reason: '  A review\n reads  its worktree ', by: 'tab-pilot', byName: ' Checkout plan ' }, 5))
      .toEqual({ kind: 'hold', reason: 'A review reads its worktree', by: 'tab-pilot', bySession: null, byName: 'Checkout plan', at: 5 });
    expect(H.makeHold({ kind: 'question', reason: 'Split?', at: 9 }).kind).toBe('question');
    expect(H.makeHold({ kind: 'nonsense' }, 1)).toEqual({ kind: 'hold', reason: '', by: null, bySession: null, byName: '', at: 1 });
    expect(H.makeHold({ reason: 'x'.repeat(500) }).reason).toHaveLength(200);
    expect(H.makeHold(null)).toBeNull();
  });

  test('says who it waits on, by the name its tab has now, and what ends it', () => {
    const held = H.makeHold(HOLD);
    const terminals = new Map([[1, { tabId: 'tab-pilot', name: 'Checkout plan (renamed)' }]]);
    expect(H.holderOf(held, terminals)).toEqual({ id: 1, td: terminals.get(1) });
    expect(H.holderName(held, terminals)).toBe('Checkout plan (renamed)');
    // Closed since: the name it had.
    expect(H.holderOf(held, new Map())).toBeNull();
    expect(H.holderName(held, new Map())).toBe('Checkout plan');
    // After a restart its tab has another id: its conversation's still finds it.
    const restarted = new Map([[7, { tabId: 'tab-new', claudeSessionId: 'cli-pilot', name: 'Checkout plan' }]]);
    expect(H.holderOf(held, restarted)).toBeNull();
    expect(H.holderOf(H.makeHold({ ...HOLD, bySession: 'cli-pilot' }), restarted)).toEqual({ id: 7, td: restarted.get(7) });
    expect(H.holdHead(held)).toBe('Put on hold by Checkout plan');
    expect(H.holdHead({ ...held, byName: '' }, '')).toBe('Put on hold by another session');
    expect(H.holdHead({ ...held, kind: 'question' })).toBe("Waiting for Checkout plan's answer");
    expect(H.holdTitle(held, 'Checkout plan').split('\n')).toEqual([
      'Put on hold by Checkout plan',
      'A review reads its worktree',
      'It resumes on the next message it gets, from that session or from you.',
    ]);
  });
});

describe('a chat session put on hold', () => {
  let view, listeners, calls, wrapper, state;

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    try { view?.destroy(); } catch (_) { /* teardown is best effort */ }
    view = null;
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  async function mount() {
    jest.resetModules();
    listeners = {};
    calls = [];
    window.electron_api = makeApi(listeners, calls);
    document.body.innerHTML = '';
    state = require('../../src/renderer/state/terminals.state');
    state.addTerminal('t1', { project, mode: 'chat', name: 'ENG-12 Address form', tabId: 'tab-12' }, { activate: false });
    wrapper = document.createElement('div');
    wrapper.className = 'terminal-wrapper chat-wrapper';
    document.body.appendChild(wrapper);
    view = require('../../src/renderer/ui/components/ChatView')
      .createChatView(wrapper, project, { terminalId: 't1', background: true });
    await jest.advanceTimersByTimeAsync(150);
  }

  const sends = () => calls.filter((c) => c.ns === 'chat' && (c.method === 'start' || c.method === 'send'));
  const held = () => state.getTerminal('t1').onHold;
  const banner = () => wrapper.querySelector('.chat-wait-banner');

  test('from the message that asks for it, the tab and the banner say who it waits on and why', async () => {
    await mount();
    view.sendMessage('Hold: change nothing until I write again.', [], [], { background: true, hold: HOLD });
    // The state notifies its subscribers (the banner) on the next frame.
    await jest.advanceTimersByTimeAsync(50);

    expect(sends()).toHaveLength(1);
    expect(held()).toEqual({ ...HOLD, bySession: null, at: expect.any(Number) });
    expect(require('../../src/renderer/services/TerminalSessionService').saveTerminalSessions).toHaveBeenCalled();
    expect(banner().hidden).toBe(false);
    const card = banner().querySelector('.chat-wait-card--hold');
    expect(card.querySelector('.chat-wait-head').textContent).toMatch(/^Put on hold by Checkout plansince /);
    expect(card.querySelector('.chat-wait-reason').textContent).toBe('A review reads its worktree');
    // The pilot's tab is not open in this test: nothing to go to.
    expect(card.querySelector('[data-hold-action="open"]')).toBeNull();
  });

  test('the next message lifts it, whether the pilot writes again or the user types in the tab', async () => {
    await mount();
    view.sendMessage('Hold.', [], [], { background: true, hold: HOLD });
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(50);
    expect(banner().hidden).toBe(false);
    view.sendMessage('The review is in: go on.', [], [], { background: true });
    await jest.advanceTimersByTimeAsync(50);
    expect(held()).toBeNull();
    expect(banner().hidden).toBe(true);

    view.sendMessage('Hold again.', [], [], { background: true, hold: HOLD });
    await jest.advanceTimersByTimeAsync(0);
    expect(held()).toMatchObject({ kind: 'hold' });
    wrapper.querySelector('.chat-input').textContent = 'carry on';
    wrapper.querySelector('.chat-send-btn').click();
    await jest.advanceTimersByTimeAsync(0);
    expect(sends().at(-1).args[0].text).toBe('carry on');
    expect(held()).toBeNull();
  });

  test('a hold queued behind a message still going out applies when it goes, in order', async () => {
    await mount();
    view.sendMessage('first', [], [], { background: true });
    view.sendMessage('Hold.', [], [], { background: true, hold: HOLD });
    await jest.advanceTimersByTimeAsync(0);
    expect(sends().map((c) => c.args[0].prompt ?? c.args[0].text)).toEqual(['first', 'Hold.']);
    expect(held()).toMatchObject({ kind: 'hold', reason: 'A review reads its worktree' });

    view.sendMessage('Hold.', [], [], { background: true, hold: HOLD });
    view.sendMessage('Never mind, go on.', [], [], { background: true });
    await jest.advanceTimersByTimeAsync(0);
    expect(held()).toBeNull();
  });

  test('a message nobody held leaves a tab that is not on hold untouched', async () => {
    await mount();
    const { saveTerminalSessions } = require('../../src/renderer/services/TerminalSessionService');
    view.sendMessage('hello', [], [], { background: true });
    await jest.advanceTimersByTimeAsync(0);
    expect(held()).toBeUndefined();
    expect(saveTerminalSessions).not.toHaveBeenCalled();
  });
});

describe('the banner of a held session (chat/waitBanner.js)', () => {
  let state, banner, host, TM;

  beforeEach(() => {
    jest.resetModules();
    jest.doMock('../../src/renderer/ui/components/TerminalManager', () => ({ revealTab: jest.fn() }));
    TM = require('../../src/renderer/ui/components/TerminalManager');
    state = require('../../src/renderer/state/terminals.state');
    document.body.innerHTML = '<div class="chat-wait-banner" hidden></div>';
    host = document.querySelector('.chat-wait-banner');
  });
  afterEach(() => {
    banner?.destroy();
    jest.dontMock('../../src/renderer/ui/components/TerminalManager');
  });

  function seed(childExtra, { pilot = true } = {}) {
    state.terminalsState.set({ terminals: new Map([
      ...(pilot ? [[1, { project, mode: 'chat', name: 'Checkout plan', tabId: 'tab-pilot', topicRole: 'pilot' }]] : []),
      [2, { project, mode: 'chat', name: 'ENG-12', tabId: 'tab-12', ...childExtra }],
    ]), activeTerminal: 2 });
    banner = require('../../src/renderer/ui/components/chat/waitBanner').createWaitBanner({ hostEl: host, getTerminalId: () => 2 });
  }

  test('Show opens the tab it waits on', () => {
    seed({ onHold: { ...HOLD, at: Date.now() } });
    const button = host.querySelector('[data-hold-action="open"]');
    expect(button.textContent).toBe('Show');
    expect(button.title).toBe('Go to Checkout plan');
    button.click();
    expect(TM.revealTab).toHaveBeenCalledWith(1);
  });

  test('a question waits for the answer; without a reason, it says what ends the wait', () => {
    seed({ onHold: { kind: 'question', reason: '', by: 'tab-pilot', byName: 'Checkout plan', at: Date.now() } });
    expect(host.querySelector('.chat-wait-head').textContent).toMatch(/^Waiting for Checkout plan's answer/);
    expect(host.querySelector('.chat-wait-reason').textContent).toBe('It resumes on the next message it gets, from that session or from you.');
  });

  test('its pilot renamed then closed: the card follows, and keeps the name it last had', () => {
    seed({ onHold: { ...HOLD, at: Date.now() } });
    state.updateTerminal(1, { name: 'Checkout v2' });
    banner.draw();
    expect(host.querySelector('.chat-wait-head').textContent).toMatch(/^Put on hold by Checkout v2/);
    const terminals = new Map(state.terminalsState.get().terminals);
    terminals.delete(1);
    state.terminalsState.set({ terminals });
    banner.draw();
    expect(host.querySelector('.chat-wait-head').textContent).toMatch(/^Put on hold by Checkout plan/);
    expect(host.querySelector('[data-hold-action="open"]')).toBeNull();
  });

  test('beside a dated wait, the hold comes first', () => {
    seed({ onHold: { ...HOLD, at: Date.now() }, wait: { at: new Date(Date.now() + 86400e3).toISOString(), reason: 'window closes', auto: false, setBy: 'session' } });
    expect([...host.querySelectorAll('.chat-wait-card')].map((c) => c.classList.contains('chat-wait-card--hold'))).toEqual([true, false]);
  });
});

describe('the tab of a held session', () => {
  let manager, state;

  function makeApiMock() {
    const ns = () => new Proxy({}, {
      get: (_t, method) => (...args) => (typeof method === 'string' && method.startsWith('on') ? () => {} : Promise.resolve({ success: true })),
    });
    return new Proxy({}, { get: () => ns() });
  }

  const seedTab = (id, data = {}) => {
    state.addTerminal(id, { name: 'Tab', project, projectIndex: 0, mode: 'chat', status: 'ready', ...data }, { activate: false });
    const tab = document.createElement('div');
    tab.className = 'terminal-tab';
    tab.dataset.id = id;
    tab.innerHTML = '<span class="status-dot"></span><span class="tab-name">Tab</span>';
    document.getElementById('terminals-tabs').appendChild(tab);
    return tab;
  };

  beforeEach(() => {
    jest.resetModules();
    window.electron_api = makeApiMock();
    document.body.innerHTML = '<div id="terminals-tabs"></div><div id="terminals-container"></div><div id="empty-terminals"></div><div id="terminals-filter"><span id="filter-project-name"></span></div>';
    state = require('../../src/renderer/state/terminals.state');
    const { TerminalManager } = require('../../src/renderer/ui/components/TerminalManager');
    manager = new TerminalManager();
  });

  afterEach(() => {
    try { state.clearAllTerminals(() => {}); } catch (_) { /* best effort */ }
  });

  test('a pause mark in place of the dot, with who it waits on and why on its tooltip', () => {
    seedTab('p', { name: 'Checkout plan', tabId: 'tab-pilot' });
    const tab = seedTab('c', { name: 'ENG-12', tabId: 'tab-12', onHold: { ...HOLD, at: 1 }, unseenResultAt: 5 });
    manager._markUnseenResults();
    expect(tab.classList.contains('on-hold')).toBe(true);
    expect(tab.querySelector('.status-dot').title).toBe('Put on hold by Checkout plan\nA review reads its worktree\nIt resumes on the next message it gets, from that session or from you.');

    state.updateTerminal('c', { onHold: null });
    manager._markUnseenResults();
    expect(tab.classList.contains('on-hold')).toBe(false);
    expect(tab.querySelector('.status-dot').hasAttribute('title')).toBe(false);
  });

  test('a dated wait says more than a hold; a hold more than scheduled jobs', () => {
    const tab = seedTab('c', { onHold: { ...HOLD, at: 1 }, wait: { at: new Date(Date.now() + 86400e3).toISOString(), reason: 'r' } });
    manager._markUnseenResults();
    expect(tab.classList.contains('waits-until')).toBe(true);
    expect(tab.classList.contains('on-hold')).toBe(false);

    state.updateTerminal('c', { wait: null, crons: [{ id: 'j1', cron: '0 9 * * *', prompt: 'check', nextAt: new Date().toISOString() }] });
    manager._markUnseenResults();
    expect(tab.classList.contains('on-hold')).toBe(true);
    expect(tab.classList.contains('has-crons')).toBe(false);
  });
});
