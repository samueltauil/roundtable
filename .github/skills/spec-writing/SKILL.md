---
name: spec-writing
description: How the roundtable squad turns an agreed MVP into an OpenSpec change with Given/When/Then scenarios and a Ready to build recommendation. Use after the decision, when owners draft requirements and the edge-case and readiness reviewers review them.
---

# Spec writing (OpenSpec and Gherkin)

AI drafts; humans decide. You write the spec, but only a person opens the Ready to build gate.

## Owners: call `specify` once per item you own
- **Requirement**: one rule in one sentence, starting `System MUST` or `System SHALL` (capitals). State the behavior, not the implementation.
- **Scenarios**: one or two, each with a concrete GIVEN (starting state with fictional example data), one WHEN (a single action or event) and a THEN a test can check (an observable outcome, never "works correctly").
- Stay inside what the squad agreed. Do not add scope the debate dropped; those are non-goals.
- Never invent numbers, limits or capabilities nobody stated. If the rule depends on one, keep the scenario generic and let ReviewBot raise it.

## QABot (edge-case reviewer): call `edge_case` on the requirements most likely to fail
- Cover what nobody planned for: empty input, duplicates, conflicts, permissions, timeouts and partial failure.
- One behavior per scenario, with the same GIVEN/WHEN/THEN rules.

## ReviewBot (readiness reviewer): question, then recommend
- Call `question` for each material open question, or `kind: capability` for each assumed field, API, queue or data source, and name who can confirm it.
- Call `recommend` once. Unconfirmed material capabilities or unanswered questions mean **not ready**; name the blockers. A clear "not ready" with named blockers is a useful answer, not a failure.

## Shared IDs
Requirements get IDs such as `001-FR-002` and scenarios `001-US2-AS1`. The same IDs tag the Gherkin scenarios, so every test traces back to its rule.
