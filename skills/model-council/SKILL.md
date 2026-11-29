---
name: model-council
description: >-
  Run a parallel multi-model council (2+ external AI models) to evaluate an
  architecture decision, debug a hard issue, or compare solutions, then
  synthesize consensus, disagreements, and blind spots. Use when the user asks
  for a second opinion, multi-model debate, or LLM council.
---

# Multi-Model Council

Convene multiple independent AI models in parallel so the user gets diverse perspectives without manual copy-pasting.

## Workflow

1. **Check Available Panelists**:
   - Call `list_models` to see which targets are currently ready.
   - Pick 2–4 diverse, available targets (ideally across different model families, e.g., `claude`, `codex`/`openai`, `deepseek`). If fewer than 2 external targets are available, tell the user which ones are missing and offer to run with the available target alongside your own analysis.
2. **Assign Perspectives (Optional)**:
   - For architectural or security decisions, you may assign distinct `role` prompts to each panelist (for example: *Security & Reliability Auditor*, *Performance & Scalability Architect*, *Pragmatic Maintainer*) inside the `targets` array of `run_council`.
3. **Dispatch in Parallel (`run_council`)**:
   - Call `run_council` with a crisp, neutral prompt containing all relevant context so panelists are not biased toward one answer.
   - Use `background: true` if any panelist is a slow reasoning model or CLI agent, then poll with `job_status` / `job_result`.
4. **Synthesize the Verdict**:
   - Present a structured synthesis:
     - **Consensus**: Points all models agree on.
     - **Key Disagreements**: Where models diverge and the concrete tradeoff behind each stance.
     - **Unique Blind Spots Caught**: Risks or insights raised by only one model.
     - **Recommended Next Step**: Your grounded recommendation as lead orchestrator.
