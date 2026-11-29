# Model Routing & Prompt-Shaping Guide

Use this reference when deciding which external model to assign to a subtask.

## Task-to-Model Routing Matrix

| Task Type | Recommended Primary Target | Why | Execution Mode |
| :--- | :--- | :--- | :--- |
| Bounded coding / refactoring / bug fix in repo | `codex` or `claude` (CLI) | Native filesystem & test execution inside workspace | `write: true`, `background: true` |
| Deep architectural design / tradeoff analysis | `anthropic` / `claude` or `openai` | Strong multi-step systems reasoning | `write: false` |
| Independent or adversarial code review | `codex` (different family from implementer) | Fresh eyes catch blind spots and subtle edge cases | `review_code` (`adversarial: true`) |
| Heavy math, algorithms, or cost-efficient reasoning | `deepseek` (`deepseek-reasoner`) | Explicit reasoning trace at low cost | `write: false` |
| Multi-vendor comparison via one key | `openrouter` | Route to 100+ models by overriding `model` | `run_council` |
| Sensitive / private / offline codebases | `ollama` | Runs 100% locally with zero cloud egress | `write: false` |

## Cross-Model Verification Principle

Whenever one model family implements a non-trivial change, prefer a **different** model family to review it (e.g., Antigravity/Gemini implements → Codex or Claude reviews; Codex implements → Antigravity inspects diff + runs tests).

## Prompt-Shaping Checklist for Delegated Briefs

Include these 4 blocks in every non-trivial `delegate_task` prompt:

1. **Goal**: One sentence stating the exact deliverable.
2. **Relevant Files**: Exact relative paths (`src/auth/jwt.ts`, `tests/auth.test.ts`).
3. **Constraints**: Coding conventions, no breaking API changes, no new dependencies, **do not run `git commit`**.
4. **Output Format**: Specify whether you want unified diff, bulleted findings with `file:line`, or direct file edits + test command results.
