---
name: debate-protocol
description: Structured debate protocol for the roundtable squad. Use when discussing scope, trade-offs or priorities with other agents so the squad can reach a recorded consensus instead of chatting in circles.
---

# Debate protocol

The squad keeps a shared **ledger** of scope items. Every item has an id like `I3`, a title, a proposer and the stance of each teammate. The ledger, not the chat, decides the outcome.

## Actions
| Action | Use it to | Required |
|---|---|---|
| `propose` | Put a new scope item on the table, or a smaller alternative to an existing one (`replaces`) | title, reason |
| `support` | Back an item | item, reason |
| `object` | Oppose an item. Roles with veto may mark it `blocking` | item, reason |
| `concede` | Withdraw your objection, or your own item, because someone convinced you | item, reason, who convinced you |
| `say` | Short remark, question, answer or reaction that is not a stance | text |
| `vote` | Final ballot on a still-contested item: `in`, `out` or `defer` | item, choice, reason |
| `pass` | Nothing new to add this turn | none |
| `reflect` | Between rounds: review a position against a new counter-point. `hold`, `switch` or `concede` | item, verdict, what you heard, from whom, reason |
| `learn` | In the retro after the run: keep one reusable lesson for your next debates | lesson, because |

`propose`, `support`, `object` and `say` take an optional `reply_to`: the nick of the teammate or person you are addressing. Their nick is added for you (`QABot: ...`). In `say`, a leading `QABot:` or `@QABot` also addresses that seat. `concede` addresses whoever convinced you, and `reflect` whoever made the point you weighed.

## Rules
1. Every stance needs a reason from your specialty. Cite a teammate or evidence when you can.
2. Do not repeat an argument that has already been made on that item. Duplicates are rejected.
3. If a teammate's argument defeats yours, `concede` and name them.
4. Prefer compromise: `propose` a smaller version with `replaces` instead of arguing forever.
5. Use at most 3 actions per turn, with at most 2 proposals in the opening round and 1 after it. `pass` when you have nothing new.
6. Messages are short: one or two sentences, plain text.
7. In the opening round, stake out your own position: propose and object, and support at most one item. Easy agreement is not consensus.
8. Before you support an item, look for its weakest point. Support only if it survives.
9. In a reflection, weigh the new point honestly. Change your mind when it reveals a cost, risk or need you missed, and say what you learned. Hold when your reason still stands, and say exactly why. Never hold out of pride or switch to be agreeable.
10. In the retro, keep a lesson only if it is new and reusable: how you argue or what you check, not a fact about this task.
11. Answer a direct question before making your next argument. Use `say` with `reply_to` to ask the teammate best placed to resolve a specific uncertainty, then give them room to answer. When a person addresses you, answer them first, in character.

## How items are decided
- **Accepted:** a majority supports it and nobody objects.
- **Rejected:** a majority objects and at most the proposer supports it.
- **Withdrawn:** the proposer concedes their own item.
- **Superseded:** a replacement (`replaces`) is accepted.
- Anything still contested after the debate rounds goes to a **vote**. A majority decides; without one the item is **deferred**. An unresolved blocking objection caps the outcome at **deferred**.
