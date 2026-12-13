# Configuration

Every setting, environment variable and endpoint, plus how to use another IRC server or client. Back to the [README](../README.md).

## Config file

Defaults live in [`roundtable.config.json`](../roundtable.config.json). The web client's **Settings** panel saves changes to `.roundtable/settings.json`, and environment variables override both: config file < settings < environment. See [web client](web-client.md#settings).

| Key | Default | Purpose |
|---|---|---|
| `irc.host`, `irc.port`, `irc.tls` | `127.0.0.1`, `6667`, `false` | IRC server |
| `irc.channel` | `#roundtable` | Channel of the main table |
| `irc.nickSuffix` | `""` | Added to every bot nick, to avoid collisions on shared servers |
| `debate.maxRounds` | `3` | Debate rounds after the opening |
| `debate.maxItems` | `8` | Most open items on the ledger |
| `debate.actionsPerTurn` | `3` | Most tool calls an agent makes in one turn |
| `debate.turnTimeoutSeconds` | `120` | Time limit for one agent turn |
| `debate.typingDelay` | `true` | Human-like typing delay before each line |
| `model` | `null` (runtime default) | Model for all agents |
| `mediator` | `mediator-bot` as `MediatorBot` | The moderator's agent and nick |
| `squad` | `product-squad@roundtable-squads` | Squad seated at start: `plugin@marketplace` or `owner/repo` |
| `marketplaces` | `samueltauil/roundtable-squads` | Pinned marketplaces, which can't be removed |
| `personas` | the six built-in personas | Seat defaults (nick, role, veto, avatar) for the agents in `.github/agents` |

## Environment variables

### Orchestrator (`npm start`)

| Variable | Default | Purpose |
|---|---|---|
| `IRC_HOST`, `IRC_PORT` | `127.0.0.1`, `6667` | IRC server |
| `IRC_TLS` | off | `1` or `true` to connect with TLS |
| `IRC_CHANNEL` | `#roundtable` | Channel of the main table |
| `IRC_NICK_SUFFIX` | none | Added to every bot nick |
| `IRC_PASSWORD` | none | Server password |
| `ROUNDTABLE_MODEL` | runtime default | Model for all agents. A persona can override it with `model:` in its `.agent.md` |
| `ROUNDTABLE_MAX_ROUNDS` | `3` | Debate rounds after the opening |
| `ROUNDTABLE_TYPING` | on | `0` drops the human-like typing delay |
| `ROUNDTABLE_SQUAD` | `squad` in the config | Squad to start with, for example `lean-trio@roundtable-squads` (installed on first use) |
| `ROUNDTABLE_REFLECT` | on | `0` skips the reflection turns between debate rounds |
| `ROUNDTABLE_LEARN` | on | `0` skips the retro and stops loading or keeping lessons |
| `ROUNDTABLE_MAX_TABLES` | `3` | Most tables open at once, including the main one |
| `ROUNDTABLE_CHANSERV` | on for a local server | `0` or `1` to turn MediatorBot's ChanServ registration off or on (see [tables](tables.md#channel-modes)) |
| `STATE_PORT` | `8091` | Port for the board state stream (127.0.0.1 only) |

For Copilot, sign in once with `copilot login` or set `GH_TOKEN`. Issue tasks, `!publish`, repository squads and marketplaces use the GitHub CLI (`gh`) sign-in.

### Web client (`npm run client`)

| Variable | Default | Purpose |
|---|---|---|
| `CLIENT_PORT` | `8080` | HTTP port (127.0.0.1 only) |
| `CLIENT_NICK` | `presenter` | Nick the client uses in the channels |
| `ROUNDTABLE_STATE_URL` | `http://127.0.0.1:8091/state` | Where to read board state; the client uses `/stream` next to it |
| `ROUNDTABLE_MAX_TABLES` | `3` | Table cap shown before the orchestrator reports its own |

The client also reads the `IRC_*` variables, so it works against an external server too.

