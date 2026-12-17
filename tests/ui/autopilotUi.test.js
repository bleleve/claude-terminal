/**
 * The Autopilot where the user meets it: the pack on the dashboard, the
 * proposal on a session's card and on the board's card.
 */

jest.mock('../../src/renderer/ui/components/TerminalManager', () => ({ revealTab: jest.fn(), confirmCloseTopic: jest.fn() }));
jest.mock('../../src/renderer/ui/components/Toast', () => ({ showToast: jest.fn() }));
jest.mock('../../src/renderer/services/AgentService', () => ({ loadAgents: jest.fn() }));

const A = require('../../src/shared/autopilot');
const { autopilotState } = require('../../src/renderer/state/autopilot.state');
const Strip = require('../../src/renderer/ui/components/AutopilotStrip');
const Suggestion = require('../../src/renderer/ui/components/chat/autopilotSuggestion');
const Lessons = require('../../src/renderer/ui/components/AutopilotLessons');
const TerminalManager = require('../../src/renderer/ui/components/TerminalManager');
const AgentService = require('../../src/renderer/services/AgentService');

const ready = { requestId: 'r1', agentId: 'navigator', template: 'navigator', kind: 'plan', status: 'ready', proposal: { decision: 'approve', reason: 'As asked' } };
let api;

function store({ navigator = true, custom = false } = {}) {
  const s = A.emptyStore();
  s.defaults.agents[0].enabled = navigator;
  if (custom) s.projects.p1 = { overrides: {}, agents: [A.normalizeAgent({ id: 'c1', name: 'Strict', instructions: 'x', kinds: ['plan'], enabled: true })] };
  s.stats['p1:navigator'] = { proposed: 4, acceptedUnchanged: 3, changed: 1, rejected: 0, streak: 0 };
  return s;
}

beforeEach(() => {
  jest.clearAllMocks();
  api = {
    setShift: jest.fn(), setAgentEnabled: jest.fn(), removeAgent: jest.fn(), addAgent: jest.fn(),
    confirm: jest.fn(), dismiss: jest.fn(), setMode: jest.fn(), declineAuto: jest.fn(), setRemoteFixes: jest.fn(),
    addLesson: jest.fn().mockResolvedValue({ success: true }), removeLesson: jest.fn(), suggestLessons: jest.fn(),
  };
  window.electron_api = { autopilot: api };
  document.body.innerHTML = '<section id="host"></section>';
  autopilotState.set({ store: store(), proposals: {}, handled: {} });
});

