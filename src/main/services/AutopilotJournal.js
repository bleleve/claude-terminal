/**
 * The Autopilot's decision journal on disk (model in shared/autopilot-journal.js):
 * ~/.claude-terminal/autopilot-journal.jsonl, one event or tab label per line.
 *
 * Append-only between prunes. The journal used to live inside autopilot.json,
 * which is rewritten whole on every change and sent whole to the renderer on
 * every change too: at a month per project that is megabytes per click. A
 * line appended costs that line; the renderer gets the new event alone.
 *
 * Reading never "starts fresh": a line that does not parse is skipped, and
 * the file is rewritten (to prune what a project no longer keeps) only when
 * what was read is clearly the file. A file that cannot be read, or reads as
 * mostly garbage, is only ever appended to, never rewritten.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const J = require('../../shared/autopilot-journal');

const DAY_MS = 24 * 60 * 60 * 1000;
/** Share of lines that may fail to parse before the file is no longer rewritten. */
const BAD_SHARE_MAX = 0.1;

class AutopilotJournal {
  constructor() {
    this.events = [];
    /** tabId -> label */
    this.labels = {};
    /** decisionId -> its last event, to drop a repeat */
    this._last = new Map();
    this._file = null;
    this._send = () => {};
    this._rewriteOk = true;
    this._needsNewline = false;
    this._prunedAt = 0;
  }

  /**
   * @param {{ file: string, send?: Function, legacy?: Array, now?: number }} opts
   *   `legacy`: the journal lines autopilot.json still holds, moved here once
   * @returns {{ migrated: boolean }}
   */
  init({ file, send = () => {}, legacy = [], now = Date.now() }) {
    this._file = file;
    this._send = send;
    let text = null;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (e) {
      if (e.code !== 'ENOENT') {
        this._rewriteOk = false;
        console.error('[Autopilot] autopilot-journal.jsonl unreadable, only appended to this session:', e.message);
      }
    }
    let migrated = false;
    if (text != null) {
      const { events, labels, bad } = J.parseLines(text);
      this.events = events;
      this.labels = labels;
      if (bad && (!events.length || bad > (events.length + bad) * BAD_SHARE_MAX)) {
        this._rewriteOk = false;
        console.error(`[Autopilot] autopilot-journal.jsonl: ${bad} unreadable lines, the file is not rewritten this session`);
      }
      this._needsNewline = text.length > 0 && !text.endsWith('\n');
    } else if (this._rewriteOk && Array.isArray(legacy) && legacy.length) {
      // First launch with this file: what autopilot.json kept comes over.
      this.events = J.fromLegacy(legacy);
      migrated = this._writeAll();
    }
    for (const e of this.events) this._last.set(e.decisionId, e);
    this.prune(now);
    return { migrated };
  }

  /** A decision's last event, or null when the journal holds none. */
  lastOf(decisionId) {
    return (typeof decisionId === 'string' && this._last.get(decisionId)) || null;
  }

    /** Everything kept, for the renderer's first read. */
  list() {
    return { events: this.events, labels: this.labels };
  }

  /**
   * Write an event. A "waits" (or a hold) repeating its decision's last event
   * is dropped.
   * @returns {Object|null} the event written
   */
  append(raw, now = Date.now()) {
    const e = J.normalizeEvent({ ...raw, at: now });
    if (!e) return null;
    if (!e.decisionId) e.decisionId = J.fallbackDecisionId(e);
    if (J.isRepeat(this._last.get(e.decisionId), e)) return null;
    this.events.push(e);
    this._last.set(e.decisionId, e);
    this._appendLine(e);
    this._send('autopilot-journal-event', e);
    if (now - this._prunedAt > DAY_MS) this.prune(now);
    return e;
  }

  /**
   * A tab's name and topic, as the renderer sees it now. Written only when it
   * says something new.
   * @returns {boolean} whether it was written
   */
  label(raw, now = Date.now()) {
    const label = J.normalizeLabel({ ...raw, at: now });
    if (!label || !J.labelChanged(this.labels[label.tabId], label)) return false;
    this.labels[label.tabId] = label;
    this._appendLine(label);
    this._send('autopilot-journal-label', label);
    return true;
  }

  /**
   * Drop what each project no longer keeps, and the labels of tabs no event
   * speaks of any more. Rewrites the file only when something went.
   */
  prune(now = Date.now()) {
    this._prunedAt = now;
    const kept = J.retain(this.events, now);
    const tabs = new Set(kept.map((e) => e.tabId).filter(Boolean));
    const labels = Object.fromEntries(Object.entries(this.labels).filter(([tabId]) => tabs.has(tabId)));
    if (kept.length === this.events.length && Object.keys(labels).length === Object.keys(this.labels).length) return false;
    if (!this._rewriteOk) return false;
    const before = { events: this.events, labels: this.labels };
    this.events = kept;
    this.labels = labels;
    if (!this._writeAll()) {
      this.events = before.events;
      this.labels = before.labels;
      return false;
    }
    this._last = new Map(kept.map((e) => [e.decisionId, e]));
    return true;
  }

  _appendLine(record) {
    if (!this._file) return;
    try {
      fs.mkdirSync(path.dirname(this._file), { recursive: true });
      fs.appendFileSync(this._file, `${this._needsNewline ? '\n' : ''}${J.toLine(record)}\n`, 'utf8');
      this._needsNewline = false;
    } catch (e) {
      console.error('[Autopilot] journal write failed:', e.message);
    }
  }

  /** The whole file, written atomically. */
  _writeAll() {
    if (!this._file || !this._rewriteOk) return false;
    const tmp = `${this._file}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this._file), { recursive: true });
      const lines = [...this.events.map(J.toLine), ...Object.values(this.labels).map(J.toLine)];
      fs.writeFileSync(tmp, lines.length ? `${lines.join('\n')}\n` : '', 'utf8');
      fs.renameSync(tmp, this._file);
      this._needsNewline = false;
      return true;
    } catch (e) {
      console.error('[Autopilot] journal rewrite failed:', e.message);
      return false;
    }
  }
}

module.exports = { AutopilotJournal };