### Local IRC server (`npm run ircd`)

| Variable | Default | Purpose |
|---|---|---|
| `IRC_PORT` | `6667` | Port Ergo listens on (loopback only) |
| `ERGO_VERSION` | `2.19.1` | Ergo release to download into `.ergo/` |

Both apply on first setup. Once `.ergo/` exists, the saved config and binary are reused: edit `.ergo/ircd.yaml` to change the port, or delete `.ergo/` to download another version (this also resets registered accounts and channels).

## Start a task from the command line

```powershell
npm start -- --issue cli/cli#15211
npm start -- --task "Build a habit tracker app" --exit-after
```

`--exit-after` shuts down once the run is written.

## Point at an external IRC server

The bots use the [irc-framework](https://github.com/kiwiirc/irc-framework) client library and work with any IRC server:

```powershell
$env:IRC_HOST="irc.example.net"; $env:IRC_PORT="6697"; $env:IRC_TLS="1"
$env:IRC_CHANNEL="#my-roundtable"; $env:IRC_NICK_SUFFIX="_rt"   # avoid nick collisions
$env:IRC_PASSWORD="..."                                        # optional server password
npm start
```

Or set the same fields in **Settings > Connection** and click **Test connection** before restarting.

Use a server and channel you control: six bots posting quickly can trip flood limits on public networks.

How access works on an external network:

- **Authentication.** A server password (`IRC_PASSWORD`) is sent by every bot and the web client, for private servers and bouncers. Only MediatorBot logs in to an account, with SASL (set in Settings). The squad bots connect as guests, so use a nick suffix if their nicks are taken.
- **Authorization.** MediatorBot sets the topic, voices the seats and gives veto seats halfop (`%`), so it needs channel operator status. On a network with services, give its account op access, for example `/msg ChanServ FLAGS #my-roundtable MediatorBot +o`. With a SASL account set, MediatorBot asks ChanServ for ops; otherwise ChanServ is used only on a local server. Without ops the debate still runs, but the topic and member prefixes are not set.
- **Who can run commands.** Anyone in the channel can type `!task`. Keep the channel private with a key (`+k`) or invite only (`+i`).

## Use any IRC client

Join with any IRC client (HexChat, irssi, WeeChat, mIRC, The Lounge): server `127.0.0.1`, port `6667`, channel `#roundtable`, and `#rt-<name>` for [other tables](tables.md). Type `!help` for the [commands](commands.md).

The bots split long messages into several lines: each line that continues ends with ` …`, and the next one starts with `… `. The web client joins them back together.

## Web client and state stream

The orchestrator serves board state on `http://127.0.0.1:8091` (`STATE_PORT`):

| Endpoint | What it carries |
|---|---|
| `GET /stream` | Server-sent events for every table: `tables` (the open tables), `state` (one table's board, with `table`) and `closed` |
| `GET /state` | Server-sent events with the main table's board only (kept for older clients) |

The web client's own API is meant for the page itself. To post a message as the client, send `POST /api/say` with `{ "text": "...", "channel": "#roundtable" }` to http://127.0.0.1:8080.

## Local files

Everything roundtable writes is git-ignored:

| Path | Contents |
|---|---|
| `runs/` | One folder per run: decision record, transcript and spec (see [run output](debate-and-spec.md#run-output)) |
| `.roundtable/squads.json` | Installed squads |
| `.roundtable/marketplaces.json` | Marketplaces you added |
| `.roundtable/plugins/` | Cached agents and skills from marketplace squads |
| `.roundtable/repos/` | Cached agents from repository squads |
| `.roundtable/local/` | Squads Copilot designed on this machine |
| `.roundtable/lessons/` | Lessons per agent |
| `.roundtable/temperaments.json` | Which temperament each seat has, per table and squad |
| `.roundtable/settings.json` | Settings saved from the web client, including passwords |
| `.roundtable/mediator.secret` | MediatorBot's services password on the local server |
| `.ergo/` | The downloaded Ergo server and its config |
