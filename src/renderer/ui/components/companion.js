/**
 * The Autopilot's companions: the app's mascot (assets/claude-mascot.svg, the
 * 14x14 pixel creature of the chat's empty state) given a role and a state,
 * one per agent.
 *
 * A template agent wears its role (Chief of Staff, a headset); a custom agent
 * is the plain mascot in a colour of its own, picked from the topics' palette
 * by its id so it keeps it. The face says the state at a glance:
 *
 *   awake     on duty, nothing on its plate
 *   thinking  a proposal in progress: eyes up, a slight bob
 *   asleep    switched off or off shift: eyes shut, a "z", greyed
 *
 * Inline SVG drawn from CSS variables (base.css), so it follows the accent
 * colour like the rest of the app. Pure markup: the strip and the proposals
 * place it and put the count beside it.
 */

'use strict';

const { COLORS } = require('./terminal/topics');
const { escapeHtml } = require('../../utils');

/** Pixel rects as [x, y, w, h], on the mascot's 14x14 grid. */
const BODY = [
  [2, 1, 2, 2], [10, 1, 2, 2], // ears
  [3, 2, 8, 1], [2, 3, 10, 9], // head and body
  [3, 12, 2, 1], [9, 12, 2, 1], // feet
];
const EYES = {
  awake: [[4, 5, 2, 2], [8, 5, 2, 2]],
  thinking: [[4, 4, 2, 2], [8, 4, 2, 2]],
  asleep: [[4, 6, 2, 1], [8, 6, 2, 1]],
};
const MOUTH = [[5, 8, 4, 1]];
const SLEEP_Z = [[12, -2, 3, 1], [13, -1, 1, 1], [12, 0, 3, 1]];

/** What each template wears, in the "gear" colour. */
const GEAR = {
  // A headset: the band over the head, the cups beside it, the mic down to the mouth.
  'chief-of-staff': [[2, 0, 10, 1], [1, 1, 1, 3], [12, 1, 1, 3], [1, 4, 1, 3], [12, 4, 1, 3], [1, 7, 1, 2], [2, 9, 2, 1]],
};

const rects = (list, cls) => list.map(([x, y, w, h]) => `<rect class="${cls}" x="${x}" y="${y}" width="${w}" height="${h}"/>`).join('');

/** A stable palette colour for a custom agent. */
function colorFor(id) {
  let h = 0;
  for (const ch of String(id || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}

/**
 * @param {{ template?: string|null, id?: string, state?: 'awake'|'thinking'|'asleep', size?: number, label?: string }} options
 * @returns {string} an <svg>
 */
function companionSvg({ template = null, id = '', state = 'awake', size = 32, label = '' } = {}) {
  const gear = GEAR[template] || [];
  const color = template ? '' : ` data-topic-color="${colorFor(id)}"`;
  const eyes = EYES[state] || EYES.awake;
  return `<svg class="companion" data-state="${state}"${color} viewBox="-1 -2 16 16" width="${size}" height="${size}" shape-rendering="crispEdges" ${label ? `role="img" aria-label="${escapeHtml(label)}"` : 'aria-hidden="true"'}>`
    + `<g class="companion-figure">${rects(BODY, 'cp-body')}${rects(eyes, 'cp-face')}${rects(MOUTH, 'cp-face')}${rects(gear, 'cp-gear')}</g>`
    + (state === 'asleep' ? rects(SLEEP_Z, 'cp-z') : '')
    + '</svg>';
}

module.exports = { companionSvg, colorFor, GEAR };
