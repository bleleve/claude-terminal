/**
 * The Navigator's Pre-fill, through the real question card of ChatView.
 *
 * autopilotUi.test.js checks prefillQuestionCard against a card built by
 * hand; this one walks the card the user actually gets: Pre-fill, answer
 * what is left, Next, Submit, and reads what the session is sent.
 */

function makeApiMock(listeners, calls) {
  const ns = (namespace) => new Proxy({}, {
    get: (_t, method) => (...args) => {
      if (typeof method === 'string' && method.startsWith('on')) {
        listeners[method] = args[0];
        return () => {};
      }
      calls.push({ namespace, method, args });
      return Promise.resolve({ success: true, messages: [] });
    }
  });
  return new Proxy({}, { get: (_t, namespace) => ns(namespace) });
}

let uuidSeq = 0;
Object.defineProperty(global, 'crypto', {
  value: { ...(global.crypto || {}), randomUUID: () => `prefill-uuid-${++uuidSeq}` },
  configurable: true,
});
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = function () {};

describe("Pre-fill on the chat's question card", () => {
  let listeners, calls, wrapper, view, sessionId, autopilotState;

  const flush = async () => { for (let i = 0; i < 3; i++) await new Promise(r => setTimeout(r, 0)); };
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  const answersSent = () => {
    const call = calls.filter((c) => c.namespace === 'chat' && c.method === 'respondPermission').pop();
    return call?.args[0]?.result?.updatedInput?.answers;
  };

  beforeEach(async () => {
    jest.resetModules();
    listeners = {};
    calls = [];
    window.electron_api = makeApiMock(listeners, calls);
    document.body.innerHTML = '';
    wrapper = document.createElement('div');
    document.body.appendChild(wrapper);
    const { createChatView } = require('../../src/renderer/ui/components/ChatView');
    ({ autopilotState } = require('../../src/renderer/state/autopilot.state'));
    view = createChatView(wrapper, { id: 'p1', name: 'Test', path: '/tmp/test' });
    view.sendMessage('go');
    await flush();
    sessionId = view.getSessionId();
  });

  afterEach(() => {
    try { view?.destroy?.(); } catch (_) { /* teardown is best effort */ }
  });

  async function ask(questions, proposal) {
    listeners.onPermissionRequest({ sessionId, requestId: 'r1', toolName: 'AskUserQuestion', input: { questions } });
    autopilotState.set({ proposals: { r1: { requestId: 'r1', agentId: 'navigator', template: 'navigator', kind: 'question', status: 'ready', proposal } } });
    await frame();
    return wrapper.querySelector('.chat-question-card');
  }

  test('the user answers the question left to them: the pre-filled one is still sent', async () => {
    const card = await ask([
      { question: 'Which browser?', options: [{ label: 'Firefox' }, { label: 'Safari' }] },
      { question: 'Squash?', options: [{ label: 'Keep history' }, { label: 'Squash (Recommended)' }] },
    ], { decision: 'answer', answers: { 'Squash?': 'Squash (Recommended)' }, missing: ['Which browser?'] });

    card.querySelector('.autopilot-prefill').click();
    card.querySelector('[data-step="0"] .chat-question-option[data-label="Safari"]').click();
    card.querySelector('.chat-question-submit').click(); // Next
    card.querySelector('.chat-question-submit').click(); // Submit
    await flush();

    expect(answersSent()).toEqual({ 'Which browser?': 'Safari', 'Squash?': 'Squash (Recommended)' });
  });

  test('one question with several answers does not turn the others into checkboxes', async () => {
    const card = await ask([
      { question: 'Which checks?', multiSelect: true, options: [{ label: 'Lint' }, { label: 'Unit' }] },
      { question: 'Which prefix?', options: [{ label: 'feat' }, { label: 'fix' }] },
    ], { decision: 'answer', answers: { 'Which checks?': 'Lint, Unit' }, missing: ['Which prefix?'] });

    card.querySelector('.autopilot-prefill').click();
    card.querySelector('[data-step="1"] .chat-question-option[data-label="feat"]').click();
    card.querySelector('[data-step="1"] .chat-question-option[data-label="fix"]').click();
    card.querySelector('.chat-question-submit').click(); // Submit
    await flush();

    expect(answersSent()).toEqual({ 'Which checks?': 'Lint, Unit', 'Which prefix?': 'fix' });
  });

  test("Pre-fill shows the preview of the option it picks, not the first one's", async () => {
    const card = await ask([
      { question: 'Post this reply?', options: [
        { label: 'Post as is', description: '', preview: 'Hi Sam, the fix ships on Friday.' },
        { label: 'Shorter (Recommended)', description: '', preview: 'Ships Friday.' },
      ] },
      { question: 'Which channel?', options: [{ label: 'Thread' }, { label: 'Channel' }] },
    ], { decision: 'answer', answers: { 'Post this reply?': 'Shorter (Recommended)' }, missing: ['Which channel?'] });

    card.querySelector('.autopilot-prefill').click();
    const shown = [...card.querySelectorAll('[data-step="0"] .chat-question-preview')].filter((p) => !p.hidden).map((p) => p.textContent.trim());
    expect(shown).toEqual(['Ships Friday.']);
  });

  test('Pre-fill moves on to the first question left to the user, and never sends', async () => {
    const card = await ask([
      { question: 'Squash?', options: [{ label: 'Keep history' }, { label: 'Squash (Recommended)' }] },
      { question: 'Which browser?', options: [{ label: 'Firefox' }, { label: 'Safari' }] },
      { question: 'Which prefix?', options: [{ label: 'feat (Recommended)' }, { label: 'fix' }] },
    ], { decision: 'answer', answers: { 'Squash?': 'Squash (Recommended)', 'Which prefix?': 'feat (Recommended)' }, missing: ['Which browser?'] });

    card.querySelector('.autopilot-prefill').click();
    expect(card.dataset.currentStep).toBe('1');
    expect(card.querySelector('.chat-question-group.active').dataset.step).toBe('1');

    card.querySelector('[data-step="1"] .chat-question-option[data-label="Firefox"]').click();
    card.querySelector('.chat-question-submit').click(); // Next, to the last step
    await flush();
    // The last step is filled but waits for the user's Submit.
    expect(answersSent()).toBeUndefined();
    expect(card.querySelector('[data-step="2"] .chat-question-option.selected').dataset.label).toBe('feat (Recommended)');

    card.querySelector('.chat-question-submit').click();
    await flush();
    expect(answersSent()).toEqual({ 'Squash?': 'Squash (Recommended)', 'Which browser?': 'Firefox', 'Which prefix?': 'feat (Recommended)' });
  });
});
