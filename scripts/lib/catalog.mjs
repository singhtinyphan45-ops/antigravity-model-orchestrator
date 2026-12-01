import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  getMergedTargets,
  inspectTargetAvailability,
  loadUserConfig,
  resolveApiKey,
  resolveCommandBinary,
  saveUserTarget,
} from "./config.mjs";

// Explicitly retired / deprecated models that should always be pruned and migrated
export const KNOWN_RETIRED_MODELS = {
  codex: {
    "gpt-6-sol": "gpt-6.2-sol",
    "gpt-5.6-sol": "gpt-6.2-sol",
    "gpt-5.6-terra": "gpt-6.1-terra",
    "gpt-5.6-luna": "gpt-6-luna",
    "gpt-5.4": "gpt-6.2-sol",
    "gpt-5.4-mini": "gpt-6-luna",
    "gpt-5.5": "gpt-6.2-sol",
    "gpt-5.2": "gpt-6.2-sol",
    "gpt-5.1": "gpt-6.2-sol",
    "gpt-4.1": "gpt-6.2-sol",
    "o3": "gpt-6.2-astra",
    "o4-mini": "gpt-6-luna",
  },
  openai: {
    "gpt-6-sol": "gpt-6.2-sol",
    "gpt-5.4": "gpt-6.2-astra",
    "gpt-5.4-mini": "gpt-6-luna",
    "gpt-4.1": "gpt-6.2-sol",
    "o3": "gpt-6.2-astra",
    "o4-mini": "gpt-6-luna",
  },
  claude: {
    "claude-sonnet-3-7": "claude-sonnet-5-5",
    "claude-haiku-3-5": "claude-haiku-5-5",
    "claude-haiku-3-55": "claude-haiku-5-5",
    "claude-sonnet-4": "claude-sonnet-5-5",
    "claude-sonnet-4-0": "claude-sonnet-5-5",
    "claude-sonnet-4-20250514": "claude-sonnet-5-5",
    "claude-opus-4": "claude-opus-5-5",
    "claude-opus-4-0": "claude-opus-5-5",
    "claude-opus-4-1": "claude-opus-5-5",
    "claude-opus-4-20250514": "claude-opus-5-5",
    "claude-sonnet-4-5": "claude-sonnet-5-5",
    "claude-sonnet-4-6": "claude-sonnet-5-5",
    "claude-opus-4-5": "claude-opus-5-5",
    "claude-opus-4-6": "claude-opus-5-5",
    "claude-opus-4-7": "claude-opus-5-5",
    "claude-opus-4-8": "claude-opus-5-5",
    "claude-haiku-4-5": "claude-haiku-5-5",
  },
  anthropic: {
    "claude-sonnet-4-6": "claude-sonnet-5-5",
    "claude-opus-4-6": "claude-opus-5-5",
    "claude-haiku-4-5": "claude-haiku-5-5",
  },
  openrouter: {
    "anthropic/claude-sonnet-4.6": "anthropic/claude-sonnet-5.5",
    "anthropic/claude-opus-4.6": "anthropic/claude-opus-5.5",
    "openai/gpt-5.4": "openai/gpt-6.2-astra",
    "openai/o3": "openai/gpt-6.2-astra",
  },
};

function findActualCodexExe(resolvedBin) {
  if (!resolvedBin) return "";
  if (/\.exe$/i.test(resolvedBin) && fs.existsSync(resolvedBin)) return resolvedBin;
  const npmDir = path.dirname(resolvedBin);
  const candidate = path.join(
    npmDir,
    "node_modules",
    "@openai",
    "codex",
    "node_modules",
    "@openai",
    "codex-win32-x64",
    "vendor",
    "x86_64-pc-windows-msvc",
    "bin",
    "codex.exe"
  );
  if (fs.existsSync(candidate)) return candidate;
  return "";
}

