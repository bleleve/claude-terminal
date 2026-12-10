/**
 * The sessions bar as a strip that scrolls: what keeps the tab the user is on
 * in view, and what says a session waiting on them is out of it.
 *
 * #terminals-tabs scrolls sideways once a group holds more sessions than fit,
 * and nothing used to move it. So a session added at the end of a long topic
 * opened out of view with the bar still at its start; a session that started
 * waiting on the user was lifted to the front of its row
 * (TerminalManager._sortTopicRows) and pushed the active tab off the edge;
 * and the topic's pilot, sticky at the left edge, covered both the tabs
 * scrolling under it and the scrollbar's track.
 *
 * One idea serves all of it: the usable part of the strip starts at the
 * sticky pilot's right edge, not at the bar's.
 *   - reveal(): once the active tab changes, scroll just enough to show it,
 *     on the next frame, when the bar is laid out;
 *   - keepInPlace(fn): run a reorder keeping the active tab where it is on
 *     screen, so a row can sort itself around the user without taking their
 *     place;
 *   - the edge marks: a session waiting on the user that is out of view, on
 *     either side, shows a mark at that edge; a click brings it into view;
 *   - --tab-strip-start: what the sticky pilot covers, which the scrollbar
 *     track takes as its margin, so the thumb runs beside the pilot.
 *
 * Measuring follows CLAUDE.md's drag-reorder rule: read first, write only
 * what changed. The marks measure only while a session of the shown group
 * waits on the user, which is a state check, not a layout.
 */

'use strict';

/**
 * The scrollLeft that brings a tab spanning [left, right] (screen x) inside
 * [viewLeft, viewRight], scrolling as little as it can: the edge it went past
 * comes back to that edge. A tab wider than the view is aligned on its left.
 * @returns {number} scrollLeft itself when the tab is already in view
 */
function revealScroll({ scrollLeft, viewLeft, viewRight, left, right }) {
  if (right - left > viewRight - viewLeft) return Math.max(0, scrollLeft + (left - viewLeft));
  if (left < viewLeft) return Math.max(0, scrollLeft - (viewLeft - left));
  if (right > viewRight) return scrollLeft + (right - viewRight);
  return scrollLeft;
}

/**
 * Which tabs are out of view, on each side, the nearest first. A tab is out
 * of view once less than half of it shows: half a tab under the pilot reads
 * as hidden. An item's own `viewLeft` wins over the strip's (a pinned tab
 * outside any topic is not covered by the pilot).
 * @param {Array<{ left: number, right: number, viewLeft?: number }>} items
 * @returns {{ left: Array, right: Array }}
 */
function outOfView(items, { viewLeft, viewRight }) {
  const left = [];
  const right = [];
  for (const it of items) {
    const mid = (it.left + it.right) / 2;
    if (mid < (it.viewLeft ?? viewLeft)) left.push(it);
    else if (mid > viewRight) right.push(it);
  }
  left.sort((a, b) => b.right - a.right);
  right.sort((a, b) => a.left - b.left);
  return { left, right };
}

const CHEVRON = {
  left: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>',
  right: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>',
};

/**
 * @param {Object} deps
 * @param {() => HTMLElement|null} deps.getBar #terminals-tabs
 * @param {() => HTMLElement[]} deps.waitingTabs the shown tabs that wait on
 *   the user, the sticky pilot excepted; read from state, never from layout
 * @param {(key: string, params?: Object) => string} deps.t
 */
