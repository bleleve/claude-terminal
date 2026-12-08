/**
 * The Autopilot's companions: the app's mascot (assets/claude-mascot.svg, the
 * 14x14 pixel creature of the chat's empty state) given a role and a state,
 * one per agent.
 *
 * A template agent wears its role, aviation like the Autopilot it belongs to:
 * the Navigator a captain's cap and a uniform with gold shoulder boards,
 * the Mechanic a hard hat and an adjustable wrench, the Ground crew a safety
 * vest and a marshalling wand in each raised hand. A custom agent is the
 * plain mascot in a colour of its own, picked from the topics'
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
 * (the companion rules in dashboard.css). One big prop per role, so the
 * silhouette alone says it at 40 px, and nothing covers the eyes in any state
 * (awake rows 5-6, thinking 4-5).
 */
const GEAR = {
  // A captain's cap (white crown, dark peak, gold badge), and a plain uniform
  // jacket under the chin with gold-edged shoulder boards that stand out of
  // the body. Level with the eyes, the boards read as hair; and two pixels
  // are too few for a shirt or a tie, which read as a stray square.
  navigator: [
    [2, -1, 10, 3, 'cap'], [1, 2, 12, 1, 'navy'], [6, -1, 2, 2, 'gold'],
    [2, 10, 10, 2, 'navy'],
    [0, 10, 3, 2, 'navy'], [0, 10, 3, 1, 'gold'], [11, 10, 3, 2, 'navy'], [11, 10, 3, 1, 'gold'],
  ],
  // A hard hat, and an adjustable wrench in hand: the jaw, the adjusting
  // screw under it, a thick handle.
  mechanic: [
    [3, -1, 8, 1, 'hardhat'], [2, 0, 10, 2, 'hardhat'], [1, 2, 12, 1, 'hardhat'], [6, -1, 2, 3, 'ridge'],
    // The head opens sideways like a C: a U opening upwards reads as a fork.
    [13, 2, 3, 1, 'steel'], [13, 3, 1, 1, 'steel'], [13, 4, 3, 1, 'steel'], [14, 5, 2, 1, 'screw'],
    [13, 5, 1, 1, 'steel'], [13, 6, 2, 6, 'steel'], [12, 9, 1, 2, 'body'],
  ],
  // A high-visibility vest, arms up, a marshalling wand in each hand.
  'ground-crew': [
    [2, 7, 3, 5, 'vest'], [9, 7, 3, 5, 'vest'], [2, 9, 3, 1, 'stripe'], [9, 9, 3, 1, 'stripe'],
    [0, 6, 2, 1, 'body'], [12, 6, 2, 1, 'body'],
    [-1, 1, 1, 5, 'wand'], [14, 1, 1, 5, 'wand'],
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
 * @param {{ template?: string|null, id?: string, state?: 'awake'|'thinking'|'asleep', size?: number, label?: string, plain?: boolean }} options
 *   `plain`: the app's own mascot, in the accent colour, no agent's
 * @returns {string} an <svg>
 */
function companionSvg({ template = null, id = '', state = 'awake', size = 32, label = '', plain = false } = {}) {
  const gear = GEAR[template] || [];
  const color = template || plain ? '' : ` data-topic-color="${colorFor(id)}"`;
  const eyes = EYES[state] || EYES.awake;
  return `<svg class="companion" data-state="${state}"${color} viewBox="-2 -3 18 18" width="${size}" height="${size}" shape-rendering="crispEdges" ${label ? `role="img" aria-label="${escapeHtml(label)}"` : 'aria-hidden="true"'}>`
    + `<g class="companion-figure">${rects(BODY, 'cp-body')}${rects(eyes, 'cp-face')}${rects(MOUTH, 'cp-face')}${rects(gear, 'cp-gear')}</g>`
    + (state === 'asleep' ? rects(SLEEP_Z, 'cp-z') : '')
    + '</svg>';
}

module.exports = { companionSvg, colorFor, GEAR };