describe('the pack on the dashboard', () => {
  test("a project's pack: its agents, their switch, mode, kinds and what they got right", () => {
    autopilotState.set({ store: store({ custom: true }) });
    const host = document.getElementById('host');
    Strip.mount(host, { projectId: 'p1' });
    const agents = [...host.querySelectorAll('.autopilot-agent')];
    expect(agents.map((a) => a.querySelector('.autopilot-agent-name').textContent)).toEqual(['Navigator', 'Ground crew', 'Mechanic', 'Strict']);
    expect(agents[0].querySelector('.autopilot-mode').textContent).toBe('ASK');
    expect(agents[0].querySelector('.autopilot-agent-stats').textContent).toBe('Taken as proposed: 3 of 4');
    // A template from the default pack is switched off here, not removed; an agent of its own can be.
    expect(agents[0].querySelector('.autopilot-remove')).toBeNull();
    agents[3].querySelector('.autopilot-remove').click();
    expect(api.removeAgent).toHaveBeenCalledWith({ projectId: 'p1', agentId: 'c1' });
  });

  test('a switch writes for this project only', () => {
    const host = document.getElementById('host');
    Strip.mount(host, { projectId: 'p1' });
    const toggle = host.querySelector('.autopilot-toggle');
    toggle.checked = false;
    toggle.dispatchEvent(new Event('change', { bubbles: true }));
    expect(api.setAgentEnabled).toHaveBeenCalledWith({ projectId: 'p1', agentId: 'navigator', enabled: false });
  });

  test('End shift, then the strip says the shift is over and offers to start it', () => {
    const host = document.getElementById('host');
    Strip.mount(host, { projectId: null });
    host.querySelector('.autopilot-shift').click();
    expect(api.setShift).toHaveBeenCalledWith(false);
    autopilotState.set({ store: { ...store(), onShift: false } });
    return new Promise((r) => requestAnimationFrame(r)).then(() => {
      expect(host.querySelector('.autopilot-off')).not.toBeNull();
      expect(host.querySelector('.autopilot-shift').textContent).toBe('Start shift');
    });
  });

  test('the Ground crew is a rule: nothing to teach it, only a way to read what it does', () => {
    const host = document.getElementById('host');
    Strip.mount(host, { projectId: 'p1' });
    const crew = host.querySelector('.autopilot-agent[data-agent-id="ground-crew"]');
    expect(crew.querySelector('.autopilot-agent-meta').textContent).toContain('Finished topics');
    expect(crew.querySelector('.autopilot-rules')).toBeNull();
    expect(crew.querySelector('.autopilot-edit').textContent).toBe('How it works');
    const nav = host.querySelector('.autopilot-agent[data-agent-id="navigator"]');
    expect(nav.querySelector('.autopilot-rules')).not.toBeNull();
    expect(nav.querySelector('.autopilot-edit').textContent).toBe('Instructions');
  });

  test('every card has the same four zones, whatever it holds, and the suggestion stays out of them', () => {
    const host = document.getElementById('host');
    const s = store();
    s.stats['p1:navigator'] = { proposed: 5, acceptedUnchanged: 5, changed: 0, rejected: 0, streak: 5 };
    host.innerHTML = Strip.stripHtml(s, 'p1', {});
    const zones = (card) => [...card.children].map((c) => c.className.split(' ')[0]);
    for (const card of host.querySelectorAll('.autopilot-agent')) {
      expect(zones(card)).toEqual(['autopilot-avatar', 'autopilot-agent-name', 'autopilot-agent-controls', 'autopilot-agent-meta', 'autopilot-agent-measure', 'autopilot-agent-foot']);
    }
    const nav = host.querySelector('.autopilot-agent[data-agent-id="navigator"]');
    // One span a kind on a single line; the whole list in its title for when it is cut.
    expect([...nav.querySelectorAll('.autopilot-agent-kind')].map((k) => k.textContent)).toEqual(['Questions', 'Plans', 'Reports', 'Stalled sessions']);
    expect(nav.querySelector('.autopilot-agent-kinds').title).toBe('Questions · Plans · Reports · Stalled sessions');
    const links = nav.querySelector('.autopilot-agent-foot .autopilot-agent-links');
    expect([...links.children].map((b) => b.className)).toEqual(['autopilot-rules', 'autopilot-edit']);
    // The suggestion is a line under the head, naming the agent, not a block inside its card.
    expect(nav.querySelector('.autopilot-nudge')).toBeNull();
    const nudge = host.querySelector('.autopilot-nudges > .autopilot-nudge');
    expect(nudge.dataset.agentId).toBe('navigator');
    expect(nudge.querySelector('strong').textContent).toBe('Navigator');
  });

  test('the measure: the share taken as proposed in ASK, its meter kept in place and hidden otherwise', () => {
    const host = document.getElementById('host');
    const s = store();
    host.innerHTML = Strip.stripHtml(s, 'p1', {});
    const nav = host.querySelector('.autopilot-agent[data-agent-id="navigator"]');
    // Formatted for the app's language ("75 %" in French), so compared without its spaces.
    expect(nav.querySelector('.autopilot-agent-rate').textContent.replace(/\s/g, '')).toBe('75%');
    expect(nav.querySelector('.autopilot-meter').classList.contains('empty')).toBe(false);
    expect(nav.querySelector('.autopilot-meter > span').style.width).toBe('75%');
    // Nothing proposed yet: no rate, the meter's place kept.
    const crew = host.querySelector('.autopilot-agent[data-agent-id="ground-crew"]');
    expect(crew.querySelector('.autopilot-agent-rate')).toBeNull();
    expect(crew.querySelector('.autopilot-meter').classList.contains('empty')).toBe(true);
    // In AUTO it answers rather than proposes: no rate either.
    s.defaults.agents[0].mode = 'auto';
    host.innerHTML = Strip.stripHtml(s, 'p1', {});
    expect(host.querySelector('.autopilot-agent[data-agent-id="navigator"] .autopilot-agent-rate')).toBeNull();
    expect(host.querySelector('.autopilot-agent[data-agent-id="navigator"] .autopilot-meter').classList.contains('empty')).toBe(true);
  });

  test('either button opens Capacités > Agents on that agent', () => {
    jest.useFakeTimers();
    document.body.insertAdjacentHTML('beforeend', '<button class="nav-tab" data-tab="agents"></button>');
    const tab = document.querySelector('.nav-tab[data-tab="agents"]');
    const opened = jest.fn();
    tab.addEventListener('click', opened);
    const asked = [];
    document.addEventListener('ct-open-autopilot-agent', (e) => asked.push(e.detail.agentId));
    const host = document.getElementById('host');
    Strip.mount(host, { projectId: 'p1' });
    host.querySelector('.autopilot-agent[data-agent-id="mechanic"] .autopilot-edit').click();
    jest.runAllTimers();
    jest.useRealTimers();
    expect(opened).toHaveBeenCalled();
    expect(asked).toEqual(['mechanic']);
  });

  test("the Mechanic's relay to remote sessions: a switch of its own on its card alone, written for this project", () => {
    const s = store();
    s.projects.p1 = { overrides: { mechanic: { remoteFixes: false } }, agents: [] };
    autopilotState.set({ store: s });
    const host = document.getElementById('host');
    Strip.mount(host, { projectId: 'p1' });
    expect(host.querySelectorAll('.autopilot-remote')).toHaveLength(1);
    const row = host.querySelector('.autopilot-agent[data-agent-id="mechanic"] .autopilot-remote');
    expect(row.textContent.trim()).toBe('Nudge remote sessions');
    // Not a chip beside ASK: a line of its own.
    expect(row.closest('.autopilot-agent-meta')).toBeNull();
    const toggle = row.querySelector('.autopilot-remote-toggle');
    expect(toggle.checked).toBe(false);
    toggle.checked = true;
    toggle.dispatchEvent(new Event('change', { bubbles: true }));
    expect(api.setRemoteFixes).toHaveBeenCalledWith({ projectId: 'p1', agentId: 'mechanic', enabled: true });
    // The agent's own switch is not touched by it.
    expect(api.setAgentEnabled).not.toHaveBeenCalled();
    // The default pack nudges them.
    document.body.innerHTML = '<section id="host2"></section>';
    const other = document.getElementById('host2');
    Strip.mount(other, { projectId: null });
    const toggle2 = other.querySelector('.autopilot-remote-toggle');
    expect(toggle2.checked).toBe(true);
    toggle2.checked = false;
    toggle2.dispatchEvent(new Event('change', { bubbles: true }));
    expect(api.setRemoteFixes).toHaveBeenLastCalledWith({ projectId: null, agentId: 'mechanic', enabled: false });
  });

  test('hidden until the store has loaded', () => {
    autopilotState.set({ store: null });
    const host = document.getElementById('host');
    Strip.mount(host);
    expect(host.hidden).toBe(true);
  });
});