function discoverCodexModels(spec) {
  const check = resolveCommandBinary(spec.binary || "codex");
  const exePath = findActualCodexExe(check.path);
  if (!exePath || !fs.existsSync(exePath)) {
    return null;
  }

  const buf = fs.readFileSync(exePath);
  const text = buf.toString("latin1");

  // Locate the start of the embedded models.json dynamically without hardcoding any model slug
  const startMatch = /\{\s*"models":\s*\[\s*\{\s*"slug":/.exec(text);
  if (!startMatch) return null;

  const startIdx = startMatch.index;
  const chunk = text.slice(startIdx, Math.min(text.length, startIdx + 1_200_000));

  // Extract balanced JSON object for {"models": [...]}
  // Only handle backslash escapes when inside a JSON string literal!
  let parsedCatalog = null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < chunk.length; i++) {
    const ch = chunk[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        try {
          parsedCatalog = JSON.parse(chunk.slice(0, i + 1));
        } catch {
          parsedCatalog = null;
        }
        break;
      }
    }
  }

  const activeModels = [];
  const prunedModels = [];
  const seen = new Set();

  if (parsedCatalog && Array.isArray(parsedCatalog.models)) {
    for (const item of parsedCatalog.models) {
      const slug = (item.slug || "").trim();
      if (!slug || seen.has(slug)) continue;
      seen.add(slug);

      const displayName = (item.display_name || slug).trim();
      const desc = (item.description || "").trim();
      const isInternal = slug === "codex-auto-review" || slug.includes("daybreak-red") || item.visibility === "hide";
      const isLegacyOrOld = /\b(Legacy|Older generation|Older balanced|Older fast)\b/i.test(desc);

      if (isInternal) continue;
      if (isLegacyOrOld) {
        prunedModels.push({ id: slug, reason: `Marked as '${desc}' in codex.exe` });
        continue;
      }

      const efforts = Array.isArray(item.supported_reasoning_levels)
        ? item.supported_reasoning_levels.map((r) => r.effort).filter(Boolean)
        : ["low", "medium", "high", "xhigh", "max"];
      const defaultEffort = item.default_reasoning_level || efforts[0] || "medium";

      activeModels.push({
        id: slug,
        name: desc ? `${displayName} (${desc.replace(/\.$/, "")})` : displayName,
        efforts,
        defaultEffort,
        status: "active",
      });
    }
  }

  // Record explicitly retired models found in codex binary migration table
  for (const [oldId, replacement] of Object.entries(KNOWN_RETIRED_MODELS.codex)) {
    if (!prunedModels.some((p) => p.id === oldId)) {
      prunedModels.push({
        id: oldId,
        reason: `Retired / no longer offered in Codex (replaced by ${replacement})`,
        replacedBy: replacement,
      });
    }
  }

  if (activeModels.length === 0) return null;
  const preferredDefault =
    activeModels.find((m) => m.id === "gpt-6.2-astra")?.id || activeModels[0].id;
  return {
    source: `codex.exe bundled catalog (${path.basename(exePath)})`,
    defaultModel: preferredDefault,
    models: activeModels,
    pruned: prunedModels,
  };
}

function findActualClaudeExe(resolvedBin) {
  if (!resolvedBin) return "";
  if (/\.exe$/i.test(resolvedBin) && fs.existsSync(resolvedBin)) return resolvedBin;
  const npmDir = path.dirname(resolvedBin);
  const candidate = path.join(
    npmDir,
    "node_modules",
    "@anthropic-ai",
    "claude-code",
    "bin",
    "claude.exe"
  );
  if (fs.existsSync(candidate)) return candidate;
  return "";
}

function discoverClaudeModels(spec) {
  const check = resolveCommandBinary(spec.binary || "claude");
  const exePath = findActualClaudeExe(check.path);
  if (!exePath || !fs.existsSync(exePath)) {
    return null;
  }

  const buf = fs.readFileSync(exePath);
  const text = buf.toString("latin1");
  const matches = text.match(/\bclaude-(?:opus|sonnet|haiku|fable)-[0-9]+(?:-[0-9]+)?\b/g) || [];
  const unique = Array.from(new Set(matches)).sort();

  // Determine the highest major generation present in the binary (e.g. 5)
  let maxMajor = 4;
  for (const id of unique) {
    const m = /^claude-(?:opus|sonnet|haiku|fable)-([0-9]+)/.exec(id);
    if (m) {
      const maj = Number(m[1]);
      if (maj > maxMajor && maj < 20) maxMajor = maj;
    }
  }

  // Keep only the highest point release for each family in the latest major generation
  const latestByFamily = new Map();
  const prunedModels = [];

  for (const id of unique) {
    const m = /^claude-(opus|sonnet|haiku|fable)-([0-9]+)(?:-([0-9]+))?$/.exec(id);
    if (!m) continue;
    const [, family, majStr, minStr] = m;
    const maj = Number(majStr);
    const min = minStr !== undefined ? Number(minStr) : 0;

    if (maj >= 2000) continue; // date suffix

    if (maj < maxMajor) {
      prunedModels.push({
        id,
        reason: `Superseded generation v${maj} (current active generation is v${maxMajor})`,
        replacedBy: family,
      });
      continue;
    }

    const prev = latestByFamily.get(family);
    if (!prev || min > prev.min) {
      if (prev) {
        prunedModels.push({
          id: prev.id,
          reason: `Superseded by newer point release claude-${family}-${maj}-${min}`,
          replacedBy: id,
        });
      }
      latestByFamily.set(family, { id, family, maj, min });
    } else if (min < prev.min) {
      prunedModels.push({
        id,
        reason: `Superseded by newer point release ${prev.id}`,
        replacedBy: prev.id,
      });
    }
  }

  const activeModels = [
    { id: "sonnet", name: `sonnet 动态别名 (自动指向当前最新 Sonnet ${maxMajor}.x)` },
    { id: "opus", name: `opus 动态别名 (自动指向当前最新 Opus ${maxMajor}.x)` },
    { id: "fable", name: `fable 动态别名 (自动指向当前最新 Fable ${maxMajor}.x 前沿模型)` },
  ];

  for (const family of ["fable", "opus", "sonnet", "haiku"]) {
    const entry = latestByFamily.get(family);
    if (entry) {
      const label = `Claude ${family.charAt(0).toUpperCase() + family.slice(1)} ${entry.maj}${entry.min ? "." + entry.min : ""} (现役最新固定版本)`;
      activeModels.push({ id: entry.id, name: label, status: "active" });
    }
  }

  return {
    source: `claude.exe binary scan (v${maxMajor}.x active generation)`,
    defaultModel: "sonnet",
    models: activeModels,
    pruned: prunedModels,
  };
}

function discoverDshModels(spec) {
  const check = resolveCommandBinary(spec.binary || "dsh");
  if (!check.found) return null;
  const npmDir = path.dirname(check.path);
  const modelsJs = path.join(
    npmDir,
    "node_modules",
    "@deepseek-ai",
    "dsh",
    "node_modules",
    "@deepseek-ai",
    "dsh-llm-deepseek",
    "lib",
    "index.js"
  );
  if (!fs.existsSync(modelsJs)) return null;

  const text = fs.readFileSync(modelsJs, "utf8");
  const blockMatch = /const DEFAULT_MODELS\s*=\s*\[([\s\S]*?)\];/.exec(text);
  if (!blockMatch) return null;

  const entries = [];
  const itemRe = /\{\s*id:\s*"([^"]+)",\s*name:\s*"([^"]+)"(?:,\s*description:\s*"([^"]+)")?/g;
  let m;
  while ((m = itemRe.exec(blockMatch[1])) !== null) {
    entries.push({
      id: m[1],
      name: m[3] ? `${m[2]} (${m[3].replace(/\.$/, "")})` : `${m[2]} (dsh 官方内置主力型号)`,
      status: "active",
    });
  }

  if (entries.length === 0) return null;
  return {
    source: "dsh-llm-deepseek DEFAULT_MODELS catalog",
    defaultModel: entries[0].id,
    models: entries,
    pruned: [],
  };
}

// Local AI coding harnesses auto-discovered when user clicks "Refresh Models" (refresh_models)
export const DISCOVERABLE_LOCAL_HARNESSES = [
  {
    id: "codebuddy",
    label: "Tencent CodeBuddy CLI",
    type: "custom-cli",
    binaries: process.platform === "win32" ? ["codebuddy.cmd", "codebuddy", "cbc.cmd", "cbc"] : ["codebuddy", "cbc"],
    args: ["-p", "--output-format", "text"],
    defaultModel: "default-model",
    defaultEffort: "high",
    efforts: ["minimal", "low", "medium", "high", "xhigh", "max"],
    models: [
      { id: "default-model", name: "default-model (CodeBuddy 默认主力)", status: "active" },
      { id: "balanced-model", name: "balanced-model (均衡模式)", status: "active" },
      { id: "fast-model", name: "fast-model (高速轻量)", status: "active" },
      { id: "primary-model", name: "primary-model (主力编码)", status: "active" },
      { id: "deep-model", name: "deep-model (深度推理)", status: "active" },
    ],
    capabilities: ["code-edit", "code-review", "reasoning", "council"],
    notes: "Local Tencent CodeBuddy Code CLI (支持 --model / --effort / --permission-mode / -p 无头模式).",
  },
  {
    id: "qwen",
    label: "Qwen Code CLI",
    type: "custom-cli",
    binaries: process.platform === "win32" ? ["qwen.cmd", "qwen"] : ["qwen"],
    args: ["-p", "{{PROMPT}}"],
    defaultModel: "qwen-coder",
    defaultEffort: "",
    efforts: [],
    models: [{ id: "qwen-coder", name: "Qwen Coder (CLI 默认)", status: "active" }],
    capabilities: ["code-edit", "code-review", "reasoning", "council"],
    notes: "Auto-discovered local Qwen Code CLI.",
  },
  {
    id: "opencode",
    label: "OpenCode CLI",
    type: "custom-cli",
    binaries: process.platform === "win32" ? ["opencode.cmd", "opencode.exe", "opencode"] : ["opencode"],
    args: ["run", "{{PROMPT}}"],
    defaultModel: "default",
    defaultEffort: "",
    efforts: [],
    models: [{ id: "default", name: "OpenCode CLI 默认模型", status: "active" }],
    capabilities: ["code-edit", "code-review", "reasoning", "council"],
    notes: "Auto-discovered local OpenCode CLI.",
  },
  {
    id: "aider",
    label: "Aider CLI",
    type: "custom-cli",
    binaries: process.platform === "win32" ? ["aider.exe", "aider.cmd", "aider"] : ["aider"],
    args: ["--message", "{{PROMPT}}", "--yes-always", "--no-auto-commits"],
    defaultModel: "default",
    defaultEffort: "",
    efforts: [],
    models: [{ id: "default", name: "Aider CLI 默认模型", status: "active" }],
    capabilities: ["code-edit", "code-review", "council"],
    notes: "Auto-discovered local Aider coding harness.",
  },
  {
    id: "goose",
    label: "Goose CLI",
    type: "custom-cli",
    binaries: process.platform === "win32" ? ["goose.exe", "goose.cmd", "goose"] : ["goose"],
    args: ["run", "--text", "{{PROMPT}}"],
    defaultModel: "default",
    defaultEffort: "",
    efforts: [],
    models: [{ id: "default", name: "Goose CLI 默认模型", status: "active" }],
    capabilities: ["code-edit", "reasoning", "council"],
    notes: "Auto-discovered local Goose agent CLI.",
  },
  {
    id: "cline",
    label: "Cline CLI",
    type: "custom-cli",
    binaries: process.platform === "win32" ? ["cline.cmd", "cline"] : ["cline"],
    args: ["{{PROMPT}}"],
    defaultModel: "default",
    defaultEffort: "",
    efforts: [],
    models: [{ id: "default", name: "Cline CLI 默认模型", status: "active" }],
    capabilities: ["code-edit", "code-review", "council"],
    notes: "Auto-discovered local Cline CLI.",
  },
  {
    id: "kimi",
    label: "Kimi CLI",
    type: "custom-cli",
    binaries: process.platform === "win32" ? ["kimi.cmd", "kimi.exe", "kimi"] : ["kimi"],
    args: ["-p", "{{PROMPT}}"],
    defaultModel: "default",
    defaultEffort: "",
    efforts: [],
    models: [{ id: "default", name: "Kimi CLI 默认模型", status: "active" }],
    capabilities: ["code-edit", "reasoning", "council"],
    notes: "Auto-discovered local Kimi CLI.",
  },
  {
    id: "cursor-agent",
    label: "Cursor Agent CLI",
    type: "custom-cli",
    binaries: process.platform === "win32" ? ["cursor-agent.cmd", "cursor-agent.exe", "cursor-agent"] : ["cursor-agent"],
    args: ["-p", "{{PROMPT}}"],
    defaultModel: "default",
    defaultEffort: "",
    efforts: [],
    models: [{ id: "default", name: "Cursor Agent CLI 默认模型", status: "active" }],
    capabilities: ["code-edit", "code-review", "reasoning", "council"],
    notes: "Auto-discovered local Cursor Agent CLI.",
  },
  {
    id: "iflow",
    label: "iFlow CLI",
    type: "custom-cli",
    binaries: process.platform === "win32" ? ["iflow.cmd", "iflow"] : ["iflow"],
    args: ["-p", "{{PROMPT}}"],
    defaultModel: "default",
    defaultEffort: "",
    efforts: [],
    models: [{ id: "default", name: "iFlow CLI 默认模型", status: "active" }],
    capabilities: ["code-edit", "reasoning", "council"],
    notes: "Auto-discovered local iFlow CLI.",
  },
  {
    id: "kiro-cli",
    label: "Kiro CLI",
    type: "custom-cli",
    binaries: process.platform === "win32" ? ["kiro-cli.exe", "kiro-cli.cmd", "kiro-cli"] : ["kiro-cli"],
    args: ["chat", "--no-interactive", "{{PROMPT}}"],
    defaultModel: "default",
    defaultEffort: "",
    efforts: [],
    models: [{ id: "default", name: "Kiro CLI 默认模型", status: "active" }],
    capabilities: ["code-edit", "reasoning", "council"],
    notes: "Auto-discovered local Kiro CLI.",
  },
];

function discoverCodeBuddyModels(spec) {
  const check = resolveCommandBinary(spec.binary || (process.platform === "win32" ? "codebuddy.cmd" : "codebuddy"));
  if (!check.found) return null;
  const bin = check.path || check.resolved;

  const res = spawnSync(bin, ["--help"], {
    encoding: "utf8",
    timeout: 12_000,
    shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(bin),
    windowsHide: true,
  });
  const text = `${res.stdout || ""}\n${res.stderr || ""}`;
  const m = /Currently supported:\s*\(([^)]+)\)/i.exec(text);
  if (!m) return null;

  const aliasLabels = {
    "default-model": "default-model (CodeBuddy 默认主力)",
    "fast-model": "fast-model (CodeBuddy 高速轻量)",
    "balanced-model": "balanced-model (CodeBuddy 均衡模式)",
    "primary-model": "primary-model (CodeBuddy 主力编码)",
    "deep-model": "deep-model (CodeBuddy 深度推理)",
  };

  const ids = m[1]
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (ids.length === 0) return null;

  const models = Array.from(new Set(ids)).map((id) => ({
    id,
    name: aliasLabels[id] || `${id} (CodeBuddy CLI)`,
    efforts: ["minimal", "low", "medium", "high", "xhigh", "max"],
    defaultEffort: "high",
    status: "active",
  }));

  return {
    source: `codebuddy --help live catalog (${models.length} models)`,
    defaultModel: models.some((item) => item.id === "default-model") ? "default-model" : models[0].id,
    models,
    pruned: [],
  };
}

