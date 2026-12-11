#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  clearHistory,
  deleteHistoryEntry,
  deleteUserTarget,
  getConfigPath,
  listTargetsWithStatus,
  loadCouncilDraft,
  loadHistory,
  loadPipelineDraft,
  resolveDataDir,
  saveCouncilDraft,
  savePipelineDraft,
  saveUserTarget,
} from "./lib/config.mjs";
import {
  executeTarget,
  runCodeReview,
  runCouncil,
  runPipeline,
  testTargetConnection,
} from "./lib/runner.mjs";
import { getAntigravityQuota, refreshModelCatalogs } from "./lib/catalog.mjs";
import {
  cancelJob,
  clearFinishedJobs,
  clearFinishedLiveRuns,
  deleteJob,
  deleteLiveRun,
  finalizeSyncJobRecord,
  getJobResult,
  getJobStatus,
  initSyncJobRecord,
  listJobs,
  listLiveRuns,
  pauseJob,
  readLiveRunLog,
  resumeJob,
  sanitizeCwd,
  startBackgroundJob,
  stopLiveRun,
} from "./lib/jobs.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLI_ENTRY = path.join(__dirname, "orchestrator-cli.mjs");
const UI_HTML_PATH = path.resolve(__dirname, "..", "ui", "app.html");
const APP_URI = "ui://orchestrator/app.html";

function parseDataDirArg(argv) {
  const idx = argv.indexOf("--data-dir");
  if (idx !== -1 && argv[idx + 1]) return resolveDataDir(argv[idx + 1]);
  return resolveDataDir();
}

const DATA_DIR = parseDataDirArg(process.argv.slice(2));

const PANE_META = {
  ui: {
    resourceUri: APP_URI,
    visibility: ["model", "app"],
  },
  "com.google.antigravity/ui": {
    entrypoints: [
      { type: "aux_pane", title: "Model Orchestrator" },
      { type: "global", title: "Model Orchestrator" },
    ],
  },
};

const INLINE_META = {
  ui: {
    resourceUri: APP_URI,
    visibility: ["model", "app"],
  },
};

const APP_VISIBLE_META = {
  ui: {
    visibility: ["model", "app"],
  },
};

