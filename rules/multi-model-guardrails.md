---
trigger: model_decision
description: Safety and quality guardrails when delegating tasks, code edits, or reviews to external AI models via Model Orchestrator.
---

- **Antigravity owns git commits**: Never let delegated external CLI agents (`codex`, `claude`, or custom CLIs) run `git commit` or `git push`. Always instruct them to leave edits uncommitted so Antigravity can inspect `git diff` and run tests first.
- **Secret hygiene**: Never paste raw `.env` files, API keys, private keys, or customer credentials into prompts sent to cloud external models. Redact secrets or route sensitive tasks to local `ollama`.
- **Cross-verify edits**: After any `delegate_task` call with `write: true`, always inspect the resulting diff and run relevant tests before reporting success.
- **Always use `background: true` for pipelines, councils, and long delegations**: Antigravity enforces a ~300s host timeout on synchronous MCP tool calls. When running `run_pipeline`, `run_council`, or multi-file `delegate_task` from chat, default to `background: true` so the job never hits the 300s host limit and automatically gains checkpoint pause/resume (`job_pause`/`job_resume`) and Live Agent Monitor visibility. Then check completion via `job_status` / `job_result`.
- **Host owns privileged shell commands & surfaces permission blocks**: External headless CLIs (`dsh`, `codex`, `claude`, `codebuddy`) cannot prompt the user interactively inside Antigravity chat. Delegate code editing/planning to them, and let Antigravity (or pipeline `verifyCommand`) run tests/builds that require OS permissions. Whenever a delegated result returns `permissionBlocked: true`, immediately report the blocked command/reason to the user and offer to run it from the host session instead.
