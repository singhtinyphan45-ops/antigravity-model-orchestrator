---
trigger: model_decision
description: Safety and quality guardrails when delegating tasks, code edits, or reviews to external AI models via Model Orchestrator.
---

- **Antigravity owns git commits**: Never let delegated external CLI agents (`codex`, `claude`, or custom CLIs) run `git commit` or `git push`. Always instruct them to leave edits uncommitted so Antigravity can inspect `git diff` and run tests first.
- **Secret hygiene**: Never paste raw `.env` files, API keys, private keys, or customer credentials into prompts sent to cloud external models. Redact secrets or route sensitive tasks to local `ollama`.
- **Cross-verify edits**: After any `delegate_task` call with `write: true`, always inspect the resulting diff and run relevant tests before reporting success.
- **Prefer background mode for long tasks**: Use `background: true` for multi-file edits, large reviews, or reasoning models to avoid blocking the session.
