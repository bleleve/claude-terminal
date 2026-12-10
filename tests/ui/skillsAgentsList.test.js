// Skills and agents lists: one compact card per item, a filter that hides
// cards in place, and actions delegated from the list.

const mockSkills = [];
const mockAgents = [];

jest.mock('../../src/renderer/services/SkillService', () => ({
  loadSkills: jest.fn(async () => {}),
  getSkills: jest.fn(() => mockSkills),
  writeSkillContent: jest.fn(),
}));
jest.mock('../../src/renderer/services/AgentService', () => ({
  loadAgents: jest.fn(async () => {}),
  getAgents: jest.fn(() => mockAgents),
  writeAgentContent: jest.fn(),
}));
jest.mock('../../src/renderer/ui/components/Modal', () => ({
  showConfirm: jest.fn(async () => true),
  createModal: jest.fn(),
  showModal: jest.fn(),
  closeModal: jest.fn(),
}));

const { SkillsAgentsPanel } = require('../../src/renderer/ui/panels/SkillsAgentsPanel');
const { showConfirm } = require('../../src/renderer/ui/components/Modal');

function makePanel() {
  const api = {
    dialog: { openInExplorer: jest.fn() },
    fs: { promises: { rm: jest.fn(async () => {}) } },
    os: { homedir: () => '/home/me' },
  };
  const panel = new SkillsAgentsPanel(null, { api });
  panel._showEditorModal = jest.fn();
  return { panel, api };
}

beforeEach(() => {
  document.body.innerHTML = '<div id="skills-list"></div><div id="agents-list"></div>';
  mockSkills.splice(0, mockSkills.length,
    { id: 'arsenal', name: 'arsenal', description: 'Arsenal expert.\n\nUse when deploying.', path: '/s/arsenal', filePath: '/s/arsenal/SKILL.md' },
    { id: 'cds', name: 'cds', description: 'CDS workflows.', path: '/s/cds', filePath: '/s/cds/SKILL.md' },
    { id: 'p1', name: 'from-plugin', description: 'Plugin skill', path: '/p/x', filePath: '/p/x/SKILL.md', isPlugin: true, sourceLabel: 'acme' },
  );
  mockAgents.splice(0, mockAgents.length,
    { id: 'explore', name: 'explore', description: 'Explores code.', path: '/a/explore.md', filePath: '/a/explore.md', tools: ['Read', 'Grep', 'Glob', 'Bash', 'WebSearch', 'WebFetch'] },
  );
  showConfirm.mockClear();
});

describe('skills list', () => {
  test('one card per skill, showing the opening of the description', async () => {
    const { panel } = makePanel();
    await panel._loadLocalSkills();
    const cards = document.querySelectorAll('#skills-list .sa-card');
    expect(cards).toHaveLength(3);
    expect(cards[0].querySelector('.sa-card-desc').textContent).toBe('Arsenal expert.');
    // Plugin skills are read-only: no edit, no delete.
    const plugin = [...cards].find(c => c.dataset.id === 'p1');
    expect(plugin.querySelector('[data-action="edit"]')).toBeNull();
    expect(plugin.querySelector('[data-action="delete"]')).toBeNull();
  });

  test('the filter hides cards and empty sections in place', async () => {
    const { panel } = makePanel();
    await panel._loadLocalSkills();
    const input = document.querySelector('#skills-list .sa-search-input');
    input.value = 'cds';
    input.dispatchEvent(new Event('input'));
    const visible = [...document.querySelectorAll('#skills-list .sa-card')].filter(c => !c.hidden);
    expect(visible.map(c => c.dataset.id)).toEqual(['cds']);
    expect(document.querySelectorAll('#skills-list .sa-section')[1].hidden).toBe(true);

    input.value = 'nothing-like-this';
    input.dispatchEvent(new Event('input'));
    expect(document.querySelector('#skills-list .sa-no-match').hidden).toBe(false);
  });

  test('a click on the card opens the editor, the folder icon opens the folder', async () => {
    const { panel, api } = makePanel();
    await panel._loadLocalSkills();
    const card = document.querySelector('#skills-list .sa-card[data-id="arsenal"]');
    card.querySelector('.sa-card-desc').click();
    expect(panel._showEditorModal).toHaveBeenCalledWith('skill', 'arsenal', '/s/arsenal/SKILL.md');

    card.querySelector('[data-action="open"]').click();
    expect(api.dialog.openInExplorer).toHaveBeenCalledWith('/s/arsenal');
  });

  test('delete asks first, then removes the folder', async () => {
    const { panel, api } = makePanel();
    await panel._loadLocalSkills();
    document.querySelector('#skills-list .sa-card[data-id="cds"] [data-action="delete"]').click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(showConfirm).toHaveBeenCalled();
    expect(api.fs.promises.rm).toHaveBeenCalledWith('/s/cds', { recursive: true, force: true });
  });

  test('a second render does not stack click handlers', async () => {
    const { panel } = makePanel();
    await panel._loadLocalSkills();
    await panel._loadLocalSkills();
    document.querySelector('#skills-list .sa-card[data-id="cds"]').click();
    expect(panel._showEditorModal).toHaveBeenCalledTimes(1);
  });
});

