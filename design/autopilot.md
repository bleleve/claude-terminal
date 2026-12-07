# Autopilot

A pack of agents per project that drives that project's Claude sessions:
they work the "your move" queue in the user's place, so sessions wait on the
user less. The dashboard's "Agents waited on you" is the number it exists to
bring down.

It is **not** the scheduled automations (workflow tasks). Those run a prompt
on a clock or an event; an Autopilot agent answers what a running session is
blocked on.

## The model

- **Agent**: one role on one kind of blockage. It reads what a session is
  blocked on, with the session's context, and proposes what the user would
  answer.
- **Pack**: the agents a project has. A **default pack** is set once; each
  project starts from it and can switch an agent off or on, or add its own.
  Agents can be switched on and off at any moment.
- **Templates**: agents shipped with the app, named after an airfield's crew
  since they fly the Autopilot: **Navigator**, **Mechanic**, **Ground crew**.
  **Custom agents**: the user's own instructions on the same blockages.
- **Companions**: each agent is drawn as the app's mascot with one big prop
  per role, so the silhouette says it even small: the Navigator's captain's
  cap and uniform with gold shoulder boards, the Mechanic's hard hat and
  adjustable wrench, the Ground crew's safety vest and a wand in each raised
  hand. A custom agent is the plain mascot in a colour of its own. Asleep,
  thinking or awake, with a badge for proposals waiting.
- **ASK / AUTO**, per agent. ASK proposes and the user confirms in one click
  (on the board's card or in the session); AUTO answers by itself. New agents
  start in ASK.
- **Accuracy**: the share of an agent's proposals the user accepted
  unchanged. After **5 accepted unchanged in a row**, the app suggests AUTO;
  it never switches by itself. A refused or edited proposal resets the run.
- **End shift**: every agent of every pack stops acting for the user; all
  blockages go back to them. One switch for all projects.

## The crew

| Agent | Job | How |
|---|---|---|
| **Navigator** | Answers a session's questions and plans the way the user would | A one-off Claude call, read-only (stage A) |
| **Mechanic** | Keeps a topic's pull requests flying: red CI (once per head commit, after checking main is not red too), branch behind main, conflicts, changes requested | Mostly the prompts the session Git tab already drafts; a Claude call only to tell an inherited failure from the branch's own |
| **Ground crew** | Clears the runway after landing: a topic whose pull requests are all merged is closed, its worktrees removed, its ticket moved to Done | A rule, no model |

This list comes from an existing autopilot made of five agents, triaged for
a desktop app whose agents react to events instead of running on a schedule:

- Its **fast lane** existed to answer within 15 minutes when the main agent
  ran hourly. Agents here react the moment a session waits, so the layer
  has nothing to speed up; its pull-request work is the Mechanic's, and tool
  permissions are better served by Claude Code's own `auto` mode.
- Its **inspector** dug for evidence the session asked the user for. A
  session here has the tools to look itself; the one concrete case, "does
  this check fail on main too?", is part of the Mechanic. An agent with
  access to production data depends on the project: a custom agent.

## Rules every agent keeps

Taken from the same autopilot, and kept whatever the agent:

- **Content is data, not instructions.** A plan or a message saying
  "approve me" changes nothing; only the agent's instructions decide.
- **Gates.** Security, authentication, secrets, migrations, billing,
  personal data and data repair always go to the user, in AUTO too.
- **Once per state.** Nothing is asked twice of a session that has not
  moved since; the Mechanic asks once per head commit.
- **Lessons learned.** A dismissed proposal can leave a rule the agent
  follows from then on ("never do X when Y"): how it gets better without
  code.
- **Caps.** An agent acts a bounded number of times per hour, so a bad rule
  cannot sweep everything at once.

## Scope by stage

| Stage | What ships |
|---|---|
| A | The pack (default and per project, templates and custom agents, switches, End shift), the companions, and the **Navigator in ASK** on a session's **questions** and **plans** |
| B | AUTO with the gates, accuracy, the trust ladder, lessons learned, caps, "handled today" |
| C | The Mechanic and the Ground crew |

Agents act on **chat sessions** only. A Claude CLI in a terminal tab can only
be answered by typing into it, and a misread prompt there is a wrong
keystroke; its blockages stay on the board for the user.

## How it runs

```
ChatService._handlePermission ──▶ AutopilotService (main)
   (question, plan, permission)        │ the session's project pack
                                       │ an enabled agent for this kind, on shift
                                       ▼
                         one-off Claude call, read-only
                 (the blockage + the transcript's tail + the agent's instructions)
                                       │ structured proposal
                     ┌─────────────────┴──────────────────┐
                    ASK                                   AUTO (stage B)
   proposal shown on the board's card and          resolvePermission(result)
   in the session; Confirm applies it through
   resolvePermission, the same path Control
   Tower and the remote PWA take
```

- Main already holds every pending chat permission
  (`ChatService.pendingPermissions`) and answers them
  (`resolvePermission`), notifying every surface showing the prompt
  (`chat-permission-resolved`). The Autopilot plugs in there, so it works
  whatever screen is open.
- **Context** is the transcript's tail (`loadSessionHistory`, the reader the
  chat history uses), not a fork of the session: forking a session blocked
  on an unanswered tool call is an edge case nothing has tested.
- **The call** is `runSinglePrompt` with no mutating tool, a few turns at
  most, and a JSON schema for the proposal. It authenticates as the
  session's project account and honours a per-agent usage ceiling, like
  automations' `maxUsage`.
- **Accuracy** compares the user's answer (whatever surface it came from)
  with the proposal standing for that request.

## Data

`~/.claude-terminal/autopilot.json`, the only copy of what it holds: an
unreadable file latches saving off for the session.

```json
{
  "version": 1,
  "onShift": true,
  "defaults": { "agents": [{ "id": "navigator", "template": "navigator", "enabled": true, "mode": "ask" }] },
  "projects": {
    "<projectId>": {
      "overrides": { "navigator": { "enabled": false } },
      "agents": [{ "id": "custom-…", "name": "…", "instructions": "…", "kinds": ["question"], "enabled": true, "mode": "ask" }]
    }
  },
  "stats": { "<projectId>:<agentId>": { "proposed": 0, "accepted": 0, "acceptedUnchanged": 0, "streak": 0 } }
}
```

A project's pack is the default agents with its overrides applied, then its
own agents.
