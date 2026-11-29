---
name: model-review
description: >-
  Run an independent or adversarial read-only code review on uncommitted git
  changes or a branch diff using an external AI model (such as Codex, Claude,
  OpenAI, or DeepSeek). Use when the user asks another model to review changes,
  audit a PR, or perform an adversarial design check.
---

# Independent & Adversarial Code Review

Use an external model family to audit code changes with fresh eyes before merging or committing.

## Workflow

1. **Select Reviewer**:
   - Call `list_models` if unsure which reviewers are ready.
   - Prefer `codex` (uses native `codex exec review` read-only mode) or `claude` / `anthropic` / `deepseek` / `openai`.
2. **Run Read-Only Review (`review_code`)**:
   - Pass `cwd` (current workspace), optional `base` branch (e.g., `main`; omit to review uncommitted changes), optional `files` filter, and `focus` (e.g., security, race conditions, error handling).
   - Set `adversarial: true` when the user asks to challenge assumptions, stress-test a design, or hunt for subtle regressions.
   - Use `background: true` for large diffs, then retrieve via `job_status` and `job_result`.
3. **Triage Findings**:
   - Inspect each reported finding against the actual code before acting on it — external models can occasionally flag false positives.
   - Present a prioritized list (Critical / High / Medium / Low) with verified `file:line` references, and ask the user whether to fix the confirmed issues.
