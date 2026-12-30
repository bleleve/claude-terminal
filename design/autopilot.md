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
- **ASK / AUTO**, per agent, and per project for the default pack's agents.
  ASK proposes and the user confirms in one click (on the board's card or in
  the session); AUTO answers by itself, except what a gate or the hourly cap
  holds for the user. New agents start in ASK; the mode chip on the agent's
  card switches it.
- **Accuracy**: the share of an agent's proposals the user accepted
  unchanged. After **5 accepted unchanged in a row** in a project, the card
  suggests AUTO for that project (on the default pack, naming it); it never
  switches by itself. A refused or edited proposal resets the run, and so
  does "Not now", so the suggestion comes back after another run. An answer
  given alone is not counted: nobody checked it.
- **Answered alone today**: what the agents in AUTO answered without the
  user, counted on the strip and listed on a click, question and answer, as
  the audit of AUTO. The session's card keeps a line saying who answered
  what, alone or on Confirm.
- **End shift**: every agent of every pack stops acting for the user; all
  blockages go back to them. One switch for all projects.

## The crew

| Agent | Job | How |
|---|---|---|
| **Navigator** | Answers a session's questions and plans the way the user would; tells a pilot when a session it gave work to stopped without reporting | A one-off Claude call, read-only (stage A); the stall is a rule, no model |
| **Mechanic** | Keeps a session's pull requests flying: red CI (once per head commit, after checking main is not red too), branch behind main, conflicts, changes requested | A rule: the prompts the session's Git tab already drafts, sent to the session; an inherited failure is told from the branch's own by reading the base's checks, not by a model |
| **Ground crew** | Clears the runway after landing: a topic's sessions close once their tickets are all done (with no ticket, once their pull requests, or those they reported ready, are merged), or once they report their work done to their pilot, their worktrees removed. It moves a ticket only on your Confirm | A rule, no model |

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
  personal data and data repair always go to the user, in AUTO too. Two
  guards, either enough: the agent names the gate its answer touches (the
  proposal schema requires it), and the words of the prompt and of the
  answer are checked against each gate's (`GATE_WORDS`), whole words only so
  "design tokens" or "author" pass. A false alarm costs one click. Of a
  question, both guards judge what it asks and the option taken: an option
  turned down does nothing, and "the security alerts come back" on one held
  answers that had nothing to do with security.
- **Once per state.** Nothing is asked twice of a session that has not
  moved since; the Mechanic asks once per head commit.
- **Lessons learned.** A dismissed proposal leaves a toast offering to teach
  the agent a rule ("never approve a plan that skips the tests"), kept for
  that project or for every project, and listed and removed from the
  agent's card. Rules go into the prompt beside the instructions, above the
  session's words: they are the user's, so they are instructions, not data.
  How an agent gets better without code.
- **Rules have words.** A question the session marks "(Recommended)" takes
  that answer with no model call, which is most of what the Navigator saves.
  A rule may go against a recommendation, so a rule used to send every
  question to the model. Now a rule carries trigger words, matched as whole
  words (accents and case aside, `*` for any ending) in the question, its
  header and its options, or in a plan or report: only what a rule reaches
  goes to the model, with the rules that reach it, and the rest keeps its
  recommendation for free. A rule may also **leave what it reaches to the
  user** (`handoff`): no model, no proposal, the question waits for them, in
  AUTO too, and the card says which rule kept it. A rule without words
  reaches everything, as before, and its card says so; a handoff needs words,
  or it would switch the agent off.
- **Learning from corrections.** When the user answers a question otherwise
  than proposed, the question, its options, the recommendation, the proposal
  and the answer are kept (`corrections`, a month). Every 5 new ones in a
  project a toast offers to learn from them, and the rules list has the same
  button: one call reads the latest 30, with no transcript and no tool, and
  suggests up to 3 rules, each with its words and whether it hands off. The
  user keeps, edits or unticks each; nothing is added without them. What the
  user corrects is only half learnable: a question they answer with a
  question of their own, or with something only they know, teaches nothing,
  and the prompt says to leave those out.
- **Caps.** An agent answers alone at most 10 times per hour, all projects
  together, so a bad rule cannot sweep everything at once. Past it, its
  proposals wait like ASK ones and say why.

## Scope by stage

| Stage | What ships |
|---|---|
| A | The pack (default and per project, templates and custom agents, switches, End shift), the companions, and the **Navigator in ASK** on a session's **questions** and **plans** |
| B | AUTO with the gates and the hourly cap, the trust ladder, lessons learned, "answered alone today" |
| C | The Ground crew, then the Mechanic |