export function discoverLocalHarnesses(dataDir) {
  const merged = getMergedTargets(dataDir);
  const userCfg = loadUserConfig(dataDir);
  const newlyDiscovered = [];
  const alreadyPresent = [];

  for (const harness of DISCOVERABLE_LOCAL_HARNESSES) {
    let foundCheck = null;
    let foundBinaryName = "";
    for (const candidate of harness.binaries) {
      const check = resolveCommandBinary(candidate);
      if (check.found) {
        foundCheck = check;
        foundBinaryName = candidate;
        break;
      }
    }
    if (!foundCheck) continue;

    if (merged[harness.id]) {
      alreadyPresent.push({ id: harness.id, binary: foundCheck.path || foundBinaryName });
      continue;
    }

    saveUserTarget(dataDir, harness.id, {
      ...(userCfg.targets[harness.id] || {}),
      id: harness.id,
      label: harness.label,
      type: harness.type,
      binary: foundBinaryName,
      args: harness.args,
      defaultModel: harness.defaultModel,
      defaultEffort: harness.defaultEffort,
      efforts: harness.efforts,
      models: harness.models,
      capabilities: harness.capabilities,
      notes: harness.notes,
      requireApiKey: false,
      autoDiscovered: true,
    });

    newlyDiscovered.push({
      id: harness.id,
      label: harness.label,
      binary: foundCheck.path || foundBinaryName,
    });
  }

  return { newlyDiscovered, alreadyPresent };
}

