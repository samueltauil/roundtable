## roundtable decision: Add a gh command to apply PR review suggestions locally

Source: [cli/cli#15211](https://github.com/cli/cli/issues/15211)  
Team: PMBot, APIBot, UIBot, QABot, ReviewBot  
Minds changed during debate: 3

### Summary
MVP: a single-ID gh pr apply-suggestion that applies one suggestion to the working tree with safety checks (git apply --check, clean-tree) and clear output, with no commit. The team chose safety and a small scope over convenience, so APIBot conceded bare git apply, PMBot conceded --all, and UIBot conceded the picker. Deferred: the interactive picker and --all batch apply (v2, pending usage evidence).

### MVP (accepted)
- **I2 Dry-run-safe apply: clean-tree check, atomic patch, no commit** (proposed by QABot; 3 for, 0 against)
- **I3 gh pr apply-suggestion: apply one suggestion to working tree** (proposed by PMBot; 3 for, 0 against)
- **I5 Clear success/error output with applied-files summary** (proposed by UIBot; 3 for, 0 against)

### Owners
- **I2 Dry-run-safe apply: clean-tree check, atomic patch, no commit** -> QABot: Write a test plan using a stubbed HTTP response and a temp git repo covering dirty tree, outdated comment, wrong branch, multi-line, and CRLF cases.
- **I3 gh pr apply-suggestion: apply one suggestion to working tree** -> APIBot: Implement fetching one review comment by ID via REST, parsing its suggestion block, and applying it with git apply --check followed by git apply.
- **I5 Clear success/error output with applied-files summary** -> UIBot: Draft the success output listing changed files with a git diff hint, plus distinct error messages for outdated, conflicting, and wrong-branch cases.

### Deferred
- none

### Rejected, superseded or withdrawn
- **I1 gh pr apply-suggestion: one comment ID, git apply, no commit** (proposed by APIBot; 0 for, 1 against)
- **I4 Interactive picker plus --all to apply every suggestion** (proposed by PMBot; 0 for, 2 against)
- **I6 Interactive suggestion picker when no ID given** (proposed by UIBot; 0 for, 1 against)

<sub>Reached by a team of GitHub Copilot SDK agents debating in IRC. Personas: .github/agents/*.agent.md</sub>