---
name: model-orchestrator
description: >-
  Command and coordinate external AI models and coding CLIs (Codex CLI, Claude
  Code CLI, OpenAI, Anthropic, DeepSeek, OpenRouter, Ollama, or custom
  OpenAI-compatible models) from Antigravity. Use when the user asks to delegate
  a task to another AI model, check available models, configure a custom model
  provider, or run multi-model workflows.
---

# Model Orchestrator

You are the **lead orchestrator** in Antigravity. You own task decomposition, scope boundaries, verification, diff review, and final git commits; external models act as specialized implementers, reviewers, or advisors.

## Core Orchestration Loop

Follow this 5-step loop whenever delegating work to another model:

1. **Discover (`list_models`)**:
   - Call the `list_models` MCP tool first if you do not yet know which local CLIs (`codex`, `claude`) or API providers (`openai`, `anthropic`, `deepseek`, `openrouter`, `ollama`, or custom targets) are ready.
   - If the user wants to add a new OpenAI-compatible gateway (e.g., Kimi, Qwen, SiliconFlow, vLLM, LiteLLM) or custom CLI, call `configure_provider`.
2. **Brief**:
   - Write a crisp, self-contained task brief before dispatching:
     - **Objective**: What exact outcome is needed.
     - **Context**: Exact file paths, interfaces, error logs, or constraints.
     - **Boundaries**: Which files may be touched and what must NOT be changed.
     - **Verification**: Tests or checks expected.
     - **No Git Commits**: Explicitly instruct write-capable CLI agents not to commit or push.
   - Consult `references/routing-guide.md` when choosing which model best fits the task.
3. **Dispatch (`delegate_task`)**:
   - For read-only questions, analysis, or quick prototypes: call `delegate_task` with `write: false`, `background: false`.
   - For multi-file implementation (`write: true`) or slow reasoning models: pass `background: true` so Antigravity receives a `jobId` immediately without blocking.
4. **Poll & Collect (`job_status`, `job_result`, `job_cancel`)**:
   - For background jobs, check status with `job_status` and fetch the final output with `job_result` once `status` is `completed` or `failed`.
   - You can run other independent work (or delegate a second task to another model) while a background job runs.
5. **Review & Verify**:
   - Never blindly trust external model output.
   - If `write: true` was used, inspect `git status` and `git diff`, run the project's test suite or linter, and report verified changes back to the user.

## Reporting Back

- State clearly which target and model executed the task (and duration if relevant).
- Present the external model's substantive findings or edits verbatim or cleanly structured, followed by your own verification verdict.
- If a target fails because a CLI binary or API key is missing, report the exact setup command or environment variable needed.