function createTabStrip({ getBar, waitingTabs, t }) {
  const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 0);
  let frame = null;
  let pendingReveal = false;
  let boundBar = null;
  let observedPilot = null;
  let marks = null;
  const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => schedule()) : null;
  const onScroll = () => schedule();

  function schedule() {
    if (frame != null) return;
    frame = raf(() => { frame = null; update(); });
  }

  /** The pilot the strip scrolls under: the open row's, when it is sticky (not in the focus layout). */
  function stickyPilot(bar) {
    const el = bar.querySelector('.terminal-tab.topic-pilot:not(.out-of-group)');
    if (!el || el.style.display === 'none') return null;
    return getComputedStyle(el).position === 'sticky' ? el : null;
  }

  /**
   * Where tabs show, in screen x: from the bar's content edge, or from the
   * sticky pilot's right edge (and the margin it keeps) for the tabs that
   * scroll under it, to the bar's right content edge.
   */
  function view(bar) {
    const r = bar.getBoundingClientRect();
    const cs = getComputedStyle(bar);
    const left = r.left + bar.clientLeft + (parseFloat(cs.paddingLeft) || 0);
    const right = r.left + bar.clientLeft + bar.clientWidth - (parseFloat(cs.paddingRight) || 0);
    const pilot = stickyPilot(bar);
    let start = left;
    let cover = 0;
    if (pilot) {
      // Its opaque fill runs on to the next tab: its margin and the bar's gap.
      const margin = (parseFloat(getComputedStyle(pilot).marginRight) || 0) + (parseFloat(cs.columnGap) || 0);
      start = Math.max(left, pilot.getBoundingClientRect().right + margin);
      cover = pilot.offsetWidth + margin;
    }
    return { left, right, start, pilot, cover, barLeft: r.left };
  }

  /**
   * The left edge a tab must clear: the pilot's for the tabs behind it, the
   * bar's for a pinned tab outside any topic, which sits ahead of the pilot.
   * A pinned tab in a topic sits behind it, like the rest of its topic.
   */
  const edgeFor = (tab, v) => (tab.classList.contains('pinned-tab') && !tab.classList.contains('in-topic') ? v.left : v.start);

  function revealEl(bar, tab, v = view(bar)) {
    if (!tab || tab === v.pilot) return;
    const r = tab.getBoundingClientRect();
    if (!r.width) return;
    const next = revealScroll({ scrollLeft: bar.scrollLeft, viewLeft: edgeFor(tab, v), viewRight: v.right, left: r.left, right: r.right });
    if (Math.round(next) !== Math.round(bar.scrollLeft)) bar.scrollLeft = next;
  }

  function bind(bar) {
    if (boundBar === bar) return;
    if (boundBar) {
      boundBar.removeEventListener('scroll', onScroll);
      resizeObserver?.unobserve(boundBar);
    }
    boundBar = bar;
    bar.addEventListener('scroll', onScroll, { passive: true });
    resizeObserver?.observe(bar);
  }

  /** The two marks, made once, in the bar's row (absolutely placed over the bar's edges). */
  function ensureMarks(bar) {
    const row = bar.parentElement;
    if (!row) return null;
    if (marks && marks.left.parentElement === row) return marks;
    marks?.left.remove();
    marks?.right.remove();
    const make = (side) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = `tab-strip-waiting ${side}`;
      el.hidden = true;
      el.innerHTML = side === 'left'
        ? `${CHEVRON.left}<span class="topic-state-waiting"></span>`
        : `<span class="topic-state-waiting"></span>${CHEVRON.right}`;
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const b = getBar();
        const target = el._target;
        if (b && target?.isConnected) revealEl(b, target);
      });
      row.appendChild(el);
      return el;
    };
    marks = { left: make('left'), right: make('right') };
    return marks;
  }

  function setMark(el, list, place) {
    const show = list.length > 0;
    el._target = show ? list[0].el : null;
    if (el.hidden === show) el.hidden = !show;
    if (!show) return;
    const label = t('tabs.waitingOutOfView', { count: list.length });
    if (el.title !== label) {
      el.title = label;
      el.setAttribute('aria-label', label);
    }
    for (const [prop, value] of Object.entries(place)) {
      if (el.style[prop] !== value) el.style[prop] = value;
    }
  }

  function update() {
    const bar = getBar();
    if (!bar) return;
    bind(bar);

    if (pendingReveal) {
      pendingReveal = false;
      const act = bar.querySelector('.terminal-tab.active');
      if (act && !act.classList.contains('out-of-group') && act.style.display !== 'none') revealEl(bar, act);
    }

    // The sessions waiting on the user that the strip hides.
    const waiting = waitingTabs().filter((el) => el.isConnected);
    let v = null;
    const m = ensureMarks(bar);
    if (m) {
      if (waiting.length && bar.scrollWidth > bar.clientWidth) {
        v = view(bar);
        const items = [];
        for (const el of waiting) {
          // The sticky pilot is always in view.
          if (el === v.pilot) continue;
          const r = el.getBoundingClientRect();
          if (r.width) items.push({ el, left: r.left, right: r.right, viewLeft: edgeFor(el, v) });
        }
        const out = outOfView(items, { viewLeft: v.start, viewRight: v.right });
        const rowLeft = bar.parentElement.getBoundingClientRect().left;
        // Each mark sits on its edge of the visible part: past the pilot on the left.
        setMark(m.left, out.left, { left: `${Math.round(v.start - rowLeft)}px` });
        setMark(m.right, out.right, { left: `${Math.round(v.right - rowLeft)}px` });
      } else {
        setMark(m.left, [], {});
        setMark(m.right, [], {});
      }
    }

    // The track starts where the pilot ends: the thumb does not run under it.
    const pilot = stickyPilot(bar);
    if (pilot !== observedPilot) {
      if (observedPilot) resizeObserver?.unobserve(observedPilot);
      observedPilot = pilot;
      if (pilot) resizeObserver?.observe(pilot);
    }
    const cover = pilot ? `${Math.round((v || view(bar)).cover + bar.clientLeft)}px` : '';
    if (bar.style.getPropertyValue('--tab-strip-start') !== cover) {
      if (cover) bar.style.setProperty('--tab-strip-start', cover);
      else bar.style.removeProperty('--tab-strip-start');
    }
  }

  return {
    /** Bring the active tab into view, next frame. */
    reveal() {
      pendingReveal = true;
      schedule();
    },
    /** Measure again, next frame: the pilot, the marks. */
    refresh() {
      schedule();
    },
    /**
     * Run `fn`, which moves tabs, and scroll by however far the active tab
     * moved, so it stays where the user sees it. Measures only around a move.
     * @template T
     * @param {() => T} fn
     * @returns {T}
     */
    keepInPlace(fn) {
      const bar = getBar();
      const act = bar?.querySelector('.terminal-tab.active');
      const before = act && !act.classList.contains('out-of-group') ? act.getBoundingClientRect() : null;
      const out = fn();
      if (before?.width && act.isConnected) {
        const after = act.getBoundingClientRect();
        if (after.width && Math.round(after.left) !== Math.round(before.left)) bar.scrollLeft += after.left - before.left;
      }
      schedule();
      return out;
    },
    destroy() {
      if (boundBar) boundBar.removeEventListener('scroll', onScroll);
      resizeObserver?.disconnect();
      marks?.left.remove();
      marks?.right.remove();
      marks = null;
      boundBar = null;
      observedPilot = null;
    },
  };
}

module.exports = { createTabStrip, revealScroll, outOfView };
