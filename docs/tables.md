# Tables

How to run several debates at once, and how channel modes show who's at each table. Back to the [README](../README.md).

## A table is a channel

![Two tables in the web client: the main table and Lean trio at #rt-mobile](images/tables.png)

Each table is its own IRC channel with its own task, squad, ledger, board and spec. The main table, `roundtable` in `#roundtable`, always exists and can't be closed. Other tables live in `#rt-<name>`, where the name is lowercase letters, digits and dashes, up to 24 characters.

From any table's channel:

```text
!table new billing lean-trio@roundtable-squads   open #rt-billing with lean-trio seated (default squad if omitted)
!table list                                       the open tables, their squads and phases
!table close billing                              end the debate there and close the table
```

Every other command applies to the table of the channel you type it in, so `!task`, `!squad`, `!stop` and `!ready` need no table argument. `!marketplace` is global. In the web client, the table pills in the header do the same (see [web client](web-client.md#tables)).

## Same squad at two tables

IRC nicks are unique per server, so PMBot can't connect twice. It doesn't need to: each bot nick keeps one IRC connection and joins several channels, while every table gets its own Copilot session per seat. PMBot in `#rt-billing` and PMBot in `#roundtable` are one nick in two channels, with two independent minds that don't hear each other's debates. A bot quits when no table seats it any more.

Spec change numbers are shared across tables, so two specs finishing together never get the same number.

## Limits

- **A table cap.** At most `ROUNDTABLE_MAX_TABLES` tables are open (default 3, including the main one), because every seat is a live Copilot session: four tables of five agents is twenty sessions working at once.
- **Lessons apply after a debate ends.** A lesson learned at one table shows up at the next debate anywhere, never in the middle of another table's debate. Lessons from two tables ending together are all kept.
- **One squad design at a time.** `!squad new` writes files and can seat the new squad, so it runs at one table at a time.
- **No squad uninstall while seated.** A squad seated at any table can't be uninstalled.

## Channel modes

Channel modes show who's who in any IRC client:

- Every agent sets bot mode `+B`.
- MediatorBot is channel operator and sets `+nt`, so only it changes the topic. The topic shows the current phase.
- On the local Ergo server, MediatorBot also registers each table channel with ChanServ, so it gets ops back even when a person joined first. Its account password is generated into `.roundtable/mediator.secret` (git-ignored). This is on for `127.0.0.1`, `localhost` and `::1`; set `ROUNDTABLE_CHANSERV` to override (see [configuration](configuration.md#orchestrator-npm-start)).
- Seated squad members get voice (`+v`), so voiced nicks are at the table and the rest are watching. Seats that hold a veto also get halfop (`+h`), so any IRC client shows them as `%`.
- People stay unvoiced but can always talk. The channel is never moderated (`+m`), because heckling is part of the design.

## Open questions

- Should a person be able to move a debate to another table, or is closing and reopening enough?
- Do we want one shared "lobby" board that shows every table's phase at a glance, or is the switcher enough?
