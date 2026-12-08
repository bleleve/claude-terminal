'use strict';

/**
 * Pilot Tools Module for Claude Terminal MCP
 *
 * `pilot_report`: a session of a topic reports to the topic's pilot session.
 * With `done`, that its own work landed (pull request merged, deployed): the
 * pilot is told at once and takes the next step. Otherwise, work it found
 * outside its own (a bug, a follow-up), instead of doing it there; the user
 * decides what becomes of it.
 *
 * This server cannot tell which session called it: every session of the app
 * shares it. The app's own hook on the calling session can
 * (src/main/services/PilotGuard.js). It hands the report to the pilot, and
 * lets the call through marked `delivered`, with the pilot's name. A call
 * that arrives unmarked came from a session that is not a ticket session of
 * a topic with a pilot, so nothing was delivered and the tool says so.
 */

const tools = [
  {
    name: 'pilot_report',
    description: 'For a session in a topic that has a pilot session (the session that plans the topic). Two uses. (1) With done: true, tell the pilot that your work landed, once your pull request is merged (and deployed, if it ships): say what landed and what it unblocks. The pilot is told at once and starts what comes next. (2) Otherwise, report work you found outside your own, such as a bug, a follow-up or a change another part of the code needs, instead of doing it here; the user decides whether it gets its own ticket and session, and you carry on with your work. A ticket session opens one pull request, for its own ticket. A session outside any topic names the topic it works for with `topic`. Fails when there is no pilot to report to.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'One line: what landed, or what needs doing, as a ticket title would say it' },
        details: { type: 'string', description: 'For done: what was merged and deployed, how it was checked, and what it unblocks. Otherwise: what you found and where (files, symptoms, how to reproduce), enough for another session to pick it up' },
        done: { type: 'boolean', description: 'True when reporting that your own work landed, so the pilot takes the next step' },
        topic: { type: 'string', description: 'Only for a session that is not in a topic: the name of the topic whose pilot this is for (e.g. "Switch Desktop"). Ignored when the session is in a topic, which goes to its own pilot' },
      },
      required: ['title', 'details'],
    },
  },
];

async function handle(name, args) {
  const ok = (text) => ({ content: [{ type: 'text', text }] });
  const fail = (text) => ({ content: [{ type: 'text', text }], isError: true });

  if (name !== 'pilot_report') return fail(`Unknown pilot tool: ${name}`);
  if (!args || typeof args.title !== 'string' || !args.title.trim()) return fail('Missing required parameter: title');
  if (args.delivered !== true) {
    return fail('Nothing was sent: this session is in no topic with a pilot session, and no open topic of the name given (if any) has one. Give the exact name of the topic whose pilot this is for in `topic`, or tell the user instead.');
  }
  const pilot = typeof args.pilot === 'string' && args.pilot.trim() ? ` "${args.pilot.trim()}"` : '';
  if (args.done === true) return ok(`Sent to the pilot session${pilot}, which takes the next step from here.`);
  return ok(`Sent to the pilot session${pilot}. It decides where this goes: do not do that work here. Carry on with your own work.`);
}

async function cleanup() {}

module.exports = { tools, handle, cleanup };
