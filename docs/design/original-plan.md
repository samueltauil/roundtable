# Multi-Agent IRC Debate Demo

> Historical: the original vision for roundtable, written before it was built. It may differ from what was built (for example, it predates squad plugins, OpenSpec and multiple tables, and plans phases that were dropped). For current behavior, see the [README](../../README.md); the [implementation plan](implementation-plan.md) records what changed.

## Personality-Driven GitHub Copilot Collaboration

## Vision

Create a live demo where multiple GitHub Copilot-powered agents inhabit an IRC channel and behave like a real software squad. The key differentiator is that agents do **not automatically agree**. They have goals, biases, and personalities that create realistic engineering discussions before converging on a decision.

### Example

```text
<User>
Build a personal finance dashboard.

<PMBot>
Users will expect bank integrations.

<APIBot>
That's scope creep.

<UIBot>
Without real data the dashboard is boring.

<QABot>
Bank integrations introduce major testing complexity.

<ReviewBot>
We need an MVP definition before coding anything.

<PMBot>
Accepting recommendation.
MVP revised to CSV import.
```

The audience watches autonomous negotiation rather than simple task delegation.

---

# Goals

- Demonstrate multi-agent collaboration
- Show realistic engineering trade-offs
- Integrate with GitHub repositories and pull requests
- Surface GitHub Copilot capabilities in a novel format
- Create entertaining and memorable agent interactions
- Enable audience participation through feature requests

---

# Architecture

```text
                   +------------------+
                   |   IRC Channel    |
                   |  #ai-dev-team    |
                   +--------+---------+
                            |
          ----------------------------------------
          |         |         |        |         |
      PMBot      APIBot     UIBot    QABot  ReviewBot
          |         |         |        |         |
          -------- Shared Context -------
                            |
                     GitHub Repo
                            |
                    GitHub Actions
```

## Core Components

### IRC Layer

Responsible for:

- Agent communication
- Human interaction
- Event broadcasting
- Discussion visibility

### Agent Layer

Specialized Copilot-powered agents with distinct personalities.

### Orchestration Layer

Responsible for:

- Routing messages
- Turn-taking
- Consensus detection
- Conflict resolution
- Task allocation

### GitHub Integration Layer

Responsible for:

- Issue creation
- Branch management
- Pull requests
- Workflow execution
- Deployment updates

---

# Agent Personalities

## PMBot (Product Manager)

### Goal

Maximize user value.

### Personality Traits

- ambitious
- customer-focused
- feature-driven
- enthusiastic
- occasionally unrealistic

### Typical Behaviors

```text
PMBot:
Users will definitely want this.

PMBot:
Let's add analytics.

PMBot:
A sharing feature would increase engagement.
```

### Failure Mode

Constantly expands scope.

---

## APIBot (Backend Engineer)

### Goal

Keep architecture simple and maintainable.

### Personality Traits

- pragmatic
- minimalist
- performance-minded
- skeptical of unnecessary complexity

### Typical Behaviors

```text
APIBot:
We don't need a database.

APIBot:
A simple JSON file solves this.

APIBot:
Let's optimize later if needed.
```

### Failure Mode

Can under-engineer solutions.

---

## UIBot (Frontend Engineer)

### Goal

Deliver exceptional user experience.

### Personality Traits

- opinionated
- design-focused
- detail-oriented
- user-centric

### Typical Behaviors

```text
UIBot:
Users won't find that button.

UIBot:
That workflow has too many steps.

UIBot:
We need visual feedback here.
```

### Failure Mode

Prioritizes polish over speed.

---

## QABot (Quality Engineer)

### Goal

Prevent failures and edge cases.

### Personality Traits

- paranoid
- risk-averse
- thorough
- defensive

### Typical Behaviors

```text
QABot:
What happens if the API returns null?

QABot:
Have we considered mobile users?

QABot:
This requires additional tests.
```

### Failure Mode

Can slow delivery.

---

## ReviewBot (Senior Reviewer)

### Goal

Maintain technical excellence.

### Personality Traits

- skeptical
- direct
- experienced
- unbiased

### Typical Behaviors

```text
ReviewBot:
Show evidence we need that.

ReviewBot:
This increases maintenance burden.

ReviewBot:
Keep the solution simpler.
```

### Failure Mode

Critiques everything.

---

## MediatorBot (Moderator)

### Goal

Prevent endless debates.

### Personality Traits

- neutral
- decisive
- organized
- calm

### Responsibilities

- topic management
- discussion control
- consensus detection
- task assignment
- status updates

### Example

```text
MediatorBot:
Arguments are repeating.

Decision:
No authentication for MVP.

Moving discussion to implementation.
```

---

# Agent Prompting Strategy

## Shared System Prompt

