/**
 * Who a chat session owes a word to (services/PilotStalls.js), noted where
 * every message goes out: ChatView's send. A message its pilot framed, as a
 * brief or a tab_send, is work it owes the pilot a report on; one the user
 * types makes it theirs. The Navigator reads that to tell a topic that
 * stalled. The chat view, the tabs' state and the relayed format are real.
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

describe('a chat session and its pilot', () => {
  let view, wrapper, state, calls;

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    try { view?.destroy(); } catch (_) { /* teardown is best effort */ }
    view = null;
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  async function mount(options = {}) {
    jest.resetModules();
    calls = [];
    window.electron_api = makeApi({}, calls);
    document.body.innerHTML = '';
    state = require('../../src/renderer/state/terminals.state');
    state.addTerminal('t2', { project, mode: 'chat', name: 'ENG-31 Retry policy', tabId: 'tab-2' }, { activate: false });
    wrapper = document.createElement('div');
    wrapper.className = 'terminal-wrapper chat-wrapper';
    document.body.appendChild(wrapper);
    view = require('../../src/renderer/ui/components/ChatView')
      .createChatView(wrapper, project, { terminalId: 't2', background: true, ...options });
    await jest.advanceTimersByTimeAsync(150);
  }

  const owes = () => state.getTerminal('t2').owesPilotSince;
  const fromPilot = (text) => require('../../src/renderer/ui/components/chat/relayedReports').formatMessage({ text, sender: 'pilot', from: 'Billing revamp', tab: 'tab-1' });

  test('the pilot\'s brief, sent as the tab opens: it owes the pilot a word', async () => {
    jest.resetModules();
    const { formatMessage } = require('../../src/renderer/ui/components/chat/relayedReports');
    await mount({ initialPrompt: formatMessage({ text: 'Your brief is brief.md. Do not merge.', sender: 'pilot', from: 'Billing revamp', tab: 'tab-1' }) });
    expect(owes()).toEqual(expect.any(Number));
  });

  test('a tab_send from the pilot does; one from another session or an unframed prompt does not', async () => {
    await mount();
    view.sendMessage('The check "lint" fails on #41: fix it.', [], [], { background: true });
    await jest.advanceTimersByTimeAsync(0);
    expect(owes()).toBeFalsy();
    view.sendMessage(fromPilot('Merge main, push, report when green.'), [], [], { background: true });
    await jest.advanceTimersByTimeAsync(0);
    expect(owes()).toEqual(expect.any(Number));
  });

  test('the user typing into it makes it theirs', async () => {
    await mount();
    view.sendMessage(fromPilot('Fix F1 to F3.'), [], [], { background: true });
    await jest.advanceTimersByTimeAsync(0);
    expect(owes()).toEqual(expect.any(Number));
    wrapper.querySelector('.chat-input').textContent = 'tu en es où ?';
    wrapper.querySelector('.chat-send-btn').click();
    await jest.advanceTimersByTimeAsync(0);
    const sent = calls.filter((c) => c.ns === 'chat' && (c.method === 'start' || c.method === 'send')).at(-1).args[0];
    expect(sent.text ?? sent.prompt).toBe('tu en es où ?');
    expect(owes()).toBeNull();
  });
});
