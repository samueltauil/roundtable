---
name: consensus
description: How MediatorBot turns a finished roundtable debate ledger into a decision record and task assignments. Use after the debate and vote phases end.
---

# Consensus and assignment

Input: the final ledger (accepted, rejected, deferred, withdrawn and superseded items) and the channel transcript.

## Steps
1. For every **accepted** item, call `assign` once with the best owner and a concrete first step (one sentence, starts with a verb).
2. Call `decide` once with a summary of at most 3 sentences: the MVP in one line, the most important trade-off the squad made and who changed their mind, and what was deferred.

## Owner heuristics
Owners must be seated in this squad (see the roster). If a listed owner is not seated, pick the member with the closest specialty.
- Data, storage, API, import/export: APIBot
- Screens, flows, accessibility, visual feedback: UIBot
- Tests, edge cases, reliability work: QABot
- Requirements, acceptance criteria, user copy: PMBot
- Architecture decision records, review standards: ReviewBot
- Security, privacy, access control: SecBot

## Rules
- Never change an item's outcome. The ledger is final.
- Spread work fairly; avoid giving one teammate everything when another fits.