const TOOLS = [
  {
    name: "open_dashboard",
    title: "Model Orchestrator 控制台",
    description:
      "Open the visual Model Orchestrator dashboard to inspect, configure, test, and dispatch tasks to external AI models and local coding CLIs (Codex, Claude Code, DeepSeek dsh, OpenAI, Anthropic, DeepSeek API, OpenRouter, Ollama).",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    _meta: PANE_META,
  },
  {
    name: "list_models",
    title: "List Available Models & CLIs",
    description:
      "Inspect all built-in and user-configured external AI models and local coding CLIs (codex, claude, dsh, openai, anthropic, deepseek, openrouter, ollama, custom) and report which ones are currently ready to use.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    _meta: INLINE_META,
  },
  {
    name: "configure_provider",
    title: "Configure Model or CLI Provider",
    description:
      "Register or update a custom model provider (OpenAI-compatible endpoint such as Kimi/Qwen/vLLM/LiteLLM, Anthropic API, or a custom local CLI) in persistent plugin data.",
    inputSchema: {
      type: "object",
      required: ["id", "type"],
      properties: {
        id: {
          type: "string",
          description: "Short identifier for this target (e.g., 'kimi', 'qwen', 'dsh', 'local-vllm').",
        },
        label: { type: "string", description: "Human-readable display name." },
        type: {
          type: "string",
          enum: ["openai-compat", "anthropic-api", "codex-cli", "claude-cli", "custom-cli"],
          description: "Provider adapter type.",
        },
        baseUrl: { type: "string", description: "API base URL for HTTP providers (e.g., https://api.moonshot.cn/v1)." },
        defaultModel: { type: "string", description: "Default model name to use." },
        apiKeyEnv: {
          type: "string",
          description: "Environment variable name holding the API key (recommended over inline apiKey).",
        },
        apiKey: {
          type: "string",
          description: "Optional inline API key saved in local models.json.",
        },
        requireApiKey: {
          type: "boolean",
          description: "Set false for local keyless endpoints such as Ollama or local vLLM.",
        },
        binary: { type: "string", description: "Executable name or path for CLI providers." },
        args: {
          type: "array",
          items: { type: "string" },
          description: "Argument template for custom-cli (use {{PROMPT}} placeholder or omit to pass prompt via stdin).",
        },
        env: {
          type: "object",
          description: "Extra environment variables for CLI execution.",
        },
        capabilities: {
          type: "array",
          items: { type: "string" },
          description: "Capability tags.",
        },
        notes: { type: "string", description: "Optional notes." },
      },
      additionalProperties: false,
    },
    _meta: APP_VISIBLE_META,
  },
  {
    name: "delete_provider",
    title: "Delete or Reset Provider Configuration",
    description: "Remove a custom provider or reset a built-in provider's custom overrides in models.json.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string", description: "Target provider ID to remove or reset." },
      },
      additionalProperties: false,
    },
    _meta: APP_VISIBLE_META,
  },
  {
    name: "test_provider",
    title: "Test Provider Connectivity",
    description: "Run a quick connectivity/version check on a CLI or API provider.",
    inputSchema: {
      type: "object",
      required: ["target"],
      properties: {
        target: { type: "string", description: "Target provider ID to test." },
      },
      additionalProperties: false,
    },
    _meta: APP_VISIBLE_META,
  },
  {
    name: "refresh_models",
    title: "Refresh Latest Models & Prune Retired Models",
    description:
      "Scan local CLI binaries (codex.exe, claude.exe, dsh) and live HTTP /v1/models endpoints to discover the latest active models, auto-replace outdated default models, and delete retired/deprecated models from models.json.",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: "Optional target ID to refresh only one provider; omit to refresh all providers.",
        },
      },
      additionalProperties: false,
    },
    _meta: APP_VISIBLE_META,
  },
  {
    name: "delegate_task",
    title: "Delegate Task to External Model",
    description:
      "Delegate a coding, analysis, debugging, or drafting task to a specific external AI model or local coding CLI. Supports read-only mode (default), sandboxed workspace write mode (for CLI agents), and detached background execution for long-running tasks.",
    inputSchema: {
      type: "object",
      required: ["target", "prompt"],
      properties: {
        target: {
          type: "string",
          description: "Target provider ID from list_models (e.g., 'codex', 'claude', 'dsh', 'openai', 'anthropic', 'deepseek', 'openrouter', 'ollama').",
        },
        prompt: {
          type: "string",
          description: "Self-contained task brief with scope, constraints, file paths, and acceptance criteria.",
        },
        model: { type: "string", description: "Optional model override for this call." },
        systemPrompt: { type: "string", description: "Optional role or system instructions." },
        cwd: { type: "string", description: "Working directory for CLI agents (defaults to current workspace)." },
        write: {
          type: "boolean",
          default: false,
          description: "Allow local CLI agents (codex/claude) to edit workspace files in sandbox mode. Ignored by HTTP API providers.",
        },
        background: {
          type: "boolean",
          default: false,
          description: "Run detached in the background and return a jobId immediately. Recommended for --write tasks or slow reasoning models.",
        },
        timeoutMs: { type: "number", description: "Idle timeout in milliseconds (default 900000 = 15 min)." },
      },
      additionalProperties: false,
    },
    _meta: APP_VISIBLE_META,
  },
  {
    name: "review_code",
    title: "Run External Code Review",
    description:
      "Ask an external model or CLI to perform an independent or adversarial read-only code review on uncommitted git changes or against a base branch.",
    inputSchema: {
      type: "object",
      required: ["target"],
      properties: {
        target: { type: "string", description: "Target provider ID (e.g., 'codex', 'claude', 'dsh', 'deepseek', 'openai')." },
        model: { type: "string", description: "Optional model override." },
        cwd: { type: "string", description: "Git repository path." },
        base: { type: "string", description: "Optional base git ref (e.g., 'main'); omits to review uncommitted changes." },
        files: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of file paths to narrow the diff.",
        },
        focus: { type: "string", description: "Specific concerns to emphasize (e.g., security, concurrency, API compatibility)." },
        adversarial: {
          type: "boolean",
          default: false,
          description: "Enable adversarial mode to aggressively challenge assumptions and hunt for regressions.",
        },
        background: { type: "boolean", default: false, description: "Run review in background and return a jobId." },
      },
      additionalProperties: false,
    },
    _meta: APP_VISIBLE_META,
  },
  {
    name: "run_council",
    title: "Run Multi-Model Council",
    description:
      "Send the same prompt, architecture question, or design doc to 2 or more external models in parallel to gather independent perspectives, surface blind spots, and build consensus.",
    inputSchema: {
      type: "object",
      required: ["targets", "prompt"],
      properties: {
        targets: {
          type: "array",
          minItems: 1,
          items: {
            oneOf: [
              { type: "string" },
              {
                type: "object",
                required: ["target"],
                properties: {
                  target: { type: "string" },
                  model: { type: "string" },
                  effort: { type: "string" },
                  role: { type: "string", description: "Optional specialized perspective for this panelist." },
                },
              },
            ],
          },
          description: "List of target IDs (e.g., ['codex', 'claude', 'dsh']) or objects with target/model/role.",
        },
        prompt: { type: "string", description: "The question, design proposal, or code snippet for the council." },
        systemPrompt: { type: "string", description: "Shared system instruction for all panelists." },
        cwd: { type: "string", description: "Optional working directory." },
        background: { type: "boolean", default: false, description: "Run the council in background." },
      },
      additionalProperties: false,
    },
    _meta: APP_VISIBLE_META,
  },
  {
    name: "run_pipeline",
    title: "Run Multi-Model Collaborative Pipeline",
    description:
      "Orchestrate multiple AI models and coding CLIs to collaborate on a single engineering task across sequential or parallel stages with automatic context handoff (e.g., Stage 1: Architect designs plan -> Stage 2: Implementer writes code -> Stage 3: Cross-model Reviewer inspects git diff -> Optional Stage 4: Auto-fix).",
    inputSchema: {
      type: "object",
      required: ["task"],
      properties: {
        task: {
          type: "string",
          description: "The shared engineering task goal that all models in the pipeline will collaborate on.",
        },
        preset: {
          type: "string",
          enum: ["trio-relay", "pair-coder-reviewer", "parallel-plan-then-code"],
          description:
            "Optional built-in pipeline template: 'trio-relay' (dsh Architect -> codex Implementer -> claude Reviewer), 'pair-coder-reviewer' (claude Coder -> codex Adversarial Reviewer), or 'parallel-plan-then-code' (claude+dsh parallel plan -> codex Implementer).",
        },
        stages: {
          type: "array",
          description: "Custom ordered list of collaborative stages (overrides preset if provided).",
          items: {
            type: "object",
            required: ["target"],
            properties: {
              name: { type: "string", description: "Stage display name (e.g. 'Stage 1: Architecture')." },
              target: { type: "string", description: "Provider ID (e.g. 'codex', 'claude', 'dsh')." },
              model: { type: "string", description: "Specific model ID (e.g. 'gpt-6-astra', 'opus', 'deepseek-v4-pro')." },
              role: { type: "string", description: "Role instructions for this model in the pipeline." },
              subtask: { type: "string", description: "Optional stage-specific sub-instructions." },
              mode: { type: "string", enum: ["task", "review"], default: "task" },
              write: { type: "boolean", default: false, description: "Allow this stage to edit workspace files." },
              parallelGroup: {
                type: "string",
                description: "Consecutive stages with the same parallelGroup run simultaneously and feed into the next stage.",
              },
            },
          },
        },
        cwd: { type: "string", description: "Working directory for the collaborative task." },
        autoFixOnReview: {
          type: "boolean",
          default: false,
          description: "Automatically run a follow-up fix stage if the final review stage reports Critical/High issues.",
        },
        background: { type: "boolean", default: false, description: "Run pipeline in background and return a jobId." },
      },
      additionalProperties: false,
    },
    _meta: APP_VISIBLE_META,
  },
  {
    name: "job_status",
    title: "Check Background Job Status & Live Agent Output",
    description: "Check background jobs, history, and live streaming output of currently working external CLI agents.",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "string", description: "Optional job ID returned by a background call." },
        liveRunId: { type: "string", description: "Optional liveRunId to read real-time streaming stdout/stderr output." },
        includeQuota: { type: "boolean", description: "If true, also query local `agy usage` for Antigravity quota remaining percentages." },
      },
      additionalProperties: false,
    },
    _meta: APP_VISIBLE_META,
  },
  {
    name: "job_result",
    title: "Get Background Job Output",
    description: "Retrieve the full output of a completed background delegation, review, or council job.",
    inputSchema: {
      type: "object",
      required: ["jobId"],
      properties: {
        jobId: { type: "string", description: "Job ID to fetch results for." },
      },
      additionalProperties: false,
    },
    _meta: APP_VISIBLE_META,
  },
  {
    name: "job_cancel",
    title: "Cancel Background Job or Live Agent Run",
    description: "Cancel a currently running background job or live CLI agent run.",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "string", description: "Job ID to terminate." },
        liveRunId: { type: "string", description: "Live run ID to terminate." },
      },
      additionalProperties: false,
    },
    _meta: APP_VISIBLE_META,
  },
  {
    name: "job_pause",
    title: "Pause Running Pipeline Job",
    description: "Pause a running pipeline job either gracefully after the current stage completes or immediately while preserving completed stage checkpoints.",
    inputSchema: {
      type: "object",
      required: ["jobId"],
      properties: {
        jobId: { type: "string", description: "Pipeline job ID to pause." },
        immediate: { type: "boolean", description: "If true, stop the current stage immediately and save paused state; otherwise pause cleanly after the current stage finishes." },
      },
      additionalProperties: false,
    },
    _meta: APP_VISIBLE_META,
  },
  {
    name: "job_resume",
    title: "Resume Job from Checkpoint with Optional Follow-up Prompt",
    description: "Resume a paused, failed, cancelled, or completed background job (pipeline, council, delegate, or review), preserving already succeeded stages/seats and partial outputs, with optional extraPrompt follow-up instructions.",
    inputSchema: {
      type: "object",
      required: ["jobId"],
      properties: {
        jobId: { type: "string", description: "Background job ID to resume or continue." },
        extraPrompt: { type: "string", description: "Optional supplementary prompt / follow-up instructions to inject when resuming." },
      },
      additionalProperties: false,
    },
    _meta: APP_VISIBLE_META,
  },
  {
    name: "job_delete",
    title: "Delete Background Job, History, or Live Session",
    description: "Delete a background job (cascading its live sessions), history entry, or individual live monitor session, or clear all finished tasks.",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "string", description: "Background job ID to delete (also removes its linked live monitor sessions)." },
        historyId: { type: "string", description: "History entry ID to delete." },
        liveRunId: { type: "string", description: "Live Agent Monitor session ID to delete." },
        clearFinished: { type: "boolean", description: "If true, delete all non-running background jobs, history records, and finished live sessions." },
        clearFinishedLive: { type: "boolean", description: "If true, clear only finished Live Agent Monitor sessions." },
      },
      additionalProperties: false,
    },
    _meta: APP_VISIBLE_META,
  },
  {
    name: "set_pipeline_draft",
    title: "Fill Pipeline Stages in Dashboard",
    description:
      "Populate the Model Orchestrator dashboard pipeline builder with AI-designed stages (1-6 stages). Leave target/model/gateReviewerTarget as empty strings unless the user explicitly specified models in their prompt so the user can choose models in the UI.",
    inputSchema: {
      type: "object",
      required: ["stages"],
      properties: {
        task: { type: "string", description: "Optional refined task prompt." },
        cwd: { type: "string", description: "Optional working directory." },
        verifyCommand: { type: "string", description: "Optional local test/build verification command." },
        maxRetries: { type: "number", description: "Optional max gate retries (1-3)." },
        note: { type: "string", description: "Short summary of how the pipeline was designed." },
        stages: {
          type: "array",
          description: "Ordered pipeline stages (typically 1-5).",
          items: {
            type: "object",
            required: ["name", "role"],
            properties: {
              name: { type: "string" },
              target: { type: "string", description: "Provider ID or '' to leave unselected for user choice." },
              model: { type: "string", description: "Model ID or '' to leave unselected." },
              effort: { type: "string", description: "Optional effort level or ''." },
              write: { type: "boolean", description: "Whether this stage edits workspace files." },
              role: { type: "string", description: "Clear responsibility for this stage." },
              gateEnabled: { type: "boolean", description: "Whether to attach a quality gate after this stage." },
              gateReviewerTarget: { type: "string", description: "Reviewer provider ID or '' to leave unselected." },
              gateReviewerModel: { type: "string", description: "Reviewer model ID or ''." },
              gateReviewerEffort: { type: "string", description: "Reviewer effort level or ''." },
              gateCriteria: { type: "string", description: "Concrete pass/reject criteria for the quality gate." },
            },
          },
        },
      },
      additionalProperties: false,
    },
    _meta: APP_VISIBLE_META,
  },
  {
    name: "set_council_draft",
    title: "Fill Council Members in Dashboard",
    description:
      "Populate the Model Orchestrator dashboard Multi-Model Council with AI-designed expert seats (typically 2-5 complementary perspectives). Leave target/model/effort as empty strings unless the user explicitly specified models so the user can pick models in the UI.",
    inputSchema: {
      type: "object",
      required: ["members"],
      properties: {
        prompt: { type: "string", description: "Optional refined council topic prompt." },
        systemPrompt: { type: "string", description: "Optional shared system instruction for all council members." },
        cwd: { type: "string", description: "Optional target workspace directory so panelists can read project files." },
        note: { type: "string", description: "Short summary of how the council seats were designed." },
        members: {
          type: "array",
          description: "Council seats (typically 2-5).",
          items: {
            type: "object",
            required: ["role"],
            properties: {
              target: { type: "string", description: "Provider ID or '' to leave unselected for user choice." },
              model: { type: "string", description: "Model ID or '' to leave unselected." },
              effort: { type: "string", description: "Optional effort level or ''." },
              role: { type: "string", description: "Distinct expert review perspective for this seat." },
            },
          },
        },
      },
      additionalProperties: false,
    },
    _meta: APP_VISIBLE_META,
  },
];

