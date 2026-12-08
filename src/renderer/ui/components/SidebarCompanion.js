/**
 * The app's mascot at the foot of the sidebar, saying what the "your move"
 * board says (MoveBoard.js), whatever screen is open: how many topics wait on
 * the user and the first of them, else whether agents are working, else that
 * nothing waits. Its face says the same at a glance:
 *
 *   awake     something waits on you; the count sits on it
 *   thinking  nothing waits, agents work
 *   asleep    nothing waits, nothing runs
 *
 * The count opens the board; the first item opens the tab it is about. In a
 * collapsed sidebar only the face and its count show, and open the board.
 *
 * Fed by MoveBoard.updateBadges, which already runs from boot on every change
 * of the tabs: it reads the same cards, so it says nothing the board does not.
 */

'use strict';

const { t } = require('../../i18n');
const { escapeHtml } = require('../../utils');
const { companionSvg } = require('./companion');

let _host = null;
let _openBoard = () => {};
let _lastHtml = '';

/** What the board's cards come to, for the sidebar. */
function summaryOf(cards) {
  const you = (cards || []).filter((c) => c.column === 'you');
  if (you.length) {
    const top = you[0];
    const reason = top.reasons?.[0] || null;
    const { reasonText } = require('./MoveBoard');
    return {
      state: 'awake',
      count: you.length,
      line: t('dashboard.moves.count', { count: you.length }),
      top: reason ? `${reasonText(reason)} · ${top.title}` : top.title,
      tabId: reason?.tabId ?? top.tabIds?.[0] ?? null,
    };
  }
  const working = (cards || []).reduce((n, c) => n + (c.working || 0), 0);
  if (working) return { state: 'thinking', count: 0, line: t('sidebarCompanion.working', { count: working }), top: '', tabId: null };
  return { state: 'asleep', count: 0, line: t('dashboard.moves.none'), top: '', tabId: null };
}

function html(s) {
  const board = escapeHtml(t('sidebarCompanion.openBoard'));
  return `<button type="button" class="sidebar-companion-face" title="${board}" aria-label="${escapeHtml(s.line)}">
      ${companionSvg({ state: s.state, size: 26, plain: true })}
      ${s.count ? `<span class="sidebar-companion-badge">${s.count}</span>` : ''}
    </button>
    <div class="sidebar-companion-body">
      <button type="button" class="sidebar-companion-line" title="${board}">${escapeHtml(s.line)}</button>
      ${s.top ? `<button type="button" class="sidebar-companion-top" data-tab-id="${escapeHtml(String(s.tabId ?? ''))}" title="${escapeHtml(t('sidebarCompanion.openTop'))}">${escapeHtml(s.top)}</button>` : ''}
    </div>`;
}

/** Redraw from the board's cards; nothing moves when nothing changed. */
function update(cards) {
  if (!_host) return;
  const s = summaryOf(cards);
  const next = html(s);
  _host.dataset.state = s.state;
  if (next === _lastHtml) return;
  _lastHtml = next;
  _host.innerHTML = next;
}

function onClick(e) {
  const top = e.target.closest('.sidebar-companion-top');
  if (top?.dataset.tabId) {
    require('./MoveBoard').reveal(top.dataset.tabId);
    return;
  }
  if (e.target.closest('.sidebar-companion-face, .sidebar-companion-line')) _openBoard();
}

/**
 * @param {HTMLElement} host
 * @param {{ openBoard: () => void }} deps how to show the all-projects board (renderer.js owns the screens)
 */
function mount(host, { openBoard } = {}) {
  if (!host) return;
  _host = host;
  _openBoard = openBoard || (() => {});
  _lastHtml = '';
  host.classList.add('sidebar-companion');
  host.addEventListener('click', onClick);
  require('./MoveBoard').updateBadges();
}

function _reset() {
  _host?.removeEventListener('click', onClick);
  _host = null;
  _lastHtml = '';
  _openBoard = () => {};
}

module.exports = { mount, update, summaryOf, _reset };
