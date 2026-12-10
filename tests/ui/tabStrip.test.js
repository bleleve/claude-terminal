/**
 * The sessions bar as a strip that scrolls (terminal/tabStrip.js): the active
 * tab kept in view past the sticky pilot, kept in place while its row sorts,
 * and a mark at the edge for a session waiting on the user out of view.
 *
 * jsdom has no layout, so the geometry is given: each tab's box follows the
 * bar's scrollLeft, as it would on screen.
 */

const { createTabStrip, revealScroll, outOfView } = require('../../src/renderer/ui/components/terminal/tabStrip');

describe('revealScroll', () => {
  const view = { viewLeft: 100, viewRight: 500 };

  test('a tab in view: the bar does not move', () => {
    expect(revealScroll({ scrollLeft: 40, ...view, left: 120, right: 200 })).toBe(40);
  });

  test('past the right edge: just enough to bring its right edge back', () => {
    expect(revealScroll({ scrollLeft: 0, ...view, left: 520, right: 600 })).toBe(100);
  });

  test('under the pilot on the left: just enough to clear it, never below zero', () => {
    expect(revealScroll({ scrollLeft: 300, ...view, left: 60, right: 140 })).toBe(260);
    expect(revealScroll({ scrollLeft: 10, ...view, left: -200, right: -120 })).toBe(0);
  });

  test('wider than the view: aligned on its left', () => {
    expect(revealScroll({ scrollLeft: 0, ...view, left: 300, right: 800 })).toBe(200);
  });
});

describe('outOfView', () => {
  test('a tab half hidden or more is out, on its side, the nearest first', () => {
    const items = [
      { id: 'a', left: 0, right: 80 },
      { id: 'b', left: 50, right: 130 },
      { id: 'c', left: 90, right: 130 }, // its middle is past 100: in view
      { id: 'd', left: 460, right: 540 }, // its middle is at 500: in view
      { id: 'e', left: 620, right: 700 },
      { id: 'f', left: 510, right: 590 },
    ];
    const out = outOfView(items, { viewLeft: 100, viewRight: 500 });
    expect(out.left.map((x) => x.id)).toEqual(['b', 'a']);
    expect(out.right.map((x) => x.id)).toEqual(['f', 'e']);
  });

  test("an item's own left edge wins: a pinned tab is not under the pilot", () => {
    const out = outOfView([{ id: 'p', left: 10, right: 80, viewLeft: 0 }], { viewLeft: 100, viewRight: 500 });
    expect(out.left).toEqual([]);
  });
});

