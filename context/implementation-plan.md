# Roundtable — Implementation Plan

> A Copilot engineering team that argues back, decides, and ships real code to GitHub.

Source vision: [`plan.md`](./plan.md). This document critiques that vision, maps it onto
reusable GitHub Copilot primitives, and lays out a buildable, demo-safe implementation.

## Revision 2 (current direction, implemented)

Decisions after review:
- **Real IRC, not a lookalike.** Bots use the `irc-framework` client library and can point at any IRC server. For the demo, a local [Ergo](https://github.com/ergochat/ergo) server runs on loopback (`npm run ircd`, no Docker needed).
- **No GitHub Pages or deploy phase.** It assumes setup many users don't have. The demo now focuses on **how the agents cooperate and reach consensus** on a given task or real GitHub issue, live in the channel.
- **Input:** `!task <idea>` or `!issue owner/repo#N` from any IRC client (or `npm start -- --issue ...`).
- **Output:** a decision record (MVP, owners, deferred items, who changed their mind) plus an OpenSpec change and Gherkin feature waiting at a human Ready to build gate, optionally posted back to the issue with `!publish`.

What was built (see the root [`README.md`](../README.md)):

| Plan section | Status |
|---|---|
| §2 Personas as `.agent.md`, rules as instructions, debate and consensus as skills, CLI plugin | Done. Verified in the Copilot CLI with `--agent roundtable:pm-bot` |
| §4 Deterministic ledger and debate protocol | Done (`src/ledger.ts`, unit tested) |
| §5 One Copilot SDK session per agent, Mediator as a hybrid | Done |
| §3 and §9 Web IRC UI, ledger board | Real IRC first (the topic shows the phase and tally, `!status` prints the board), plus a local web client (`npm run client`) with a live board: phase stepper, per-idea seat avatars with stance and vote chips, majority progress bars and the owner plan, fed by the orchestrator state stream on port 8091 |
| Audience heckles | Done: any human line reaches the agents, and @mentions reorder the floor |
| Spec-driven handoff ([workshop](https://github.com/samueltauil/spec-driven-delivery-workshop) loop) | Done: after the decision, owners draft OpenSpec requirements (`MUST`/`SHALL`) with GIVEN/WHEN/THEN scenarios, QABot adds edge cases, and ReviewBot raises questions and recommends. Files are rendered by code, checked with the pinned `openspec validate --strict` and the Gherkin parser, and the Ready to build gate is decided by a person (`!ready` / `!notready`, or the board buttons). The debate's dropped items become the proposal's non-goals |
| §7 Phase 5 (CoderBot, CI, code review, Pages) | Out of scope for now. The natural next step is the workshop's "Plan approved" gate: hand a ready change to Copilot cloud agent and require step definitions so the tagged scenarios run green |
| MCP channel server, hooks, replay mode | Not built yet. SDK custom tools cover the channel actions for now |

Verified live: a free-text task (habit tracker), a real issue ([cli/cli#15211](https://github.com/cli/cli/issues/15211)), and an interactive session with `!help`, `!task`, a human heckle, `!status` and `!stop`.

---

## Revision 1 (original analysis)

Primitives were checked against official docs (Dec 2026):
- Custom agents: https://docs.github.com/en/copilot/reference/custom-agents-configuration
- Copilot SDK (sessions, custom agents, skills, hooks, fleet, customization locations): https://github.com/github/copilot-sdk/tree/main/docs
- CLI plugins: https://docs.github.com/copilot/how-tos/copilot-cli/customize-copilot/plugins-creating

---

## 1. Critique of the original plan

### What is strong
- **The hook is right.** Seeing agents disagree is far more memorable than another "watch it type code" demo. Personalities with explicit *failure modes* are a smart touch: the failure mode creates the tension.
- **The 9-phase lifecycle** (request → debate → consensus → tasks → code → CI → review → release) is a complete, legible story arc.
- **The IRC framing** is nostalgic, funny, and makes concurrent voices easy to read.

### What will break on stage (and how this plan fixes it)

| # | Problem in the original plan | Why it matters | Fix |
|---|---|---|---|
| 1 | **No mapping to Copilot primitives.** Personas are inline prompt text. | Nothing is reusable outside the demo; doesn't showcase Copilot customization. | Personas become `.agent.md` files, debate rules become skills, guardrails become hooks, channel becomes an MCP server, all shipped as a plugin (§2). |
| 2 | **"Independent thought" is undefined.** If one model role-plays all bots in one context (or as sub-agents of one parent), it's a puppet show. | Audiences who know AI will spot it; disagreement feels scripted. | **One SDK session per agent**, each with its own context window, persona, tool scope and optionally its own model. Agents only see the channel transcript, never each other's reasoning. |
| 3 | **"Do not agree automatically" with no exit rule.** | Produces either endless bickering or performative fake disagreement. | Debate protocol skill: agents must state a position *with a reason*, must concede when shown evidence, may not repeat an argument. Orchestrator enforces a round budget (§4). |
| 4 | **Consensus detection left to an LLM ("MediatorBot").** | Non-deterministic; may declare consensus too early or never. | Agents emit **structured stances** via tools (`propose`, `object`, `support`, `concede`). A deterministic **position ledger** in code tracks each scope item; MediatorBot only *narrates and breaks ties*. |
| 5 | **Debate is ungrounded.** ReviewBot demands "evidence" but none exists. | Arguments become vibes; nothing to cite. | Give agents real evidence: a small `evidence/` pack (customer feedback, analytics stub, effort heuristics), the repo itself, and GitHub issues via the GitHub MCP server. Stances must cite a message or evidence file. |
| 6 | **Free-for-all turn taking.** | 5 parallel LLM calls per round = cost, rate limits, unreadable scroll. | "Floor control": parallel *drafting*, serialized *speaking* (staggered typing), max N speakers per round chosen by relevance score, hard cap of 3 sentences enforced by tool schema. |
| 7 | **Implementation phase is hand-waved** (`CoderBot: Opening PR #13`). | Fake events undermine the "it's real" payoff. | CoderBot is a real SDK coding session in a git worktree; issues/PRs via GitHub; CI via Actions; review via Copilot code review; deploy via GitHub Pages. All events relayed live. |
| 8 | **Too many LLM bots** (PM, API, UI, QA, Review, Mediator, Coder, Build, Release, GitHub). | Cost, latency, noise. | Only 6 personas are LLM-backed (PM, API, UI, QA, Review, Coder) + Mediator as hybrid. **GitHubBot / BuildBot / ReleaseBot are deterministic relays** of real GitHub events (no LLM). |
| 9 | **Real IRC on a conference network.** | Ports blocked, netsplits, latency, abuse. | Transport adapter: default is a local **web IRC-style UI** over WebSocket; optional bridge to a real IRC server (Ergo in Docker) for authenticity and audience `/join`. |
| 10 | **Audience participation with no safety.** | Prompt injection, offensive input, derailing. | Audience ideas arrive as GitHub Issues (issue form) → `onUserPromptSubmitted` hook moderates/sanitizes; presenter approves the pick. |
| 11 | **Coding agent latency.** Cloud agent PRs take minutes. | Dead air on stage. | Local CoderBot builds live (fast); one issue is *also* assigned to Copilot cloud agent as a parallel track, with a pre-staged fallback PR. Full **replay mode** from recorded transcripts. |
| 12 | **Stretch goal (self-improving prompts) is risky.** | Unbounded, hard to demo. | Scoped down: post-run "retro" writes lessons to a memory file the next run loads. Visible, bounded, reversible. |
| 13 | **No success criteria, cost budget, or fallback.** | Demo-day risk. | See §8 (risks) and §9 (runbook). |

### Prior art (and how this is different)
ChatDev, MetaGPT, AutoGen GroupChat and CrewAI already do role-based multi-agent "software companies". Research on multi-agent debate (e.g., Du et al., 2023) shows that debate can improve answers. Roundtable is different in three ways:
1. **It is built from Copilot primitives.** The same agent files work in VS Code, Copilot CLI, the cloud agent and the SDK.
2. **It ends in real GitHub artifacts:** issues, PRs, Actions runs, code review and a deployed app.
3. **Disagreement is a tracked, auditable ledger, not just chat.**

---

## 2. Alignment with GitHub Copilot primitives (the reusable core)

The demo app is a thin orchestrator. **Everything about *who the agents are and how they behave* lives in standard Copilot customization files**, so it is reusable in any Copilot surface.

| Concept in plan.md | Copilot primitive | Location | Reusable where |
|---|---|---|---|
| Agent personalities (PM, API, UI, QA, Review, Mediator, Coder) | **Custom agents** (`*.agent.md`: name, description, tools, prompt) | `.github/agents/` | VS Code agent picker, CLI `/agent`, Copilot cloud agent, SDK `agents.directories` |
| Shared system prompt (team rules) | **Repository instructions** | `.github/copilot-instructions.md` + `.github/instructions/*.instructions.md` | All Copilot surfaces; SDK `instructions.directories` |
| Debate rules, MVP scoping, consensus, test plan, review checklist | **Agent skills** (`SKILL.md`) | `.github/skills/<name>/SKILL.md` | CLI, VS Code, cloud agent, SDK `skills.directories` |
| IRC channel actions (say, propose, object, vote) | **MCP server** (`roundtable-mcp`) | `packages/roundtable-mcp` | Any MCP host, so a human in VS Code or CLI can join the debate as a bot |
| Issue / PR / review operations | **GitHub MCP server** | `.mcp.json` / agent `mcp-servers` | All surfaces |
| Guardrails, moderation, audit relay | **Hooks** (`onUserPromptSubmitted`, `onPreToolUse`, `onPostToolUse`, `onSubagentStart`) | `.github/hooks/*.json` + SDK callbacks | CLI, cloud agent, SDK |
| Implementation | **Copilot cloud agent** (issue assignment with custom agent) + local SDK coding session | GitHub | Repo-native |
| Review phase | **Copilot code review** on the PR | GitHub | Repo-native |
| Build / Release | **GitHub Actions** + GitHub Pages | `.github/workflows/` | Repo-native |
| Packaging | **Copilot CLI plugin** (`plugin.json` with agents, skills, hooks, mcpServers) | `plugin/` | `copilot plugin install ./plugin` |
| Kickoff in the IDE | Prompt file `/roundtable` | `.github/prompts/roundtable.prompt.md` | VS Code |
| The live show | **Copilot SDK** (Node/TS): one session per agent, custom tools, streaming events, hooks | `apps/orchestrator` | Demo |

**Key reuse claim for the talk:** *"Every bot you just watched is a plain `.agent.md` file. You can install the same team in your own CLI with one command, or run `/agent qa-bot` in VS Code."*

---

## 3. Target architecture

```mermaid
flowchart LR
  subgraph Audience
    A1[Issue form<br/>idea submission]
    A2[Browser / IRC client<br/>watch + heckle]
  end
  subgraph Orchestrator["apps/orchestrator (Copilot SDK, Node/TS)"]
    FC[Floor control<br/>turn scheduler]
    LED[Position ledger<br/>deterministic consensus]
    S1[PM session]
    S2[API session]
    S3[UI session]
    S4[QA session]
    S5[Review session]
    S6[Mediator session]
    S7[Coder session<br/>git worktree]
    REL[GitHub event relay<br/>GitHubBot/BuildBot/ReleaseBot]
  end
  BUS[(Channel event bus)]
  UI[apps/web<br/>IRC-style UI + ledger board]
  IRC[(Optional Ergo IRC)]
  MCP[roundtable-mcp<br/>say/propose/object/vote]
  GH[(GitHub: issues, PRs,<br/>Actions, code review, Pages)]
  CA[Copilot cloud agent]

  A1 --> GH --> REL
  A2 <--> BUS
  S1 & S2 & S3 & S4 & S5 & S6 & S7 -->|tool calls| MCP --> BUS
  FC --> S1 & S2 & S3 & S4 & S5
  BUS --> LED --> FC
  BUS <--> UI
  BUS <--> IRC
  S7 -->|push, PR| GH
  GH --> CA --> GH
  REL --> BUS
```

**Design principles**
- **Files define behavior; code defines flow.** Personas, rules and guardrails live in `.github/`. The orchestrator only schedules turns, records state and relays events.
- **Independent minds.** Each agent has its own SDK session and context. It only sees the shared channel transcript plus its own evidence tools.
- **Structured speech.** Agents cannot write free text to the channel. They must call `say` / `propose` / `object` / `support` / `concede` / `vote`. The tool schemas enforce length and require a reason, so the ledger can be computed in code.
- **Real or replay.** Every bus event is recorded as JSONL. Replay mode re-emits a recorded run with original timing, for offline or fallback use.

---

## 4. The debate protocol (the "secret sauce", made deterministic)

### Channel tools (from `roundtable-mcp`)
| Tool | Args | Effect on ledger |
|---|---|---|
| `say` | `text (≤280 chars)`, `replyTo?` | none (color) |
| `propose` | `item`, `reason`, `evidence?` | adds scope item, status `contested` |
| `support` | `item`, `reason` | +1 weighted |
| `object` | `item`, `reason`, `evidence?` | −1 weighted; must not repeat a prior reason |
| `concede` | `item`, `toMessageId` | withdraws own objection, credits the convincing message |
| `vote` | `item`, `in \| out \| defer` | final ballot (consensus phase only) |

### Rules (skill: `debate-protocol`)
1. Every stance needs a reason in your specialty and, where possible, a citation (message id or `evidence/` file).
2. You may not restate an argument that has already been made (orchestrator dedupes by embedding similarity → rejects tool call with "already argued by X").
3. If a teammate presents evidence that defeats your reason, you must `concede`. Conceding gracefully is in character.
4. Max 3 sentences, ≤280 chars per message.

### Orchestrator flow
1. **Opening (parallel draft, serialized speak):** all 5 personas draft their opening in parallel. The orchestrator streams them one at a time with typing indicators.
2. **Debate rounds (max 3):** each round, the floor goes to the 2–3 agents with the strongest open objections or the newest challenges. Any agent can be "@mentioned" in to answer.
3. **Convergence:** an item is *decided* when its net weighted score ≥ threshold and no unanswered objection remains, or when MediatorBot calls a vote after the round budget is spent.
4. **Tie-break:** MediatorBot (with the `consensus` skill) writes the decision with an explicit rationale. Role weights apply: e.g., QA has a veto on untestable items and Review has a veto on unjustified complexity.
5. **Output:** a decision record (ADR-style markdown) plus a list of MVP items and deferred items.

### The position-ledger board (side panel)
Live table: scope item → status (in / out / deferred / contested) → for/against avatars → key quote. This is the visual the audience will remember: you can *see* the team change its mind.

---

## 5. Agent roster

| Agent | Kind | Model (configurable) | Tools | Skills |
|---|---|---|---|---|
| `pm-bot` | LLM persona | `auto` (overridable per agent to showcase model diversity) | roundtable-mcp, read `evidence/` | `debate-protocol`, `mvp-scoping` |
| `api-bot` | LLM persona | " | roundtable-mcp, read repo | `debate-protocol` |
| `ui-bot` | LLM persona | " | roundtable-mcp, read repo | `debate-protocol`, `a11y-checklist` |
| `qa-bot` | LLM persona | " | roundtable-mcp, read repo, run tests | `debate-protocol`, `test-plan` |
| `review-bot` | LLM persona | " | roundtable-mcp, read repo, GitHub PR read | `debate-protocol`, `review-checklist` |
| `mediator-bot` | Hybrid (code decides, LLM narrates) | " | roundtable-mcp, GitHub issues write | `consensus`, `task-breakdown` |
| `coder-bot` | LLM coding session (worktree) | " | view/edit/bash, GitHub | `mvp-implementation` |
| GitHubBot / BuildBot / ReleaseBot | **Deterministic relays** | none | GitHub API polling/webhooks | — |

Persona files keep the original plan's *Goal / Traits / Typical behaviors / Failure mode* sections. The failure mode is written as a deliberate bias, e.g., "You tend to expand scope; push for one ambitious feature per debate".

---

## 6. Repository layout

```text
roundtable/
├─ .github/
│  ├─ copilot-instructions.md            # shared team rules (was "Shared System Prompt")
│  ├─ agents/
│  │  ├─ pm-bot.agent.md   api-bot.agent.md   ui-bot.agent.md
│  │  ├─ qa-bot.agent.md   review-bot.agent.md mediator-bot.agent.md
│  │  └─ coder-bot.agent.md
│  ├─ skills/
│  │  ├─ debate-protocol/SKILL.md   consensus/SKILL.md   mvp-scoping/SKILL.md
│  │  ├─ test-plan/SKILL.md         review-checklist/SKILL.md
│  │  ├─ a11y-checklist/SKILL.md    task-breakdown/SKILL.md
│  │  └─ mvp-implementation/SKILL.md
│  ├─ hooks/roundtable.json           # moderation, tool guardrails, audit relay
│  ├─ prompts/roundtable.prompt.md     # VS Code /roundtable kickoff
│  ├─ ISSUE_TEMPLATE/idea.yml         # audience idea submission form
│  └─ workflows/
│     ├─ ci.yml                       # lint + test generated app (BuildBot source)
│     └─ pages.yml                    # deploy generated app (ReleaseBot source)
├─ packages/
│  ├─ roundtable-mcp/                 # MCP server: say/propose/object/support/concede/vote
│  └─ ledger/                         # pure TS: position ledger + consensus rules (unit tested)
├─ apps/
│  ├─ orchestrator/                   # Copilot SDK host: sessions, floor control, relays, replay
│  └─ web/                            # IRC-style UI + ledger board + QR codes (Vite)
├─ evidence/                          # customer-feedback.md, analytics.json, effort-heuristics.md
├─ workspace/                         # target repo/worktree that CoderBot builds into
├─ recordings/                        # JSONL transcripts for replay mode
├─ plugin/plugin.json                 # packages agents + skills + hooks + MCP as a CLI plugin
└─ docs/demo-runbook.md
```

---

## 7. Build phases

Each phase ends in something demoable on its own.

### Phase 0: Foundations (½ day)
- Node/TS monorepo (pnpm workspaces), `@microsoft/copilot-sdk` (verify the current package name and version at build time), Vitest.
- Auth via `copilot login` or `GITHUB_TOKEN`. Create a customer-neutral public demo repo for the generated app.
- **Done when:** `pnpm dev` starts an SDK session that answers "hello".

### Phase 1: Personas as Copilot primitives (1 day)
- Write the 7 `.agent.md` files, `copilot-instructions.md`, and the skills `debate-protocol` and `mvp-scoping`.
- **Validate reuse first:** run `copilot --agent pm-bot` in the CLI and pick `qa-bot` in VS Code. They should already argue in character.
- **Done when:** each persona answers "Build a habit tracker" distinctly in the CLI.

### Phase 2: Channel and ledger (1–2 days)
- `packages/ledger`: pure functions for the stance → item state transitions, repeated-argument rejection, threshold and veto rules. Full unit tests.
- `packages/roundtable-mcp`: MCP server exposing the channel tools. It writes to the event bus (WebSocket) and returns ledger feedback to the caller (e.g., "rejected: already argued by api-bot").
- **Done when:** a scripted fake debate produces the correct ledger and decision.

### Phase 3: Orchestrator with the Copilot SDK (2 days)
- One `createSession` per persona with `agents.directories: [".github/agents"]`, `skills.directories`, `instructions.directories` and `mcpServers: { roundtable }`. Tools are restricted per agent (`tools:` in the frontmatter).
- Floor control: parallel `send` for drafts, serialized publish, round budget, and @mention routing.
- Hooks: `onUserPromptSubmitted` for moderation of audience input, `onPreToolUse` to deny destructive shell/git commands outside the worktree, and `onPostToolUse` to relay tool activity to the channel as `* qa-bot is running tests…`.
- JSONL recorder plus **replay mode** (`--replay recordings/habit-tracker.jsonl`).
- **Done when:** "Build a habit tracker" yields a 2–3 minute debate that converges with the ledger, both live and replayed.

### Phase 4: Web IRC UI (1–2 days)
- Retro IRC look: nick colors, timestamps, `/me` actions, typing indicators and a topic line showing the current phase.
- Right panel: **position-ledger board** with live status changes and a "minds changed" counter.
- Presenter controls: pick idea, `/heckle <text>`, skip round, force vote, replay toggle.
- QR code to the issue form, plus an optional read-only spectator URL.
- **Done when:** the full debate renders legibly on a 1080p projector at 2 m.

### Phase 5: Ship it — GitHub integration (2–3 days)
- MediatorBot creates an epic issue and one issue per MVP item (GitHub MCP) and posts the links.
- CoderBot runs an SDK coding session in a git worktree of the demo repo using the `mvp-implementation` skill. It pushes a branch and opens a PR. Its tool activity streams to the channel.
- **Parallel track:** one small issue (e.g., "Add empty-state illustration") is assigned to **Copilot cloud agent** with the `ui-bot` custom agent. Pre-stage a completed fallback PR.
- `ci.yml` runs tests; the relay posts `BuildBot: ✅ 8/8 tests passed` or ❌ with the failing test name.
- Request **Copilot code review** on the PR. The relay posts the review comments, then review-bot and qa-bot react *to the real comments* in character. CoderBot pushes a fix.
- `pages.yml` deploys; ReleaseBot posts the URL and a QR code.
- **Done when:** the idea goes to a deployed app end to end with a real PR, CI, review and Pages URL.

### Phase 6: Packaging and reuse (½ day)
- `plugin/plugin.json` bundles the agents, skills, hooks and MCP server. `copilot plugin install ./plugin` gives anyone the team.
- `/roundtable` prompt file for VS Code that starts a debate in the IDE using the same agents (no orchestrator needed, though it is less theatrical).
- **Done when:** a fresh machine can install the plugin and run a debate in the CLI.

### Phase 7: Rehearsal hardening (1–2 days)
- Record 3 golden runs (habit tracker, recipe app, finance dashboard) for replay.
- Optional retro/memory: after a run, MediatorBot appends "lessons" to `evidence/team-memory.md`, which the next run loads (the bounded version of the stretch goal).
- Optional Ergo IRC bridge (`docker compose up irc`) so attendees can `/join #roundtable` read-only.
- Timing pass: target ≤ 12 minutes total.

**Total: ~10–13 working days for one engineer.**

---

## 8. Risks and mitigations

| Risk | Mitigation |
|---|---|
| LLM latency or rate limits on stage | Parallel drafting, streaming, round caps, replay mode one keypress away |
| Bots agree too fast (boring) | Persona failure-mode biases; PM is *required* to propose one ambitious item; the evidence pack contains a real trade-off |
| Bots never agree | Round budget, the no-repeat rule, mandatory concession on evidence, Mediator vote with vetoes |
| Audience prompt injection or offensive input | Issue-form submission, `onUserPromptSubmitted` moderation, presenter approval |
| Cloud agent too slow | Local CoderBot is the primary path; cloud agent is a parallel side-track with a pre-staged PR |
| CI or Pages flakiness | Tiny generated app (Vite + vanilla/React, Vitest), pre-warmed Actions cache, a fallback recording of the deploy |
| Cost | ~6 sessions × short turns; token budget logged per run; model per agent configurable |
| Destructive tool use | `onPreToolUse` allowlist; CoderBot confined to the worktree; no force-push; branch protection on `main` |
| Customer or brand leakage | Customer-neutral names, sample data only |

---

## 9. Demo runbook (≈12 minutes)

1. **Cold open (30 s):** an IRC channel on screen with the topic `#roundtable | 0 decisions | 6 opinions`. Show the QR code: "Submit an app idea."
2. **Pick an idea (30 s):** the presenter selects an audience issue (or the default "habit tracker").
3. **Opening statements (1 min):** five personalities react; PM immediately proposes social sharing and streak leaderboards.
4. **The fight (3 min):** API: "Absolutely not." QA cites flaky-sync risk. Review demands evidence. PM cites `evidence/customer-feedback.md`. **The ledger board flips items live.**
5. **Heckle (1 min):** the presenter types `/heckle we need dark mode`. UI defends it; Review calls it polish; it gets deferred. Laughter.
6. **Decision (30 s):** Mediator posts the MVP and deferred list plus an ADR link. Issues #N appear as links.
7. **Build (3 min):** CoderBot streams real edits and opens PR #N. Cut to the cloud agent's side-track PR.
8. **CI and review (1.5 min):** BuildBot reports green. Copilot code review flags an a11y issue; ui-bot says "told you". A fix is pushed.
9. **Ship (30 s):** ReleaseBot posts the Pages URL and QR code. The audience opens the app on their phones.
10. **Reveal (30 s):** show `.github/agents/qa-bot.agent.md`. "This is the entire bot. `copilot plugin install` and it's your team."

**Fallbacks:** `R` = switch to replay at the current phase; pre-staged PR; recorded deploy.

---

## 10. Success criteria
- At least 2 scope items change status because of an argument (the "minds changed" counter is 2 or more) in at least 80% of rehearsal runs.
- The debate converges within 3 rounds in 100% of rehearsal runs.
- Idea → deployed URL in 12 minutes or less live (or seamlessly via replay).
- The same `.agent.md` files work unmodified in the CLI, VS Code and SDK (verified in Phase 1 and Phase 6).
- Zero unmoderated audience text reaches an agent.

## 11. Assumptions and open decisions
- **Language: Node/TypeScript.** The SDK bundles the runtime and pairs well with a web UI.
- **Default transport: web IRC-style UI.** Real IRC (Ergo) is optional for the "authentic" mode.
- **Model per agent: `auto` by default.** Per-agent overrides are a showcase option, not a requirement.
- **Generated app stack: Vite plus Vitest**, deployed to GitHub Pages. It is small, fast and has no backend (APIBot would approve).
- Experimental SDK surfaces (fleet RPC) are **not** relied on. Parallelism comes from independent sessions.
- The SDK package name and API should be re-verified against `github/copilot-sdk` docs at Phase 0, because the SDK is evolving quickly.
