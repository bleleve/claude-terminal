/**
 * Tab topics: a topic lives on its tabs and nowhere else.
 *
 * The rule under test is the user's: a topic can be made by hand, and it goes
 * away when all of its sessions are closed. Because the list of topics is read
 * off the open tabs, that second half is not code to call but a property to
 * keep, and the tests below are what keep it: close the last tab and the topic
 * is gone, with nothing left to clean up.
 */

const confirmAnswers = [];
const promptAnswers = [];
jest.mock('../../src/renderer/ui/components/Modal', () => ({
  showConfirm: () => Promise.resolve(confirmAnswers.length ? confirmAnswers.shift() : false),
  showPrompt: (opts) => {
    promptAnswers.lastOpts = opts;
    return Promise.resolve(promptAnswers.length ? promptAnswers.shift() : null);
  },
  showModal: () => {},
  closeModal: () => {},
}));

jest.mock('../../src/renderer/services/TerminalSessionService', () => ({
  saveTerminalSessions: jest.fn(),
  loadTerminalSessions: jest.fn(),
  isChatServiceHandle: (id) => typeof id === 'string' && id.startsWith('chat-'),
}));

const topics = require('../../src/renderer/ui/components/terminal/topics');

describe('topics (pure)', () => {
  test('a topic needs an id and a name, trimmed and capped', () => {
    expect(topics.normalizeTopic({ id: ' a ', name: '  Checkout   redesign ' })).toEqual({ id: 'a', name: 'Checkout redesign' });
    expect(topics.normalizeTopic({ id: 'a', name: '   ' })).toBeNull();
    expect(topics.normalizeTopic({ id: '', name: 'x' })).toBeNull();
    expect(topics.normalizeTopic('a')).toBeNull();
    expect(topics.normalizeTopic(null)).toBeNull();
    expect(topics.normalizeTopic({ id: 'a', name: 'x'.repeat(500) }).name).toHaveLength(topics.NAME_MAX);
  });

  test('a new topic gets a fresh id, and a blank name gives none', () => {
    const a = topics.newTopic('Billing');
    const b = topics.newTopic('Billing');
    expect(a.name).toBe('Billing');
    expect(a.id).not.toBe(b.id);
    expect(topics.newTopic('  ')).toBeNull();
  });

  test('a ticket topic is keyed on the ticket, so two sessions from it share one', () => {
    const issue = { key: 'ENG-12', title: 'Fix the export' };
    expect(topics.ticketTopic('conn-1', issue)).toEqual({ id: 'ticket:conn-1:ENG-12', name: 'ENG-12 Fix the export' });
    expect(topics.ticketTopic('conn-1', issue).id).toBe(topics.ticketTopic('conn-1', { ...issue, title: 'Renamed' }).id);
    expect(topics.ticketTopic('conn-1', { key: 'ENG-12' }).name).toBe('ENG-12');
    expect(topics.ticketTopic('conn-1', {})).toBeNull();
  });

  test('only a Claude session can be in a topic', () => {
    expect(topics.canHoldTopic({ mode: 'chat' })).toBe(true);
    expect(topics.canHoldTopic({ mode: 'terminal' })).toBe(true);
    expect(topics.canHoldTopic({ mode: 'terminal', type: 'terminal' })).toBe(true);
    expect(topics.canHoldTopic({ mode: 'terminal', isBasic: true })).toBe(false); // a plain shell
    expect(topics.canHoldTopic({ type: 'fivem' })).toBe(false); // not restored at startup
    expect(topics.canHoldTopic({ type: 'file' })).toBe(false);
    expect(topics.canHoldTopic(null)).toBe(false);
  });

  test('the topics are whatever the tabs carry, in the order they first appear', () => {
    const terminals = new Map([
      [1, { topic: { id: 'b', name: 'Billing' } }],
      [2, { topic: null }],
      ['chat-x', { topic: { id: 'a', name: 'Auth' } }],
      [4, { topic: { id: 'b', name: 'Billing (stale)' } }],
      [5, { topic: { id: '', name: 'broken' } }],
    ]);
    expect(topics.listTopics(terminals)).toEqual([
      { id: 'b', name: 'Billing', tabIds: [1, 4] },
      { id: 'a', name: 'Auth', tabIds: ['chat-x'] },
    ]);
    expect(topics.listTopics(new Map())).toEqual([]);
  });

  test('a colour outside the palette is dropped, one inside is kept', () => {
    expect(topics.normalizeTopic({ id: 'a', name: 'A', color: 'pink' })).toEqual({ id: 'a', name: 'A', color: 'pink' });
    expect(topics.normalizeTopic({ id: 'a', name: 'A', color: '#ff0000' })).toEqual({ id: 'a', name: 'A' });
  });

  test('the fold is stored only when on', () => {
    expect(topics.normalizeTopic({ id: 'a', name: 'A', collapsed: true })).toEqual({ id: 'a', name: 'A', collapsed: true });
    expect(topics.normalizeTopic({ id: 'a', name: 'A', collapsed: false })).toEqual({ id: 'a', name: 'A' });
    expect(topics.normalizeTopic({ id: 'a', name: 'A', collapsed: 'yes' })).toEqual({ id: 'a', name: 'A' });
  });

  test('a new topic takes the first colour no open topic uses, like Chrome', () => {
    expect(topics.pickColor([])).toBe('blue');
    expect(topics.pickColor([{ color: 'blue' }, { color: 'yellow' }])).toBe('red');
    const all = topics.COLORS.map(color => ({ color }));
    expect(topics.COLORS).toContain(topics.pickColor(all));
  });

  describe('dropping a tab, as in Chrome', () => {
    const A = { id: 'a', name: 'A' };
    const B = { id: 'b', name: 'B' };
    test('beside its own group it stays in it', () => {
      expect(topics.topicAfterDrop(A, A, null, 2)).toBe(A);
      expect(topics.topicAfterDrop(A, null, A, 2)).toBe(A);
    });
    test('inside another group it joins it', () => {
      expect(topics.topicAfterDrop(null, B, B, 0)).toBe(B);
      expect(topics.topicAfterDrop(A, B, B, 2)).toBe(B);
    });
    test('dragged away from its group it leaves it', () => {
      expect(topics.topicAfterDrop(A, null, B, 2)).toBeNull();
      expect(topics.topicAfterDrop(A, null, null, 3)).toBeNull();
    });
    test('a group of one moves as a whole instead of ending', () => {
      expect(topics.topicAfterDrop(A, null, B, 1)).toBe(A);
    });
    test('an ungrouped tab between two groups stays ungrouped', () => {
      expect(topics.topicAfterDrop(null, A, B, 0)).toBeNull();
    });
  });

  describe('tab menu entries', () => {
    const t = (key, params) => (params ? `${key}(${params.name})` : key);
    const open = [{ id: 'a', name: 'Auth' }, { id: 'b', name: 'Billing' }];
    const deps = (calls) => ({
      t,
      onMove: (tp) => calls.push(['move', tp]),
      onNew: () => calls.push(['new']),
      onRemove: () => calls.push(['remove']),
    });

    test('a tab outside any topic can join one, from a submenu, or start one', () => {
      const calls = [];
      const items = topics.topicMenuItems({ mode: 'chat' }, open, deps(calls));
      expect(items.map(i => i.label)).toEqual(['tabs.topicAddToMenu', 'tabs.topicNew']);
      expect(items[0].submenu.map(i => [i.label, i.paletteLabel])).toEqual([['Auth', 'tabs.topicAddTo(Auth)'], ['Billing', 'tabs.topicAddTo(Billing)']]);
      items[0].submenu[1].onClick();
      expect(calls).toEqual([['move', { id: 'b', name: 'Billing' }]]);
    });

    test('a tab in a topic can move, start another, or leave', () => {
      const calls = [];
      const items = topics.topicMenuItems({ mode: 'chat', topic: { id: 'a', name: 'Auth' } }, open, deps(calls));
      expect(items.map(i => i.label)).toEqual(['tabs.topicMoveToMenu', 'tabs.topicNew', 'tabs.topicRemove(Auth)']);
      expect(items[0].submenu.map(i => i.label)).toEqual(['Billing']);
      items[2].onClick();
      expect(calls).toEqual([['remove']]);
    });

    test('every topic is listed, however many, with its colour and its session count', () => {
      const many = Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, name: `T${i}`, color: 'green', tabIds: [1, 2, 3].slice(0, (i % 3) + 1) }));
      const [move] = topics.topicMenuItems({ mode: 'chat' }, many, deps([]));
      expect(move.submenu).toHaveLength(20);
      expect(move.submenu[2]).toMatchObject({ label: 'T2', count: 3 });
      expect(move.submenu[2].icon).toContain('data-topic-color="green"');
      expect(move.filterPlaceholder).toBe('tabs.topicFilter');
    });

    test("the topics of the tab's project come first, under their own heading", () => {
      const list = [{ id: 'x', name: 'Elsewhere', tabIds: [9] }, { id: 'h', name: 'Here', tabIds: [1] }];
      const [move] = topics.topicMenuItems({ mode: 'chat' }, list, { ...deps([]), inProject: (tp) => tp.id === 'h' });
      expect(move.submenu.map(i => i.header || i.label)).toEqual(['tabs.topicsHere', 'Here', 'tabs.topicsElsewhere', 'Elsewhere']);
      // All in this project, or none: no headings.
      const [flat] = topics.topicMenuItems({ mode: 'chat' }, list, deps([]));
      expect(flat.submenu.map(i => i.header || i.label)).toEqual(['Elsewhere', 'Here']);
    });

    test('a colour outside the palette never reaches the markup', () => {
      const [move] = topics.topicMenuItems({ mode: 'chat' }, [{ id: 'z', name: 'Z', color: '"><img src=x onerror=alert(1)>' }], deps([]));
      expect(move.submenu[0].icon).toBe('<span class="context-menu-topic-dot" data-topic-color=""></span>');
    });

    test('a tab that cannot hold a topic gets no entries', () => {
      expect(topics.topicMenuItems({ mode: 'terminal', isBasic: true }, open, deps([]))).toEqual([]);
    });
  });
});