describe('agents list', () => {
  test('tools show as chips, the rest folded into a count', async () => {
    const { panel } = makePanel();
    await panel.loadAgents();
    const chips = [...document.querySelectorAll('#agents-list .sa-chip')].map(c => c.textContent);
    expect(chips).toEqual(['Read', 'Grep', 'Glob', 'Bash', '+2']);
  });

  test('the filter matches a tool name', async () => {
    const { panel } = makePanel();
    await panel.loadAgents();
    const input = document.querySelector('#agents-list .sa-search-input');
    input.value = 'webfetch';
    input.dispatchEvent(new Event('input'));
    expect(document.querySelector('#agents-list .sa-card').hidden).toBe(false);
  });
});

describe("the Autopilot's agents", () => {
  const flush = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0)); };
  const FILE = '/home/me/.claude-terminal/agents/autopilot/navigator.md';
  let files;
  function panelWithFiles() {
    files = new Map();
    const api = {
      dialog: { openInExplorer: jest.fn() },
      path: { join: (...p) => p.join('/'), dirname: (p) => p.slice(0, p.lastIndexOf('/')) },
      os: { homedir: () => '/home/me' },
      fs: { promises: {
        readFile: jest.fn(async (f) => { if (!files.has(f)) throw new Error('ENOENT'); return files.get(f); }),
        writeFile: jest.fn(async (f, c) => { files.set(f, c); }),
        mkdir: jest.fn(async () => {}),
        unlink: jest.fn(async (f) => { files.delete(f); }),
        rm: jest.fn(async () => {}),
      } },
    };
    const panel = new SkillsAgentsPanel(null, { api });
    panel._showEditorModal = jest.fn();
    return { panel, api };
  }
  const card = (id) => document.querySelector(`#agents-autopilot .ap-agents-card[data-agent-id="${id}"]`);

  test('a section above the user\'s agents: the Navigator editable, the two rules read-only and explained', async () => {
    const { panel } = panelWithFiles();
    await panel.loadAgents();
    await flush();
    const section = document.getElementById('agents-autopilot');
    expect(section.nextElementSibling.id).toBe('agents-list');
    expect([...section.querySelectorAll('.ap-agents-card')].map((c) => c.dataset.agentId)).toEqual(['navigator', 'mechanic', 'ground-crew']);
    expect(card('navigator').querySelector('.ap-agents-model')).not.toBeNull();
    expect(card('navigator').querySelector('.ap-agents-edit')).not.toBeNull();
    expect(card('navigator').querySelector('.ap-agents-restore')).toBeNull();
    for (const id of ['mechanic', 'ground-crew']) {
      expect(card(id).querySelector('button, select, input')).toBeNull();
      expect(card(id).querySelector('.ap-agents-badge').textContent).toBe('Rule · read-only');
    }
    expect(card('mechanic').querySelector('.ap-agents-how').textContent).toMatch(/without a model/);
    expect(card('ground-crew').querySelector('.ap-agents-how').textContent).toMatch(/never their volumes/);
  });

  test('still there when the user has no agent of their own', async () => {
    mockAgents.splice(0, mockAgents.length);
    const { panel } = panelWithFiles();
    await panel.loadAgents();
    await flush();
    expect(document.querySelector('#agents-list .empty-list')).not.toBeNull();
    expect(card('navigator')).not.toBeNull();
  });

  test("the Navigator's model picker names models only, Sonnet until the user picks another", async () => {
    const A = require('../../src/shared/autopilot');
    const options = () => [...card('navigator').querySelectorAll('.ap-agents-model option')];
    const { panel } = panelWithFiles();
    await panel.loadAgents();
    await flush();
    // No "the session's model", no alias: an id behind every row.
    expect(options().length).toBeGreaterThan(1);
    for (const o of options()) expect(o.value).toMatch(/^claude-/);
    expect(options().map((o) => o.textContent)).not.toContain("The session’s model");
    expect(card('navigator').querySelector('.ap-agents-model').value).toBe(A.AGENT_DEFAULT_MODEL);
    expect(A.AGENT_DEFAULT_MODEL).toMatch(/^claude-sonnet-\d/);

    // A copy that says inherit, or nothing, runs on Sonnet: the picker says so.
    for (const head of ['model: inherit\n', '']) {
      files.set(FILE, `---\nname: Navigator\n${head}---\n\nAnswer as I would.\n`);
      await panel._renderAutopilotAgents(document.getElementById('agents-list'));
      expect(card('navigator').querySelector('.ap-agents-model').value).toBe(A.AGENT_DEFAULT_MODEL);
      expect(options().filter((o) => o.selected)).toHaveLength(1);
    }
  });

  test('editing the Navigator for the first time writes its model down, by id', async () => {
    const A = require('../../src/shared/autopilot');
    const { panel } = panelWithFiles();
    await panel.loadAgents();
    await flush();
    card('navigator').querySelector('.ap-agents-edit').click();
    await flush();
    expect(A.parseAgentFile(files.get(FILE)).model).toBe(A.AGENT_DEFAULT_MODEL);
  });

  test("a model for the Navigator writes its own copy, from the template; restoring drops it", async () => {
    const { panel, api } = panelWithFiles();
    await panel.loadAgents();
    await flush();
    const select = card('navigator').querySelector('.ap-agents-model');
    select.value = 'claude-opus-5-5';
    select.dispatchEvent(new Event('change'));
    await flush();
    const A = require('../../src/shared/autopilot');
    const copy = A.parseAgentFile(files.get(FILE));
    expect(copy.model).toBe('claude-opus-5-5');
    expect(copy.instructions).toBe(A.TEMPLATES.navigator.instructions.trim());
    expect(card('navigator').querySelector('.ap-agents-badge.edited')).not.toBeNull();
    expect(card('navigator').querySelector('.ap-agents-model').value).toBe('claude-opus-5-5');

    card('navigator').querySelector('.ap-agents-restore').click();
    await flush();
    expect(showConfirm).toHaveBeenCalled();
    expect(api.fs.promises.unlink).toHaveBeenCalledWith(FILE);
    expect(files.has(FILE)).toBe(false);
    expect(card('navigator').querySelector('.ap-agents-restore')).toBeNull();
  });

  test('editing opens the editor on the copy and saves through it, never into ~/.claude/agents', async () => {
    const { panel } = panelWithFiles();
    await panel.loadAgents();
    await flush();
    card('navigator').querySelector('.ap-agents-edit').click();
    await flush();
    expect(panel._showEditorModal).toHaveBeenCalledWith('agent', 'autopilot-navigator', FILE, expect.objectContaining({ write: expect.any(Function) }));
    const { write } = panel._showEditorModal.mock.calls[0][3];
    await write('---\nname: Navigator\n---\nAnswer as I would.');
    expect(files.get(FILE)).toBe('---\nname: Navigator\n---\nAnswer as I would.');
    expect([...files.keys()]).toEqual([FILE]);
  });

  test("from the Cockpit: a role's card, or the user's own agent card", async () => {
    const { panel } = panelWithFiles();
    await panel.loadAgents();
    await flush();
    panel._focusAutopilotAgent('mechanic');
    expect(card('mechanic').classList.contains('ap-agents-flash')).toBe(true);
    panel._focusAutopilotAgent('custom-x', 'explore');
    expect(document.querySelector('#agents-list .sa-card[data-id="explore"]').classList.contains('ap-agents-flash')).toBe(true);
  });
});
