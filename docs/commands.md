# Commands

Every channel command, as listed by `!help`. Back to the [README](../README.md).

Commands apply to the table of the channel you type them in (see [tables](tables.md)). Anything else you say during a debate is heard by that table's squad; mention a bot by nick to get its attention.

## Tasks

| Command | What it does |
|---|---|
| `!task <idea>` | Start a debate on a free-text task |
| `!issue owner/repo#123` | Start a debate on a GitHub issue (title, body, labels and recent comments) |
| `!status` | Show the ledger |
| `!stop` | End the debate and call the vote |

## Spec gate

| Command | What it does |
|---|---|
| `!ready [reason]` | Open the Ready to build gate for the last spec (people only) |
| `!notready <reason>` | Keep the gate closed and say what blocks it |
| `!publish` | Post the last decision and spec as a comment on its issue |

## Squads

| Command | What it does |
|---|---|
| `!squad` | List installed squads |
| `!squad <name>` | Switch this table's squad between debates (a marketplace plugin name installs it first) |
| `!squad <plugin>@<marketplace>` | Install a squad from a marketplace and seat it |
| `!squad owner/repo [a,b]` | Seat a repository's own Copilot custom agents, optionally picking them by name |
| `!squad new <description>` | Let Copilot design a new squad. Plain "create a squad with ..." also works when no debate is running |
| `!marketplace` | List every plugin in every marketplace |
| `!marketplace add <source>` | Add a marketplace: `owner/repo`, `owner/repo#ref` or a local folder |
| `!marketplace refresh [name\|all]` | Re-read one catalog, or all of them |
| `!marketplace remove <name>` | Remove a marketplace and uninstall its squads |

See [squads](squads.md) for details.

## Tables

| Command | What it does |
|---|---|
| `!table new <name> [squad]` | Open another table in `#rt-<name>`, with the default squad or the one you name |
| `!table list` | List open tables, their squads and phases |
| `!table close <name>` | End the debate at that table and close it (not the main table) |

## Temperaments

| Command | What it does |
|---|---|
| `!temper` | List the temperament catalog and which seats at this table have one |
| `!temper <nick> <name>` | Give a seat at this table one temperament from the catalog; `none` clears it. Applies from the next debate |

A temperament belongs to one seat at one table, so the same squad can argue differently at two tables. They are saved per table and squad in `.roundtable/temperaments.json`, so they survive restarts and come back when the table seats that squad again. Each run records them in its `run.json`. Curate the catalog in the web client's **Settings > Temperament**.

## Lessons

| Command | What it does |
|---|---|
| `!lessons [nick]` | Show what the squad, or one agent, has learned |
| `!forget <nick> [n\|all]` | Drop one lesson by number, or all of an agent's lessons |

## Help

| Command | What it does |
|---|---|
| `!help` | List the commands |