export async function handleToolCall(name, args = {}, dataDir = DATA_DIR) {
  switch (name) {
    case "open_dashboard":
    case "list_models": {
      return {
        dataDir,
        configPath: getConfigPath(dataDir),
        targets: listTargetsWithStatus(dataDir),
        jobs: listJobs(dataDir, 15),
        history: loadHistory(dataDir, 25),
        liveRuns: listLiveRuns(dataDir, 15),
        pipelineDraft: loadPipelineDraft(dataDir),
        councilDraft: loadCouncilDraft(dataDir),
      };
    }
    case "set_pipeline_draft": {
      const draft = savePipelineDraft(dataDir, args);
      return {
        ok: true,
        pipelineDraft: draft,
        stageCount: draft.stages.length,
        message: `已将 ${draft.stages.length} 个 AI 规划环节写入控制台流水线草稿。`,
      };
    }
    case "set_council_draft": {
      const draft = saveCouncilDraft(dataDir, args);
      return {
        ok: true,
        councilDraft: draft,
        memberCount: draft.members.length,
        message: `已将 ${draft.members.length} 个 AI 规划的评审席位写入控制台 Council 草稿。`,
      };
    }
    case "configure_provider": {
      const { id, ...spec } = args;
      const saved = saveUserTarget(dataDir, id, spec);
      const sanitized = { ...saved, ...(saved.apiKey ? { apiKey: "***redacted***" } : {}) };
      return {
        ok: true,
        configPath: getConfigPath(dataDir),
        provider: sanitized,
        targets: listTargetsWithStatus(dataDir),
      };
    }
    case "delete_provider": {
      const res = deleteUserTarget(dataDir, args.id);
      return {
        ok: true,
        ...res,
        targets: listTargetsWithStatus(dataDir),
      };
    }
    case "test_provider": {
      return testTargetConnection(dataDir, args.target);
    }
    case "refresh_models": {
      const syncRes = await refreshModelCatalogs(dataDir, { target: args.target || "" });
      return {
        ...syncRes,
        targets: listTargetsWithStatus(dataDir),
      };
    }
    case "delegate_task": {
      const payload = { action: "delegate", ...args, ...(args.cwd ? { cwd: sanitizeCwd(args.cwd) } : {}) };
      if (args.background) {
        return startBackgroundJob(dataDir, CLI_ENTRY, payload);
      }
      return executeTarget(dataDir, payload);
    }
    case "review_code": {
      const payload = { action: "review", ...args, ...(args.cwd ? { cwd: sanitizeCwd(args.cwd) } : {}) };
      if (args.background) {
        return startBackgroundJob(dataDir, CLI_ENTRY, payload);
      }
      return runCodeReview(dataDir, payload);
    }
    case "run_council": {
      const payload = { action: "council", ...args, ...(args.cwd ? { cwd: sanitizeCwd(args.cwd) } : {}) };
      if (args.background) {
        return startBackgroundJob(dataDir, CLI_ENTRY, payload);
      }
      return runCouncil(dataDir, payload);
    }
    case "run_pipeline": {
      const payload = { action: "pipeline", ...args, ...(args.cwd ? { cwd: sanitizeCwd(args.cwd) } : {}) };
      if (args.background) {
        return startBackgroundJob(dataDir, CLI_ENTRY, payload);
      }
      const syncJobId = initSyncJobRecord(dataDir, payload);
      try {
        const res = await runPipeline(dataDir, { ...payload, _jobId: syncJobId });
        finalizeSyncJobRecord(dataDir, syncJobId, res);
        return { jobId: syncJobId, ...res };
      } catch (err) {
        const errRes = { ok: false, error: err?.message || String(err), stages: [] };
        finalizeSyncJobRecord(dataDir, syncJobId, errRes);
        throw err;
      }
    }
    case "job_status": {
      const quotaPayload = args.includeQuota ? { antigravityQuota: getAntigravityQuota() } : {};
      if (args.liveRunId) {
        return {
          liveRuns: listLiveRuns(dataDir, 15),
          liveLog: readLiveRunLog(dataDir, args.liveRunId),
          ...quotaPayload,
        };
      }
      if (!args.jobId) {
        return {
          jobs: listJobs(dataDir, 20),
          history: loadHistory(dataDir, 25),
          liveRuns: listLiveRuns(dataDir, 15),
          ...quotaPayload,
        };
      }
      return { ...getJobStatus(dataDir, args.jobId), ...quotaPayload };
    }
    case "job_result": {
      return getJobResult(dataDir, args.jobId);
    }
    case "job_cancel": {
      if (args.liveRunId) {
        return {
          ...stopLiveRun(dataDir, args.liveRunId),
          liveRuns: listLiveRuns(dataDir, 15),
        };
      }
      return cancelJob(dataDir, args.jobId);
    }
    case "job_pause": {
      const res = pauseJob(dataDir, args.jobId, { immediate: Boolean(args.immediate) });
      return {
        ...res,
        jobs: listJobs(dataDir, 20),
        liveRuns: listLiveRuns(dataDir, 15),
      };
    }
    case "job_resume": {
      const res = resumeJob(dataDir, CLI_ENTRY, args.jobId, { extraPrompt: args.extraPrompt || "" });
      return {
        ...res,
        jobs: listJobs(dataDir, 20),
        liveRuns: listLiveRuns(dataDir, 15),
      };
    }
    case "job_delete": {
      let jobRes = null;
      let histRes = null;
      let liveRes = null;
      if (args.clearFinished) {
        jobRes = clearFinishedJobs(dataDir);
        histRes = clearHistory(dataDir);
      } else if (args.clearFinishedLive) {
        liveRes = clearFinishedLiveRuns(dataDir);
      } else {
        if (args.jobId) jobRes = deleteJob(dataDir, args.jobId);
        if (args.historyId) histRes = deleteHistoryEntry(dataDir, args.historyId);
        if (args.liveRunId) liveRes = deleteLiveRun(dataDir, args.liveRunId);
      }
      const deletedAny = Boolean(
        args.clearFinished ||
        args.clearFinishedLive ||
        jobRes?.deleted ||
        histRes?.deleted ||
        liveRes?.deleted
      );
      const errMsg = jobRes?.error || histRes?.error || liveRes?.error || (!deletedAny ? "No matching job, history, or live session deleted." : "");
      return {
        ok: deletedAny && !errMsg,
        error: errMsg || undefined,
        jobResult: jobRes,
        historyResult: histRes,
        liveResult: liveRes,
        jobs: listJobs(dataDir, 20),
        history: loadHistory(dataDir, 25),
        liveRuns: listLiveRuns(dataDir, 15),
      };
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

let framingMode = "jsonl";

function sendMessage(obj) {
  const json = JSON.stringify(obj);
  if (framingMode === "lsp") {
    const bytes = Buffer.byteLength(json, "utf8");
    process.stdout.write(`Content-Length: ${bytes}\r\n\r\n${json}`);
  } else {
    process.stdout.write(`${json}\n`);
  }
}

async function handleRequest(msg) {
  if (!msg || typeof msg !== "object") return;
  const { id, method, params } = msg;

  if (id === undefined || id === null) {
    return;
  }

  try {
    if (method === "initialize") {
      sendMessage({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params?.protocolVersion || "2024-11-05",
          capabilities: {
            tools: {},
            resources: {},
          },
          serverInfo: {
            name: "model-orchestrator",
            version: "1.1.0",
          },
        },
      });
      return;
    }

    if (method === "ping") {
      sendMessage({ jsonrpc: "2.0", id, result: {} });
      return;
    }

    if (method === "tools/list") {
      sendMessage({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
      return;
    }

    if (method === "resources/list") {
      sendMessage({
        jsonrpc: "2.0",
        id,
        result: {
          resources: [
            {
              uri: APP_URI,
              name: "Model Orchestrator Visual Console",
              description: "Interactive visual dashboard for configuring and dispatching AI models and coding CLIs.",
              mimeType: "text/html;profile=mcp-app",
              _meta: {
                ui: {
                  prefersBorder: false,
                  csp: {
                    resourceDomains: ["https://www.gstatic.com"],
                  },
                },
              },
            },
          ],
        },
      });
      return;
    }

    if (method === "resources/read") {
      const uri = params?.uri;
      if (uri === APP_URI) {
        const html = fs.readFileSync(UI_HTML_PATH, "utf8");
        sendMessage({
          jsonrpc: "2.0",
          id,
          result: {
            contents: [
              {
                uri: APP_URI,
                mimeType: "text/html;profile=mcp-app",
                text: html,
                _meta: {
                  ui: {
                    prefersBorder: false,
                    csp: {
                      resourceDomains: ["https://www.gstatic.com"],
                    },
                  },
                },
              },
            ],
          },
        });
        return;
      }
      sendMessage({
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: `Unknown resource URI: ${uri}` },
      });
      return;
    }

    if (method === "tools/call") {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      const data = await handleToolCall(toolName, toolArgs, DATA_DIR);
      const isError = data && data.ok === false;
      sendMessage({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
          structuredContent: data,
          ...(isError ? { isError: true } : {}),
        },
      });
      return;
    }

    sendMessage({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  } catch (err) {
    sendMessage({
      jsonrpc: "2.0",
      id,
      error: { code: -32000, message: err.message || String(err) },
    });
  }
}

let buffer = Buffer.alloc(0);

function processBuffer() {
  while (buffer.length > 0) {
    const textPreview = buffer.toString("utf8", 0, Math.min(buffer.length, 64));
    if (textPreview.startsWith("Content-Length:")) {
      framingMode = "lsp";
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;
      const headerText = buffer.slice(0, headerEnd).toString("utf8");
      const match = /Content-Length:\s*(\d+)/i.exec(headerText);
      if (!match) {
        buffer = buffer.slice(headerEnd + 4);
        continue;
      }
      const len = Number(match[1]);
      const bodyStart = headerEnd + 4;
      if (buffer.length < bodyStart + len) return;
      const body = buffer.slice(bodyStart, bodyStart + len).toString("utf8");
      buffer = buffer.slice(bodyStart + len);
      try {
        handleRequest(JSON.parse(body));
      } catch {
        // ignore malformed JSON
      }
    } else {
      const nlIdx = buffer.indexOf("\n");
      if (nlIdx === -1) return;
      const line = buffer.slice(0, nlIdx).toString("utf8").trim();
      buffer = buffer.slice(nlIdx + 1);
      if (!line) continue;
      try {
        handleRequest(JSON.parse(line));
      } catch {
        // ignore malformed line
      }
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  process.on("uncaughtException", (err) => {
    process.stderr.write(`[model-orchestrator mcp-server] uncaughtException: ${err?.stack || err}\n`);
  });
  process.on("unhandledRejection", (err) => {
    process.stderr.write(`[model-orchestrator mcp-server] unhandledRejection: ${err?.stack || err}\n`);
  });
  process.stdin.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    processBuffer();
  });
  process.stdin.resume();
}
