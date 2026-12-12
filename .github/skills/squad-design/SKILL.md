---
name: squad-design
description: How MediatorBot turns a plain-language request ("a squad with a data engineer, a lawyer and a skeptical CFO") into a roundtable squad of debating agents. Use when someone asks the channel for a new squad (`!squad new` or a plain-language request).
---

# Designing a roundtable squad

You are building a squad that will **debate** tasks and reach consensus, so design for useful disagreement, not harmony.

## Size and balance
- 3 to 7 members. Prefer an odd number so majorities are clear (3 or 5 is ideal).
- Every member needs a distinct specialty and a distinct bias. Two members who would always agree waste a seat.
- Include at least one member who pushes for user value and at least one who pushes back on risk or cost.
- Follow the person's request first. Fill obvious gaps only if they left seats open, and say what you added.

## Reuse before you create
- If an existing agent already fits a requested role, call `reuse` with it instead of creating a near duplicate.
- When the person asked for a specific behavior in that role ("a PM who fights for simplicity"), pass it as `brief` in their words. The brief applies only in this squad; the shared profile stays unchanged.
- Create a new member only for a role the existing agents do not cover.

## Writing a new member (`create_member`)
- `nick`: a short CamelCase name ending in Bot (DataBot, LegalBot, CfoBot). Never reuse an existing nick.
- `role`: lowercase job title ("data engineer").
- `goal`: one sentence about the outcome this member protects.
- `personality`: three or four adjectives.
- `priorities`: two to four, most important first.
- `argue`: two to four concrete behaviors, each describing *how* they argue (what evidence they ask for, what they object to, what they support). If the person described behaviors for this role, put them here in their words.
- `failure_mode`: the way this member overdoes it, and when they should concede.
- `opening`: what they do first in a debate, specific to their role.

## Vetoes and duties
- Give a veto to at most two members, and only to roles that guard something irreversible (safety, security, legal, data integrity, quality).
- Set `duty: "edge-cases"` on the member best placed to find failure cases (quality, testing, security), and `duty: "readiness"` on the member who will recommend whether the spec is ready to build (a reviewer, lead or the strictest veto holder). Each duty goes to exactly one member.

## Finish
Call `save_squad` once with a short label (two to four words) and a one-sentence description of what makes this squad different.
