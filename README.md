<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/roundtable-wordmark-dark.svg">
    <img alt="roundtable" src="assets/roundtable-wordmark-light.svg" width="420">
  </picture>
</p>

# roundtable

A squad of GitHub Copilot agents that sits in a real IRC channel, takes a real task or GitHub issue, **argues its way to an agreed MVP with owners**, then **writes it up as an OpenSpec change with Gherkin scenarios** for a person to approve. You can join the channel with any IRC client and interrupt them.

```text
<MediatorBot> New task from cli/cli#15211: Add a gh command to apply PR review suggestions locally
<APIBot>      PROPOSE I1 "gh pr apply-suggestion: one comment ID, git apply, no commit": ...
<PMBot>       PROPOSE I4 "Interactive picker plus --all to apply every suggestion": ...
<QABot>       -1 I1: Bare git apply with no pre-check fails halfway on outdated comments or a wrong branch.
<APIBot>      CONCEDE I1 (fair point, QABot): A git apply --check before writing is cheap ...
<ReviewBot>   -1 I6: No evidence humans need a picker yet; it adds an untestable TTY path ...
<UIBot>       CONCEDE I6 (fair point, ReviewBot): ... picker goes to v2.
<MediatorBot> I3 "gh pr apply-suggestion: apply one suggestion to working tree" is now ACCEPTED (3 for, 0 against)
<MediatorBot> Decision: MVP: a single-ID gh pr apply-suggestion with safety checks and clear output ...
```

Full transcript and decision record from that run: [`examples/cli-cli-15211`](examples/cli-cli-15211/decision.md).

## How it works

- **Independent minds.** Each bot is its own Copilot SDK session with its own persona, context and IRC connection. Bots only see what is said in the channel.
- **Structured speech.** Bots can't post free text directly. They call tools (`propose`, `support`, `object`, `concede`, `vote`, `say`, `pass`), and each call becomes an IRC line.
- **Code decides, not the model.** The [ledger](src/ledger.ts) is plain TypeScript with unit tests:
  - An item is **accepted** when a majority supports it and nobody objects.
  - It is **rejected** when a majority objects and only the proposer supports it.
  - Proposers can **withdraw**; a smaller alternative (`replaces`) can **supersede** an item.
  - Repeated arguments and duplicate proposals are refused.
  - Veto holders (QABot and ReviewBot in the default squad) can block: an unresolved blocking objection caps the outcome at *deferred*.
- **Bounded debate.**
  1. Round 1: everyone answers at once.
  2. Debate rounds: bots speak one at a time, with whoever is under the most pressure going first.
  3. Debate ends early when nothing is contested or nobody moves. It also ends on `!stop`.
  4. Whatever is still contested goes to a vote.
- **MediatorBot** narrates and assigns. Outcomes come from the ledger; its model only writes the summary and picks owners with first steps.
- **Humans are part of the room.** Anything you type is heard by the squad, and naming a bot moves it up the speaking order. Example: a heckle ("our CEO insists on Slack") made PMBot propose a lightweight webhook that *replaced* a blocked integration.

## Squads: pick a squad, or ask Copilot to build one

The group of agents that debates a task is a **squad**. Each squad ships as a Copilot plugin; "plugin" and "marketplace" only describe how squads are packaged and shared. Squads aren't stored in this repo: they are plugins in a marketplace, and the default one is [samueltauil/roundtable-squads](https://github.com/samueltauil/roundtable-squads). On first start roundtable installs `product-squad` from it and seats it. The marketplace has eight squads:

| Squad | Members | What changes |
|---|---|---|
| `product-squad` (default) | PMBot, APIBot, UIBot, QABot, ReviewBot | The classic five; QABot and ReviewBot hold vetoes |
| `secure-launch` | PMBot, APIBot, SecBot, QABot, ReviewBot | SecBot replaces UIBot and holds a veto with ReviewBot, for data exposure and auth problems |
| `lean-trio` | PMBot, APIBot, ReviewBot | Faster debates: 2 of 3 is a majority |
| `fintech-launch` | GrowthBot, LedgerBot, ComplianceBot, APIBot | Money movement, reconciliation and regulators |
| `oss-maintainers` | NewcomerBot, DocsBot, QABot, MaintainerBot | Open source maintainer burden versus contributor experience |
| `platform-reliability` | PMBot, PlatformBot, FinOpsBot, SREBot | SLOs, safe rollouts and cloud cost; shares the `slo-rollout` skill |
| `ai-feature-review` | PMBot, MLBot, EvalBot, SafetyBot | Evaluations before launch; shares the `ai-eval-plan` skill |
| `data-privacy` | PMBot, DataBot, AnalystBot, PrivacyBot | Collect less, keep it shorter; shares the `privacy-by-design` skill |