Agents act on **chat sessions** only. A Claude CLI in a terminal tab can only
be answered by typing into it, and a misread prompt there is a wrong
keystroke; its blockages stay on the board for the user.

## The crew

The Navigator waits on a prompt, which main holds. The crew watches topics
and pull requests instead, and those live in the renderer: the topics on the
tabs, the pull requests in the board's cache. So the crew runs there
(`services/AutopilotCrew.js`), and reports to main what it proposed, how the
user took it and what it did alone (`crew-record`, `crew-handled`): its
stats, trust ladder, log, cap and settled states are kept with the
Navigator's.

**The Ground crew** clears the runway after each landing, session by session.
A session of a topic that rests is finished when its work is over:

- **its tickets decide when it has any**: all done or canceled in their
  tracker (a state the tracker does not give counts as not done), and none of
  its pull requests still open. A merged pull request is not enough while a
  ticket stays open: a ticket can wait on purpose (checks due on a date, a
  rollout to watch), and that work needs the session and its context;
- **without a ticket, its pull requests decide**: all done, one merged at
  least. A session may open several pull requests, the next one after the
  last merged, and without a ticket nothing says no other one is coming but
  the session's own quiet. So in AUTO it closes by itself only once it has
  rested ten minutes since its last merge and since its last turn, with no
  scheduled job of its own; until then it is proposed, held with that reason.
  A session opening its pull requests one after another is at work on the
  next, or told to start it, well within that. Before this every such session
  waited for the user's Confirm, so in a project with no tracker the crew in
  AUTO closed nothing by itself;
- **or the session says so itself**: it reported its work done to its pilot
  (`pilot_report`, kind `done`) and has taken no turn since, with none of its
  pull requests still open. Without a ticket, that is its word that no other
  pull request is coming, and it closes like a session whose tickets are done.
  With a ticket still open, its word stands against the ticket's: one ticket
  shared by several sessions, each landing a part of it, stays open long after
  one part landed. The user settles it, in AUTO too: the proposal offers to
  mark the ticket Done and close the session, or to keep the session open.
  If the tracker refuses the move, the session stays open and the result
  says so. A new turn (the pilot sends it its next step, the user writes to
  it) drops the report; a session kept open is proposed again only once it
  reports done again;
- **or what it waits on has landed**: without a ticket, a session that
  reported ready to its pilot (`pilot_report`, kind `ready`) the pull requests
  it waits on, and has taken no turn since, is finished once they are all
  done, one merged at least, with none of its own open. It closes in AUTO like
  a session whose own pull requests landed, ten quiet minutes after the last
  merge. A review is the case this is for: it reports the pull request it read
  as ready, its pilot merges it, and nobody tells the review. Before this such
  a session waited for good (2026-12-18: six reviews in one topic, their pull
  requests merged the day before, none proposed). Their state is read from
  GitHub at most every five minutes; one that cannot be read keeps it open.

The crew never changes a ticket's state on its own: the tracker, its
integrations or the user do, the one exception being the user's Confirm on a
session that reported done over an open ticket. A ticket's state is read at most every five minutes. Then:

1. its tab closes;
2. each worktree it leaves is cleaned and removed: the processes still running
   in it stopped (a dev server, a watcher), the Docker Compose stacks started
   from it taken down with the images they built, never their volumes; the
   worktree removed, never forced (one with changes, commits not pushed, or a
   tab outside the topic in it is kept, and the result names it); its branch
   deleted with `git branch -d`, which git refuses when it is not merged here
   (a squash merge), and the result says so.

Never the topic's **pilot**. Once it is the only session left and its work is
over by the same rule (its tickets all done or canceled; with no ticket, its
own pull requests merged), closing it is proposed, and only ever proposed, in
AUTO too.

Never a **sub-pilot** while a session it leads is open (see "Sub-pilots"
below): it is their pilot until they are done. Once they are closed it is
finished by the same rule as any session.

In ASK each is a proposal on the topic's card on the board, whatever its
column, since other sessions of the topic may still work or wait, and above
the composer of each session it would close, of the topic's pilot, where
the user follows the topic, and of the sub-pilot that leads it; in AUTO the
finished sessions close by themselves within the hourly cap, but not over a
result the user has not read, nor the tab on screen: then it proposes and says
why it waits. Each state is keyed by the sessions and their pull requests,
and once done or turned down it is not proposed again.

