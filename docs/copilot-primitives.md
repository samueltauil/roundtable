# Copilot primitives

How roundtable's behavior maps to standard Copilot customization files you can reuse elsewhere. Back to the [README](../README.md).

The personas, the debate rules and the shared squad rules live in standard Copilot customization files. The orchestrator loads the same files Copilot CLI, VS Code and the cloud agent use, so editing a persona file changes the IRC bot on the next run wherever a squad seats that persona by name. Marketplace squads, including the default one, bundle their own copies of their agents: change those in the plugin and update the squad.

| File | Primitive | Also works in |
|---|---|---|
| [`.github/agents/*.agent.md`](../.github/agents) | Custom agents, one per persona (including MediatorBot) | VS Code agent picker, Copilot CLI `--agent`, cloud agent |
| [`.github/skills/debate-protocol/SKILL.md`](../.github/skills/debate-protocol/SKILL.md) | Skill: the rules of debate | CLI, VS Code, cloud agent |
| [`.github/skills/consensus/SKILL.md`](../.github/skills/consensus/SKILL.md) | Skill: turning a ledger into a decision and owners | CLI, VS Code, cloud agent |
| [`.github/skills/spec-writing/SKILL.md`](../.github/skills/spec-writing/SKILL.md) | Skill: OpenSpec requirements, Gherkin scenarios and the Ready to build recommendation | CLI, VS Code, cloud agent |
| [`.github/skills/squad-design/SKILL.md`](../.github/skills/squad-design/SKILL.md) | Skill: turning "a squad with a lawyer and a CFO" into a balanced squad of personas | CLI, VS Code, cloud agent |
| [`.github/copilot-instructions.md`](../.github/copilot-instructions.md) | Repository instructions: the shared squad rules | All Copilot surfaces |
| [`plugin.json`](../plugin.json) | Copilot CLI plugin bundling the agents and skills | `copilot plugin install ./`, then `copilot --agent roundtable:pm-bot` |

Squads from a marketplace use the same primitives: each squad is a Copilot plugin whose custom agents take the seats and whose skills the whole squad shares. See [squads](squads.md#squads-as-plugins).