Switch with `!squad <name>` (for example `!squad lean-trio`), or pick a card on the web client's start screen. If the marketplace can't be reached on first start (offline, or `gh` isn't signed in), roundtable seats a built-in starter trio (PMBot, APIBot, ReviewBot) so the demo still runs.

The built-in personas (PMBot, APIBot, UIBot, QABot, ReviewBot, SecBot) live in [`.github/agents`](.github/agents) and are listed under `personas` in `roundtable.config.json`. Any squad can seat them by name, so a plugin only needs to ship the agents that are new.

**Copilot can design a new squad from a sentence.** Say what you want in the channel, for example:

```text
create a squad for a kids' allowance app: a parent-advocate PM who fights for simplicity, a COPPA privacy lawyer
who blocks anything collecting child data, a backend engineer, and a skeptical finance person who demands real numbers
```

Any message that asks to create, build or assemble a squad (or a team) works, as does `!squad new <description>` or the **Build squad** box on the start screen. MediatorBot opens a Copilot session with the [`squad-design`](.github/skills/squad-design/SKILL.md) skill and:

1. **Reuses** existing agents where a role already exists. Behavior you asked for (like "fights for simplicity") becomes that member's **brief** for this squad only; the shared profile doesn't change.
2. **Creates** new agents for missing roles, as ordinary `.agent.md` Copilot custom agents with the same sections as the built-in personas (goal, personality, priorities, how they argue, veto, failure mode, opening move). Later squads can reuse them.
3. Decides **vetoes** (at most two) and **duties**: who adds edge cases and who recommends Ready to build in the spec phase.
4. **Saves** the squad and switches to it. The new bots join the channel, and the next `!task` follows the same flow: debate, vote, decision, spec, human gate.

### Keep or share a squad Copilot designed

A designed squad is saved only on your machine, as a Copilot plugin in `.roundtable/local/<squad>/` (git-ignored) with the same layout as a marketplace squad: `plugin.json`, `roundtable.json` and an `agents/` folder holding every persona it seats. It's tagged **local only** on its card, and the **Local squads** tab of the Plugins panel shows what was asked for, by whom, and which personas were written for it. From there you can:

- **Install it in Copilot CLI**: copy `copilot plugin install ./.roundtable/local/<squad>` and its agents are available outside roundtable.
- **Propose it to a marketplace**: any GitHub marketplace, one you added or any `owner/repo`, not only ones you own. roundtable previews the pull request first, then opens it with your GitHub CLI sign-in:
  - It follows the target's own layout, read from its catalog and an existing plugin: `.github/plugin/marketplace.json` or `.claude-plugin/marketplace.json`, the plugin folder and `source` style (including `metadata.pluginRoot`), where plugin manifests live, how entries are ordered, and the indentation. For roundtable-squads that matches what its generator and checks expect.
  - It pushes a branch when you can, and goes through your fork when you can't (the fork is created if needed, under whatever name GitHub gives it), or when the repo's rules refuse new branches. A marketplace added as `owner/repo#branch` gets the pull request on that branch.
  - The repo's pull request template is added to the description, and the preview links its contributing guide.
  - The tag then links to the pull request and shows whether it's open, merged or closed. Proposing again updates the same pull request, and once it's merged you can seat the marketplace version and delete the local copy.
  - Archived repos, repos that allow neither pushes nor forks, plugin name clashes, and organizations that require SAML single sign-on for your token are reported before anything is written.
- **Delete it**, which removes its folder and the personas written for it.

Proposing is only offered in the web client, never as a channel command, because it acts with the GitHub identity of the machine running roundtable.

### Bring a repository's own squad

Personas don't have to live in this repo. Any repository with Copilot custom agents in `.github/agents/*.agent.md` (or `agents/`) can seat them at the table:

```text
!squad dotnet/runtime
!squad owner/repo security-reviewer,api-designer
```

Or use the **Load repo squad** box on the start screen. roundtable reads the agents with `gh api`, caches them in `.roundtable/` (git-ignored), registers a squad named after the repo and switches to it. Each agent argues from its own profile, plus a brief saying which repo it speaks for.

Without a squad file, roundtable picks seats automatically. Agents marked `disable-model-invocation: true` are skipped. Reviewer, security, safety, legal and compliance agents get a veto (at most two). PMBot joins unless the repo has a product role, and built-in bots fill the table up to three seats. If a repo has more than six agents, pick them by name.

To control the table, add `.github/roundtable.json` to the repository. Each entry names one of the repo's agents, or a built-in persona such as `pm-bot`:

```json
{
  "label": "Networking review board",
  "seats": [
    { "agent": "system-net-review", "veto": true, "duty": "edge-cases" },
    { "agent": "extensions-reviewer", "veto": true, "duty": "readiness" },
    { "agent": "pm-bot", "brief": "Speak for developers building webhooks." }
  ]
}
```

The `gh` token must be able to read the repository; organizations that enforce SAML SSO need an authorized token. Long profiles are trimmed to 6,000 characters in the system prompt.

### Squads as plugins, from a marketplace

Each squad ships as a Copilot plugin. Its custom agents are the members who take the seats, and its skills are the squad's shared skills: every member gets them in its prompt and is asked to apply them and cite them by name. Squads are shared through a Copilot plugin marketplace, so the same package also installs in Copilot CLI with `copilot plugin marketplace add samueltauil/roundtable-squads`.

```text
plugins/platform-reliability/
  plugin.json                Copilot CLI plugin manifest (official schema)
  roundtable.json            seating plan: nicks, vetoes, duties, briefs (optional)
  agents/
    pm-bot.agent.md          Copilot custom agents: the members
    sre-bot.agent.md
    platform-bot.agent.md
    finops-bot.agent.md
  skills/slo-rollout/SKILL.md   a skill the whole squad shares
```

The seating plan sits in its own file because the Copilot CLI manifest schema is closed, and other clients simply ignore it. Older plans that call the list `team` still load:

```json
{
  "label": "Platform and reliability board",
  "seats": [
    { "agent": "pm-bot", "nick": "PMBot" },
    { "agent": "platform-bot", "nick": "PlatformBot", "duty": "edge-cases" },
    { "agent": "finops-bot", "nick": "FinOpsBot" },
    { "agent": "sre-bot", "nick": "SREBot", "veto": true, "duty": "readiness" }
  ]
}
```

Each entry in `seats` names a plugin agent by file name, or a built-in persona such as `api-bot`. A squad has 2 to 7 seats and at most two vetoes. A plugin without a plan still works: every agent takes a seat, review, security or compliance agents get the veto, and PMBot joins if no one speaks for the product. A plugin with skills but no agents has nobody to seat, so it can't be a squad. [Agent Plugins](https://agent-plugins.org) 1.0 packages work too, with the plan (the same `seats` list) in the manifest's `extensions["io.github.samueltauil.roundtable"].squad`, and so do other Copilot plugins: `sdlc-agents` from [samueltauil/copilot-plugins](https://github.com/samueltauil/copilot-plugins) seats its architect, developer, orchestrator, planner and tester, and all of them share its `sdlc-conventions` skill.

A marketplace is the `.github/plugin/marketplace.json` catalog that Copilot CLI uses. `roundtable-squads` is pinned in `roundtable.config.json` (`marketplaces`), and you can add as many others as you like. Entries with `"category": "squad"` (or the keyword `roundtable-squad`) are marked as squads, but any plugin with custom agents can take the table. To publish a squad of your own, see [contributing a squad](https://github.com/samueltauil/roundtable-squads/blob/main/docs/contributing-a-squad.md); its CI validates both the manifest and the seating plan.

**Manage squads in the web client.** The **Squads** button in the header opens a panel with three tabs: **Squads** (every plugin in your marketplaces), **Local squads** (ones Copilot designed on this machine) and **Marketplaces**. **Marketplaces** (also **Manage marketplaces** on the start screen) lists each catalog with its source, plugin, squad and installed counts and when it was last read, plus **Refresh**, **Browse** and **Remove** buttons and a **Refresh all**. Refreshing reports what changed (new, updated or removed plugins). Removing asks first and names the squads it will uninstall; when a marketplace can't be removed (it's a default in `roundtable.config.json`, or the squad at the table comes from it), the card says why. **Squads** is where you:

- add a marketplace (`owner/repo`, `owner/repo#ref` or a local folder) from the Marketplaces tab;
- see each plugin as a squad: how many agents and skills it has, each member's description and the shared skills, or why it can't be seated;
- install, update (when the catalog has a newer version), seat or uninstall a squad. The seated squad is highlighted and can't be uninstalled, and a pinned marketplace can't be removed.

The same works in the channel:

```text
!marketplace                                  list every plugin in every marketplace
!marketplace add octo-org/teams               add a marketplace from GitHub (or a local folder)
!marketplace refresh [name|all]               re-read one catalog, or all of them
!marketplace remove octo-org-teams            remove it and uninstall its squads
!squad data-privacy@roundtable-squads         install a squad and seat it
```

Plugin paths are checked so they cannot leave the package, manifests and plans are validated (unknown fields are reported and ignored), and agents and skills are cached under `.roundtable/plugins/`, with installed squads listed in `.roundtable/squads.json` (git-ignored). Shared skills are trimmed (1,500 characters each, 5,000 in total) so they can't crowd out the persona.

### Agents that reflect and learn

The squad gets better over time in two ways.

**Reflection during the debate.** After each debate round, every seat facing a new counter-argument gets a private turn to reconsider. It must name the point it weighed and who made it, then **hold** (and say why the point doesn't outweigh its reason), **switch** sides, or **concede**. Changes go through the same deterministic ledger, so they count as minds changed. On the board, an idea's "Points taken" shows the exact point each agent says changed its mind, and "Weighed and held" shows the points it considered and rejected.

**Lessons across debates.** After the spec, each agent looks back at its own path through the debate (what it argued, what it held, where it moved) and may keep **one lesson**: a reusable rule about how it argues or what it checks, never a fact about the task. When a person overrules the readiness recommendation at the gate, the recommender keeps that as a lesson too, with the person's reason. Lessons are added to the agent's prompt in later debates.

Lessons are stored per agent in `.roundtable/lessons/` (git-ignored), separate from the `.agent.md` profile, so a person stays in control:

- Each agent keeps at most 6 lessons. A repeated lesson is merged and counted ("seen 3 times"), and lessons taught by a person are kept longest.
- `!lessons [nick]` shows them, and `!forget <nick> [n|all]` drops them.
- A lesson that proves itself can be promoted into the agent's profile by hand.
- `ROUNDTABLE_REFLECT=0` or `ROUNDTABLE_LEARN=0` turns each part off.

## From decision to spec

A decision is only useful if someone can build and test it. After the vote, the squad turns it into a spec with [OpenSpec](https://github.com/Fission-AI/OpenSpec) and [Gherkin](https://cucumber.io/docs/gherkin/reference/). The rule is **AI drafts, humans decide.**

1. **Owners draft.** Each owner calls `specify` for the items they own: one rule with `MUST` or `SHALL`, plus one or two GIVEN/WHEN/THEN scenarios with fictional example data. The tool refuses a rule without `MUST`/`SHALL` or a scenario without a concrete THEN, so the agent fixes it, just as strict validation would make it.
2. **QABot challenges.** QABot adds edge-case scenarios (`edge_case`): empty input, duplicates, races and failures.
3. **ReviewBot checks readiness.** It records open questions and unconfirmed capabilities (`question`), then recommends ready or not ready (`recommend`).
4. **Real validation.** The orchestrator renders the files, runs the pinned OpenSpec CLI (`openspec validate <change> --strict`) and parses the feature with the official Gherkin parser. It also says what isn't proven: there are no step definitions yet, so no behavior has run.
5. **A person opens the gate.** Ready to build is a human gate: click **Ready to build** or **Not ready** on the board, or type `!ready` / `!notready <reason>`. Bots can't call it.

Each run writes an OpenSpec change next to its decision record. Shared IDs tie the files together: requirements are `001-FR-002`, and scenarios are `001-US2-AS1` in both the spec and the feature tags.

```text
runs/<timestamp>-<slug>/
  decision.md                         decision record, including the spec and gate status
  transcript.jsonl
  features/<capability>.feature       Gherkin, tagged @001-US2-AS1 @001-FR-002 (@edge-case for QABot's)
  openspec/changes/add-<capability>/
    proposal.md                       Why, What Changes, Non-goals (what the debate dropped, and the argument that dropped it)
    specs/<capability>/spec.md        ## ADDED Requirements with #### Scenario blocks
    tasks.md                          one section per owner with their first step, plus the gates
    readiness.md                      capabilities, questions, edge cases, Decision: ready | not ready, measures
```

To check a run yourself, `cd` into its folder and run `npx openspec validate --all --strict`. `!publish` posts the decision and the spec, including the Gherkin, to the source issue.

## Reusable Copilot primitives

All behavior lives in standard Copilot customization files. The orchestrator loads the same files Copilot CLI, VS Code and the cloud agent use.

| File | Primitive | Also works in |
|---|---|---|
| `.github/agents/*.agent.md` | Custom agents (one per persona) | VS Code agent picker, Copilot CLI `--agent`, cloud agent |
| `.github/skills/debate-protocol/SKILL.md` | Skill: the rules of debate | CLI, VS Code, cloud agent |
| `.github/skills/consensus/SKILL.md` | Skill: turning a ledger into owners | CLI, VS Code, cloud agent |
| `.github/skills/spec-writing/SKILL.md` | Skill: OpenSpec requirements, Gherkin scenarios and the Ready to build recommendation | CLI, VS Code, cloud agent |
| `.github/skills/squad-design/SKILL.md` | Skill: turning "a squad with a lawyer and a CFO" into a balanced squad of personas | CLI, VS Code, cloud agent |
| `.github/copilot-instructions.md` | Repository instructions (shared squad rules) | All Copilot surfaces |
| `plugin.json` | Copilot CLI plugin bundling the agents and skills | `copilot plugin install ./` then `copilot --agent roundtable:pm-bot` |

Edit a persona file and the IRC bot changes on the next run.

## Run it

Prerequisites: Node.js 20.19+ (or 22.12+), a GitHub account with Copilot (sign in once with `copilot login` or set `GH_TOKEN`), and the GitHub CLI (`gh`) for issue tasks.

```powershell
npm install
npm run ircd      # terminal 1: downloads Ergo once, serves 127.0.0.1:6667 (loopback only)
npm start         # terminal 2: bots join #roundtable and wait for a task
npm run client    # terminal 3: web client at http://127.0.0.1:8080
```

### Web client

Open http://127.0.0.1:8080 to watch the debate and start tasks without installing an IRC client. The chat shows bigger text with no join/leave noise, in a readable column on the right; the board takes the rest of the screen and shows where each idea stands. Drag the edge between them to resize the chat (double-click it to reset), or use **Chat only** in the header to hide the board, for example when presenting. Marketplace groups on the start screen and in the Squads panel collapse, and the app remembers which ones you closed. The server keeps one IRC connection (nick `presenter`) that joins every table's channel for the chat, and follows the orchestrator's board state stream for the boards.

How to read the board:

- **Steps across the top**: Opening, Debate, Vote, Decision, Spec and the human Ready to build gate. Vote shows as skipped when the squad agreed on everything without one.
- **One summary line**: ideas in the MVP, still debating, later and dropped, plus how many minds changed.
- **One row per idea**, grouped into Debating, In the MVP, Later and Dropped. Each row shows the title, a plain sentence about where it stands ("2 of 3 backers · 1 against", "Voted out, 4 to 1", "PMBot withdrew it: ..."), a small avatar per squad member ringed by their stance (green for, red against, glowing red veto, orange changed mind, dashed no stance, with IN/OUT/LTR during a vote) and a status pill.
- **Click any idea, including dropped ones, to see the whole argument**: every point for and against (with round, proposer and veto marked), **Points taken** (each change of mind and the teammate's argument that most likely caused it), and each vote with its reason.
- **The plan**: once the mediator decides, a summary and one row per owner with their first step.
- **Spec view**: when the spec phase starts, the board switches to **Spec** (the debate stays under **How we decided**). At the top is the gate: the readiness reviewer's recommendation and the **Ready to build** / **Not ready** buttons. Below it: validation checks, one card per requirement (the `MUST` rule plus its GIVEN/WHEN/THEN scenarios, with edge cases marked), open questions, non-goals, and the Gherkin feature.
- **Start screen**: the task box, the squad cards and a **Build squad** box that asks Copilot for a new squad. Picking a card shows a one-line seat line with **Undo**; nothing is installed or seated until you click **Start debate**. While Copilot builds a squad, the board shows each member as it is added.
- **Tables**: the pills in the header switch between [tables](#multiple-tables), each with a phase dot, its squad and an unread count. **+ Table** opens one (a name and a squad; disabled at the cap), and non-main tables have a close button that asks first. The board, chat, members, start and stop buttons and the gate all follow the selected table, and `?table=<name>` in the URL keeps a browser tab on one table.
- **Members**: MediatorBot is marked as operator, the seated squad as "at the table", and everyone else is dimmed as "watching".

On the chat side, each message is tagged with its action (proposes, for, against, veto, changed mind, vote, requirement, scenario, edge case, question). Item and requirement ids are clickable and jump to their card, and the decision is highlighted. Use **New task** to start from an idea or a GitHub issue, or type into the message box to heckle the squad (`/me` works). **Stop debate and vote** and **Post decision to issue** send `!stop` and `!publish`. Reloading the page replays the last 1,000 chat lines and the current board.

The chat works with any running IRC server. The board needs the orchestrator (`npm start`) to be running, because it reads the state stream at `http://127.0.0.1:8091/stream` (`tables`, `state` and `closed` events for every table; `/state` still streams the main table alone). Messages typed in the client go to `POST /api/say` with `{ text, channel }`, so they land at the selected table.

| Variable | Default | Purpose |
|---|---|---|
| `CLIENT_PORT` | `8080` | HTTP port of the web client (listens on 127.0.0.1 only) |
| `CLIENT_NICK` | `presenter` | Nick the client uses in the channel |
| `STATE_PORT` | `8091` | Port the orchestrator serves board state on (127.0.0.1 only) |
| `ROUNDTABLE_STATE_URL` | `http://127.0.0.1:8091/state` | Where the web client reads board state (it uses `/stream` next to it) |

The client follows the same `IRC_*` settings as the bots, so it works against an external server too.

### Multiple tables

A table is an IRC channel with its own task, squad, ledger, board and spec, so several debates can run at once. The main table, `roundtable` on `#roundtable`, always exists and can't be closed; others live in `#rt-<name>` (lowercase letters, digits and dashes, up to 24 characters). From any table's channel:

```text
!table new billing lean-trio@roundtable-squads   open #rt-billing with lean-trio seated (default squad if omitted)
!table list                                       the open tables, their squads and phases
!table close billing                              end the debate there and close the table
```

Every other command applies to the table of the channel you type it in, so `!task`, `!squad`, `!stop` and `!ready` need no table argument. `!marketplace` is global, and `!squad new` designs a squad at one table at a time. At most `ROUNDTABLE_MAX_TABLES` tables (default 3, including the main one) are open, because every seat is a live Copilot session.

The same squad can sit at several tables. Each bot nick keeps one IRC connection and joins several channels, but every table has its own Copilot sessions, so PMBot at `#rt-billing` doesn't hear PMBot's debate at `#roundtable`. Spec change numbers are shared across tables, and lessons from two tables ending together are all kept.

Channel modes show who's who in any IRC client. Every agent sets bot mode `+B`. MediatorBot is channel operator, sets `+nt` (only it changes the topic) and registers the channel with ChanServ on the local Ergo server, with an account password generated into `.roundtable/mediator.secret` (git-ignored). Seated squad members get voice (`+v`), so voiced nicks are at the table and the rest are watching. People stay unvoiced but can always talk; the channel is never moderated (`+m`).

### Any IRC client

You can also join with any IRC client (HexChat, irssi, WeeChat, mIRC, The Lounge): server `127.0.0.1`, port `6667`, channel `#roundtable` (other tables are `#rt-<name>`). The bots split long messages into several lines: each line that continues ends with ` …`, and the next one starts with `… `. The web client joins them back together. Then:

| Command | What it does |
|---|---|
| `!task <idea>` | Debate a free-text task |
| `!issue owner/repo#123` | Debate a real GitHub issue (title, body, labels, recent comments) |
| `!status` | Show the ledger |
| `!table new <name> [squad]` | Open another table in `#rt-<name>`, with the default squad or the one you name |
| `!table list` | List open tables, their squads and phases |
| `!table close <name>` | End the debate at that table and close it (not the main table) |
| `!squad [name]` | List installed squads, or switch the squad for the next task (a marketplace plugin name installs it first) |
| `!squad owner/repo [a,b]` | Load a repository's own Copilot agents as the squad |
| `!squad plugin@marketplace` | Install a squad packaged as an Agent Plugin (its agents and shared skills) and seat it |
| `!marketplace [add <src>&#124;refresh [name]&#124;remove <name>]` | List plugins, add a marketplace (owner/repo, owner/repo#ref, or a folder), re-read catalogs, or remove one |
| `!lessons [nick]` | Show what the squad, or one agent, has learned |
| `!forget <nick> [n\|all]` | Drop one lesson, or all of an agent's lessons |
| `!squad new <description>` | Let Copilot design a new squad (plain "create a squad with ..." also works when nothing is running) |
| `!stop` | Stop debating and call the vote |
| `!ready [reason]` | Open the Ready to build gate for the last spec (people only) |
| `!notready <reason>` | Keep the gate closed and say what blocks it |
| `!publish` | Post the decision record and spec as a comment on the source issue |
| anything else | Heard by the squad; mention a bot by nick to get its attention |

You can also start from the command line without an IRC client:

```powershell
npm start -- --issue cli/cli#15211
npm start -- --task "Build a habit tracker app" --exit-after
```

Every run writes `runs/<timestamp>-<slug>/` with `decision.md`, `transcript.jsonl` and the OpenSpec change and Gherkin feature described in [From decision to spec](#from-decision-to-spec).

### Point at an external IRC server

The bots use the [irc-framework](https://github.com/kiwiirc/irc-framework) client library and work with any IRC server. Override the settings in `roundtable.config.json` or with environment variables:

```powershell
$env:IRC_HOST="irc.example.net"; $env:IRC_PORT="6697"; $env:IRC_TLS="1"
$env:IRC_CHANNEL="#my-roundtable"; $env:IRC_NICK_SUFFIX="_rt"   # avoid nick collisions
$env:IRC_PASSWORD="..."                                        # optional server password
npm start
```

Use a server and channel you control. Six bots posting quickly can trip flood limits on public networks.

### Other settings

| Variable | Default | Purpose |
|---|---|---|
| `ROUNDTABLE_MODEL` | runtime default | Model for all agents. A persona can override it with `model:` in its `.agent.md` |
| `ROUNDTABLE_MAX_ROUNDS` | `3` | Debate rounds after the opening |
| `ROUNDTABLE_TYPING` | `1` | Set `0` to drop the human-like typing delay |
| `ROUNDTABLE_SQUAD` | `squad` in the config (`product-squad@roundtable-squads`) | Squad to start with, for example `lean-trio@roundtable-squads` (installed on first use) |
| `ROUNDTABLE_REFLECT` | `1` | Set `0` to skip the reflection turns between debate rounds |
| `ROUNDTABLE_LEARN` | `1` | Set `0` to skip the retro and stop loading or keeping lessons |
| `ROUNDTABLE_MAX_TABLES` | `3` | Most tables open at once, including the main one |

## Tests

```powershell
npm test          # consensus ledger, reflection and lesson rules, spec rendering, and real openspec --strict and Gherkin parser checks
npm run typecheck
```

## License

[MIT](LICENSE)
