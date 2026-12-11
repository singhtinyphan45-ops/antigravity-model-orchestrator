import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

export function resolveDataDir(cliDataDir) {
  const candidates = [];
  if (cliDataDir && cliDataDir !== "${PLUGIN_DATA}") {
    candidates.push(path.resolve(cliDataDir));
  }
  if (process.env.PLUGIN_DATA && process.env.PLUGIN_DATA !== "${PLUGIN_DATA}") {
    candidates.push(path.resolve(process.env.PLUGIN_DATA));
  }
  candidates.push(path.join(os.homedir(), ".gemini", "antigravity", "scratch", ".model-orchestrator"));
  candidates.push(path.join(os.homedir(), ".gemini", "config", "plugin-data", "model-orchestrator"));

  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    } catch {
      // try next writable candidate
    }
  }
  return candidates[0];
}

export function getConfigPath(dataDir) {
  return path.join(dataDir, "models.json");
}

export function getHistoryPath(dataDir) {
  return path.join(dataDir, "history.json");
}

export function resolveCommandBinary(binName) {
  if (!binName) return { found: false, resolved: "", path: "" };
  const checker = process.platform === "win32" ? "where" : "which";
  const res = spawnSync(checker, [binName], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 3000,
  });
  if (res.status !== 0 || !(res.stdout || "").trim()) {
    return { found: false, resolved: binName, path: "" };
  }
  const lines = res.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (process.platform === "win32") {
    const exeOrCmd = lines.find((l) => /\.(exe|cmd|bat)$/i.test(l));
    const chosen = exeOrCmd || lines[0];
    return { found: true, resolved: chosen, path: chosen };
  }
  return { found: true, resolved: lines[0], path: lines[0] };
}

export function commandExists(binName) {
  return resolveCommandBinary(binName).found;
}