/** api mock: `on*` captures its callback, everything else records and succeeds. */
function makeApiMock() {
  const ns = () => new Proxy({}, {
    get: (_t, method) => (...args) => {
      if (typeof method === 'string' && method.startsWith('on')) return () => {};
      return Promise.resolve({ success: true, messages: [] });
    }
  });
  return new Proxy({}, { get: () => ns() });
}

if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = function () {};

describe('TerminalManager tab topics', () => {
  let manager, state, sessions;

  const seedTab = (id, data = {}) => {
    state.addTerminal(id, {
      name: data.name || 'Tab',
      project: { id: 'p1', name: 'Test', path: '/tmp/test' },
      projectIndex: 0,
      mode: 'terminal',
      status: 'ready',
      ...data,
    }, { activate: false });
    const tab = document.createElement('div');
    tab.className = 'terminal-tab';
    tab.dataset.id = id;
    tab.innerHTML = '<span class="tab-name"></span><span class="tab-close"></span>';
    tab.querySelector('.tab-name').textContent = data.name || 'Tab';
    document.getElementById('terminals-tabs').appendChild(tab);
    const wrapper = document.createElement('div');
    wrapper.className = 'terminal-wrapper';
    wrapper.dataset.id = id;
    document.getElementById('terminals-container').appendChild(wrapper);
    return tab;
  };
  const tabEl = (id) => document.querySelector(`.terminal-tab[data-id="${id}"]`);
  /** The bar as the user reads it: `[Name]` for a label, the id for a tab. */
  const bar = () => Array.from(document.getElementById('terminals-tabs').children)
    .map(el => (el.classList.contains('tab-group-label') ? `[${el.querySelector('.topic-chip-name').textContent}]` : el.dataset.id));
  const A = { id: 'a', name: 'Auth' };
  const B = { id: 'b', name: 'Billing' };

  beforeEach(() => {
    jest.resetModules();
    confirmAnswers.length = 0;
    promptAnswers.length = 0;
    window.electron_api = makeApiMock();
    document.body.innerHTML = `
      <div id="terminals-tabs"></div>
      <div id="terminals-container"></div>
      <div id="empty-terminals"></div>
      <div id="terminals-filter"><span id="filter-project-name"></span></div>
    `;
    state = require('../../src/renderer/state/terminals.state');
    sessions = require('../../src/renderer/services/TerminalSessionService');
    sessions.saveTerminalSessions.mockClear();
    const { TerminalManager } = require('../../src/renderer/ui/components/TerminalManager');
    manager = new TerminalManager();
  });

  afterEach(() => {
    try { state.clearAllTerminals(() => {}); } catch (_) { /* best effort */ }
  });

  describe('the group in the tab bar', () => {
    test('putting a tab in a topic creates it, labels it and saves it', () => {
      seedTab('t1');
      expect(manager.setTabTopic('t1', A)).toBe(true);
      expect(state.getTerminal('t1').topic).toEqual({ ...A, color: 'blue' });
      expect(bar()).toEqual(['[Auth]', 't1']);
      const label = document.querySelector('.tab-group-label');
      expect(label.dataset.topicColor).toBe('blue');
      expect(label.title).toContain('Auth');
      expect(tabEl('t1').classList.contains('in-topic')).toBe(true);
      expect(tabEl('t1').classList.contains('topic-last')).toBe(true);
      expect(manager.listTopics()).toEqual([{ ...A, color: 'blue', tabIds: ['t1'] }]);
      expect(sessions.saveTerminalSessions).toHaveBeenCalled();
    });

    test("a topic's tabs are pulled together behind its first one, under one label", () => {
      seedTab('t1'); seedTab('t2'); seedTab('t3');
      manager.setTabTopic('t1', A);
      manager.setTabTopic('t3', A);
      expect(bar()).toEqual(['[Auth]', 't1', 't3', 't2']);
      expect(tabEl('t1').classList.contains('topic-last')).toBe(false);
      expect(tabEl('t3').classList.contains('topic-last')).toBe(true);
    });

    test('two topics get two colours, and a tab joining an open topic takes its colour', () => {
      seedTab('t1'); seedTab('t2'); seedTab('t3');
      manager.setTabTopic('t1', A);
      manager.setTabTopic('t2', B);
      manager.setTabTopic('t3', { id: 'a', name: 'Auth' });
      expect(state.getTerminal('t2').topic.color).toBe('red');
      expect(state.getTerminal('t3').topic.color).toBe('blue');
      expect(bar()).toEqual(['[Auth]', 't1', 't3', '[Billing]', 't2']);
    });

    test('a colour stays when another topic ends, and when the topic is set again', () => {
      seedTab('t1'); seedTab('t2');
      manager.setTabTopic('t1', A);
      manager.setTabTopic('t2', B);
      manager.setTabTopic('t1', null);
      expect(state.getTerminal('t2').topic.color).toBe('red');
      sessions.saveTerminalSessions.mockClear();
      expect(manager.setTabTopic('t2', { id: 'b', name: 'Billing' })).toBe(false);
      expect(sessions.saveTerminalSessions).not.toHaveBeenCalled();
    });

    test('taking the last tab out removes the label, and the topic with it', () => {
      seedTab('t1');
      manager.setTabTopic('t1', A);
      manager.setTabTopic('t1', null);
      expect(bar()).toEqual(['t1']);
      expect(tabEl('t1').classList.contains('in-topic')).toBe(false);
      expect(manager.listTopics()).toEqual([]);
    });

    test('a pinned tab sits outside its group, as in a browser', () => {
      seedTab('t1'); seedTab('t2');
      manager.setTabTopic('t1', A);
      manager.setTabTopic('t2', A);
      manager.setTabPinned('t2', true);
      expect(bar()).toEqual(['t2', '[Auth]', 't1']);
      expect(state.getTerminal('t2').topic.id).toBe('a'); // still in the topic
    });

    test('a tab hidden by the project filter does not split the run on screen', () => {
      seedTab('t1'); seedTab('t2'); seedTab('t3');
      manager.setTabTopic('t1', A);
      manager.setTabTopic('t2', A);
      manager.setTabTopic('t3', A);
      tabEl('t2').style.display = 'none';
      manager._refreshTopicGroups();
      expect(document.querySelectorAll('.tab-group-label')).toHaveLength(1);
      expect(tabEl('t3').classList.contains('topic-last')).toBe(true);
    });

    test("a tab's slot is the tab before it, never the label", () => {
      seedTab('t1'); seedTab('t2');
      manager.setTabTopic('t2', A);
      expect(bar()).toEqual(['t1', '[Auth]', 't2']);
      expect(manager.captureTabSlot('t2')).toEqual({ afterId: 't1', pinned: false });
    });

    test('a plain shell cannot be put in a topic', () => {
      seedTab('t1', { isBasic: true });
      expect(manager.setTabTopic('t1', A)).toBe(false);
      expect(state.getTerminal('t1').topic).toBeUndefined();
      expect(bar()).toEqual(['t1']);
    });
  });

  describe('folding a group', () => {
    test('a click folds the group behind its label, a second unfolds it', () => {
      seedTab('t0'); seedTab('t1'); seedTab('t2');
      state.setActiveTerminal('t0');
      manager.setTabTopic('t1', A);
      manager.setTabTopic('t2', A);

      document.querySelector('.tab-group-label').click();
      expect(tabEl('t1').classList.contains('topic-collapsed')).toBe(true);
      expect(tabEl('t2').classList.contains('topic-collapsed')).toBe(true);
      expect(document.querySelector('.tab-group-label').classList.contains('collapsed')).toBe(true);
      expect(document.querySelector('.tab-group-label').getAttribute('aria-expanded')).toBe('false');

      document.querySelector('.tab-group-label').click();
      expect(tabEl('t1').classList.contains('topic-collapsed')).toBe(false);
    });

    test('folding the group of the active tab moves to the nearest tab outside it', () => {
      seedTab('t0'); seedTab('t1'); seedTab('t2');
      manager.setTabTopic('t1', A);
      manager.setTabTopic('t2', A);
      const activate = jest.spyOn(manager, 'setActiveTerminal').mockImplementation((id) => state.setActiveTerminal(id));
      state.setActiveTerminal('t1');

      expect(manager.toggleTopicCollapsed('a')).toBe(true);
      expect(activate).toHaveBeenCalledWith('t0');
      expect(tabEl('t1').classList.contains('topic-collapsed')).toBe(true);
    });

    test('with nothing outside the group, it folds all the same and the active tab stays beside its chip', () => {
      seedTab('t1'); seedTab('t2');
      manager.setTabTopic('t1', A);
      manager.setTabTopic('t2', A);
      const activate = jest.spyOn(manager, 'setActiveTerminal');
      state.setActiveTerminal('t1');
      expect(manager.toggleTopicCollapsed('a')).toBe(true);
      expect(activate).not.toHaveBeenCalled();
      expect(tabEl('t2').classList.contains('topic-collapsed')).toBe(true);
      expect(tabEl('t1').classList.contains('topic-collapsed')).toBe(false);
      expect(document.querySelector('.tab-group-label').classList.contains('collapsed')).toBe(true);
    });

    test('the last open group folds when every other tab sits in a folded group', () => {
      seedTab('t1'); seedTab('t2'); seedTab('t3');
      manager.setTabTopic('t1', A);
      manager.setTabTopic('t2', B);
      manager.setTabTopic('t3', B);
      state.setActiveTerminal('t1');
      manager.toggleTopicCollapsed('b');
      expect(manager.toggleTopicCollapsed('a')).toBe(true);
      expect(manager.listTopics().every(tp => tp.collapsed)).toBe(true);
      expect(tabEl('t1').classList.contains('topic-collapsed')).toBe(false); // the active tab never hides
    });

    test('reaching a tab of a folded group unfolds it, and that is saved too', () => {
      seedTab('t0'); seedTab('t1');
      state.setActiveTerminal('t0');
      manager.setTabTopic('t1', A);
      manager.toggleTopicCollapsed('a');
      expect(tabEl('t1').classList.contains('topic-collapsed')).toBe(true);
      manager.setActiveTerminal('t1');
      expect(tabEl('t1').classList.contains('topic-collapsed')).toBe(false);
      expect(state.getTerminal('t1').topic).not.toHaveProperty('collapsed');
    });

    test('the fold is written on every tab of the topic and saved, so it survives a restart', () => {
      seedTab('t0'); seedTab('t1'); seedTab('t2');
      state.setActiveTerminal('t0');
      manager.setTabTopic('t1', A);
      manager.setTabTopic('t2', A);
      sessions.saveTerminalSessions.mockClear();
      manager.toggleTopicCollapsed('a');
      expect(state.getTerminal('t1').topic.collapsed).toBe(true);
      expect(state.getTerminal('t2').topic.collapsed).toBe(true);
      expect(sessions.saveTerminalSessions).toHaveBeenCalled();
    });

    test('a topic restored folded comes back folded', () => {
      seedTab('t0'); seedTab('t1'); seedTab('t2');
      state.setActiveTerminal('t0');
      const saved = { ...A, color: 'green', collapsed: true };
      manager.setTabTopic('t1', saved, { restore: true });
      manager.setTabTopic('t2', saved, { restore: true });
      expect(tabEl('t1').classList.contains('topic-collapsed')).toBe(true);
      expect(tabEl('t2').classList.contains('topic-collapsed')).toBe(true);
      expect(document.querySelector('.tab-group-label').classList.contains('collapsed')).toBe(true);
      expect(state.getTerminal('t2').topic).toEqual(saved);
    });

    test('outside a restore, a tab joining a folded topic unfolds it', () => {
      seedTab('t0'); seedTab('t1'); seedTab('t2');
      state.setActiveTerminal('t0');
      manager.setTabTopic('t1', A);
      manager.toggleTopicCollapsed('a');
      manager.setTabTopic('t2', { ...A, collapsed: true }); // a caller's fold is not trusted
      expect(state.getTerminal('t1').topic).not.toHaveProperty('collapsed');
      expect(state.getTerminal('t2').topic).not.toHaveProperty('collapsed');
      expect(tabEl('t1').classList.contains('topic-collapsed')).toBe(false);
    });

    test('renaming a folded topic keeps it folded', () => {
      seedTab('t0'); seedTab('t1');
      state.setActiveTerminal('t0');
      manager.setTabTopic('t1', A);
      manager.toggleTopicCollapsed('a');
      manager.renameTopic('a', 'Login');
      expect(state.getTerminal('t1').topic).toEqual({ id: 'a', name: 'Login', color: 'blue', collapsed: true });
      expect(tabEl('t1').classList.contains('topic-collapsed')).toBe(true);
    });
  });

  describe("the group's chip", () => {
    const label = () => document.querySelector('.tab-group-label');
    const states = () => Array.from(label().querySelectorAll('.topic-chip-state > span')).map(el => el.className + (el.textContent ? `:${el.textContent}` : ''));
    const frame = () => new Promise(r => setTimeout(r, 0));

    test('it counts the sessions, folded or not', () => {
      seedTab('t0'); seedTab('t1'); seedTab('t2');
      state.setActiveTerminal('t0');
      manager.setTabTopic('t1', A);
      manager.setTabTopic('t2', A);
      expect(label().querySelector('.topic-chip-count').textContent).toBe('2');
      manager.toggleTopicCollapsed('a');
      expect(label().querySelector('.topic-chip-count').textContent).toBe('2');
      expect(label().querySelector('.topic-chip-state').hidden).toBe(true); // nothing going on
    });

    test('it says who works, who has a result to read and how many wait on the user', () => {
      seedTab('t1', { mode: 'chat', status: 'working' });
      seedTab('t2', { mode: 'chat', unseenResultAt: 1 });
      seedTab('t3', { mode: 'chat', pendingPermission: { tool: 'AskUserQuestion' } });
      seedTab('t4', { mode: 'chat', pendingPermission: { tool: 'ExitPlanMode' } });
      for (const id of ['t1', 't2', 't3', 't4']) manager.setTabTopic(id, A);
      expect(states()).toEqual(['topic-state-working', 'topic-state-unread', 'topic-state-waiting:2']);
      expect(label().title).toContain('Sessions: 4 · Waiting on you: 2 · Working: 1 · Results to read: 1');
      expect(label().getAttribute('aria-label')).toBe('Auth, Sessions: 4 · Waiting on you: 2 · Working: 1 · Results to read: 1');
    });

    test('a session that failed turns the badge red', () => {
      seedTab('t1', { mode: 'chat', attention: 'error' });
      manager.setTabTopic('t1', A);
      expect(states()).toEqual(['topic-state-waiting error:1']);
    });

    test('it follows the sessions as they change, without redrawing the bar', async () => {
      seedTab('t0'); seedTab('t1', { mode: 'chat' });
      state.setActiveTerminal('t0');
      manager.setTabTopic('t1', A);
      manager.toggleTopicCollapsed('a');
      const before = label();
      state.updateTerminal('t1', { pendingPermission: { tool: 'AskUserQuestion' } });
      await frame();
      expect(label()).toBe(before);
      expect(states()).toEqual(['topic-state-waiting:1']);
      state.updateTerminal('t1', { pendingPermission: null, status: 'working' });
      await frame();
      expect(states()).toEqual(['topic-state-working']);
    });
  });

  describe('dragging a tab', () => {
    test('dropped inside a group, it joins it', () => {
      seedTab('t1'); seedTab('t2'); seedTab('t3');
      manager.setTabTopic('t1', A);
      manager.setTabTopic('t2', A);
      const bar_ = document.getElementById('terminals-tabs');
      bar_.insertBefore(tabEl('t3'), tabEl('t2'));
      manager._applyDropToTopic(tabEl('t3'));
      expect(state.getTerminal('t3').topic).toEqual({ ...A, color: 'blue' });
      expect(bar()).toEqual(['[Auth]', 't1', 't3', 't2']);
    });

    test('dragged out of its group, it leaves it', () => {
      seedTab('t1'); seedTab('t2'); seedTab('t3');
      manager.setTabTopic('t1', A);
      manager.setTabTopic('t2', A);
      document.getElementById('terminals-tabs').appendChild(tabEl('t1'));
      manager._applyDropToTopic(tabEl('t1'));
      expect(state.getTerminal('t1').topic).toBeNull();
      expect(bar()).toEqual(['[Auth]', 't2', 't3', 't1']);
    });

    test('a group of one moves with its label instead of ending', () => {
      seedTab('t1'); seedTab('t2');
      manager.setTabTopic('t1', A);
      document.getElementById('terminals-tabs').appendChild(tabEl('t1'));
      manager._applyDropToTopic(tabEl('t1'));
      expect(state.getTerminal('t1').topic.id).toBe('a');
      expect(bar()).toEqual(['t2', '[Auth]', 't1']);
    });
  });

  describe('the topic as a whole', () => {
    test('closing the last session of a topic ends it, closing one of two does not', () => {
      seedTab('t1'); seedTab('t2');
      manager.setTabTopic('t1', A);
      manager.setTabTopic('t2', A);
      manager.closeTerminal('t1');
      expect(manager.listTopics().map(tp => tp.tabIds)).toEqual([['t2']]);
      expect(bar()).toEqual(['[Auth]', 't2']);
      manager.closeTerminal('t2');
      expect(manager.listTopics()).toEqual([]);
      expect(bar()).toEqual([]);
    });

    test('closing a topic asks once, then closes every tab in it and leaves the others', async () => {
      seedTab('t1'); seedTab('t2'); seedTab('t3');
      manager.setTabTopic('t1', A);
      manager.setTabTopic('t3', A);

      confirmAnswers.push(false);
      expect(await manager.confirmCloseTopic('a')).toBe(0);
      expect(state.getTerminal('t1')).toBeDefined();

      confirmAnswers.push(true);
      const close = jest.spyOn(manager, 'closeTerminal');
      expect(await manager.confirmCloseTopic('a')).toBe(2);
      // The user's own gesture, so each tab's trace says so (tab_status, tab_wait).
      expect(close.mock.calls.map(([, opts]) => opts.closedBy)).toEqual(['user', 'user']);
      expect(state.getTerminal('t1')).toBeUndefined();
      expect(state.getTerminal('t3')).toBeUndefined();
      expect(state.getTerminal('t2')).toBeDefined();
      expect(manager.listTopics()).toEqual([]);
    });

    test('closing a topic closes its tabs in the background and the active one last', () => {
      seedTab('t1'); seedTab('t2'); seedTab('t3');
      manager.setTabTopic('t1', A);
      manager.setTabTopic('t2', A);
      manager.setTabTopic('t3', A);
      state.setActiveTerminal('t2');
      const close = jest.spyOn(manager, 'closeTerminal');
      manager.closeTopic('a');
      // In the background, a topic's tab in another project cannot pull the view there.
      expect(close.mock.calls).toEqual([['t1', { background: true, closedBy: 'unknown' }], ['t3', { background: true, closedBy: 'unknown' }], ['t2', { closedBy: 'unknown' }]]);
    });

    test('ungrouping ends the topic and keeps every session open', () => {
      seedTab('t1'); seedTab('t2');
      manager.setTabTopic('t1', A);
      manager.setTabTopic('t2', A);
      expect(manager.ungroupTopic('a')).toBe(2);
      expect(manager.listTopics()).toEqual([]);
      expect(bar()).toEqual(['t1', 't2']);
    });

    test('renaming a topic renames its label and keeps its colour', () => {
      seedTab('t1'); seedTab('t2');
      manager.setTabTopic('t1', A);
      manager.setTabTopic('t2', A);
      expect(manager.renameTopic('a', '  Login flow ')).toBe(true);
      expect(bar()).toEqual(['[Login flow]', 't1', 't2']);
      expect(state.getTerminal('t2').topic).toEqual({ id: 'a', name: 'Login flow', color: 'blue' });
      expect(manager.renameTopic('a', '   ')).toBe(false);
      expect(manager.renameTopic('missing', 'x')).toBe(false);
    });

    test('a new topic from a tab is named by the user, the tab name as default', async () => {
      seedTab('t1', { name: 'Refactor export' });
      promptAnswers.push('Export');
      await manager._newTopicFromTab('t1');
      expect(promptAnswers.lastOpts.defaultValue).toBe('Refactor export');
      expect(state.getTerminal('t1').topic.name).toBe('Export');
      expect(state.getTerminal('t1').topic.id).toMatch(/^topic-/);
    });

    test('cancelling the name creates nothing', async () => {
      seedTab('t1');
      promptAnswers.push(null);
      await manager._newTopicFromTab('t1');
      expect(manager.listTopics()).toEqual([]);
    });

    test('a session created inside a topic is filed in it', async () => {
      // Every creation path ends by returning the new tab's id: stand in for them,
      // and let a call carrying a topic through to the real wrapper.
      const real = manager.createTerminal.bind(manager);
      jest.spyOn(manager, 'createTerminal').mockImplementation((project, options) => {
        if (options.topic) return real(project, options);
        seedTab('new-1', { mode: 'chat' });
        return Promise.resolve('new-1');
      });

      const id = await manager.createTerminal({ id: 'p1', name: 'Test', path: '/tmp/test' }, { topic: A, runClaude: true });

      expect(id).toBe('new-1');
      expect(manager.createTerminal).toHaveBeenLastCalledWith(expect.anything(), { runClaude: true });
      expect(state.getTerminal('new-1').topic).toEqual({ ...A, color: 'blue' });
    });

    test("a new session from the label opens in the topic's project, in the topic", () => {
      seedTab('t1');
      manager.setTabTopic('t1', A);
      const create = jest.spyOn(manager, 'createTerminal').mockResolvedValue('x');
      manager.newSessionInTopic('a');
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }), expect.objectContaining({ topic: { ...A, color: 'blue' } }));
    });
  });

  describe('the pilot', () => {
    test('a topic made from a tab is piloted by it', async () => {
      seedTab('t1', { name: 'Checkout plan' });
      promptAnswers.push('Checkout');
      const topic = await manager._newTopicFromTab('t1');
      expect(topic).toMatchObject({ name: 'Checkout' });
      expect(state.getTerminal('t1').topicRole).toBe('pilot');
      expect(tabEl('t1').classList.contains('topic-pilot')).toBe(true);
      expect(tabEl('t1').querySelector('.tab-pilot-mark').title).toContain('Pilot session');
    });

    test('it leads its group, and a topic has one', () => {
      seedTab('t1'); seedTab('t2'); seedTab('t3');
      manager.setTabTopic('t1', A);
      manager.setTabTopic('t2', A);
      manager.setTabTopic('t3', A);
      expect(manager.setTopicPilot('t3')).toBe(true);
      expect(bar()).toEqual(['[Auth]', 't3', 't1', 't2']);
      expect(manager.pilotOf('a')).toBe('t3');

      manager.setTopicPilot('t2');
      expect(state.getTerminal('t3').topicRole).toBeNull();
      expect(tabEl('t3').querySelector('.tab-pilot-mark')).toBeNull();
      expect(bar()[1]).toBe('t2');
      expect(sessions.saveTerminalSessions).toHaveBeenCalled();
    });

    test('a role is in a topic: leaving it, or moving, drops it; a rename keeps it', () => {
      seedTab('t1'); seedTab('t2');
      manager.setTabTopic('t1', A);
      manager.setTabTopic('t2', B);
      manager.setTopicPilot('t1');
      manager.renameTopic('a', 'Auth v2');
      expect(state.getTerminal('t1').topicRole).toBe('pilot');
      manager.setTabTopic('t1', B);
      expect(state.getTerminal('t1').topicRole).toBeNull();
      manager.setTopicPilot('t1');
      manager.setTabTopic('t1', null);
      expect(state.getTerminal('t1').topicRole).toBeNull();
      expect(manager.setTopicPilot('t1')).toBe(false); // no topic, no pilot
    });

    test("the tab menu offers to make another session the pilot, not the pilot itself", () => {
      const pilot = { mode: 'chat', topic: { ...A, color: 'blue' }, topicRole: 'pilot' };
      const other = { mode: 'chat', topic: { ...A, color: 'blue' } };
      const labels = (td) => topics.topicMenuItems(td, [], { t: (k) => k, onMove() {}, onNew() {}, onRemove() {}, onPilot() {} }).map((i) => i.label);
      expect(labels(other)).toContain('tabs.topicMakePilot');
      expect(labels(pilot)).not.toContain('tabs.topicMakePilot');
      expect(labels({ mode: 'chat' })).not.toContain('tabs.topicMakePilot');
    });
  });

  describe("the group's colour, its chip dragged, and Ctrl+P", () => {
    /** Drag events jsdom does not make: a target, a pointer side, a dataTransfer. */
    const dragEvent = (type, el, side = 'left') => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      const rect = { left: 0, width: 100 };
      el.getBoundingClientRect = () => rect;
      ev.clientX = side === 'left' ? 10 : 90;
      ev.dataTransfer = { setData() {}, effectAllowed: '', dropEffect: '' };
      return ev;
    };
    const label = (id) => document.querySelector(`.tab-group-label[data-topic-id="${id}"]`);
    const drag = (fromLabel, onto, side) => {
      fromLabel.dispatchEvent(dragEvent('dragstart', fromLabel));
      onto.dispatchEvent(dragEvent('dragover', onto, side));
      onto.dispatchEvent(dragEvent('drop', onto, side));
      fromLabel.dispatchEvent(dragEvent('dragend', fromLabel));
    };

    test('the menu leads with the palette, the current colour marked; a pick recolours every tab', () => {
      seedTab('t1'); seedTab('t2');
      manager.setTabTopic('t1', A);
      manager.setTabTopic('t2', A);
      manager._showTopicGroupMenu({ preventDefault() {}, stopPropagation() {}, clientX: 0, clientY: 0 }, 'a');
      const swatches = [...document.querySelectorAll('.context-menu .context-menu-swatch')];
      expect(swatches.map((b) => b.dataset.swatch)).toEqual(topics.COLORS);
      expect(swatches.filter((b) => b.classList.contains('selected')).map((b) => b.dataset.swatch)).toEqual(['blue']);
      expect(swatches.find((b) => b.dataset.swatch === 'purple').title).toBe('Violet');
      // The colours lead, then the actions.
      expect(document.querySelector('.context-menu').firstElementChild.classList.contains('context-menu-swatches')).toBe(true);

      swatches.find((b) => b.dataset.swatch === 'green').click();
      expect(state.getTerminal('t1').topic).toEqual({ ...A, color: 'green' });
      expect(state.getTerminal('t2').topic).toEqual({ ...A, color: 'green' });
      expect(label('a').dataset.topicColor).toBe('green');
      expect(manager.recolorTopic('a', 'mauve')).toBe(false);
    });

    test('the context menu draws the row and a click picks', () => {
      const { showContextMenu, hideContextMenu } = require('../../src/renderer/ui/components/ContextMenu');
      const onPick = jest.fn();
      showContextMenu({ x: 0, y: 0, items: [{ label: 'Colour', swatches: [{ id: 'blue', title: 'Blue', selected: true }, { id: 'red', title: 'Red' }], onPick }] });
      const swatches = [...document.querySelectorAll('.context-menu-swatch')];
      expect(swatches.map((b) => [b.dataset.topicColor, b.getAttribute('aria-pressed')])).toEqual([['blue', 'true'], ['red', 'false']]);
      swatches[1].click();
      expect(onPick).toHaveBeenCalledWith('red', undefined);
      hideContextMenu();
    });

    test('a group dragged by its chip moves whole, beside a lone tab or past another group, never into it', () => {
      for (const id of ['t1', 't2', 't3', 't4', 't5']) manager._setupTabDragDrop(seedTab(id));
      manager.setTabTopic('t1', A);
      manager.setTabTopic('t2', A);
      manager.setTabTopic('t4', B);
      manager.setTabTopic('t5', B);
      expect(bar()).toEqual(['[Auth]', 't1', 't2', 't3', '[Billing]', 't4', 't5']);

      // After the lone tab.
      drag(label('a'), tabEl('t3'), 'right');
      expect(bar()).toEqual(['t3', '[Auth]', 't1', 't2', '[Billing]', 't4', 't5']);
      // Dropped on the middle of another group: past it, whole.
      drag(label('a'), tabEl('t4'), 'right');
      expect(bar()).toEqual(['t3', '[Billing]', 't4', 't5', '[Auth]', 't1', 't2']);
      drag(label('a'), label('b'), 'left');
      expect(bar()).toEqual(['t3', '[Auth]', 't1', 't2', '[Billing]', 't4', 't5']);
      // Onto itself: nothing.
      drag(label('a'), tabEl('t2'), 'right');
      expect(bar()).toEqual(['t3', '[Auth]', 't1', 't2', '[Billing]', 't4', 't5']);
      // The topics are unchanged: a group move is a move.
      expect(manager.listTopics().map((tp) => [tp.id, tp.tabIds])).toEqual([['a', ['t1', 't2']], ['b', ['t4', 't5']]]);
      expect(document.querySelector('.dragging')).toBeNull();
    });

    test('a pinned tab keeps its zone', () => {
      manager._setupTabDragDrop(seedTab('t1', { pinned: true }));
      manager._setupTabDragDrop(seedTab('t2'));
      tabEl('t1').classList.add('pinned-tab');
      manager.setTabTopic('t2', A);
      drag(label('a'), tabEl('t1'), 'left');
      expect(bar()).toEqual(['t1', '[Auth]', 't2']);
    });

    test("Ctrl+P offers the active tab's topic actions", () => {
      seedTab('t1', { name: 'Signup' }); seedTab('t2');
      manager.setTabTopic('t2', B);
      state.setActiveTerminal('t1');
      jest.doMock('../../src/renderer/ui/components/TerminalManager', () => ({
        listTopics: () => manager.listTopics(),
        setTabTopic: (id, topic) => manager.setTabTopic(id, topic),
        newTopicFromTab: (id) => manager._newTopicFromTab(id),
      }));
      const { getBuiltinCommands } = require('../../src/renderer/features/QuickPicker');
      const cmds = getBuiltinCommands().filter((c) => c.id.startsWith('cmd-topic-'));
      expect(cmds.map((c) => [c.label, c.hint])).toEqual([['Add to topic “Billing”', 'Signup'], ['New topic from this tab…', 'Signup']]);
      cmds[0].action();
      expect(state.getTerminal('t1').topic).toEqual({ ...B, color: 'blue' });
    });
  });
});
