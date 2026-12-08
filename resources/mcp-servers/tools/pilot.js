'use strict';

/**
 * Pilot Tools Module for Claude Terminal MCP
 *
 * `pilot_report`: a ticket session reports work it found outside its ticket
 * (a bug, a follow-up) to its topic's pilot session, instead of doing it
 * there. A ticket session opens one pull request, for its ticket.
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
    description: 'For a ticket session in a topic (a session Claude Terminal opened for one ticket): report work you found outside your ticket, such as a bug, a follow-up or a change another part of the code needs, to the topic\'s pilot session instead of doing it here. The pilot decides whether it gets its own ticket and session. A ticket session opens one pull request, for its own ticket. After reporting, carry on with your ticket. Fails in a session that is not a ticket session of a topic with a pilot.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'One line: what needs doing, as a ticket title would say it' },
        details: { type: 'string', description: 'What you found and where (files, symptoms, how to reproduce), enough for another session to pick it up' },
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
    return fail('Nothing was sent: this session is not a ticket session of a topic with a pilot. Tell the user what you found instead.');
  }
  const pilot = typeof args.pilot === 'string' && args.pilot.trim() ? ` "${args.pilot.trim()}"` : '';
  return ok(`Sent to the pilot session${pilot}. It decides where this goes: do not do that work here. Carry on with your own ticket.`);
}

async function cleanup() {}

module.exports = { tools, handle, cleanup };
