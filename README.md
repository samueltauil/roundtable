<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/roundtable-wordmark-dark.svg">
    <img alt="roundtable" src="assets/roundtable-wordmark-light.svg" width="420">
  </picture>
</p>

# roundtable

A squad of GitHub Copilot agents that sits in a real IRC channel, takes a real task or GitHub issue, **argues its way to an agreed MVP with owners**, then **writes it up as an OpenSpec change with Gherkin scenarios** for a person to approve. You can join the channel with any IRC client and interrupt them.

[![A real debate, sped up: the squad proposes, answers each other by nick, drops ideas, agrees an MVP and writes the spec](docs/images/demo.gif)](docs/images/demo.mp4)

A real run on "Book meeting rooms from Slack with a /room command", 3 minutes 45 seconds of debate shown about 4.5× faster. [Watch the MP4](docs/images/demo.mp4) for a sharper version at 3× speed.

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

1. **You give it a task**: a free-text idea or a GitHub issue, from the web client or any IRC client.
2. **The squad debates.** Each bot is its own Copilot SDK session with its own persona, and it can only act through tools (`propose`, `support`, `object`, `concede`, `vote`, ...) that become IRC lines. Anything you type is heard, so you can heckle.
3. **Code decides, not the model.** A tested [ledger](src/ledger.ts) tracks every position. Items need a majority and no open objection, veto holders can block, and whatever is still contested goes to a vote.
4. **MediatorBot writes the decision**: the MVP, what was dropped, and an owner with a first step for each item.
5. **Owners write the spec**: an [OpenSpec](https://github.com/Fission-AI/OpenSpec) change with Gherkin scenarios, checked with `openspec validate --strict`.
6. **A person opens the gate.** Bots can't mark the spec Ready to build; only a person can.

![The spec view: lessons the squad kept, the readiness recommendation and the Ready to build gate](docs/images/spec.png)

Squads are Copilot plugins installed from a marketplace (the default is [samueltauil/roundtable-squads](https://github.com/samueltauil/roundtable-squads)), and Copilot can design a new one from a sentence. Several debates can run at once, one per table (IRC channel).

## Quick start

You need:

- Node.js 22.13 or later
- A GitHub account with Copilot: sign in once with `copilot login`, or set `GH_TOKEN`
- The GitHub CLI (`gh`), signed in, for issue tasks and installing squads

```powershell
npm install
npm run ircd      # terminal 1: downloads Ergo once, serves 127.0.0.1:6667 (loopback only)
npm start         # terminal 2: bots join #roundtable and wait for a task
npm run client    # terminal 3: web client at http://127.0.0.1:8080
```

Open http://127.0.0.1:8080, describe an idea (or paste `owner/repo#123`) and click **Start debate**. Or type it in the channel:

```text
!task Build a habit tracker app
!issue cli/cli#15211
```

When the debate ends, review the spec on the board and click **Ready to build** or **Not ready**. Each run is saved in `runs/<timestamp>-<slug>/`.

## Commands

The most-used channel commands. Type `!help` for the rest, or see the [command reference](docs/commands.md).

| Command | What it does |
|---|---|
| `!task <idea>` | Debate a free-text task |
| `!issue owner/repo#123` | Debate a GitHub issue |
| `!stop` | Stop debating and call the vote |
| `!ready [reason]` / `!notready <reason>` | Decide the Ready to build gate |
| `!publish` | Post the decision and spec to the source issue |
| `!squad [name]` | List squads, or switch this table's squad |
| `!squad new <description>` | Ask Copilot to design a new squad |
| `!table new <name> [squad]` | Open another table in `#rt-<name>` |

## Learn more

- [Squads](docs/squads.md): pick, install, design and share squads; marketplaces, seating plans and repository squads.
- [Debate and spec](docs/debate-and-spec.md): how a debate runs, voting, reflection and lessons, and the OpenSpec output.
- [Web client](docs/web-client.md): the board, chat, tables and start screen.
- [Tables](docs/tables.md): running several debates at once, and IRC channel modes.
- [Commands](docs/commands.md): every channel command.
- [Configuration](docs/configuration.md): settings, environment variables, external IRC servers and clients, and endpoints.
- [Copilot primitives](docs/copilot-primitives.md): the agents, skills and instructions behind roundtable, and where else they work.
- [Design notes](docs/design/implementation-plan.md): the original plans, kept for history.

## Tests

```powershell
npm test          # ledger, reflection and lessons, tables, squads, spec rendering, and real openspec --strict and Gherkin checks
npm run typecheck
```

## License

[MIT](LICENSE)