describe('createTabStrip', () => {
  let bar, row, tabs, waiting, strip;
  const frame = () => new Promise((r) => setTimeout(r, 0));
  /**
   * A bar 400px wide at x=0, tabs 100px wide laid side by side from x=0 in
   * their DOM order, so a tab moved in the bar moves on screen.
   */
  const layout = (ids, { pilot = null } = {}) => {
    bar.innerHTML = '';
    tabs = {};
    ids.forEach((id) => {
      const el = document.createElement('div');
      el.className = 'terminal-tab';
      if (id === pilot) el.classList.add('topic-pilot');
      el.dataset.id = id;
      el.getBoundingClientRect = () => {
        // The pilot sticks at the left edge; the others scroll.
        const x = id === pilot ? 0 : Array.from(bar.children).indexOf(el) * 100 - bar.scrollLeft;
        return { left: x, right: x + 100, width: 100, top: 0, bottom: 30, height: 30 };
      };
      Object.defineProperty(el, 'offsetWidth', { configurable: true, value: 100 });
      bar.appendChild(el);
      tabs[id] = el;
    });
    Object.defineProperty(bar, 'scrollWidth', { configurable: true, value: ids.length * 100 });
  };

  beforeEach(() => {
    document.body.innerHTML = '<div class="terminals-tabs-row"><div id="terminals-tabs"></div></div>';
    row = document.querySelector('.terminals-tabs-row');
    bar = document.getElementById('terminals-tabs');
    bar.getBoundingClientRect = () => ({ left: 0, right: 400, width: 400, top: 0, bottom: 30, height: 30 });
    row.getBoundingClientRect = () => ({ left: 0, right: 400, width: 400, top: 0, bottom: 30, height: 30 });
    Object.defineProperty(bar, 'clientWidth', { configurable: true, value: 400 });
    let scroll = 0;
    Object.defineProperty(bar, 'scrollLeft', {
      configurable: true,
      get: () => scroll,
      set: (v) => { scroll = Math.max(0, Math.min(v, bar.scrollWidth - 400)); },
    });
    waiting = [];
    strip = createTabStrip({ getBar: () => bar, waitingTabs: () => waiting, t: (k, p) => `${k}:${p?.count}` });
  });

  afterEach(() => strip.destroy());

  test('reveal brings the active tab in view, at the end of a long row', async () => {
    layout(['t1', 't2', 't3', 't4', 't5', 't6', 't7']);
    tabs.t7.classList.add('active');
    strip.reveal();
    await frame();
    expect(bar.scrollLeft).toBe(300);
  });

  test('reveal clears the sticky pilot on the left', async () => {
    layout(['t1', 't2', 't3', 't4', 't5', 't6', 't7'], { pilot: 't1' });
    // jsdom computes no style: the pilot reads as sticky through its inline style.
    tabs.t1.style.position = 'sticky';
    bar.scrollLeft = 300;
    tabs.t3.classList.add('active'); // at x=-100, under the pilot
    strip.reveal();
    await frame();
    expect(bar.scrollLeft).toBe(100); // t3 now starts at x=100, past the pilot
    expect(bar.style.getPropertyValue('--tab-strip-start')).toBe('100px');
  });

  test('keepInPlace scrolls by however far a reorder pushed the active tab', () => {
    layout(['t1', 't2', 't3', 't4', 't5', 't6']);
    tabs.t3.classList.add('active');
    expect(tabs.t3.getBoundingClientRect().left).toBe(200);
    // t6 starts waiting and jumps ahead of t2: t3 is pushed one slot right.
    expect(strip.keepInPlace(() => { bar.insertBefore(tabs.t6, tabs.t2); return true; })).toBe(true);
    expect(bar.scrollLeft).toBe(100);
    expect(tabs.t3.getBoundingClientRect().left).toBe(200);
  });

  test('keepInPlace leaves the bar alone when the active tab did not move', () => {
    layout(['t1', 't2', 't3', 't4', 't5', 't6']);
    tabs.t2.classList.add('active');
    strip.keepInPlace(() => bar.insertBefore(tabs.t6, tabs.t4));
    expect(bar.scrollLeft).toBe(0);
  });

  test('a session waiting out of view gets a mark on its side; a click brings it in', async () => {
    layout(['t1', 't2', 't3', 't4', 't5', 't6', 't7']);
    tabs.t1.classList.add('active');
    waiting = [tabs.t6];
    strip.refresh();
    await frame();
    const right = row.querySelector('.tab-strip-waiting.right');
    const left = row.querySelector('.tab-strip-waiting.left');
    expect(right.hidden).toBe(false);
    expect(left.hidden).toBe(true);
    expect(right.title).toBe('tabs.waitingOutOfView:1');
    right.click();
    expect(bar.scrollLeft).toBe(200);
    bar.dispatchEvent(new Event('scroll')); // jsdom scrolls without the event
    await frame();
    expect(right.hidden).toBe(true);
  });

  test('nothing waiting, or nothing to scroll: no mark', async () => {
    layout(['t1', 't2', 't3']);
    waiting = [tabs.t3];
    strip.refresh();
    await frame();
    expect(Array.from(row.querySelectorAll('.tab-strip-waiting')).every((el) => el.hidden)).toBe(true);
  });
});
