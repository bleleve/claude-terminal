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
- **Templates**: agents shipped with the app (Chief of Staff, Fast lane, CI
  watch, Inspector, Janitor). **Custom agents**: the user's own instructions
  on the same blockages.
- **ASK / AUTO**, per agent. ASK proposes and the user confirms in one click
  (on the board's card or in the session); AUTO answers by itself. New agents
  start in ASK.
- **Accuracy**: the share of an agent's proposals the user accepted
  unchanged. After **5 accepted unchanged in a row**, the app suggests AUTO;
  it never switches by itself. A refused or edited proposal resets the run.
- **End shift**: every agent of every pack stops acting for the user; all
  blockages go back to them. One switch for all projects.

## Scope by stage

| Stage | What ships |
|---|---|
| A | The pack (default and per project, templates and custom agents, switches, End shift) and **Chief of Staff in ASK** on a session's **questions** and **plans** |
| B | AUTO, accuracy, the trust ladder, "handled today" |
| C | Fast lane (permissions), CI watch (red CI on a topic's pull requests), Inspector (proof before approval), Janitor (clean-up) |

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
  "defaults": { "agents": [{ "id": "chief-of-staff", "template": "chief-of-staff", "enabled": true, "mode": "ask" }] },
  "projects": {
    "<projectId>": {
      "overrides": { "chief-of-staff": { "enabled": false } },
      "agents": [{ "id": "custom-…", "name": "…", "instructions": "…", "kinds": ["question"], "enabled": true, "mode": "ask" }]
    }
  },
  "stats": { "<projectId>:<agentId>": { "proposed": 0, "accepted": 0, "acceptedUnchanged": 0, "streak": 0 } }
}
```

A project's pack is the default agents with its overrides applied, then its
own agents.
