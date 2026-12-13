# Squads

How to pick, install, design and share the squad of agents that debates a task. Back to the [README](../README.md).

A **squad** is the group of agents seated at a table. Each squad ships as a Copilot plugin, and plugins are shared through marketplaces; "plugin" and "marketplace" only describe how squads are packaged and distributed.

- [Pick a squad](#pick-a-squad)
- [Squads as plugins](#squads-as-plugins)
- [Marketplaces](#marketplaces)
- [Bring a repository's own squad](#bring-a-repositorys-own-squad)
- [Design a squad with Copilot](#design-a-squad-with-copilot)
- [Keep or share a designed squad](#keep-or-share-a-designed-squad)

## Pick a squad

Squads aren't stored in this repo. The default marketplace is [samueltauil/roundtable-squads](https://github.com/samueltauil/roundtable-squads), and on first start roundtable installs `product-squad` from it and seats it. At the time of writing the marketplace offers:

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
| `docs-polish-crew` | PMBot, UIBot, ReviewBot, QABot, DocsBot | Documentation content, design and organization; ReviewBot holds the veto |

Switch the table's squad with `!squad <name>` (for example `!squad lean-trio`), or pick a card on the web client's start screen. A squad is only seated between debates. To start with a different squad, set `ROUNDTABLE_SQUAD` (see [configuration](configuration.md)).

If the marketplace can't be reached on first start (offline, or `gh` isn't signed in), roundtable seats a built-in starter trio (PMBot, APIBot, ReviewBot) so the demo still runs.

The built-in personas (PMBot, APIBot, UIBot, QABot, ReviewBot, SecBot) live in [`.github/agents`](../.github/agents) and are listed under `personas` in `roundtable.config.json`. Any squad can seat them by name, though squads in the `roundtable-squads` marketplace must bundle every agent they seat. MediatorBot sits at every table and is not part of a squad.

## Squads as plugins

A squad plugin's custom agents are the members who take the seats. Its skills are the squad's shared skills: every member gets them in its prompt and is asked to apply them and cite them by name. Because it's a normal Copilot plugin, the same package also installs in Copilot CLI: `copilot plugin marketplace add samueltauil/roundtable-squads`, then `copilot plugin install platform-reliability@roundtable-squads`.

```text
plugins/platform-reliability/
  plugin.json                   Copilot CLI plugin manifest (official schema)
  roundtable.json               seating plan: nicks, vetoes, duties, briefs (optional)
  agents/
    pm-bot.agent.md             Copilot custom agents: the members
    sre-bot.agent.md
    platform-bot.agent.md
    finops-bot.agent.md
  skills/slo-rollout/SKILL.md   a skill the whole squad shares
```

### Seating plan

The seating plan sits in its own file, `roundtable.json`, because the Copilot CLI manifest schema is closed; other clients ignore it.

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

| Field | Meaning |
|---|---|
| `agent` | A plugin agent by file name (without `.agent.md`), or a built-in persona such as `api-bot` |
| `nick` | IRC nick for the seat |
| `veto` | The seat can block: an unresolved blocking objection caps an item at *deferred* |
| `duty` | Spec phase role: `edge-cases` adds edge-case scenarios, `readiness` recommends Ready to build |
| `brief` | Behavior for this squad only, layered on the agent's shared profile |

A squad has 2 to 7 seats and at most two vetoes. Older plans that call the list `team` still load.

An agent's behavior comes in three layers, from most portable to most local:

1. **Profile**: the plugin's `.agent.md`, written by the plugin author. It works in every Copilot client.
2. **Brief**: the seating plan's `brief`, written by the squad author. Only roundtable reads it.
3. **Temperament**: one per seat, per table, picked from a catalog curated in **Settings > Temperament**, for example a curious QA or a security engineer who avoids late-Friday changes. Attach it under the task box or with `!temper <nick> <name>`. The same squad can argue differently at two tables. It is never written into the plugin, it applies from the next debate, and it is saved per table and squad, so seating the same squad again brings it back. Each run records the seats' temperaments, so you can compare, say, a Curious PM with a Curious infra engineer. To share a behavior with everyone who installs the squad, put it in the squad's brief instead.

![Temperaments under the task box: QABot is Curious and PMBot Data-driven at this table, confirmed in the channel](images/temperaments.png)

Without a plan, roundtable seats up to six agents that models can invoke (skipping `disable-model-invocation: true`), gives review, security or compliance agents the veto (at most two), and adds PMBot if no one speaks for the product. A plugin with skills but no agents has nobody to seat, so it can't be a squad.

[Agent Plugins](https://agent-plugins.org) 1.0 packages work too, with the same `seats` list in the manifest under `extensions["io.github.samueltauil.roundtable"].squad`. So do other Copilot plugins: `sdlc-agents` from [samueltauil/copilot-plugins](https://github.com/samueltauil/copilot-plugins) seats its architect, developer, orchestrator, planner and tester, who all share its `sdlc-conventions` skill.

Plugin paths are checked so they can't leave the package, and manifests and plans are validated (unknown fields are reported and ignored). Shared skills are trimmed to 1,500 characters each and 5,000 in total, so they can't crowd out the persona.

## Marketplaces

A marketplace is the `.github/plugin/marketplace.json` catalog that Copilot CLI uses. `roundtable-squads` is pinned in `roundtable.config.json` (`marketplaces`), and you can add as many others as you like: `owner/repo`, `owner/repo#ref` or a local folder. Entries with `"category": "squad"` (or the keyword `roundtable-squad`) are marked as squads, but any plugin with custom agents can take the table.

In the channel:

```text
!marketplace                                  list every plugin in every marketplace
!marketplace add octo-org/teams               add a marketplace from GitHub (or a local folder)
!marketplace refresh [name|all]               re-read one catalog, or all of them
!marketplace remove octo-org-teams            remove it and uninstall its squads
!squad data-privacy@roundtable-squads         install a squad and seat it
```

In the web client, the **Squads** button in the header opens a panel with three tabs:

![The Squads panel](images/squads.png)

- **Squads**: every plugin in your marketplaces, with its agents, member descriptions and shared skills, or why it can't be seated. Install, update (when the catalog has a newer version), seat or uninstall from here. The seated squad is highlighted and can't be uninstalled.
- **Local squads**: squads Copilot designed on this machine (see [below](#keep-or-share-a-designed-squad)).
- **Marketplaces** (also **Manage marketplaces** on the start screen): add a marketplace, and see each catalog's source, plugin, squad and installed counts and when it was last read. **Refresh**, **Browse**, **Remove** and **Refresh all** are here; refreshing reports new, updated and removed plugins. Removing asks first and names the squads it will uninstall. A marketplace pinned in `roundtable.config.json`, or one whose squad is seated at a table, can't be removed, and its card says why.

Installed squads are listed in `.roundtable/squads.json`, and their agents and skills are cached under `.roundtable/plugins/` (both git-ignored).

To publish a squad of your own, see [contributing a squad](https://github.com/samueltauil/roundtable-squads/blob/main/docs/contributing-a-squad.md); its CI validates both the manifest and the seating plan.

## Bring a repository's own squad

Any repository with Copilot custom agents in `.github/agents/*.agent.md` (or `agents/`) can seat them at the table:

```text
!squad dotnet/runtime
!squad owner/repo security-reviewer,api-designer
```

Or use the **Load repo squad** box on the start screen. roundtable reads the agents with `gh api`, caches them in `.roundtable/repos/` (git-ignored), registers a squad named after the repo and switches to it. Each agent argues from its own profile, plus a brief saying which repo it speaks for.

Without a seating plan, roundtable picks seats automatically:

- Agents marked `disable-model-invocation: true` are skipped.
- Reviewer, security, safety, legal and compliance agents get a veto (at most two).
- PMBot joins unless the repo has a product role, and built-in bots fill the table up to three seats.
- If the repo has more than six agents, pick them by name.

To control the table, add `.github/roundtable.json` to the repository. It uses the same `seats` list as a [plugin seating plan](#seating-plan); each entry names one of the repo's agents or a built-in persona such as `pm-bot`:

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

## Design a squad with Copilot

Describe the squad you want in the channel:

```text
create a squad for a kids' allowance app: a parent-advocate PM who fights for simplicity, a COPPA privacy lawyer
who blocks anything collecting child data, a backend engineer, and a skeptical finance person who demands real numbers
```

Any message that asks to create, build or assemble a squad (or a team) works when no debate is running, as does `!squad new <description>` or the **Build squad** box on the start screen. MediatorBot opens a Copilot session with the [`squad-design`](../.github/skills/squad-design/SKILL.md) skill and:

1. **Reuses** existing agents where a role already exists. Behavior you asked for (like "fights for simplicity") becomes that member's brief for this squad only; the shared profile doesn't change.
2. **Creates** new agents for missing roles, as ordinary `.agent.md` Copilot custom agents with the same sections as the built-in personas (goal, personality, priorities, how they argue, veto, failure mode, opening move). Later squads can reuse them.
3. Decides **vetoes** (at most two) and **duties**: who adds edge cases and who recommends Ready to build.
4. **Saves** the squad and switches to it. The new bots join the channel, and the next `!task` follows the usual flow.

Only one squad is designed at a time, across all tables.

## Keep or share a designed squad

A designed squad is saved only on your machine, as a Copilot plugin in `.roundtable/local/<squad>/` (git-ignored) with the same layout as a marketplace squad: `plugin.json`, `roundtable.json` and an `agents/` folder holding every persona it seats. Its card is tagged **local only**, and the **Local squads** tab shows what was asked for, by whom, and which personas were written for it. From there you can:

- **Install it in Copilot CLI** with `copilot plugin install ./.roundtable/local/<squad>`, so its agents are available outside roundtable.
- **Propose it to a marketplace**: any GitHub marketplace, not only ones you own. See [proposing a squad](#proposing-a-squad).
- **Delete it**, which removes its folder and the personas written for it.

### Proposing a squad

roundtable previews the pull request first, then opens it with your GitHub CLI sign-in. Proposing is only offered in the web client, never as a channel command, because it acts with the GitHub identity of the machine running roundtable.

- It follows the target's own layout, read from its catalog and an existing plugin: `.github/plugin/marketplace.json` or `.claude-plugin/marketplace.json`, the plugin folder and `source` style (including `metadata.pluginRoot`), where plugin manifests live, how entries are ordered, and the indentation.
- It pushes a branch when you can, and goes through your fork when you can't or when the repo's rules refuse new branches (the fork is created if needed). A marketplace added as `owner/repo#branch` gets the pull request on that branch.
- The repo's pull request template is added to the description, and the preview links its contributing guide.
- The card then links to the pull request and shows whether it's open, merged or closed. Proposing again updates the same pull request, and once it's merged you can seat the marketplace version and delete the local copy.
- Archived repos, repos that allow neither pushes nor forks, plugin name clashes, and organizations that require SAML single sign-on for your token are reported before anything is written.
