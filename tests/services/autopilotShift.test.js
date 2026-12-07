/**
 * "End shift": pause what runs on its own, and put back exactly that.
 *
 * The promise the button makes is in the last two tests of each group: an
 * automation the user had switched off stays off after the shift starts
 * again, and one that could not be paused or resumed is neither lost nor
 * claimed as done.
 */

const Shift = require('../../src/renderer/services/AutopilotShift');
const settings = require('../../src/renderer/state/settings.state');

const wf = (id, data = {}) => ({ id, enabled: true, trigger: { type: 'cron' }, ...data });

/** api.enable stand-in that flips the workflow in place, as a refresh would show. */
function enabler(workflows, failing = []) {
  return jest.fn(async (id, enabled) => {
    if (failing.includes(id)) return { success: false, error: 'locked' };
    const w = workflows.find((x) => x.id === id);
    if (w) w.enabled = enabled;
    return { success: true };
  });
}

beforeEach(() => settings.setSetting('endedShift', null));

describe('on duty', () => {
  test('an enabled workflow that is not manual', () => {
    expect(Shift.isOnDuty(wf('a'))).toBe(true);
    expect(Shift.isOnDuty(wf('a', { trigger: { type: 'claude_session_end' } }))).toBe(true);
    expect(Shift.isOnDuty(wf('a', { enabled: false }))).toBe(false);
    expect(Shift.isOnDuty(wf('a', { trigger: { type: 'manual' } }))).toBe(false);
    expect(Shift.isOnDuty(wf('a', { trigger: null }))).toBe(false);
  });
});

describe('ending a shift', () => {
  test('pauses every automation on duty, and only those, and remembers which', async () => {
    const list = [wf('a'), wf('b'), wf('off', { enabled: false }), wf('manual', { trigger: { type: 'manual' } })];
    const enable = enabler(list);
    const res = await Shift.endShift(list, enable, 1000);
    expect(res).toEqual({ paused: ['a', 'b'], failed: [] });
    expect(enable).toHaveBeenCalledTimes(2);
    expect(Shift.getShift()).toEqual({ at: 1000, ids: ['a', 'b'] });
  });

  test('one that cannot be paused is reported, not claimed as paused', async () => {
    const list = [wf('a'), wf('b')];
    const res = await Shift.endShift(list, enabler(list, ['b']));
    expect(res).toEqual({ paused: ['a'], failed: ['b'] });
    expect(Shift.getShift().ids).toEqual(['a']);
  });

  test('ending it again keeps the first list and time', async () => {
    const list = [wf('a'), wf('b', { enabled: false })];
    await Shift.endShift(list, enabler(list), 1000);
    list[1].enabled = true; // switched on by hand during the shift
    await Shift.endShift(list, enabler(list), 2000);
    expect(Shift.getShift()).toEqual({ at: 1000, ids: ['a', 'b'] });
  });
});

describe('starting a shift', () => {
  test('puts back on duty what the shift paused, not what was already off', async () => {
    const list = [wf('a'), wf('mine', { enabled: false })];
    await Shift.endShift(list, enabler(list));
    const enable = enabler(list);
    const res = await Shift.startShift(list, enable);
    expect(res).toEqual({ resumed: ['a'], failed: [] });
    expect(list.find((w) => w.id === 'mine').enabled).toBe(false);
    expect(Shift.getShift()).toBeNull();
  });

  test('skips one deleted or switched back on by hand during the shift', async () => {
    const list = [wf('a'), wf('b'), wf('c')];
    await Shift.endShift(list, enabler(list));
    const after = [list[0], { ...list[2], enabled: true }]; // b deleted, c back on already
    const enable = enabler(after);
    expect(await Shift.startShift(after, enable)).toEqual({ resumed: ['a'], failed: [] });
    expect(enable).toHaveBeenCalledTimes(1);
  });

  test('one that cannot be resumed stays listed for the next start', async () => {
    const list = [wf('a'), wf('b')];
    await Shift.endShift(list, enabler(list), 1000);
    expect(await Shift.startShift(list, enabler(list, ['b']))).toEqual({ resumed: ['a'], failed: ['b'] });
    expect(Shift.getShift()).toEqual({ at: 1000, ids: ['b'] });
  });
});