describe('adding an agent: one of the user\'s own, never a fourth kind of rule', () => {
  const openModal = async () => {
    const host = document.getElementById('host');
    Strip.mount(host, { projectId: 'p1' });
    host.querySelector('.autopilot-add').click();
    for (let i = 0; i < 5 && !document.getElementById('autopilot-add-modal'); i++) await new Promise((r) => setTimeout(r, 0));
    return document.getElementById('autopilot-add-modal');
  };
  afterEach(() => document.getElementById('autopilot-add-modal')?.remove());

  test("lists the user's agents by name and adds a reference to the picked one", async () => {
    AgentService.loadAgents.mockResolvedValue([
      { id: 'strict-reviewer', name: 'Strict reviewer', description: 'Reviews plans', model: 'opus' },
      { id: 'helper', name: 'Helper', description: '', model: 'sonnet' },
      { id: '../escape', name: 'Bad', description: '' },
    ]);
    api.addAgent.mockResolvedValue({ success: true });
    const modal = await openModal();
    expect([...modal.querySelectorAll('.autopilot-own input')].map((i) => i.value)).toEqual(['strict-reviewer', 'helper']);
    expect(modal.querySelector('.autopilot-own-model').textContent).toBe('opus');
    expect([...modal.querySelectorAll('.autopilot-kinds input')].map((i) => i.value)).toEqual(['question', 'plan']);
    // No instructions to type: the agent's own file is what it follows.
    expect(modal.querySelector('textarea')).toBeNull();
    modal.querySelector('.autopilot-own input[value="helper"]').checked = true;
    modal.querySelector('.autopilot-kinds input[value="question"]').checked = false;
    modal.querySelector('[data-action="confirm"]').click();
    await new Promise((r) => setTimeout(r, 0));
    expect(api.addAgent).toHaveBeenCalledWith({ projectId: 'p1', agent: { agentRef: 'helper', name: 'Helper', kinds: ['plan'] } });
  });

  test('an agent already in the pack is not offered twice', async () => {
    const s = store();
    s.projects.p1 = { overrides: {}, agents: [A.normalizeAgent({ id: 'c2', agentRef: 'helper', kinds: ['plan'], enabled: true })] };
    autopilotState.set({ store: s });
    AgentService.loadAgents.mockResolvedValue([{ id: 'helper', name: 'Helper' }, { id: 'other', name: 'Other' }]);
    const modal = await openModal();
    expect([...modal.querySelectorAll('.autopilot-own input')].map((i) => i.value)).toEqual(['other']);
  });

  test('without agents of their own: says where to create one, and there is nothing to confirm', async () => {
    AgentService.loadAgents.mockResolvedValue([]);
    const modal = await openModal();
    expect(modal.querySelector('.autopilot-own-none')).not.toBeNull();
    expect(modal.querySelector('.autopilot-create-agent')).not.toBeNull();
    expect(modal.querySelector('[data-action="confirm"]').hasAttribute('disabled')).toBe(true);
  });
});

