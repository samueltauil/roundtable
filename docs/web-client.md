# Web client

A guide to the local web client: the board, the chat, tables, agent cards, settings and the start screen. Back to the [README](../README.md).

Start it with `npm run client` and open http://127.0.0.1:8080. The chat needs only a running IRC server; the board needs the orchestrator (`npm start`) too. Ports and endpoints are listed in [configuration](configuration.md#web-client-and-state-stream).

## Layout

The board takes most of the screen and shows where each idea stands. The chat sits in a readable column on the right, with bigger text and no join/leave noise. Drag the edge between them to resize the chat (double-click it to reset), or switch the header from **Board + chat** to **Chat only** to hide the board, for example when presenting.

## Start screen

Before a debate, the board shows:

![Start screen with the task box and squad cards](images/start.png)

- **The task box.** Describe an idea, or switch to **Use a GitHub issue** and paste `owner/repo#123` or an issue URL, then click **Start debate**.
- **Squad cards**, grouped by marketplace. Installed squads list their seats as IRC nicks: `%` votes and can veto, `+` votes. Picking a card shows a seat line with **Undo**; nothing is installed or seated until you click **Start debate**. Groups collapse, and the app remembers which ones you closed.
- **Load repo squad**, to seat a repository's own custom agents, and **Build squad**, to ask Copilot for a new squad. While Copilot builds a squad, the board shows each member as it's added. See [squads](squads.md).

## The board

![The board during a debate, with ideas grouped by status](images/debate.png)

- **Steps across the top**: Opening, Debate, Vote, Decision, Spec and the Ready to build gate. Vote shows as skipped when the squad agreed on everything without one.
- **A summary line**: ideas in the MVP, still debating, later and dropped, plus how many minds changed.
- **One row per idea**, grouped into Debating, In the MVP, Later and Dropped. Each row has the title, a plain sentence about where it stands ("2 of 3 backers · 1 against", "Voted out, 4 to 1"), a status pill, and an avatar per squad member ringed by their stance: green for, red against, glowing red veto, orange changed mind, dashed no stance, with IN/OUT/LTR during a vote.
- **Click any idea**, including dropped ones, to see the whole argument: every point for and against (with round, proposer and veto marked), **Points taken** (each change of mind and the argument that most likely caused it), **Weighed and held**, and each vote with its reason.
- **The plan**: once MediatorBot decides, a summary and one row per owner with their first step.

![An expanded idea: points for and against, and a mind changed by ReviewBot's argument](images/argument.png)

![The plan under How we decided, with an owner and first step for each MVP item](images/decision.png)

### Spec view

When the spec phase starts, the board switches to **Spec**, and the debate stays under **How we decided**. At the top is the gate: the readiness recommendation and the **Ready to build** / **Not ready** buttons. Below it are the validation checks, one card per requirement (the `MUST` rule plus its GIVEN/WHEN/THEN scenarios, with edge cases marked), open questions, non-goals and the Gherkin feature. See [debate and spec](debate-and-spec.md#from-decision-to-spec).

![The spec view with the Ready to build gate](images/spec.png)

## Chat

Each message is tagged with its action (proposes, for, against, veto, changed mind, vote, requirement, scenario, edge case, question). Item and requirement IDs are clickable and jump to their card, and the decision is highlighted. A line that answers someone (`QABot: ...` on IRC) shows **↩ replying to QABot**; click it to jump to and highlight the message it answers.

Choose **Ask a seat** to insert a nick (`QABot: what would make you drop that?`) or **Ask the squad** to insert `all:` and let one seat answer. Type your question and press **Send**. You can also type the prefix yourself. No `!task` is needed. Plain chat adds context during a debate without requesting a reply; `/me` works too.

The line above the controls shows who's answering and who's queued, including repeated questions for the same seat. The counter includes the prefix and measures UTF-8 bytes (some characters use more than one). Over 400 bytes, shorten the message before sending. If sending fails, the draft stays in that table's message box.

The header buttons cover the common actions:

- **New task** starts from an idea or a GitHub issue.
- **Stop debate and vote** sends `!stop`.
- **Post decision to issue** sends `!publish`.

Reloading the page replays the last 1,000 chat lines and the current board.

## Tables

The pills in the header switch between [tables](tables.md). Each pill shows a phase dot, the squad and an unread count. **+ Table** asks for a name and which squad sits there; nothing is preselected, and the list is reloaded from your marketplaces each time it opens, with installed squads first (disabled at the cap). Tables other than the main one have a close button that asks first. The board, chat, members, start and stop buttons and the gate all follow the selected table. Add `?table=<name>` to the URL to keep a browser tab on one table.

![Two tables in the header: #roundtable and a new table, mobile, where Lean trio waits for a task in #rt-mobile](images/tables.png)

## Members

Click any seat on a squad card (or focus it and press Enter) to open its agent card: role, whether it can veto, its spec duty, its temperament at the table you're looking at, the squad's brief, its model, its latest lessons and the full `.agent.md` profile, with the plugin it comes from.

![QABot's agent card: seat, spec duty, temperament, model, lessons and the start of its profile](images/agent.png)

The chat header lists the channel's members with their IRC prefixes, the same ones the cards use: `@MediatorBot` moderates, `%` marks seats that can veto and `+` the other seats. Everyone else is counted as "watching"; hover the count to see who.

## Settings

The **Settings** button in the header opens a panel with three tabs. Everything is saved to `.roundtable/settings.json` (git-ignored). A field set by an environment variable is shown locked, with the variable's name.

- **Connection**: server, port, TLS, main channel, nick suffix, a server password and MediatorBot's SASL account. **Test connection** connects with a throwaway nick and reports each step: the socket and TLS, registration, the SASL login, joining the channel and whether the server has the `%` prefix for veto seats. Connection changes apply after restarting `npm start` and `npm run client`; the panel says when a restart is needed.
- **Temperament**: the catalog of temperaments, each a short name and a one-line description in the second person ("You ask what happens if..."). It starts with a dozen (Curious, Validates, No late-Friday changes and more); add, edit or remove them, or restore the starter set.
- **Debate**: model, rounds, reflection, lessons and the typing delay.

![Settings with the Connection tab and the result of Test connection](images/settings.png)

To give a seat a temperament, open **Temperaments** on the squad line under the task box. Each seat gets one from the catalog, at the table you're looking at only. If you've picked a different squad, the choices are sent right after it is seated. The channel's member list shows a seat's temperament on hover. The same works in IRC with `!temper <nick> <name>`. See [squads](squads.md#squads-as-plugins) for how this layers on the agent's profile.

![Temperaments under the task box, one per seat, confirmed in the channel](images/temperaments.png)

## Squads panel

The **Squads** button in the header opens the panel for installing, seating and sharing squads, with **Squads**, **Local squads** and **Marketplaces** tabs. See [squads](squads.md#marketplaces).

![The Squads panel listing squads from the roundtable-squads marketplace](images/squads.png)
