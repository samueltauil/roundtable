# Multiple tables at once

Status: built. See [Multiple tables](../README.md#multiple-tables) in the README for usage.

roundtable used to run one table: one orchestrator, one channel (`#roundtable`), one seated squad, one board. This note records how several debates run at the same time, with the same squad or different ones.

## The idea: a table is a channel

IRC already has the right unit. Each table is its own channel (`#roundtable`, `#rt-billing`, `#rt-onboarding`), with its own task, squad, ledger, board and spec. The main table, `roundtable`, always exists and can't be closed; other names match `^[a-z0-9][a-z0-9-]{0,23}$`. Every command in a channel applies to that channel's table, so `!task`, `!squad`, `!stop` and `!ready` don't need a table argument. `!table` works from any table's channel, and `!marketplace` is global.

```text
!table new billing lean-trio@roundtable-squads   opens #rt-billing with lean-trio seated
!table list                                       tables, their squads and phases
!table close billing                              ends the debate there and parts the bots
```

## Same squad at two tables

IRC nicks are unique per server, so PMBot can't connect twice. It doesn't have to: one IRC connection can join many channels. So the bot pool shares one **connection** per nick, and each table gets its own **Copilot session** per seat. PMBot at `#rt-billing` and PMBot at `#rt-onboarding` are one nick in two channels, with two independent minds that don't hear each other's debates.

That reads naturally in the channel list ("PMBot is at two tables"), avoids nick suffixes like `PMBot2`, and keeps the persona the same everywhere.

## What changed

| Before | With tables |
|---|---|
| `main.ts` builds one `Roundtable` | a `Tables` map, channel → `Roundtable`; `#roundtable` is opened at start, as now |
| `IrcBot` joins `cfg.irc.channel` | `IrcBot.join(channel)` / `part(channel)`, and `say`, `topic`, `onMessage` take the channel |
| bot pool keyed by nick, sized to one squad | shared pool keyed by nick, reference-counted by the tables that seat it; a bot quits when no table needs it |
| `cfg.squad` is the one active squad | each table has its own squad; `squads.json` keeps the default for new tables |
| uninstall blocked if the squad is seated | blocked if it's seated at **any** table |
| `/state` streams one board | `/stream` carries `tables`, `state` (with `table`) and `closed` events; `/state` still streams the main table |
| web client follows one channel | table pills in the header (phase, squad, unread), `+ Table` and close; `?table=` keeps a tab on one table; `POST /api/say` takes a `channel` |
| `nextChangeNumber()` counts folders | it also never repeats a number it handed out in this process, so two specs finishing together can't get the same number |
| lessons written when a debate ends | still per agent, and lessons from two tables ending together are all kept |

## Limits

- **A table cap** (default 3 including the main table, `ROUNDTABLE_MAX_TABLES`). Every seat is a live Copilot session, so four tables of five agents is twenty sessions working at once. The cap keeps cost and rate limits predictable for a demo.
- **Lessons apply after a debate ends.** A lesson learned at one table shows up at the next debate anywhere, never in the middle of another table's debate, so a running debate stays reproducible.
- **Designing a squad (`!squad new`) runs at one table at a time.** It writes files and can seat the new squad; running two at once isn't worth the locking.

## Channel modes

So any IRC client shows who's at the table and who's watching:

- Every agent sets bot mode `+B`.
- MediatorBot is channel operator, sets `+nt` (only it changes the topic) and registers the channel with ChanServ on the local Ergo server. Its account password is generated into `.roundtable/mediator.secret` (git-ignored).
- Seated squad members get voice (`+v`); the web client shows them as at the table and everyone else as watching.
- People stay unvoiced but can always talk: no `+m`, because heckling is part of the design.

## Open questions

- Should a person be able to move a debate to another table, or is closing and reopening enough?
- Do we want one shared "lobby" board that shows every table's phase at a glance, or is the switcher enough?
