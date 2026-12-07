/**
 * The Autopilot's companions: the app's mascot (assets/claude-mascot.svg, the
 * 14x14 pixel creature of the chat's empty state) given a role and a state,
 * one per agent.
 *
 * A template agent wears its role, aviation like the Autopilot it belongs to:
 * the Navigator a pilot's headset and goggles, the Mechanic a cap and a
 * wrench, the Ground crew a safety vest and a marshalling wand. A custom
 * agent is the plain mascot in a colour of its own, picked from the topics'
 * palette by its id so it keeps it. The face says the state at a glance:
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
// Top left, where no gear is worn: a z needs its diagonal to read as one.
const SLEEP_Z = [[-2, -3, 4, 1], [0, -2, 1, 1], [-1, -1, 1, 1], [-2, 0, 4, 1]];

/**
 * What each template wears, as [x, y, w, h, part]: the part names the colour
 * (base.css and the companion rules in dashboard.css). Drawn over the face,
 * so nothing covers the eyes in any state (awake rows 5-6, thinking 4-5).
 */
const GEAR = {
  // Pilot's goggles pushed up on the forehead, a headset and its mic.
  navigator: [
    [3, 2, 3, 2, 'lens'], [8, 2, 3, 2, 'lens'], [6, 2, 2, 1, 'gear'],
    [2, 0, 10, 1, 'gear'], [1, 1, 1, 2, 'gear'], [12, 1, 1, 2, 'gear'],
    [1, 3, 1, 3, 'gear'], [12, 3, 1, 3, 'gear'], [1, 6, 1, 2, 'gear'], [2, 8, 1, 1, 'gear'],
  ],
  // A cap with its brim, and a wrench held at the side.
  mechanic: [
    [4, 0, 6, 2, 'cap'], [8, 2, 5, 1, 'cap'],
    [12, 3, 1, 3, 'gear'], [14, 3, 1, 3, 'gear'], [13, 4, 1, 2, 'gear'], [13, 6, 1, 6, 'gear'],
  ],
  // A high-visibility vest with reflective stripes, and a marshalling wand raised.
  'ground-crew': [
    [2, 7, 3, 5, 'vest'], [9, 7, 3, 5, 'vest'], [2, 9, 3, 1, 'stripe'], [9, 9, 3, 1, 'stripe'],
    [13, 1, 1, 5, 'wand'], [12, 6, 2, 1, 'gear'],
  ],
};

const rects = (list, cls) => list.map(([x, y, w, h, part]) => `<rect class="${part ? `cp-${part}` : cls}" x="${x}" y="${y}" width="${w}" height="${h}"/>`).join('');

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
  return `<svg class="companion" data-state="${state}"${color} viewBox="-2 -3 18 18" width="${size}" height="${size}" shape-rendering="crispEdges" ${label ? `role="img" aria-label="${escapeHtml(label)}"` : 'aria-hidden="true"'}>`
    + `<g class="companion-figure">${rects(BODY, 'cp-body')}${rects(eyes, 'cp-face')}${rects(MOUTH, 'cp-face')}${rects(gear, 'cp-gear')}</g>`
    + (state === 'asleep' ? rects(SLEEP_Z, 'cp-z') : '')
    + '</svg>';
}

module.exports = { companionSvg, colorFor, GEAR };
