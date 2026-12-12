# Multiple tables at once

Status: design, not built yet.

Today roundtable runs one table: one orchestrator, one channel (`#roundtable`), one seated squad, one board. This note is about running several debates at the same time, with the same squad or different ones.

## The idea: a table is a channel

IRC already has the right unit. Each table is its own channel (`#roundtable`, `#rt-billing`, `#rt-onboarding`), with its own task, squad, ledger, board and spec. You open a table by joining a channel and close it by leaving. Every command in a channel applies to that channel's table, so `!task`, `!squad`, `!stop` and `!ready` don't need a table argument.

```text
!table new billing lean-trio@roundtable-squads   opens #rt-billing with lean-trio seated
!table list                                       tables, their squads and phases
!table close billing                              ends the debate there and parts the bots
```

## Same squad at two tables

IRC nicks are unique per server, so PMBot can't connect twice. It doesn't have to: one IRC connection can join many channels. So the bot pool shares one **connection** per nick, and each table gets its own **Copilot session** per seat. PMBot at `#rt-billing` and PMBot at `#rt-onboarding` are one nick in two channels, with two independent minds that don't hear each other's debates.

That reads naturally in the channel list ("PMBot is at two tables"), avoids nick suffixes like `PMBot2`, and keeps the persona the same everywhere.

## What changes

| Today | With tables |
|---|---|
| `main.ts` builds one `Roundtable` | a `Tables` map, channel → `Roundtable`; `#roundtable` is opened at start, as now |
| `IrcBot` joins `cfg.irc.channel` | `IrcBot.join(channel)` / `part(channel)`, and `say`, `topic`, `onMessage` take the channel |
| bot pool keyed by nick, sized to one squad | shared pool keyed by nick, reference-counted by the tables that seat it; a bot quits when no table needs it |
| `cfg.squad` is the one active squad | each table has its own squad; `squads.json` keeps the default for new tables |
| uninstall blocked if the squad is seated | blocked if it's seated at **any** table |
| `/state` streams one board | `/state?table=billing`; `/tables` lists them |
| web client follows one channel | a table switcher in the header; the URL carries `?table=` so a tab can stay on one table |
| `nextChangeNumber()` counts folders | a single counter in the orchestrator, so two specs finishing together can't get the same number |
| lessons written when a debate ends | still per agent, but writes are queued so two tables ending together don't overwrite each other |

## Limits worth having

- **A table cap** (default 3, `ROUNDTABLE_MAX_TABLES`). Every seat is a live Copilot session, so four tables of five agents is twenty sessions working at once. The cap keeps cost and rate limits predictable for a demo.
- **Lessons apply after a debate ends.** A lesson learned at one table shows up at the next debate anywhere, never in the middle of another table's debate, so a running debate stays reproducible.
- **Designing a squad is one at a time.** It writes files and can seat the new squad; running two at once isn't worth the locking.

## Build order

1. Make `IrcBot` multi-channel and route every message by channel, with one table on `#roundtable`. Nothing visible changes, which proves the refactor.
2. Add the `Tables` map and the `!table` commands; give each table its own squad and the shared, reference-counted bot pool.
3. Per-table board state and the table switcher in the web client.
4. The cap, the shared change-number counter and queued lesson writes, plus tests for two tables running the same squad.

## Open questions

- Should a person be able to move a debate to another table, or is closing and reopening enough?
- Do we want one shared "lobby" board that shows every table's phase at a glance, or is the switcher enough?