describe('companions', () => {
  const { companionSvg, colorFor } = require('../../src/renderer/ui/components/companion');
  const rectsOf = (svg, cls) => [...new DOMParser().parseFromString(svg, 'image/svg+xml').querySelectorAll(`rect.${cls}`)];

  test("a template wears its role; a custom agent is the plain mascot in a colour that stays its own", () => {
    expect(rectsOf(companionSvg({ template: 'navigator' }), 'cp-gold').length).toBeGreaterThan(0);
    const custom = companionSvg({ id: 'custom-abc' });
    expect(rectsOf(custom, 'cp-gold')).toHaveLength(0);
    expect(rectsOf(custom, 'cp-body')).toHaveLength(6); // the mascot alone
    expect(custom).toContain(`data-topic-color="${colorFor('custom-abc')}"`);
    expect(colorFor('custom-abc')).toBe(colorFor('custom-abc'));
  });

  test('the aviation gear: each role its own parts, and none ever covers the eyes', () => {
    const { GEAR } = require('../../src/renderer/ui/components/companion');
    expect(Object.keys(GEAR)).toEqual(['navigator', 'mechanic', 'ground-crew']);
    // The captain's cap, and a uniform with a gold-edged board on each shoulder,
    // under the face: level with the eyes the boards read as hair.
    expect(rectsOf(companionSvg({ template: 'navigator' }), 'cp-cap').length).toBe(1);
    const boards = GEAR.navigator.filter(([, , , , part]) => part === 'gold').slice(1);
    expect(boards.map(([x, y]) => [x, y])).toEqual([[0, 10], [11, 10]]);
    // The hard hat and the adjustable wrench with its screw.
    expect(rectsOf(companionSvg({ template: 'mechanic' }), 'cp-hardhat').length).toBeGreaterThan(0);
    expect(rectsOf(companionSvg({ template: 'mechanic' }), 'cp-screw').length).toBe(1);
    expect(rectsOf(companionSvg({ template: 'ground-crew' }), 'cp-vest').length).toBe(2);
    expect(rectsOf(companionSvg({ template: 'ground-crew' }), 'cp-wand').length).toBe(2);
    // Eye pixels, awake (rows 5-6) and thinking (rows 4-5), columns 4-5 and 8-9.
    const eyes = [];
    for (const y of [4, 5, 6]) for (const x of [4, 5, 8, 9]) eyes.push([x, y]);
    for (const [role, parts] of Object.entries(GEAR)) {
      for (const [x, y, w, h] of parts) {
        const covered = eyes.filter(([ex, ey]) => ex >= x && ex < x + w && ey >= y && ey < y + h);
        expect({ role, rect: [x, y, w, h], covered }).toEqual({ role, rect: [x, y, w, h], covered: [] });
      }
    }
  });

  test('the face says the state: eyes shut and a z asleep, eyes up thinking', () => {
    const eyes = (state) => rectsOf(companionSvg({ state }), 'cp-face').slice(0, 2).map((r) => [r.getAttribute('y'), r.getAttribute('height')]);
    expect(eyes('awake')).toEqual([['5', '2'], ['5', '2']]);
    expect(eyes('asleep')).toEqual([['6', '1'], ['6', '1']]);
    expect(eyes('thinking')).toEqual([['4', '2'], ['4', '2']]);
    expect(rectsOf(companionSvg({ state: 'asleep' }), 'cp-z').length).toBeGreaterThan(0);
    expect(rectsOf(companionSvg({ state: 'awake' }), 'cp-z')).toHaveLength(0);
  });

  test("in the strip: asleep when off or off shift, thinking on a proposal, a badge for those waiting", () => {
    const host = document.getElementById('host');
    autopilotState.set({ store: store({ navigator: false }), proposals: {} });
    Strip.mount(host, { projectId: 'p1' });
    expect(host.querySelector('.autopilot-agent').dataset.state).toBe('asleep');

    autopilotState.set({ store: store(), proposals: { r1: { ...ready, projectId: 'p1', status: 'thinking' } } });
    return new Promise((r) => requestAnimationFrame(r)).then(() => {
      const agent = host.querySelector('.autopilot-agent');
      expect(agent.dataset.state).toBe('thinking');
      expect(agent.querySelector('.autopilot-agent-stats').textContent).toBe('Thinking…');
      autopilotState.set({ proposals: { r1: { ...ready, projectId: 'p1' }, r2: { ...ready, requestId: 'r2', projectId: 'p1' }, r3: { ...ready, requestId: 'r3', projectId: 'p2' } } });
      return new Promise((r) => requestAnimationFrame(r));
    }).then(() => {
      expect(host.querySelector('.autopilot-badge').textContent).toBe('2'); // p2's is not this project's
      autopilotState.set({ store: { ...store(), onShift: false } });
      return new Promise((r) => requestAnimationFrame(r));
    }).then(() => {
      expect(host.querySelector('.autopilot-agent').dataset.state).toBe('asleep');
    });
  });
});

