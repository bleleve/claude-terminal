/**
 * The Autopilot where the user meets it: the pack on the dashboard, the
 * proposal on a session's card and on the board's card.
 */

jest.mock('../../src/renderer/ui/components/TerminalManager', () => ({ revealTab: jest.fn(), confirmCloseTopic: jest.fn() }));

const A = require('../../src/shared/autopilot');
const { autopilotState } = require('../../src/renderer/state/autopilot.state');
const Strip = require('../../src/renderer/ui/components/AutopilotStrip');
const Suggestion = require('../../src/renderer/ui/components/chat/autopilotSuggestion');
const TerminalManager = require('../../src/renderer/ui/components/TerminalManager');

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
    confirm: jest.fn(), dismiss: jest.fn(),
  };
  window.electron_api = { autopilot: api };
  document.body.innerHTML = '<section id="host"></section>';
  autopilotState.set({ store: store(), proposals: {} });
});

describe('the pack on the dashboard', () => {
  test("a project's pack: its agents, their switch, mode, kinds and what they got right", () => {
    autopilotState.set({ store: store({ custom: true }) });
    const host = document.getElementById('host');
    Strip.mount(host, { projectId: 'p1' });
    const agents = [...host.querySelectorAll('.autopilot-agent')];
    expect(agents.map((a) => a.querySelector('.autopilot-agent-name').textContent)).toEqual(['Navigator', 'Strict']);
    expect(agents[0].querySelector('.autopilot-mode').textContent).toBe('ASK');
    expect(agents[0].querySelector('.autopilot-agent-stats').textContent).toBe('Taken as proposed: 3 of 4');
    // A template from the default pack is switched off here, not removed; an agent of its own can be.
    expect(agents[0].querySelector('.autopilot-remove')).toBeNull();
    agents[1].querySelector('.autopilot-remove').click();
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

  test('hidden until the store has loaded', () => {
    autopilotState.set({ store: null });
    const host = document.getElementById('host');
    Strip.mount(host);
    expect(host.hidden).toBe(true);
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
    expect(rectsOf(companionSvg({ template: 'navigator' }), 'cp-shirt').length).toBe(1);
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
});