async function discoverHttpProviderModels(spec) {
  const apiKey = resolveApiKey(spec);
  if (spec.requireApiKey !== false && !apiKey) {
    return null;
  }

  const baseUrl = (spec.baseUrl || "").replace(/\/$/, "");
  if (!baseUrl) return null;

  const headers = {
    Accept: "application/json",
    ...(spec.extraHeaders || {}),
  };
  if (spec.type === "anthropic-api") {
    if (apiKey) headers["x-api-key"] = apiKey;
    headers["anthropic-version"] = "2023-06-01";
  } else if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const resp = await fetch(`${baseUrl}/models`, {
      method: "GET",
      headers,
      signal: controller.signal,
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    const list = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
    if (list.length === 0) return null;

    const retiredMap = KNOWN_RETIRED_MODELS[spec.id] || {};
    const active = [];
    const pruned = [];

    for (const item of list) {
      const id = item.id || item.name;
      if (!id || typeof id !== "string") continue;
      if (item.deprecated || item.retired || retiredMap[id]) {
        pruned.push({
          id,
          reason: "Deprecated / retired by provider endpoint",
          replacedBy: retiredMap[id] || "",
        });
        continue;
      }
      active.push({
        id,
        name: item.display_name || item.name || id,
        status: "active",
      });
    }

    if (active.length === 0) return null;
    return {
      source: `Live API GET ${baseUrl}/models (${active.length} models)`,
      defaultModel: active.some((m) => m.id === spec.defaultModel) ? spec.defaultModel : active[0].id,
      models: active.slice(0, 25),
      pruned,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function refreshModelCatalogs(dataDir, { target = "" } = {}) {
  const harnessScan = target ? { newlyDiscovered: [], alreadyPresent: [] } : discoverLocalHarnesses(dataDir);
  const merged = getMergedTargets(dataDir);
  const userCfg = loadUserConfig(dataDir);
  const targetIds = target ? [target] : Object.keys(merged);

  const report = [];
  let totalAddedOrUpdated = 0;
  let totalPruned = 0;
  let totalDefaultMigrated = 0;

  for (const id of targetIds) {
    const spec = merged[id];
    if (!spec) continue;

    const prevModels = Array.isArray(spec.models) ? spec.models : [];
    const prevDefault = spec.defaultModel || "";
    let discovery = null;

    if (spec.type === "codex-cli" || id === "codex") {
      discovery = discoverCodexModels(spec);
    } else if (spec.type === "claude-cli" || id === "claude") {
      discovery = discoverClaudeModels(spec);
    } else if (id === "dsh" || /dsh(\.cmd|\.exe)?$/i.test(spec.binary || "")) {
      discovery = discoverDshModels(spec);
    } else if (id === "codebuddy" || /(?:^|[\\/])(?:codebuddy|cbc)(?:\.cmd|\.exe)?$/i.test(spec.binary || "")) {
      discovery = discoverCodeBuddyModels(spec);
    } else if (spec.type === "openai-compat" || spec.type === "anthropic-api") {
      const avail = inspectTargetAvailability(spec);
      if (avail.available) {
        discovery = await discoverHttpProviderModels(spec);
      }
    }

    const retiredMap = KNOWN_RETIRED_MODELS[id] || {};
    let nextModels = discovery ? discovery.models : [...prevModels];
    const prunedList = discovery ? [...discovery.pruned] : [];

    // Filter out any known retired models from nextModels
    nextModels = nextModels.filter((m) => {
      if (retiredMap[m.id]) {
        if (!prunedList.some((p) => p.id === m.id)) {
          prunedList.push({
            id: m.id,
            reason: `Retired model removed`,
            replacedBy: retiredMap[m.id],
          });
        }
        return false;
      }
      return true;
    });

    // Check if previous defaultModel was retired, removed, or marked as "Previous generation" while a newer flagship exists
    let nextDefault = prevDefault;
    let migratedFrom = "";
    const prevEntryInDiscovery = discovery?.models?.find((m) => m.id === prevDefault);
    const isPrevGenDefault =
      prevEntryInDiscovery && /\bPrevious generation\b/i.test(prevEntryInDiscovery.name || "");

    if (retiredMap[prevDefault]) {
      migratedFrom = prevDefault;
      nextDefault = retiredMap[prevDefault];
      totalDefaultMigrated++;
    } else if (
      discovery &&
      discovery.defaultModel &&
      discovery.defaultModel !== prevDefault &&
      (!prevDefault || !nextModels.some((m) => m.id === prevDefault) || isPrevGenDefault)
    ) {
      migratedFrom = prevDefault;
      nextDefault = discovery.defaultModel;
      totalDefaultMigrated++;
    } else if (!nextDefault && discovery?.defaultModel) {
      nextDefault = discovery.defaultModel;
    }

    // Track newly discovered models compared to previous list
    const prevIds = new Set(prevModels.map((m) => m.id));
    const addedModels = nextModels.filter((m) => !prevIds.has(m.id)).map((m) => m.id);
    const removedExisting = prevModels
      .filter((m) => !nextModels.some((nm) => nm.id === m.id))
      .map((m) => m.id);

    totalAddedOrUpdated += addedModels.length;
    totalPruned += prunedList.length + removedExisting.length;

    // Persist updated models & defaultModel into user config if customized or discovered
    if (discovery || migratedFrom || removedExisting.length > 0 || userCfg.targets[id]) {
      const existingApiKey = userCfg.targets[id]?.apiKey;
      saveUserTarget(dataDir, id, {
        ...(userCfg.targets[id] || {}),
        defaultModel: nextDefault,
        models: nextModels,
        lastCatalogSync: new Date().toISOString(),
        catalogSource: discovery?.source || "static-sanitized",
        ...(existingApiKey ? { apiKey: "__KEEP__" } : {}),
      });
    }

    report.push({
      target: id,
      label: spec.label || id,
      synced: Boolean(discovery),
      source: discovery?.source || "Built-in active catalog (no retired models)",
      defaultModel: nextDefault,
      migratedDefaultFrom: migratedFrom || null,
      activeCount: nextModels.length,
      activeModels: nextModels.map((m) => m.id),
      addedModels,
      removedFromPrevious: removedExisting,
      prunedRetired: prunedList.slice(0, 12),
    });
  }

  return {
    ok: true,
    syncedAt: new Date().toISOString(),
    discoveredHarnesses: harnessScan.newlyDiscovered,
    summary: {
      targetsChecked: report.length,
      newlyDiscoveredHarnesses: harnessScan.newlyDiscovered.length,
      newlyAddedModels: totalAddedOrUpdated,
      retiredOrPrunedCount: totalPruned,
      defaultsAutoMigrated: totalDefaultMigrated,
    },
    report,
  };
}