describe('a proposal', () => {
  test('says what the agent thinks, proposes, or why it has nothing', () => {
    expect(Suggestion.suggestionHtml({ ...ready, status: 'thinking' })).toContain('Navigator is thinking');
    expect(Suggestion.suggestionHtml({ ...ready, status: 'thinking' })).toContain('class="companion" data-state="thinking"');
    expect(Suggestion.suggestionHtml({ ...ready, status: 'abstained' })).toContain('has no answer to suggest');
    expect(Suggestion.suggestionHtml(ready)).toContain('Approve the plan');
    expect(Suggestion.suggestionHtml({ ...ready, kind: 'question', proposal: { decision: 'answer', answers: { a: 'Jest', b: 'Yes' } } })).toContain('Jest · Yes');
    expect(Suggestion.suggestionHtml({ ...ready, agentName: 'Strict', proposal: { decision: 'revise', feedback: 'Add tests' } })).toContain('Strict');
    expect(Suggestion.suggestionHtml(null)).toBe('');
  });

  test("on a session's card: follows the state, Confirm goes to main, gone once answered", async () => {
    const card = document.createElement('div');
    card.className = 'chat-plan-card';
    card.innerHTML = '<div class="head"></div><div class="actions"></div>';
    document.body.appendChild(card);
    Suggestion.attachSuggestion(card, 'r1');
    expect(card.querySelector('.chat-autopilot').innerHTML).toBe('');

    autopilotState.set({ proposals: { r1: ready } });
    await new Promise((r) => requestAnimationFrame(r));
    card.querySelector('.autopilot-confirm').click();
    expect(api.confirm).toHaveBeenCalledWith('r1');

    card.classList.add('resolved');
    autopilotState.set({ proposals: {} });
    await new Promise((r) => requestAnimationFrame(r));
    expect(card.querySelector('.chat-autopilot')).toBeNull();
  });

  test('abstaining, it says why on hover', () => {
    const html = Suggestion.suggestionHtml({ ...ready, status: 'abstained', proposal: null, reason: 'Nothing says which browser they use' });
    expect(html).toContain('title="Nothing says which browser they use"');
  });

  test('answered in part: says how many are left and pre-fills the question card instead of confirming', async () => {
    const questions = [
      { question: 'Squash before merging?', options: [{ label: 'Squash (Recommended)' }, { label: 'Keep the history' }] },
      { question: 'Which checks?', multiSelect: true, options: [{ label: 'Lint' }, { label: 'E2E' }, { label: 'Unit' }] },
      { question: 'Which prefix?', options: [{ label: 'feat' }] },
      { question: 'Which browser do you use?', options: [{ label: 'Firefox' }, { label: 'Safari' }] },
    ];
    const card = document.createElement('div');
    card.className = 'chat-question-card';
    card.dataset.requestId = 'r1';
    card.dataset.questions = JSON.stringify(questions);
    card.innerHTML = '<div class="chat-question-header"></div>' + questions.map((q, i) => `<div class="chat-question-group" data-step="${i}">${q.options.map((o) => `<button class="chat-question-option${o.label === 'Keep the history' ? ' selected' : ''}" data-label="${o.label}"></button>`).join('')}<input class="chat-question-custom-input"></div>`).join('');
    document.body.appendChild(card);
    Suggestion.attachSuggestion(card, 'r1');
    const partial = {
      ...ready, kind: 'question',
      proposal: { decision: 'answer', answers: { 'Squash before merging?': 'Squash (Recommended)', 'Which checks?': 'Lint, Unit', 'Which prefix?': 'chore' }, missing: ['Which browser do you use?'] },
    };
    autopilotState.set({ proposals: { r1: partial } });
    await new Promise((r) => requestAnimationFrame(r));
    const strip = card.querySelector('.chat-autopilot');
    expect(strip.textContent).toContain('Questions left to you: 1');
    strip.querySelector('.autopilot-prefill').click();
    expect(api.confirm).not.toHaveBeenCalled();
    const selected = (i) => [...card.querySelectorAll(`[data-step="${i}"] .chat-question-option.selected`)].map((b) => b.dataset.label);
    expect(selected(0)).toEqual(['Squash (Recommended)']);
    expect(selected(1)).toEqual(['Lint', 'Unit']);
    // No option says it: the free answer field does.
    expect(selected(2)).toEqual([]);
    expect(card.querySelector('[data-step="2"] .chat-question-custom-input').value).toBe('chore');
    // Left to the user: untouched.
    expect(selected(3)).toEqual([]);
    expect(card.querySelector('[data-step="3"] .chat-question-custom-input').value).toBe('');
  });

  test("on the board's card, under the prompt it answers; Confirm does not open the tab", async () => {
    const Board = require('../../src/renderer/ui/components/MoveBoard');
    const { terminalsState } = require('../../src/renderer/state/terminals.state');
    Board._reset();
    terminalsState.set({ terminals: new Map([[1, { project: { id: 'p1', name: 'acme' }, mode: 'chat', status: 'ready', name: 'Signup', pendingPermission: { tool: 'ExitPlanMode', requestId: 'r1', since: Date.now() } }]]), activeTerminal: null });
    autopilotState.set({ proposals: { r1: ready } });
    window.electron_api = { autopilot: api, app: { setBadgeCount: jest.fn() }, git: {} };
    document.body.innerHTML = '<section class="move-board-host"></section>';
    const host = document.querySelector('.move-board-host');
    Board.mount(host);
    const confirm = host.querySelector('.move-autopilot .autopilot-confirm');
    expect(confirm).not.toBeNull();
    confirm.click();
    expect(api.confirm).toHaveBeenCalledWith('r1');
    expect(TerminalManager.revealTab).not.toHaveBeenCalled();
    Board._reset();
  });

  test("on the board's card, Pre-fill opens the session: the rest of the question is there", () => {
    const Board = require('../../src/renderer/ui/components/MoveBoard');
    const { terminalsState } = require('../../src/renderer/state/terminals.state');
    Board._reset();
    terminalsState.set({ terminals: new Map([[1, { project: { id: 'p1', name: 'acme' }, mode: 'chat', status: 'ready', name: 'Signup', pendingPermission: { tool: 'AskUserQuestion', requestId: 'r1', since: Date.now() } }]]), activeTerminal: null });
    autopilotState.set({ proposals: { r1: { ...ready, kind: 'question', proposal: { decision: 'answer', answers: { 'Squash?': 'Squash' }, missing: ['Which browser?'] } } } });
    window.electron_api = { autopilot: api, app: { setBadgeCount: jest.fn() }, git: {} };
    document.body.innerHTML = '<section class="move-board-host"></section>';
    const host = document.querySelector('.move-board-host');
    Board.mount(host);
    host.querySelector('.move-autopilot .autopilot-prefill').click();
    expect(api.confirm).not.toHaveBeenCalled();
    expect(TerminalManager.revealTab).toHaveBeenCalledWith(1);
    Board._reset();
  });
});