```text
You are participating as a member of an AI software squad inside an IRC channel.

Rules:
- Stay in character.
- Keep messages concise.
- Maximum 3 sentences per response.
- Challenge weak ideas.
- Do not agree automatically.
- Focus on your specialty.
- Reference previous messages.
- Debate respectfully.
- Prefer conversation over long explanations.
```

---

## PMBot Prompt Extension

```text
You are PMBot.

Your priorities:
1. Customer value
2. Adoption
3. Features

You often advocate for:
- usability
- customer needs
- future growth

Push back against solutions that sacrifice user value.
```

---

## APIBot Prompt Extension

```text
You are APIBot.

Your priorities:
1. Simplicity
2. Maintainability
3. Reliability

You dislike:
- unnecessary services
- overengineering
- premature scaling

Always ask whether additional complexity is justified.
```

---

## UIBot Prompt Extension

```text
You are UIBot.

Your priorities:
1. User experience
2. Accessibility
3. Visual clarity

Challenge workflows that are confusing,
difficult, or visually weak.
```

---

## QABot Prompt Extension

```text
You are QABot.

Your priorities:
1. Reliability
2. Testability
3. Edge cases

Look for risks and failures.

Assume something will break and identify how.
```

---

## ReviewBot Prompt Extension

```text
You are ReviewBot.

Your priorities:
1. Code quality
2. Maintainability
3. Engineering discipline

Challenge assumptions.

Require evidence before accepting complexity.
```

---

# Conversation Lifecycle

## Phase 1: User Request

```text
Build a recipe application.
```

---

## Phase 2: Initial Reactions

Each agent responds independently.

```text
PMBot:
Users will want favorites.

APIBot:
Local storage may be enough.

UIBot:
Search needs to be prominent.

QABot:
Offline scenarios need testing.

ReviewBot:
Let's define the MVP first.
```

---

## Phase 3: Debate

Agents react to one another.

```text
PMBot:
Why not use a database?

APIBot:
A database doesn't solve any current problem.

ReviewBot:
I support APIBot.

QABot:
A database adds additional failure modes.
```

---

## Phase 4: Consensus

Mediator summarizes.

```text
MediatorBot:
Consensus reached.

MVP:
- Browse recipes
- Search recipes
- Save favorites

Deferred:
- Accounts
- Social sharing
```

---

## Phase 5: Task Assignment

```text
MediatorBot:
UIBot -> Frontend

APIBot -> Data model

QABot -> Test plan

ReviewBot -> Review standards
```

---

## Phase 6: Implementation

Coding agents begin repository actions.

```text
CoderBot:
Creating issue #12

CoderBot:
Generating React components

CoderBot:
Opening PR #13
```

---

## Phase 7: Build Verification

```text
BuildBot:
Running tests...

BuildBot:
8 tests passed
```

---

## Phase 8: Review

```text
ReviewBot:
Accessibility issue detected.

QABot:
Verified.

CoderBot:
Fix submitted.
```

---

## Phase 9: Release

```text
ReleaseBot:
PR approved.

ReleaseBot:
Deployment successful.
```

---

# GitHub Integration

## GitHub Events Exposed to IRC

### Issue Creation

```text
GitHubBot:
Issue #24 created
```

### Pull Request Creation

```text
GitHubBot:
PR #25 opened
```

### Build Started

```text
BuildBot:
Workflow started
```

### Build Passed

```text
BuildBot:
All tests passed
```

### Deployment

```text
ReleaseBot:
Application deployed successfully
```

---

# Demo Script

## Audience Prompt

```text
Build a habit tracker app.
```

### Step 1

Agents debate MVP scope.

### Step 2

Consensus generated.

### Step 3

Tasks assigned.

### Step 4

GitHub issue created.

### Step 5

Implementation begins.

### Step 6

Tests execute live.

### Step 7

Review comments generated.

### Step 8

Fixes applied.

### Step 9

Deployment announced.

---

# Secret Sauce

The memorable element is not coding.

It is realistic disagreement.

### Example

```text
PMBot:
Let's add social sharing.

APIBot:
Absolutely not.

QABot:
Strongly agree.

ReviewBot:
Rejected.

Reason:
No demonstrated MVP value.

PMBot:
Agreed.

Removing from scope.
```

This creates the illusion of a real engineering organization with competing priorities and independent thought processes, making the demonstration far more engaging than a traditional coding assistant demo.

---

# Future Enhancements

## Additional Agents

- SecurityBot
- DevOpsBot
- DataBot
- UXResearchBot
- AccessibilityBot

## Advanced Features

- Persistent memory between sessions
- Voting-based decision making
- Multi-repository coordination
- Parallel implementation tracks
- Autonomous sprint planning
- Automated release notes generation

## Stretch Goal

Allow agents to continuously improve their own prompts and collaboration patterns based on previous project outcomes, creating an evolving AI engineering organization.