# Debate and spec

How a debate runs, how the ledger decides, and how the decision becomes an OpenSpec change for a person to approve. Back to the [README](../README.md).

## How a debate runs

Each bot is its own Copilot SDK session with its own persona, context and IRC connection, and it only sees what is said in the channel. Bots can't post free text directly: they call tools (`propose`, `support`, `object`, `concede`, `vote`, `say`, `pass`), and each call becomes an IRC line.

1. **Opening.** Everyone answers at once and proposes up to two MVP items.
2. **Debate rounds** (3 by default). Bots speak one at a time, starting with whoever is under the most pressure (objections to their items, mentions). Each bot sees what's new since its last turn. Addressing a teammate moves them up the speaking order or gives them one short extra reply if they've already spoken this round. After each round, seats [reflect](#reflection-during-the-debate) on new counter-arguments.
3. The debate ends early when nothing is contested, when a round changes nothing, or on `!stop`.
4. **Vote.** Whatever is still contested goes to a vote: in, out or defer.
5. **Decision.** MediatorBot posts the MVP, what was set aside, and how many minds changed, then picks an owner and first step for each accepted item.
6. **Spec.** Owners turn the decision into a spec (see [below](#from-decision-to-spec)).
7. **Retro.** Each seat may keep one [lesson](#lessons-across-debates) for its next debate.

**Direct replies.** If PMBot says `@APIBot Can we retry safely?`, IRC shows `APIBot: Can we retry safely?` and the transcript records `to: "APIBot"`. In `say`, a leading `Nick:`, `Nick,` or `@nick` matches one other seat at this table, ignoring case. A valid explicit `reply_to` takes precedence. Mentioning a teammate in passing doesn't request a turn.

During a debate round, people come first, then directed questions (lines containing `?`), then other directed remarks. Each seat has one pending turn: a higher-priority message becomes its first prompt without adding a turn. Equal priorities keep arrival order. Each seat gets at most one extra peer reply per round, with one more allowed for a person.

**Presenter questions.** Start a line with `QABot:` to ask that seat or `all:` to ask one seat in rotation, even if the question mentions other bots. Each table queues questions in arrival order, including consecutive questions for the same seat. They get the next available turn during a round, wait for a pause when the seat's turn budget is exhausted, and are answered one at a time between debates. Pending questions live in memory until answered, the table closes or the orchestrator restarts.

## The ledger decides, not the model

Outcomes come from the [ledger](../src/ledger.ts), plain TypeScript with unit tests. MediatorBot's model only writes the summary and picks owners.

- An item is **accepted** when a majority supports it and nobody objects.
- It is **rejected** when a majority objects and only the proposer supports it.
- Proposers can **withdraw**, and a smaller alternative (`replaces`) can **supersede** an item.
- Repeated arguments and duplicate proposals are refused.
- Veto holders (QABot and ReviewBot in `product-squad`) can block: an unresolved blocking objection caps the outcome at *deferred*.

## Reflection during the debate

After each debate round, every seat facing a new counter-argument gets a private turn to reconsider. It must name the point it weighed and who made it, then **hold** (and say why the point doesn't outweigh its reason), **switch** sides, or **concede**. Changes go through the same ledger, so they count as minds changed. On the [board](web-client.md#the-board), an idea's **Points taken** shows the point each agent says changed its mind, and **Weighed and held** shows the points it considered and rejected.

![QABot drops its objection after weighing ReviewBot's point, while APIBot weighs a point and holds](images/argument.png)

Set `ROUNDTABLE_REFLECT=0` to skip reflection.

## Lessons across debates

After the spec, each agent looks back at its own path through the debate (what it argued, what it held, where it moved) and may keep **one lesson**: a reusable rule about how it argues or what it checks, never a fact about the task. When a person overrules the readiness recommendation at the gate, the recommender keeps that as a lesson too, with the person's reason. Lessons are added to the agent's prompt in later debates.

Lessons are stored per agent in `.roundtable/lessons/` (git-ignored), separate from the `.agent.md` profile, so a person stays in control:

- Each agent keeps at most 6 lessons. A repeated lesson is merged and counted ("seen 3 times"), and lessons taught by a person are kept longest.
- `!lessons [nick]` shows them, and `!forget <nick> [n|all]` drops them.
- A lesson that proves itself can be promoted into the agent's profile by hand.
- Set `ROUNDTABLE_LEARN=0` to skip the retro and stop loading or keeping lessons.

## From decision to spec

A decision is only useful if someone can build and test it, so the squad turns it into a spec with [OpenSpec](https://github.com/Fission-AI/OpenSpec) and [Gherkin](https://cucumber.io/docs/gherkin/reference/). The rule is: AI drafts, people decide.

1. **Owners draft.** Each owner calls `specify` for the items they own: one rule with `MUST` or `SHALL`, plus one or two GIVEN/WHEN/THEN scenarios with fictional example data. The tool refuses a rule without `MUST`/`SHALL` or a scenario without a concrete THEN, so the agent fixes it, as strict validation would.
2. **Edge cases.** The seat with the `edge-cases` duty (QABot in `product-squad`) adds edge-case scenarios with `edge_case`: empty input, duplicates, races and failures.
3. **Readiness.** The seat with the `readiness` duty (ReviewBot in `product-squad`) records open questions and unconfirmed capabilities with `question`, then recommends ready or not ready with `recommend`.
4. **Validation.** The orchestrator renders the files, runs the pinned OpenSpec CLI (`openspec validate <change> --strict`) and parses the feature with the official Gherkin parser. It also says what isn't proven: there are no step definitions yet, so no behavior has run.
5. **The Ready to build gate.** A person decides: click **Ready to build** or **Not ready** on the board, or type `!ready [reason]` / `!notready <reason>`. Bots can't open the gate.

![The gate: ReviewBot recommends not ready and explains why, and a person decides](images/spec.png)

## Run output

Every run writes a folder with the decision record and the OpenSpec change. Shared IDs tie the files together: requirements are `001-FR-002`, and scenarios are `001-US2-AS1` in both the spec and the feature tags.

```text
runs/<timestamp>-<slug>/
  run.json                            table, squad, model and seats, with each seat's temperament
  decision.md                         decision record, including the spec, gate status and temperaments
  transcript.jsonl                    every channel line
  features/<capability>.feature       Gherkin, tagged @001-US2-AS1 @001-FR-002 (@edge-case for edge cases)
  openspec/changes/add-<capability>/
    proposal.md                       Why, What Changes, Non-goals (what the debate dropped, and why)
    specs/<capability>/spec.md        ## ADDED Requirements with #### Scenario blocks
    tasks.md                          one section per owner with their first step, plus the gates
    readiness.md                      capabilities, questions, edge cases, Decision: ready | not ready, measures
```

`run.json` is written when the run starts, so it records the temperament each seat actually argued with. Comparing runs with the same task and different temperaments, or the same temperament on different seats, shows whether a temperament helps.

To check a run yourself, `cd` into its folder and run `npx openspec validate --all --strict`. For a task that came from a GitHub issue, `!publish` (or **Post decision to issue** in the web client) posts the decision and the spec, including the Gherkin, as a comment on the issue.

For a complete example, see [`examples/cli-cli-15211`](../examples/cli-cli-15211/decision.md).