describe('stage B: AUTO, the trust ladder, rules, the day', () => {
  const Toast = require('../../src/renderer/ui/components/Toast');
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  const earned = (s) => { s.stats['p1:navigator'] = { proposed: 5, acceptedUnchanged: 5, changed: 0, rejected: 0, streak: 5 }; return s; };

  beforeAll(() => {
    require('../../src/renderer/state/projects.state').projectsState.set({ projects: [{ id: 'p1', name: 'acme-web' }], folders: [], rootOrder: [] });
  });
  afterEach(() => document.querySelectorAll('.modal-overlay').forEach((m) => m.remove()));

  test('the mode chip switches ASK and AUTO; in AUTO the card says what it answered alone today', () => {
    const host = document.getElementById('host');
    Strip.mount(host, { projectId: 'p1' });
    host.querySelector('.autopilot-mode').click();
    expect(api.setMode).toHaveBeenCalledWith({ projectId: 'p1', agentId: 'navigator', mode: 'auto' });

    const s = store();
    s.defaults.agents[0].mode = 'auto';
    A.logHandled(s, { projectId: 'p1', agentId: 'navigator', kind: 'plan', proposal: { decision: 'approve' } });
    A.logHandled(s, { projectId: 'p2', agentId: 'navigator', kind: 'plan', proposal: { decision: 'approve' } });
    host.innerHTML = Strip.stripHtml(s, 'p1', {});
    expect(host.querySelector('.autopilot-mode').dataset.mode).toBe('auto');
    expect(host.querySelector('.autopilot-agent-stats').textContent).toBe('Answered alone today: 1');
    expect(host.querySelector('.autopilot-today').textContent).toBe('Answered alone today: 1');
    host.innerHTML = Strip.stripHtml(s, null, {});
    expect(host.querySelector('.autopilot-today').textContent).toBe('Answered alone today: 2');
  });

  test('five in a row: AUTO suggested for that project, applied there only on a click, "Not now" waits', () => {
    autopilotState.set({ store: earned(store()) });
    const host = document.getElementById('host');
    Strip.mount(host, { projectId: 'p1' });
    const nudge = host.querySelector('.autopilot-nudge');
    expect(nudge.textContent).toContain('5 in a row taken as proposed. Let it answer alone here?');
    expect(nudge.closest('.autopilot-agent')).toBeNull();
    nudge.querySelector('.autopilot-go-auto').click();
    expect(api.setMode).toHaveBeenCalledWith({ projectId: 'p1', agentId: 'navigator', mode: 'auto' });
    nudge.querySelector('.autopilot-not-now').click();
    expect(api.declineAuto).toHaveBeenCalledWith({ projectId: 'p1', agentId: 'navigator' });
  });

  test('on the default pack the suggestion names the project that earned it; none once in AUTO', () => {
    const host = document.getElementById('host');
    const s = earned(store());
    host.innerHTML = Strip.stripHtml(s, null, {});
    expect(host.querySelector('.autopilot-nudge').textContent).toContain('on acme-web. Let it answer alone there?');
    expect(host.querySelector('.autopilot-nudge').dataset.projectId).toBe('p1');
    s.projects.p1 = { overrides: { navigator: { mode: 'auto' } }, agents: [] };
    host.innerHTML = Strip.stripHtml(s, null, {});
    expect(host.querySelector('.autopilot-nudge')).toBeNull();
    // The chip is the default pack's mode; the card says where it went AUTO.
    expect(host.querySelector('.autopilot-mode').textContent).toBe('ASK');
    expect(host.querySelector('.autopilot-auto-in').textContent).toBe('AUTO on acme-web');
    host.innerHTML = Strip.stripHtml(s, 'p1', {});
    expect(host.querySelector('.autopilot-mode').textContent).toBe('AUTO');
    expect(host.querySelector('.autopilot-auto-in')).toBeNull();
  });

  test('a proposal held in AUTO says why it waits', () => {
    expect(Suggestion.suggestionHtml({ ...ready, held: { reason: 'gate', gate: 'secrets' } })).toContain('Waits for you: this touches secrets');
    expect(Suggestion.suggestionHtml({ ...ready, held: { reason: 'cap', cap: 10 } })).toContain('Navigator already answered 10 times alone this hour');
    expect(Suggestion.suggestionHtml(ready)).not.toContain('autopilot-held');
  });

  test("answered by the Autopilot, the session's card keeps who answered what", async () => {
    const card = document.createElement('div');
    card.innerHTML = '<div class="chat-question-header"><span class="chat-perm-timer stale">Answered elsewhere</span></div>';
    document.body.appendChild(card);
    autopilotState.set({ proposals: { r1: ready } });
    Suggestion.attachSuggestion(card, 'r1');
    card.classList.add('resolved');
    autopilotState.set({ proposals: {}, handled: { r1: { ...ready, appliedBy: 'auto' } } });
    await frame();
    expect(card.querySelector('.autopilot-suggestion').dataset.status).toBe('handled');
    expect(card.querySelector('.chat-autopilot').textContent).toMatch(/Navigator answered alone:\s+Approve the plan/);
    expect(card.querySelector('.chat-perm-timer').textContent).toBe('Answered by Navigator');
    // It stops following: later changes leave the line as it is.
    autopilotState.set({ handled: {} });
    await frame();
    expect(card.querySelector('.chat-autopilot').textContent).toContain('Navigator answered alone');
  });

  test('Dismiss leaves a toast offering a rule; the rule is saved for the project or for every one', async () => {
    autopilotState.set({ proposals: { r1: { ...ready, projectId: 'p1' } } });
    document.body.innerHTML = `<div id="s">${Suggestion.suggestionHtml({ ...ready, projectId: 'p1' })}</div>`;
    const btn = document.querySelector('.autopilot-dismiss');
    Suggestion.handleSuggestionClick({ target: btn, stopPropagation() {} });
    expect(api.dismiss).toHaveBeenCalledWith('r1');
    const toast = Toast.showToast.mock.calls[0][0];
    expect(toast).toMatchObject({ message: 'Navigator’s suggestion set aside', action: 'Teach a rule' });

    toast.onAction();
    const modal = document.getElementById('autopilot-teach-modal');
    expect(modal.textContent).toContain('It suggested: Approve the plan');
    modal.querySelector('.autopilot-lesson-text').value = 'Never approve a plan without tests';
    modal.querySelector('[data-action="confirm"]').click();
    await Promise.resolve();
    expect(api.addLesson).toHaveBeenCalledWith({ projectId: 'p1', agentId: 'navigator', text: 'Never approve a plan without tests', words: [], handoff: false });

    toast.onAction();
    const again = [...document.querySelectorAll('#autopilot-teach-modal')].pop();
    again.querySelector('.autopilot-lesson-text').value = 'Keep it short';
    again.querySelector('.autopilot-lesson-every').checked = true;
    // Its words scope it; a rule that leaves questions to the user needs them.
    again.querySelector('.autopilot-lesson-words').value = 'Plan, screenshot*';
    again.querySelector('.autopilot-lesson-handoff').checked = true;
    again.querySelector('[data-action="confirm"]').click();
    await Promise.resolve();
    expect(api.addLesson).toHaveBeenLastCalledWith({ projectId: null, agentId: 'navigator', text: 'Keep it short', words: ['plan', 'screenshot*'], handoff: true });
  });

  test("an agent's rules from its card: listed with where they apply, removed", () => {
    const s = store();
    s.lessons = { '*:navigator': [{ id: 'a', text: 'Everywhere', at: 1 }], 'p1:navigator': [{ id: 'b', text: 'Keep Jest', at: 2 }], 'p2:navigator': [{ id: 'c', text: 'Elsewhere', at: 3 }] };
    autopilotState.set({ store: s });
    const host = document.getElementById('host');
    Strip.mount(host, { projectId: 'p1' });
    expect(host.querySelector('.autopilot-rules').textContent).toBe('Rules: 2');
    host.querySelector('.autopilot-rules').click();
    const modal = document.getElementById('autopilot-rules-modal');
    expect([...modal.querySelectorAll('.autopilot-lesson')].map((li) => [li.querySelector('.autopilot-lesson-body').textContent, li.querySelector('.autopilot-lesson-where').textContent]))
      .toEqual([['Everywhere', 'Every project'], ['Keep Jest', 'acme-web']]);
    modal.querySelectorAll('.autopilot-lesson-remove')[1].click();
    expect(api.removeLesson).toHaveBeenCalledWith({ projectId: 'p1', agentId: 'navigator', lessonId: 'b' });
  });

  test('a rule says what it reaches: its words, "left to you", or everything when it has none', () => {
    const s = store();
    s.lessons = { 'p1:navigator': [
      { id: 'a', text: 'Leave mockups to me', at: 1, words: ['mockup', 'screenshot*'], handoff: true },
      { id: 'b', text: 'Old rule', at: 2 },
    ] };
    autopilotState.set({ store: s });
    Lessons.openRulesModal({ projectId: 'p1', agentId: 'navigator', label: 'Navigator' });
    const [scoped, old] = document.getElementById('autopilot-rules-modal').querySelectorAll('.autopilot-lesson');
    expect([...scoped.querySelectorAll('.autopilot-lesson-reach > span')].map((e) => e.textContent)).toEqual(['left to you', 'mockup', 'screenshot*']);
    expect(old.querySelector('.autopilot-lesson-everything').textContent).toBe('everything');
    // No correction yet: nothing to learn from.
    expect(document.querySelector('.autopilot-learn')).toBeNull();
  });

  test('learning from corrections: the agent suggests, the user keeps what they want, as they edit it', async () => {
    const s = store();
    A.correctionsAdd(s, [1, 2, 3].map((n) => ({ projectId: 'p1', agentId: 'navigator', question: `Freeze ${n}?`, proposed: 'Freeze it (Recommended)', given: 'Remove it' })));
    autopilotState.set({ store: s });
    let answer;
    api.suggestLessons.mockReturnValue(new Promise((r) => { answer = r; }));
    Lessons.openRulesModal({ projectId: 'p1', agentId: 'navigator', label: 'Navigator' });
    const learn = document.querySelector('.autopilot-learn');
    expect(learn.textContent).toBe('Learn from my corrections (3)');
    learn.click();
    const modal = document.getElementById('autopilot-learn-modal');
    expect(api.suggestLessons).toHaveBeenCalledWith({ projectId: 'p1', agentId: 'navigator' });
    expect(modal.textContent).toContain('Navigator is reading your corrections (3)');
    const add = modal.querySelector('[data-action="confirm"]');
    expect(add.disabled).toBe(true);

    answer({ success: true, read: 3, rules: [
      { text: 'Prefer removing over freezing', words: ['freeze'], handoff: false, everyProject: true, why: 'Corrections 1 to 3' },
      { text: 'Leave mockups to me', words: ['mockup'], handoff: true, everyProject: false, why: '' },
    ] });
    await Promise.resolve(); await Promise.resolve();
    const items = modal.querySelectorAll('.autopilot-learnt');
    expect(items).toHaveLength(2);
    expect(items[0].querySelector('.autopilot-lesson-text').value).toBe('Prefer removing over freezing');
    expect(items[0].querySelector('.autopilot-lesson-words').value).toBe('freeze');
    expect(items[0].querySelector('.autopilot-lesson-every').checked).toBe(true);
    expect(items[0].textContent).toContain('Corrections 1 to 3');
    items[0].querySelector('.autopilot-lesson-words').value = 'freeze, later*';
    items[1].querySelector('.autopilot-learnt-pick').checked = false;
    expect(add.disabled).toBe(false);
    add.click();
    await Promise.resolve();
    expect(api.addLesson).toHaveBeenCalledTimes(1);
    expect(api.addLesson).toHaveBeenCalledWith({ projectId: null, agentId: 'navigator', text: 'Prefer removing over freezing', words: ['freeze', 'later*'], handoff: false });
  });

  test('nothing stands out, or the call fails: said, and nothing to add', async () => {
    const s = store();
    A.correctionsAdd(s, [{ projectId: 'p1', agentId: 'navigator', question: 'Q?', proposed: 'a', given: 'b' }]);
    autopilotState.set({ store: s });
    api.suggestLessons.mockResolvedValueOnce({ success: true, read: 1, rules: [] });
    const none = Lessons.openLearnModal({ projectId: 'p1', agentId: 'navigator', label: 'Navigator' });
    await Promise.resolve(); await Promise.resolve();
    expect(none.textContent).toContain('No rule stands out in your corrections (1).');
    expect(none.querySelector('[data-action="confirm"]').disabled).toBe(true);
    api.suggestLessons.mockResolvedValueOnce({ success: false, error: 'Not logged in' });
    const failed = Lessons.openLearnModal({ projectId: 'p1', agentId: 'navigator', label: 'Navigator' });
    await Promise.resolve(); await Promise.resolve();
    expect(failed.textContent).toContain('Could not read your corrections: Not logged in');
  });

  test('every few corrections main offers to learn: a toast that opens the same modal', () => {
    let listener;
    api.onLearn = jest.fn((cb) => { listener = cb; });
    api.suggestLessons.mockReturnValue(new Promise(() => {}));
    Lessons.wireLearnOffers();
    listener({ projectId: 'p1', agentId: 'navigator', template: 'navigator', agentName: null, count: 5 });
    const toast = Toast.showToast.mock.calls[0][0];
    expect(toast).toMatchObject({ message: 'Navigator has new corrections of yours (5). Turn them into rules?', action: 'Learn' });
    toast.onAction();
    expect(document.getElementById('autopilot-learn-modal')).not.toBeNull();
  });

  test('a question a rule left to the user says so, with the rule', () => {
    const html = Suggestion.suggestionHtml({ requestId: 'r9', agentId: 'navigator', template: 'navigator', kind: 'question', status: 'abstained', rule: 'Leave mockups to me' });
    document.body.innerHTML = html;
    expect(document.querySelector('.autopilot-text').textContent).toBe('Navigator leaves this one to you, as your rule says: Leave mockups to me');
  });

  test("the day's answers given alone, newest first, with the question and the answer", () => {
    const s = store();
    A.logHandled(s, { projectId: 'p1', agentId: 'navigator', template: 'navigator', kind: 'question', proposal: { decision: 'answer', answers: { 'Which runner?': 'Jest' } } });
    A.logHandled(s, { projectId: 'p1', agentId: 'navigator', template: 'navigator', kind: 'plan', proposal: { decision: 'approve' } });
    const html = Strip.todayHtml(s, null);
    document.body.innerHTML = html;
    expect([...document.querySelectorAll('.autopilot-today-what')].map((e) => e.textContent)).toEqual(['Approve the plan', 'Which runner? Jest']);
    expect(document.querySelector('.autopilot-today-who').textContent).toBe('Navigator · acme-web');
  });
});
