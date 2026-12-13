<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/roundtable-wordmark-dark.svg">
    <img alt="roundtable" src="assets/roundtable-wordmark-light.svg" width="420">
  </picture>
</p>

# roundtable

A squad of GitHub Copilot agents that sits in a real IRC channel, takes a real task or GitHub issue, **argues its way to an agreed MVP with owners**, then **writes it up as an OpenSpec change with Gherkin scenarios** for a person to approve. You can join the channel with any IRC client and interrupt them.

[![Highlights from the demo: an agent card, temperaments, a live debate in IRC and the human gate](docs/images/demo.gif)](docs/images/demo.mp4)

A real run on "Let the team book desks for hybrid office days". The GIF shows highlights; [watch the MP4](docs/images/demo.mp4) for the full cut with captions, under two minutes: squads and agent cards, temperaments, the live debate (about two and a half minutes, shown up to 14× faster), the decision, the spec and the human gate, and Settings.

Full transcript and decision record from an earlier run on cli/cli#15211: [`examples/cli-cli-15211`](examples/cli-cli-15211/decision.md).

## How it works

1. **You give it a task**: a free-text idea or a GitHub issue, from the web client or any IRC client.
2. **The squad debates.** Each bot is its own Copilot SDK session with its own persona, and it can only act through tools (`propose`, `support`, `object`, `concede`, `vote`, ...) that become IRC lines. Anything you type is heard, so you can heckle.
3. **Code decides, not the model.** A tested [ledger](src/ledger.ts) tracks every position. Items need a majority and no open objection, veto holders can block, and whatever is still contested goes to a vote.
4. **MediatorBot writes the decision**: the MVP, what was dropped, and an owner with a first step for each item.
5. **Owners write the spec**: an [OpenSpec](https://github.com/Fission-AI/OpenSpec) change with Gherkin scenarios, checked with `openspec validate --strict`.
6. **A person opens the gate.** Bots can't mark the spec Ready to build; only a person can.

![The spec view: lessons the squad kept, the readiness recommendation and the Ready to build gate](docs/images/spec.png)

Squads are Copilot plugins installed from a marketplace (the default is [samueltauil/roundtable-squads](https://github.com/samueltauil/roundtable-squads)), and Copilot can design a new one from a sentence. Click any seat to read its agent card, give a seat a temperament (a curious QA, a PM who validates) at one table without touching the plugin, and point the squad at any IRC server from Settings, with a Test connection button. Several debates can run at once, one per table (IRC channel).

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