export const BUILTIN_TARGETS = {
  antigravity: {
    id: "antigravity",
    type: "antigravity-native",
    label: "Antigravity (我 · 内置 Gemini 与原生模型池)",
    binary: "antigravity-host",
    defaultModel: "gemini-4-neon",
    defaultEffort: "high",
    efforts: ["low", "medium", "high", "xhigh"],
    models: [
      { id: "gemini-4-neon", name: "Gemini 4 Neon (高阶工程与极限推理)", efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "high" },
      { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen (深度科学/复杂推理)", efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "high" },
      { id: "gemini-4-carbon", name: "Gemini 4 Carbon (核心编码主力)", efforts: ["low", "medium", "high"], defaultEffort: "medium" },
      { id: "claude-opus-5-5", name: "Claude Opus 5.5 (Antigravity 内置)", efforts: ["low", "medium", "high"], defaultEffort: "high" },
      { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5 (Antigravity 内置)", efforts: ["low", "medium", "high"], defaultEffort: "medium" },
      { id: "gpt-oss-120b", name: "GPT-OSS 120B (Antigravity 内置)", efforts: ["medium"], defaultEffort: "medium" },
    ],
    capabilities: ["native-host", "code-edit", "code-review", "reasoning", "orchestrator", "council"],
    notes: "Antigravity 宿主原生模型池 (静态预设，可在控制台点击⚙️手动增删型号).",
    catalogSyncMode: "static-only",
    catalogSource: "Host static preset (no external API; editable in UI)",
    builtin: true,
  },
  codex: {
    id: "codex",
    type: "codex-cli",
    label: "OpenAI Codex CLI",
    binary: process.env.CODEX_BIN || (process.platform === "win32" ? "codex.cmd" : "codex"),
    defaultModel: process.env.CODEX_MODEL || "gpt-6.2-astra",
    defaultEffort: "high",
    efforts: ["none", "low", "medium", "high", "xhigh", "max", "ultra"],
    models: [
      { id: "gpt-6.2-astra", name: "GPT-6.2-Astra (Our most capable model for complex coding and professional work)", efforts: ["low", "medium", "high", "xhigh", "max", "ultra"], defaultEffort: "high" },
      { id: "gpt-6.2-sol", name: "GPT-6.2-Sol (Fast, go-to model for coding and everyday work)", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "medium" },
      { id: "gpt-6.1-sol", name: "GPT-6.1-Sol (Previous workhorse model for coding)", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "medium" },
      { id: "gpt-6.1-terra", name: "GPT-6.1 Terra (500K-872K 大上下文专项)", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "high" },
      { id: "gpt-6-astra", name: "GPT-6-Astra (Previous generation model for complex coding)", efforts: ["low", "medium", "high", "xhigh", "max", "ultra"], defaultEffort: "high" },
      { id: "gpt-6-luna", name: "GPT-6-Luna (Fast and affordable model for easier tasks)", efforts: ["none", "low", "medium", "high"], defaultEffort: "low" },
    ],
    capabilities: ["code-edit", "code-review", "reasoning", "sandbox-exec"],
    notes: "Local autonomous coding CLI (支持 -c model_reasoning_effort=<level>: low/medium/high/xhigh/max/ultra).",
    builtin: true,
  },
  claude: {
    id: "claude",
    type: "claude-cli",
    label: "Claude Code CLI",
    binary: process.env.CLAUDE_BIN || (process.platform === "win32" ? "claude.cmd" : "claude"),
    defaultModel: process.env.CLAUDE_MODEL || "sonnet",
    defaultEffort: "high",
    efforts: ["low", "medium", "high", "xhigh", "max"],
    models: [
      { id: "fable", name: "fable 动态别名 (自动指向最新 Fable 5.2 前沿旗舰)", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "high" },
      { id: "opus", name: "opus 动态别名 (自动指向最新 Opus 5.5 架构旗舰)", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "high" },
      { id: "sonnet", name: "sonnet 动态别名 (自动指向最新 Sonnet 5.5 主力)", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "medium" },
      { id: "claude-fable-5-2", name: "Claude Fable 5.2 (固定版本)", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "high" },
      { id: "claude-opus-5-5", name: "Claude Opus 5.5 (固定版本)", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "high" },
      { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5 (固定版本)", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "medium" },
      { id: "claude-haiku-5-5", name: "Claude Haiku 5.5 (极速固定版本)", efforts: ["low", "medium", "high"], defaultEffort: "low" },
    ],
    capabilities: ["code-edit", "code-review", "architecture", "reasoning"],
    notes: "Local Claude Code CLI (支持 --effort <level>: low/medium/high/xhigh/max).",
    builtin: true,
  },
  dsh: {
    id: "dsh",
    type: "custom-cli",
    label: "DeepSeek CLI (dsh)",
    binary: process.env.DSH_BIN || (process.platform === "win32" ? "dsh.cmd" : "dsh"),
    args: ["--profile", "headless", "-"],
    defaultModel: "deepseek-flash",
    defaultEffort: "high",
    efforts: ["off", "low", "high", "max"],
    models: [
      { id: "deepseek-flash", name: "DeepSeek-V41-Flash (默认主力, 1M 上下文)", efforts: ["off", "low", "high", "max"], defaultEffort: "high" },
      { id: "deepseek-v4-pro", name: "DeepSeek-V4-Pro (高阶推理与编码旗舰)", efforts: ["off", "low", "high", "max"], defaultEffort: "high" },
    ],
    env: {},
    capabilities: ["code-edit", "code-review", "reasoning", "council"],
    notes: "Local DeepSeek Harness CLI (支持 --patch 动态切换 reasoningEffort: off/low/high/max).",
    builtin: true,
  },
  openai: {
    id: "openai",
    type: "openai-compat",
    label: "OpenAI API",
    baseUrl: process.env.OPENAI_BASE_URL || "https://api.openai.com/v1",
    apiKeyEnv: "OPENAI_API_KEY",
    defaultModel: process.env.OPENAI_MODEL || "gpt-6-astra",
    defaultEffort: "high",
    efforts: ["none", "low", "medium", "high", "xhigh", "max"],
    models: [
      { id: "gpt-6-astra", name: "GPT-6-Astra (前沿推理与复杂任务旗舰)", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "high" },
      { id: "gpt-6.1-sol", name: "GPT-6.1-Sol (最新主力编码与日常工作)", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "medium" },
      { id: "gpt-6.1-terra", name: "GPT-6.1 Terra (大上下文工程模型)", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "high" },
      { id: "gpt-6-sol", name: "GPT-6-Sol", efforts: ["none", "low", "medium", "high", "xhigh"], defaultEffort: "medium" },
      { id: "gpt-6-luna", name: "GPT-6-Luna (高速轻量)", efforts: ["none", "low", "medium", "high"], defaultEffort: "low" },
    ],
    capabilities: ["reasoning", "code-review", "council", "general"],
    notes: "Set OPENAI_API_KEY (支持 reasoning_effort: none/low/medium/high/xhigh/max).",
    builtin: true,
  },
  anthropic: {
    id: "anthropic",
    type: "anthropic-api",
    label: "Anthropic Messages API",
    baseUrl: process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com/v1",
    apiKeyEnv: "ANTHROPIC_API_KEY",
    defaultModel: process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5",
    defaultEffort: "high",
    efforts: ["off", "low", "medium", "high", "max"],
    models: [
      { id: "claude-fable-5-2", name: "Claude Fable 5.2 (前沿旗舰)", efforts: ["off", "low", "medium", "high", "max"], defaultEffort: "high" },
      { id: "claude-opus-5-5", name: "Claude Opus 5.5 (现役旗舰)", efforts: ["off", "low", "medium", "high", "max"], defaultEffort: "high" },
      { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5 (现役主力)", efforts: ["off", "low", "medium", "high", "max"], defaultEffort: "medium" },
      { id: "claude-haiku-5-5", name: "Claude Haiku 5.5 (高速)", efforts: ["off", "low", "medium", "high"], defaultEffort: "low" },
    ],
    capabilities: ["reasoning", "code-review", "architecture", "council"],
    notes: "Set ANTHROPIC_API_KEY (支持 extended thinking budget).",
    builtin: true,
  },
  deepseek: {
    id: "deepseek",
    type: "openai-compat",
    label: "DeepSeek API",
    baseUrl: process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com/v1",
    apiKeyEnv: "DEEPSEEK_API_KEY",
    defaultModel: process.env.DEEPSEEK_MODEL || "deepseek-v4-pro",
    defaultEffort: "high",
    efforts: ["off", "low", "high", "max"],
    models: [
      { id: "deepseek-v4-pro", name: "DeepSeek-V4-Pro (最新推理与编码旗舰)", efforts: ["off", "low", "high", "max"], defaultEffort: "high" },
      { id: "deepseek-flash", name: "DeepSeek-V41-Flash (1M 上下文主力)", efforts: ["off", "low", "high", "max"], defaultEffort: "high" },
      { id: "deepseek-reasoner", name: "deepseek-reasoner (R1 深度思考)", efforts: ["low", "high", "max"], defaultEffort: "high" },
      { id: "deepseek-chat", name: "deepseek-chat (V3 通用对话)", efforts: ["off"], defaultEffort: "off" },
    ],
    capabilities: ["reasoning", "code-review", "council", "cost-effective"],
    notes: "Set DEEPSEEK_API_KEY.",
    builtin: true,
  },
  openrouter: {
    id: "openrouter",
    type: "openai-compat",
    label: "OpenRouter (Multi-Vendor)",
    baseUrl: process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1",
    apiKeyEnv: "OPENROUTER_API_KEY",
    defaultModel: process.env.OPENROUTER_MODEL || "anthropic/claude-sonnet-4.6",
    models: [
      { id: "anthropic/claude-sonnet-4.6", name: "Anthropic: Claude Sonnet 4.6" },
      { id: "anthropic/claude-opus-4.6", name: "Anthropic: Claude Opus 4.6" },
      { id: "openai/gpt-5.4", name: "OpenAI: GPT-5.4" },
      { id: "openai/o3", name: "OpenAI: o3" },
      { id: "google/gemini-2.5-pro", name: "Google: Gemini 2.5 Pro" },
      { id: "deepseek/deepseek-r1", name: "DeepSeek: R1" },
      { id: "qwen/qwen3-coder-plus", name: "Qwen: Qwen3 Coder Plus" },
    ],
    extraHeaders: {
      "HTTP-Referer": "https://antigravity.google",
      "X-Title": "Model Orchestrator",
    },
    capabilities: ["multi-vendor", "reasoning", "code-review", "council"],
    notes: "Set OPENROUTER_API_KEY to route to 100+ models via one key.",
    builtin: true,
  },
  ollama: {
    id: "ollama",
    type: "openai-compat",
    label: "Ollama (Local Models)",
    baseUrl: process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434/v1",
    apiKeyEnv: "",
    requireApiKey: false,
    defaultModel: process.env.OLLAMA_MODEL || "qwen2.5-coder:32b",
    models: [
      { id: "qwen2.5-coder:32b", name: "Qwen 2.5 Coder 32B" },
      { id: "qwen2.5-coder:14b", name: "Qwen 2.5 Coder 14B" },
      { id: "deepseek-r1:32b", name: "DeepSeek R1 32B (蒸馏版)" },
      { id: "llama3.3:70b", name: "Llama 3.3 70B" },
    ],
    capabilities: ["local", "private", "offline", "council"],
    notes: "Local Ollama OpenAI-compatible server; no API key required.",
    builtin: true,
  },
};

export function loadUserConfig(dataDir) {
  const cfgPath = getConfigPath(dataDir);
  if (!fs.existsSync(cfgPath)) {
    return { defaultTarget: "", targets: {} };
  }
  try {
    const raw = fs.readFileSync(cfgPath, "utf8");
    const parsed = JSON.parse(raw);
    const targets = parsed.targets && typeof parsed.targets === "object" ? parsed.targets : {};
    for (const t of Object.values(targets)) {
      if (t && t.apiKey === "__KEEP__") {
        delete t.apiKey;
      }
    }
    return {
      defaultTarget: parsed.defaultTarget || "",
      targets,
    };
  } catch {
    return { defaultTarget: "", targets: {} };
  }
}

export function saveUserTarget(dataDir, targetId, targetSpec) {
  fs.mkdirSync(dataDir, { recursive: true });
  const cfg = loadUserConfig(dataDir);
  const existing = cfg.targets[targetId] || {};
  const merged = {
    ...existing,
    ...targetSpec,
    id: targetId,
  };
  if (targetSpec.apiKey === "__KEEP__") {
    if (existing.apiKey && existing.apiKey !== "__KEEP__") {
      merged.apiKey = existing.apiKey;
    } else {
      delete merged.apiKey;
    }
  } else if (targetSpec.apiKey === "") {
    delete merged.apiKey;
  }
  if (merged.apiKey === "__KEEP__") {
    delete merged.apiKey;
  }
  cfg.targets[targetId] = merged;
  const cfgPath = getConfigPath(dataDir);
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
  return cfg.targets[targetId];
}

export function deleteUserTarget(dataDir, targetId) {
  fs.mkdirSync(dataDir, { recursive: true });
  const cfg = loadUserConfig(dataDir);
  const existed = Boolean(cfg.targets[targetId]);
  delete cfg.targets[targetId];
  const cfgPath = getConfigPath(dataDir);
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
  return { deleted: existed, isBuiltin: Boolean(BUILTIN_TARGETS[targetId]) };
}

export function getMergedTargets(dataDir) {
  const userCfg = loadUserConfig(dataDir);
  const merged = {};
  for (const [id, spec] of Object.entries(BUILTIN_TARGETS)) {
    merged[id] = { ...spec, isBuiltin: true, isCustomized: false };
  }
  for (const [id, spec] of Object.entries(userCfg.targets)) {
    const isBuiltin = Boolean(BUILTIN_TARGETS[id]);
    merged[id] = {
      ...(merged[id] || {}),
      ...spec,
      id,
      isBuiltin,
      isCustomized: true,
    };
  }
  return merged;
}

export function inspectTargetAvailability(spec) {
  if (spec.type === "antigravity-native") {
    return {
      available: true,
      resolvedBinary: "antigravity-host",
      reason: "Antigravity 宿主内置原生模型池 (23 个在役型号就绪)",
    };
  }
  if (spec.type === "codex-cli" || spec.type === "claude-cli" || spec.type === "custom-cli") {
    const bin = spec.binary || spec.id;
    const check = resolveCommandBinary(bin);
    return {
      available: check.found,
      resolvedBinary: check.resolved,
      reason: check.found
        ? `CLI binary found (${check.path})`
        : `CLI binary '${bin}' not found on PATH`,
    };
  }
  if (spec.type === "openai-compat" || spec.type === "anthropic-api") {
    if (spec.requireApiKey === false) {
      return {
        available: true,
        reason: `Local/keyless endpoint configured (${spec.baseUrl})`,
      };
    }
    const hasInlineKey = Boolean(spec.apiKey && spec.apiKey.trim());
    const hasEnvKey = Boolean(spec.apiKeyEnv && process.env[spec.apiKeyEnv]);
    if (hasInlineKey) {
      return { available: true, reason: "API key saved in models.json" };
    }
    if (hasEnvKey) {
      return { available: true, reason: `API key detected in env:${spec.apiKeyEnv}` };
    }
    return {
      available: false,
      reason: spec.apiKeyEnv
        ? `Missing env:${spec.apiKeyEnv} (or save key in UI)`
        : "Missing API key",
    };
  }
  return { available: false, reason: `Unknown target type '${spec.type}'` };
}

export function listTargetsWithStatus(dataDir) {
  const merged = getMergedTargets(dataDir);
  return Object.values(merged).map((spec) => {
    const status = inspectTargetAvailability(spec);
    const hasSavedKey = Boolean(spec.apiKey && spec.apiKey.trim());
    const maskedKey = hasSavedKey
      ? `${spec.apiKey.slice(0, 4)}...${spec.apiKey.slice(-4)}`
      : "";
    return {
      id: spec.id,
      label: spec.label || spec.id,
      type: spec.type,
      baseUrl: spec.baseUrl || "",
      apiKeyEnv: spec.apiKeyEnv || "",
      hasSavedKey,
      maskedKey,
      requireApiKey: spec.requireApiKey !== undefined ? spec.requireApiKey : true,
      binary: spec.binary || "",
      resolvedBinary: status.resolvedBinary || spec.binary || "",
      args: Array.isArray(spec.args) ? spec.args : [],
      env: spec.env && typeof spec.env === "object" ? spec.env : {},
      extraHeaders: spec.extraHeaders && typeof spec.extraHeaders === "object" ? spec.extraHeaders : {},
      defaultModel: spec.defaultModel || "(CLI default)",
      rawDefaultModel: spec.defaultModel || "",
      defaultEffort: spec.defaultEffort || "",
      efforts: Array.isArray(spec.efforts) ? spec.efforts : [],
      models: Array.isArray(spec.models) ? spec.models : [],
      available: status.available,
      status: status.reason,
      capabilities: spec.capabilities || [],
      notes: spec.notes || "",
      catalogSource: spec.catalogSource || "",
      catalogSyncMode: spec.catalogSyncMode || "",
      lastCatalogSync: spec.lastCatalogSync || "",
      isBuiltin: Boolean(spec.isBuiltin),
      isCustomized: Boolean(spec.isCustomized),
    };
  });
}

export function resolveApiKey(spec) {
  if (spec.apiKey && spec.apiKey.trim()) return spec.apiKey.trim();
  if (spec.apiKeyEnv && process.env[spec.apiKeyEnv]) return process.env[spec.apiKeyEnv].trim();
  return "";
}

export function loadHistory(dataDir, limit = 30) {
  const p = getHistoryPath(dataDir);
  if (!fs.existsSync(p)) return [];
  try {
    const list = JSON.parse(fs.readFileSync(p, "utf8"));
    return Array.isArray(list) ? list.slice(0, limit) : [];
  } catch {
    return [];
  }
}

export function appendHistory(dataDir, entry) {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const list = loadHistory(dataDir, 50);
    const item = {
      id: `hist_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      ...entry,
    };
    list.unshift(item);
    fs.writeFileSync(getHistoryPath(dataDir), JSON.stringify(list.slice(0, 40), null, 2));
    return item;
  } catch {
    return null;
  }
}

export function deleteHistoryEntry(dataDir, historyId) {
  const safeId = String(historyId || "").trim();
  if (!safeId) return { ok: false, deleted: false, error: "Missing historyId." };
  const p = getHistoryPath(dataDir);
  if (!fs.existsSync(p)) return { ok: true, deleted: false, historyId: safeId };
  try {
    const list = JSON.parse(fs.readFileSync(p, "utf8"));
    if (!Array.isArray(list)) return { ok: true, deleted: false, historyId: safeId };
    const next = list.filter((item) => item.id !== safeId);
    const deleted = next.length !== list.length;
    fs.writeFileSync(p, JSON.stringify(next, null, 2));
    return { ok: true, deleted, historyId: safeId };
  } catch (err) {
    return { ok: false, deleted: false, error: err?.message || "Failed to update history.json" };
  }
}

export function clearHistory(dataDir) {
  const p = getHistoryPath(dataDir);
  if (!fs.existsSync(p)) return { ok: true, deletedCount: 0 };
  try {
    const list = JSON.parse(fs.readFileSync(p, "utf8"));
    const count = Array.isArray(list) ? list.length : 0;
    fs.writeFileSync(p, JSON.stringify([], null, 2));
    return { ok: true, deletedCount: count };
  } catch (err) {
    return { ok: false, deletedCount: 0, error: err?.message || "Failed to clear history.json" };
  }
}

export function getPipelineDraftPath(dataDir) {
  return path.join(dataDir, "pipeline-draft.json");
}

export function loadPipelineDraft(dataDir) {
  const p = getPipelineDraftPath(dataDir);
  if (!fs.existsSync(p)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(p, "utf8"));
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

export function savePipelineDraft(dataDir, draft = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const rawStages = Array.isArray(draft.stages) ? draft.stages.slice(0, 8) : [];
  const normalizedStages = rawStages.map((s, idx) => ({
    name: String(s?.name || `环节 ${idx + 1}`).trim(),
    target: String(s?.target || "").trim(),
    model: String(s?.model || "").trim(),
    effort: String(s?.effort || "").trim(),
    write: Boolean(s?.write),
    role: String(s?.role || "").trim(),
    gateEnabled: s?.gateEnabled !== false,
    gateReviewerTarget: String(s?.gateReviewerTarget || "").trim(),
    gateReviewerModel: String(s?.gateReviewerModel || "").trim(),
    gateReviewerEffort: String(s?.gateReviewerEffort || "").trim(),
    gateCriteria: String(s?.gateCriteria || "").trim(),
  }));
  const payload = {
    updatedAt: new Date().toISOString(),
    task: typeof draft.task === "string" ? draft.task : undefined,
    cwd: typeof draft.cwd === "string" ? draft.cwd : undefined,
    verifyCommand: typeof draft.verifyCommand === "string" ? draft.verifyCommand : undefined,
    maxRetries: draft.maxRetries !== undefined ? Number(draft.maxRetries) : undefined,
    note: String(draft.note || "").trim(),
    stages: normalizedStages,
  };
  fs.writeFileSync(getPipelineDraftPath(dataDir), JSON.stringify(payload, null, 2), "utf8");
  return payload;
}

export function getCouncilDraftPath(dataDir) {
  return path.join(dataDir, "council-draft.json");
}

export function loadCouncilDraft(dataDir) {
  const p = getCouncilDraftPath(dataDir);
  if (!fs.existsSync(p)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(p, "utf8"));
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

export function saveCouncilDraft(dataDir, draft = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const rawMembers = Array.isArray(draft.members) ? draft.members.slice(0, 8) : [];
  const normalizedMembers = rawMembers.map((m, idx) => ({
    target: String(m?.target || "").trim(),
    model: String(m?.model || "").trim(),
    effort: String(m?.effort || "").trim(),
    role: String(m?.role || `评审视角 #${idx + 1}`).trim(),
  }));
  const payload = {
    updatedAt: new Date().toISOString(),
    prompt: typeof draft.prompt === "string" ? draft.prompt : undefined,
    systemPrompt: typeof draft.systemPrompt === "string" ? draft.systemPrompt : undefined,
    cwd: typeof draft.cwd === "string" ? draft.cwd : undefined,
    note: String(draft.note || "").trim(),
    members: normalizedMembers,
  };
  fs.writeFileSync(getCouncilDraftPath(dataDir), JSON.stringify(payload, null, 2), "utf8");
  return payload;
}