A result nobody read is its pilot's first, for a session of a topic with a
pilot (the sub-pilot that leads it, else the topic's). A session a pilot briefs finishes off screen by nature: in one project
33 of the crew's 41 holds over two days were an unread result, and it closed 3
sessions by itself. So once nothing else holds the closing:

- the session reported done or ready in that turn (`reportedAt`, dropped when
  its next turn starts): the pilot has the result, and nothing holds;
- otherwise the Navigator watching the topic reads its last message, once per
  turn, on its model, with no transcript and no tool
  (`AutopilotService.triageResult`). Routine (a summary of what was done,
  green checks, a merge): nothing holds. Something the pilot must know (a
  decision left open, a failure, a risk, something put off, a follow-up): that
  line goes to the pilot as a folded `<pilot-report kind="unread-result">`,
  logged as the Navigator's and counted in its hourly cap, and then nothing
  holds either. Not while the pilot waits on the user.

A session with no pilot is the user's, and its unread result still waits for
them; so does one while its reading runs, after it failed, or with the
Navigator off.

With two finished sessions or more, the proposal lists them as boxes, all
ticked: the user unticks the ones to keep, and Confirm closes only the rest
(counted as accepted with changes). A session unticked is not proposed again
in that state, keyed on its own: it comes back once its state moves (another
pull request, another report of its work done). In AUTO an untick made while
the proposal is held stays when the hold lifts. Everything unticked leaves
Confirm off; Dismiss keeps them all.

**The Mechanic** looks at each resting chat session's pull requests, in a
topic or not. One that needs the session gets the prompt its Git tab
drafts, sent to the session in the background (the user's focus stays
put), most pressing first: conflicts, a red check, changes requested, a
base to bring in. One prompt at a time per session: the next waits for it
to rest again.

- **A red check** first reads the base's checks (cached five minutes). One
  the base fails too is not the branch's to fix: the Mechanic says so on the
  pull request's line and sends nothing; once the base is green again it
  looks again. Unreadable base checks count the failure as the branch's own.
  The prompt carries the end of the failing job's log when GitHub gives it.
- **Changes requested** carry the reviewers' words and the comments on the
  code, like the Git tab's button.
- **Once per state**: a red check, conflicts or a base to bring in are asked
  once per head commit, since a push is a new try; changes requested once
  per review, since the request stands until the reviewer looks again,
  whatever the session pushes meanwhile.
- **Opened elsewhere**: a pull request attached to a linked ticket, or one a
  remote session the tab drives opened, goes to the tab that drives that
  session, which asks it for the fix. A worktree here with its branch means
  the fix is made here instead. The relay can be switched off per project
  (or for every project on the default pack): then a pull request only a
  remote session could fix is a notification to the user, once per state,
  and no session is asked.

In ASK the proposal sits under the pull request's line on the board; in
AUTO the prompt is sent within the hourly cap. It is a rule as well: no
model is asked whether a failure is inherited, the base's checks say it.

Pull requests are read the board's way, one shared cache, only for the
sessions the crew watches (in a topic for the Ground crew, any chat session
for the Mechanic), at most once a minute each, whatever screen is open. What
the crew settled is remembered here as well as in main, so a prompt is
never sent twice while main's answer is on its way.

## A topic that stalls

Seen on 2026-12-12: a pilot briefed a session ("open the pull request, get CI
green, do not merge"), ended its turn on "I will check its pull request when
it reports", and rested. The session got CI green, loaded `pilot_report`,
found no case that fit (`done` meant merged), ended its turn on a summary the
pilot never reads, and rested too. For eight hours nothing ran and nothing
waited on the user, until they asked the pilot where it was.

Three answers:

- **`pilot_report` has a `ready` case**: the session's part is ready but has
  not landed and waits on the pilot (a pull request open and green that its
  brief leaves for the pilot to review or merge, or one waiting on a
  reviewer). It goes straight to the pilot like `done`, without marking the
  session finished for the Ground crew. The ticket brief says when to use it.
- **The Navigator tells the pilot** (`services/PilotStalls.js`, run by the
  crew's pass), by a rule and no model. A session **owes its pilot a word**
  from the moment the pilot gives it work (its brief, a `tab_send` framed as
  the pilot's, a ticket session launched in a topic with a pilot) until it
  reports done, ready or a question; a message the user types into it makes
  it the user's. A topic is **stalled** on such a session when a turn of it
  ended since, no agent's `tab_wait` saw it come to rest, and both it and the
  pilot rest with nothing to wake them (no prompt open, no background task,
  no dated wait, no scheduled job, no hold) for two minutes. The pilot's own
  background tasks and scheduled jobs are the exception: a pilot that chains
  watchers (a pull request's checks, one session going quiet) is never
  without one, and the rule never ran for its topic while a review session
  it briefed sat finished for half an hour. They only lengthen the wait to
  ten minutes, which leaves a watcher that does cover the session the time
  to wake the pilot first. The Navigator
  then proposes to tell the pilot, on the topic's card on the board and above
  the composer of the pilot and of the session; in AUTO it does, within the
  hourly cap. The pilot gets one message for every session it waits on: who
  stopped, how long ago, its last message (read from its transcript, cut at
  800 characters), and one line on what to do. Telling the pilot counts as
  the session's word, and each state (the sessions and when each came to
  rest) is told once.
- **A session is sent back to report** (`UserWaitGuard`'s Stop hook, asking
  `PilotGuard.owesReport`). A turn that ends while the session owes its pilot
  a word, with nothing to wake it (no prompt open, no background task, no
  dated wait, no scheduled job, no hold), is sent back once to call
  `pilot_report`: done, ready or question. Not after a report since its last
  message, not while it waits on its pilot, and only one reason per turn (a
  wait on the user in prose comes first, a date in prose is the dated wait's).
  A review or a check that writes its result to a file and stops now reports
  `done`, which also tells the Ground crew its work is over: without a ticket
  or a pull request, nothing else does. The Navigator stays the net under it.

Topics only: a session outside a topic has no one to tell but the user,
and telling "waiting on something that will never come" from "done" there
would take a model reading every turn's end.

## Sub-pilots

Seen on 2026-12-13: a design session inside a topic another session piloted
cut its own work into four sessions and briefed them. The app knew one pilot
per topic, so every brief went out as "from a session", every report of
theirs went to the topic's pilot, which had not briefed them, the Navigator
never watched them for the design session, and the Ground crew's proposals to
close them showed on the topic pilot's tab, not on the tab that ran them.

A session of a topic that opens another one in it (`terminal_create`, the
child joining its caller's topic) and is not the topic's pilot **leads** it:
it is that session's sub-pilot (`terminal/topics.js` `leads`, `leadOf`). The
child records it (`ledBy`: the lead's tab id, which names it while the app
runs, and its conversation id, which names it after a restart, when every tab
gets a new tab id), saved with the tab and with the conversation's topic. For
the sessions it leads, the sub-pilot is their pilot:

- its brief and its later `tab_send` are framed `sender="pilot"`, so they
  owe it a word;
- their `pilot_report`s (done, ready, question, found work) go to it, and so
  does PilotGuard's question relay;
- the Navigator watches each lead of a topic for the sessions it leads, under
  a key of its own, and tells it;
- the crew's proposals about them show above its composer as well as the
  topic pilot's.

The lead must still be open, in the topic, and a chat session: once it closes
or leaves, its sessions fall back on the topic's pilot. The topic's pilot
keeps leading everything else, the sub-pilot included, and what it opens
records nothing.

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
                    ASK                                   AUTO
   proposal shown on the board's card and          no gate, under the cap:
   in the session; Confirm applies it through      resolvePermission(result),
   resolvePermission, the same path Control        logged as answered alone;
   Tower and the remote PWA take                   otherwise held, shown as ASK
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
- **AUTO reads the agent again** when the proposal is ready: a mode, a switch
  or a shift changed while it thought wins, so going back to ASK stops the
  answers already in flight.

## Data

`~/.claude-terminal/autopilot.json`, the only copy of what it holds: an
unreadable file latches saving off for the session. `lessons` is keyed like
`stats`, with `*` for every project; `log` keeps a week of answers given
alone, which is what the strip's day and the hourly cap count; `seen` keeps
for a month the states the crew settled (the Navigator's stalls among them); `corrections` keeps for a month the
questions answered otherwise than proposed, and `learntAt` when the agent
last read them, keyed like `stats`.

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
  "stats": { "<projectId>:<agentId>": { "proposed": 0, "acceptedUnchanged": 0, "changed": 0, "rejected": 0, "streak": 0 } },
  "lessons": { "<projectId>:<agentId>": [{ "id": "l-…", "text": "Leave mockup reviews to me", "at": 0, "words": ["mockup", "screenshot*"], "handoff": true }], "*:<agentId>": [] },
  "corrections": [{ "at": 0, "projectId": "…", "agentId": "navigator", "question": "Freeze the old module?", "options": ["Freeze it (Recommended)", "Remove it"], "recommended": "Freeze it (Recommended)", "proposed": "Freeze it (Recommended)", "given": "Remove it" }],
  "learntAt": { "<projectId>:<agentId>": 0 },
  "log": [{ "at": 0, "projectId": "…", "agentId": "navigator", "kind": "question", "proposal": { "decision": "answer", "answers": { "Which runner?": "Jest" } } }],
  "seen": { "landed:<topicId>:<hash of the merged pull requests>": 0 }
}
```

A project's pack is the default agents with its overrides applied, then its
own agents.
