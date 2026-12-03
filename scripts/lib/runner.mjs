import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import {
  appendHistory,
  getMergedTargets,
  inspectTargetAvailability,
  resolveApiKey,
  resolveCommandBinary,
} from "./config.mjs";
import { appendLiveLog, beginLiveRun, finishLiveRun } from "./jobs.mjs";

const DEFAULT_TIMEOUT_MS = 180_000;
const MAX_DIFF_CHARS = 48_000;

const PERMISSION_BLOCK_PATTERNS = [
  /SetNamedSecurityInfoW\s+failed/i,
  /grantWrite\([^)]+\)/i,
  /\bWin32\s*5\b/i,
  /\bEPERM\b[^\n]*operation not permitted/i,
  /\bEACCES\b[^\n]*permission denied/i,
  /requires?\s+(?:user\s+)?approval|waiting\s+for\s+approval/i,
  /Shell\s*在启动前即失败|权限\/Sandbox\s*初始化问题|切换到「?完全权限」?/,
];

export function detectPermissionBlock(output = "", error = "") {
  const combined = `${error || ""}\n${output || ""}`;
  if (!combined.trim()) return null;
  for (const re of PERMISSION_BLOCK_PATTERNS) {
    if (re.test(combined)) {
      const matchedLine =
        combined
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find((l) => re.test(l)) || "";
      return {
        reason: matchedLine.slice(0, 220),
        suggestion:
          "外部 CLI 在无头模式下无法弹窗申请电脑权限；建议由主控 Agent (Antigravity) 代跑测试/构建命令，或由用户在本地终端授权后重试。",
      };
    }
  }
  return null;
}

export function collectGitContext(cwd, { base = "", files = [], maxChars = MAX_DIFF_CHARS } = {}) {
  const workDir = cwd || process.cwd();
  const inGit = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], {
    cwd: workDir,
    encoding: "utf8",
    timeout: 5000,
  });
  if (inGit.status !== 0) {
    return { isGitRepo: false, status: "", diff: "" };
  }

  const statusRes = spawnSync("git", ["status", "--short"], {
    cwd: workDir,
    encoding: "utf8",
    timeout: 5000,
  });

  const diffArgs = base ? ["diff", `${base}...HEAD`] : ["diff", "HEAD"];
  if (Array.isArray(files) && files.length > 0) {
    diffArgs.push("--", ...files);
  }
  let diffRes = spawnSync("git", diffArgs, {
    cwd: workDir,
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
    timeout: 15_000,
  });

  if (diffRes.status !== 0 && !base) {
    diffRes = spawnSync("git", ["diff"], {
      cwd: workDir,
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
      timeout: 15_000,
    });
  }

  let diffText = (diffRes.stdout || "").trim();
  let truncated = false;
  if (diffText.length > maxChars) {
    diffText = diffText.slice(0, maxChars) + `\n\n...[diff truncated at ${maxChars} chars]`;
    truncated = true;
  }

  return {
    isGitRepo: true,
    status: (statusRes.stdout || "").trim(),
    diff: diffText,
    truncated,
  };
}

function runSubprocess(binary, args, { cwd, timeoutMs = DEFAULT_TIMEOUT_MS, stdinText = "", extraEnv = {}, liveCtx = null } = {}) {
  return new Promise((resolve) => {
    const start = Date.now();
    const resolved = resolveCommandBinary(binary);
    const execBin = resolved.found ? resolved.resolved : binary;
    const useShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(execBin);
    const runCwd = cwd && fs.existsSync(cwd) ? cwd : process.cwd();

    const child = spawn(execBin, args, {
      cwd: runCwd,
      env: { ...process.env, ...(extraEnv || {}) },
      stdio: ["pipe", "pipe", "pipe"],
      shell: useShell,
      windowsHide: true,
    });

    const liveRunId =
      liveCtx && liveCtx.dataDir
        ? beginLiveRun(liveCtx.dataDir, {
            target: liveCtx.target || binary,
            model: liveCtx.model || "",
            action: liveCtx.action || "delegate",
            prompt: liveCtx.prompt || "",
            cwd: runCwd,
            pid: child.pid || null,
          })
        : "";

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 3000).unref();
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      stdout += text;
      if (liveRunId) appendLiveLog(liveCtx.dataDir, liveRunId, text, "stdout");
    });
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      stderr += text;
      if (liveRunId) appendLiveLog(liveCtx.dataDir, liveRunId, text, "stderr");
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      if (liveRunId) finishLiveRun(liveCtx.dataDir, liveRunId, { ok: false, exitCode: -1, error: err.message, timedOut });
      resolve({
        ok: false,
        exitCode: -1,
        stdout,
        stderr: `${stderr}\n${err.message}`.trim(),
        durationMs: Date.now() - start,
        timedOut,
        liveRunId,
      });
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      const ok = !timedOut && code === 0;
      if (liveRunId) finishLiveRun(liveCtx.dataDir, liveRunId, { ok, exitCode: code ?? -1, error: ok ? "" : stderr.slice(0, 300), timedOut });
      resolve({
        ok,
        exitCode: code ?? -1,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        durationMs: Date.now() - start,
        timedOut,
        liveRunId,
      });
    });

    if (child.stdin) {
      child.stdin.on("error", () => {
        // Ignore EPIPE/EOF if child exits before stdin finishes flushing
      });
      try {
        if (stdinText) {
          child.stdin.write(stdinText);
        }
        child.stdin.end();
      } catch {
        // Ignore synchronous write errors on closed pipe
      }
    }
  });
}

async function runCodexCli(spec, opts) {
  const { prompt, model, effort = "", cwd, write = false, mode = "task", base = "", timeoutMs } = opts;
  const bin = spec.binary || "codex";
  const chosenModel = model || spec.defaultModel;
  const chosenEffort = effort || spec.defaultEffort || "";

  const tmpOut = path.join(os.tmpdir(), `mo-codex-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.txt`);
  let args;
  if (mode === "review") {
    args = ["exec", "review"];
    if (base) {
      args.push("--base", base);
    } else {
      args.push("--uncommitted");
    }
    if (chosenModel) args.push("-m", chosenModel);
    if (chosenEffort) args.push("-c", `model_reasoning_effort="${chosenEffort}"`);
    if (prompt) args.push(prompt);
  } else {
    const sandbox = write ? "workspace-write" : "read-only";
    args = ["exec", "--skip-git-repo-check", "-s", sandbox, "-o", tmpOut];
    if (chosenModel) args.push("-m", chosenModel);
    if (chosenEffort) args.push("-c", `model_reasoning_effort="${chosenEffort}"`);
    if (cwd) args.push("-C", cwd);
    args.push("-");
  }

  const res = await runSubprocess(bin, args, {
    cwd,
    timeoutMs,
    stdinText: mode === "review" ? "" : prompt,
    extraEnv: spec.env,
    liveCtx: opts._dataDir
      ? { dataDir: opts._dataDir, target: spec.id, model: chosenModel || "codex-default", action: mode || opts.action || "delegate", prompt }
      : null,
  });
  let output = res.stdout;
  if (fs.existsSync(tmpOut)) {
    const fileText = fs.readFileSync(tmpOut, "utf8").trim();
    if (fileText) output = fileText;
    try {
      fs.unlinkSync(tmpOut);
    } catch {
      // ignore cleanup errors
    }
  }

  return {
    ok: res.ok,
    target: spec.id,
    model: chosenModel || "codex-default",
    output,
    error: res.ok ? "" : res.stderr || (res.timedOut ? "Timed out waiting for Codex CLI" : `Exited with code ${res.exitCode}`),
    durationMs: res.durationMs,
  };
}

async function runClaudeCli(spec, opts) {
  const { prompt, systemPrompt = "", model, effort = "", cwd, write = false, timeoutMs } = opts;
  const bin = spec.binary || "claude";
  const chosenModel = model || spec.defaultModel;
  const chosenEffort = effort || spec.defaultEffort || "";

  const args = ["-p", "--output-format", "text"];
  if (chosenModel) args.push("--model", chosenModel);
  if (chosenEffort) args.push("--effort", chosenEffort);
  if (systemPrompt) args.push("--append-system-prompt", systemPrompt);
  if (write) {
    args.push("--permission-mode", "acceptEdits");
  } else {
    args.push("--permission-mode", "plan");
  }

  const res = await runSubprocess(bin, args, {
    cwd,
    timeoutMs,
    stdinText: prompt,
    extraEnv: spec.env,
    liveCtx: opts._dataDir
      ? { dataDir: opts._dataDir, target: spec.id, model: chosenModel || "claude-default", action: opts.mode || opts.action || "delegate", prompt }
      : null,
  });
  return {
    ok: res.ok,
    target: spec.id,
    model: chosenModel || "claude-default",
    output: res.stdout,
    error: res.ok ? "" : res.stderr || (res.timedOut ? "Timed out waiting for Claude CLI" : `Exited with code ${res.exitCode}`),
    durationMs: res.durationMs,
  };
}

async function runCustomCli(spec, opts) {
  const { prompt, systemPrompt = "", model = "", effort = "", cwd, write = false, timeoutMs } = opts;
  const bin = spec.binary || spec.id;
  const rawArgs = Array.isArray(spec.args) ? spec.args : [];
  const fullPrompt = systemPrompt ? `${systemPrompt}\n\n${prompt}` : prompt;
  const chosenModel = model || spec.defaultModel || spec.id;
  const chosenEffort = effort || spec.defaultEffort || "";

  // Dedicated native flag adapter for Tencent CodeBuddy CLI (supports -p, --model, --effort, --permission-mode)
  if (spec.id === "codebuddy" || /(?:^|[\\/])(?:codebuddy|cbc)(?:\.cmd|\.exe)?$/i.test(bin)) {
    const cbArgs = ["-p", "--output-format", "text"];
    if (chosenModel && chosenModel !== "codebuddy") cbArgs.push("--model", chosenModel);
    if (chosenEffort) cbArgs.push("--effort", chosenEffort);
    if (systemPrompt) cbArgs.push("--append-system-prompt", systemPrompt);
    cbArgs.push("--permission-mode", write ? "acceptEdits" : "plan");

    const res = await runSubprocess(bin, cbArgs, {
      cwd,
      timeoutMs,
      stdinText: prompt,
      extraEnv: spec.env,
      liveCtx: opts._dataDir
        ? { dataDir: opts._dataDir, target: spec.id, model: chosenModel, action: opts.mode || opts.action || "delegate", prompt }
        : null,
    });
    return {
      ok: res.ok,
      target: spec.id,
      model: chosenModel,
      output: res.stdout,
      error: res.ok ? "" : res.stderr || (res.timedOut ? "Timed out waiting for CodeBuddy CLI" : `Exited with code ${res.exitCode}`),
      durationMs: res.durationMs,
    };
  }

  let injectedPrompt = false;
  let injectedModel = false;
  let patchFile = "";

  const args = rawArgs.map((a) => {
    let val = a;
    if (val.includes("{{PROMPT}}")) {
      injectedPrompt = true;
      val = val.replaceAll("{{PROMPT}}", fullPrompt);
    }
    if (val.includes("{{MODEL}}")) {
      injectedModel = true;
      val = val.replaceAll("{{MODEL}}", chosenModel);
    }
    if (val.includes("{{EFFORT}}")) {
      val = val.replaceAll("{{EFFORT}}", chosenEffort);
    }
    return val;
  });

  // For DeepSeek CLI (dsh), support dynamic --patch model and reasoningEffort override
  if (!injectedModel && (model || chosenEffort) && (spec.id === "dsh" || /dsh(\.cmd|\.exe)?$/i.test(bin))) {
    patchFile = path.join(os.tmpdir(), `mo-dsh-model-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.yml`);
    const yamlLines = [
      "- id: agent-default-model",
      "  name: '@deepseek-ai/dsh-agent-default-model'",
      "  config:",
      "    provider: deepseek-official",
      `    model: ${chosenModel}`,
    ];
    if (chosenEffort) {
      yamlLines.push(`    reasoningEffort: ${chosenEffort}`);
    }
    yamlLines.push("");
    fs.writeFileSync(patchFile, yamlLines.join("\n"), "utf8");
    args.unshift("--patch", patchFile);
  }

  const res = await runSubprocess(bin, args, {
    cwd,
    timeoutMs,
    stdinText: injectedPrompt ? "" : fullPrompt,
    extraEnv: spec.env,
    liveCtx: opts._dataDir
      ? { dataDir: opts._dataDir, target: spec.id, model: chosenModel, action: opts.mode || opts.action || "delegate", prompt }
      : null,
  });

  if (patchFile && fs.existsSync(patchFile)) {
    try {
      fs.unlinkSync(patchFile);
    } catch {
      // ignore cleanup error
    }
  }

  return {
    ok: res.ok,
    target: spec.id,
    model: chosenModel,
    output: res.stdout,
    error: res.ok ? "" : res.stderr || `Exited with code ${res.exitCode}`,
    durationMs: res.durationMs,
  };
}

async function runOpenAICompat(spec, opts) {
  const { prompt, systemPrompt = "", model, temperature, maxTokens, timeoutMs = DEFAULT_TIMEOUT_MS } = opts;
  const chosenModel = model || spec.defaultModel;
  const apiKey = resolveApiKey(spec);
  if (spec.requireApiKey !== false && !apiKey) {
    return {
      ok: false,
      target: spec.id,
      model: chosenModel,
      output: "",
      error: `Missing API key for '${spec.id}'. Set ${spec.apiKeyEnv || "apiKey"} or save it in Provider Config.`,
      durationMs: 0,
    };
  }

  const url = `${(spec.baseUrl || "https://api.openai.com/v1").replace(/\/$/, "")}/chat/completions`;
  const messages = [];
  if (systemPrompt) messages.push({ role: "system", content: systemPrompt });
  messages.push({ role: "user", content: prompt });

  const body = { model: chosenModel, messages };
  if (typeof temperature === "number") body.temperature = temperature;
  if (typeof maxTokens === "number") body.max_tokens = maxTokens;

  const headers = {
    "Content-Type": "application/json",
    ...(spec.extraHeaders || {}),
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await resp.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }

    if (!resp.ok) {
      const errMsg = parsed?.error?.message || text.slice(0, 500) || `HTTP ${resp.status}`;
      return {
        ok: false,
        target: spec.id,
        model: chosenModel,
        output: "",
        error: `HTTP ${resp.status}: ${errMsg}`,
        durationMs: Date.now() - start,
      };
    }

    const msg = parsed?.choices?.[0]?.message;
    const reasoning = msg?.reasoning_content ? `<!-- Reasoning Summary -->\n${msg.reasoning_content}\n\n` : "";
    const content = typeof msg?.content === "string" ? msg.content : JSON.stringify(msg?.content || "");
    return {
      ok: true,
      target: spec.id,
      model: parsed?.model || chosenModel,
      output: `${reasoning}${content}`.trim(),
      reasoning: msg?.reasoning_content || "",
      content: content.trim(),
      usage: parsed?.usage || null,
      error: "",
      durationMs: Date.now() - start,
    };
  } catch (err) {
    return {
      ok: false,
      target: spec.id,
      model: chosenModel,
      output: "",
      error: err.name === "AbortError" ? `Request timed out after ${timeoutMs}ms` : err.message,
      durationMs: Date.now() - start,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function runAnthropicApi(spec, opts) {
  const { prompt, systemPrompt = "", model, temperature, maxTokens = 4096, timeoutMs = DEFAULT_TIMEOUT_MS } = opts;
  const chosenModel = model || spec.defaultModel;
  const apiKey = resolveApiKey(spec);
  if (!apiKey) {
    return {
      ok: false,
      target: spec.id,
      model: chosenModel,
      output: "",
      error: `Missing API key for '${spec.id}'. Set ${spec.apiKeyEnv || "ANTHROPIC_API_KEY"} or save it in Provider Config.`,
      durationMs: 0,
    };
  }

  const url = `${(spec.baseUrl || "https://api.anthropic.com/v1").replace(/\/$/, "")}/messages`;
  const body = {
    model: chosenModel,
    max_tokens: maxTokens,
    messages: [{ role: "user", content: prompt }],
  };
  if (systemPrompt) body.system = systemPrompt;
  if (typeof temperature === "number") body.temperature = temperature;

  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        ...(spec.extraHeaders || {}),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await resp.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }

    if (!resp.ok) {
      const errMsg = parsed?.error?.message || text.slice(0, 500) || `HTTP ${resp.status}`;
      return {
        ok: false,
        target: spec.id,
        model: chosenModel,
        output: "",
        error: `HTTP ${resp.status}: ${errMsg}`,
        durationMs: Date.now() - start,
      };
    }

    const blocks = Array.isArray(parsed?.content) ? parsed.content : [];
    const output = blocks
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\n")
      .trim();

    return {
      ok: true,
      target: spec.id,
      model: parsed?.model || chosenModel,
      output,
      usage: parsed?.usage || null,
      error: "",
      durationMs: Date.now() - start,
    };
  } catch (err) {
    return {
      ok: false,
      target: spec.id,
      model: chosenModel,
      output: "",
      error: err.name === "AbortError" ? `Request timed out after ${timeoutMs}ms` : err.message,
      durationMs: Date.now() - start,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function testTargetConnection(dataDir, targetId) {
  const targets = getMergedTargets(dataDir);
  const spec = targets[targetId];
  if (!spec) {
    return { ok: false, target: targetId, latencyMs: 0, message: `Unknown target '${targetId}'` };
  }
  const avail = inspectTargetAvailability(spec);
  if (!avail.available) {
    return { ok: false, target: targetId, latencyMs: 0, message: avail.reason };
  }

  if (spec.type === "codex-cli" || spec.type === "claude-cli" || spec.type === "custom-cli") {
    const bin = spec.binary || spec.id;
    const res = await runSubprocess(bin, ["--version"], {
      timeoutMs: 10_000,
      extraEnv: spec.env,
    });
    const verLine = (res.stdout || res.stderr || "").split(/\r?\n/)[0] || "CLI reachable";
    return {
      ok: res.ok,
      target: targetId,
      latencyMs: res.durationMs,
      message: res.ok ? `Version: ${verLine}` : res.stderr || `Exit code ${res.exitCode}`,
    };
  }

  const start = Date.now();
  const probe = await executeTarget(dataDir, {
    target: targetId,
    prompt: "Reply with the single word: PONG",
    maxTokens: 16,
    timeoutMs: 15_000,
    recordHistory: false,
  });
  return {
    ok: probe.ok,
    target: targetId,
    latencyMs: probe.durationMs || Date.now() - start,
    message: probe.ok
      ? `Connected (${probe.model}): ${(probe.output || "").slice(0, 60)}`
      : probe.error,
  };
}

export async function executeTarget(dataDir, opts) {
  const { target, recordHistory = true } = opts;
  const targets = getMergedTargets(dataDir);
  const spec = targets[target];
  if (!spec) {
    return {
      ok: false,
      target,
      model: "",
      output: "",
      error: `Unknown target '${target}'. Available targets: ${Object.keys(targets).join(", ")}`,
      durationMs: 0,
    };
  }

  const avail = inspectTargetAvailability(spec);
  if (!avail.available) {
    return {
      ok: false,
      target,
      model: opts.model || spec.defaultModel || "",
      output: "",
      error: `Target '${target}' is not ready: ${avail.reason}`,
      durationMs: 0,
    };
  }

  const runOpts = { ...opts, _dataDir: dataDir };
  let res;
  switch (spec.type) {
    case "codex-cli":
      res = await runCodexCli(spec, runOpts);
      break;
    case "claude-cli":
      res = await runClaudeCli(spec, runOpts);
      break;
    case "custom-cli":
      res = await runCustomCli(spec, runOpts);
      break;
    case "openai-compat":
      res = await runOpenAICompat(spec, runOpts);
      break;
    case "anthropic-api":
      res = await runAnthropicApi(spec, runOpts);
      break;
    default:
      res = {
        ok: false,
        target,
        model: "",
        output: "",
        error: `Unsupported provider type: ${spec.type}`,
        durationMs: 0,
      };
  }

  if (spec.type === "codex-cli" || spec.type === "claude-cli" || spec.type === "custom-cli") {
    const perm = detectPermissionBlock(res.output, res.error);
    if (perm) {
      res.permissionBlocked = true;
      res.permissionNotice = perm;
    }
  }

  if (recordHistory && opts.action !== "council_member") {
    const actionName = opts.mode === "review" ? "review" : "delegate";
    appendHistory(dataDir, {
      action: actionName,
      target: res.target,
      model: res.model,
      prompt: String(opts.prompt || "").slice(0, 500),
      ok: res.ok,
      durationMs: res.durationMs,
      usage: res.usage || null,
      outputPreview: String(res.output || res.error || "").slice(0, 600),
      fullOutput: String(res.output || "").slice(0, 12000),
      error: res.error || "",
      breakdown: [
        {
          label: `${res.target} (${res.model || actionName})`,
          target: res.target,
          model: res.model || "",
          durationMs: res.durationMs || 0,
          ok: Boolean(res.ok),
        },
      ],
    });
  }

  return res;
}

export async function runCodeReview(dataDir, opts) {
  const {
    target,
    model = "",
    effort = "",
    cwd = process.cwd(),
    base = "",
    files = [],
    focus = "",
    adversarial = false,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = opts;

  const targets = getMergedTargets(dataDir);
  const spec = targets[target];
  if (!spec) {
    return { ok: false, target, output: "", error: `Unknown target '${target}'`, durationMs: 0 };
  }

  const reviewStyle = adversarial
    ? "Perform an adversarial, critical code review. Actively hunt for race conditions, security flaws, broken assumptions, edge cases, and architectural regressions. Challenge design choices directly."
    : "Perform a thorough, pragmatic code review. Prioritize correctness bugs, security vulnerabilities, performance regressions, and maintainability risks.";

  const focusBlock = focus ? `\nFocus areas requested by orchestrator:\n${focus}\n` : "";

  if (spec.type === "codex-cli") {
    const reviewPrompt = `${reviewStyle}${focusBlock}\nReturn findings grouped by severity (Critical / High / Medium / Low) with exact file paths and line numbers. Do NOT modify files or commit changes.`;
    return executeTarget(dataDir, {
      target,
      model,
      effort,
      cwd,
      base,
      mode: "review",
      write: false,
      prompt: reviewPrompt,
      timeoutMs,
    });
  }

  const gitCtx = collectGitContext(cwd, { base, files });
  if (!gitCtx.isGitRepo) {
    return {
      ok: false,
      target,
      output: "",
      error: `Directory '${cwd}' is not a Git repository; cannot collect diff for review.`,
      durationMs: 0,
    };
  }
  if (!gitCtx.diff && !gitCtx.status) {
    return {
      ok: true,
      target,
      model: model || spec.defaultModel,
      output: "No uncommitted changes or diff found to review.",
      error: "",
      durationMs: 0,
    };
  }

  const prompt = [
    reviewStyle,
    focusBlock,
    "Do NOT modify files or commit changes. Return a prioritized findings table with severity, file path, issue, and concrete fix.",
    "\n### Git Status\n```",
    gitCtx.status || "(clean)",
    "```",
    "\n### Git Diff\n```diff",
    gitCtx.diff || "(no diff)",
    "```",
  ].join("\n");

  return executeTarget(dataDir, {
    target,
    model,
    effort,
    cwd,
    mode: "review",
    write: false,
    prompt,
    systemPrompt: "You are an independent senior staff engineer performing a strict read-only code review.",
    timeoutMs,
  });
}

export async function runCouncil(dataDir, opts) {
  const { targets = [], prompt, systemPrompt = "", cwd = process.cwd(), timeoutMs = DEFAULT_TIMEOUT_MS } = opts;
  if (!Array.isArray(targets) || targets.length === 0) {
    return { ok: false, error: "At least one target must be specified for run_council.", results: [] };
  }

  const start = Date.now();
  const settled = await Promise.all(
    targets.map(async (entry) => {
      const target = typeof entry === "string" ? entry : entry.target;
      const model = typeof entry === "string" ? "" : entry.model || "";
      const effort = typeof entry === "string" ? "" : entry.effort || "";
      const rolePrompt = typeof entry === "string" ? "" : entry.role || "";
      const mergedSystem = [systemPrompt, rolePrompt ? `Role perspective: ${rolePrompt}` : ""].filter(Boolean).join("\n\n");
      const r = await executeTarget(dataDir, {
        action: "council_member",
        target,
        model,
        effort,
        prompt,
        systemPrompt: mergedSystem,
        cwd,
        write: false,
        timeoutMs,
        recordHistory: false,
      });
      return { ...r, effort, role: rolePrompt };
    })
  );

  const succeeded = settled.filter((r) => r.ok).length;
  const summary = {
    ok: succeeded > 0,
    total: settled.length,
    succeeded,
    failed: settled.length - succeeded,
    durationMs: Date.now() - start,
    results: settled,
  };

  appendHistory(dataDir, {
    action: "council",
    target: settled.map((s) => s.target).join(", "),
    model: `${succeeded}/${settled.length} succeeded`,
    prompt: String(prompt || "").slice(0, 500),
    ok: summary.ok,
    durationMs: summary.durationMs,
    outputPreview: settled.map((s) => `[${s.target}] ${(s.output || s.error || "").slice(0, 140)}`).join(" | "),
    councilResults: settled,
    breakdown: settled.map((s) => ({
      label: `${s.target} (${s.model || "default"})`,
      target: s.target,
      model: s.model || "",
      durationMs: s.durationMs || 0,
      ok: Boolean(s.ok),
    })),
  });

  return summary;
}

/**
 * Multi-Model Collaborative Pipeline with Intermediate Quality Gates & Rework Loops:
 * Every stage can have an intermediate Quality Gate (verification shell command + cross-model/orchestrator gate review).
 * - If the Gate PASSES (VERDICT: APPROVE): pipeline advances to the next stage.
 * - If the Gate FAILS (VERDICT: REJECT): the stage is sent back for rework with exact failure logs & review feedback,
 *   up to `maxRetries` attempts. If it still fails after `maxRetries`, the pipeline halts and reports to Antigravity.
 */
export async function runPipeline(dataDir, opts) {
  const {
    task,
    cwd = process.cwd(),
    stages = [],
    preset = "",
    maxRetries = 2,
    haltOnGateFail = true,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = opts;

  if (!task || !String(task).trim()) {
    return { ok: false, error: "Missing 'task' description for run_pipeline.", stages: [] };
  }

  const PRESETS = {
    "antigravity-coded-external-reviewed": [
      {
        name: "环节 1 · 我 (Antigravity) 主力架构与编写代码",
        target: "antigravity",
        model: "gemini-4-neon",
        role: "由我 (Antigravity 主控 Agent) 直接在工作区分析需求并编写/修改代码。",
        mode: "task",
        write: true,
        gate: {
          enabled: true,
          reviewerTarget: "codex",
          reviewerModel: "gpt-6.2-astra",
          reviewGitDiff: true,
          verifyCommand: opts.verifyCommand || "",
          criteria: "由外部模型严苛审查我 (Antigravity) 写出的 Git Diff 与代码逻辑：若发现任何 Bug、边界遗漏或设计缺陷则判定 REJECT 打回给我重改，通过后放行。",
          maxRetries,
        },
      },
    ],
    "trio-relay": [
      {
        name: "环节 1 · 架构与接口设计",
        target: "dsh",
        model: "deepseek-v4-pro",
        role: "首席架构师：分析需求、拆解实现步骤、定义接口契约与边界条件，输出可直接供实现者编码的技术方案（只读模式，不改文件）。",
        mode: "task",
        write: false,
        gate: {
          enabled: true,
          reviewerTarget: "claude",
          reviewerModel: "opus",
          criteria: "审查架构方案是否完整、接口边界是否清晰、有无过度设计或遗漏需求。不达标则打回重新设计。",
          maxRetries,
        },
      },
      {
        name: "环节 2 · 沙箱落地编码实现",
        target: "codex",
        model: "gpt-6.2-astra",
        role: "核心实现工程师：严格按照已通过审查的环节 1 架构方案，在工作区编写或修改代码（严禁执行 git commit）。",
        mode: "task",
        write: true,
        gate: {
          enabled: true,
          reviewerTarget: "claude",
          reviewerModel: "opus",
          reviewGitDiff: true,
          verifyCommand: opts.verifyCommand || "",
          criteria: "对抗式审查工作区 Git Diff 与代码实现：排查语法错误、逻辑缺陷、并发竞态、安全隐患与未满足的设计要求。发现 Critical/High 问题必须打回给 codex 重改。",
          maxRetries,
        },
      },
    ],
    "pair-coder-reviewer": [
      {
        name: "环节 1 · 主力编码实现",
        target: "claude",
        model: "sonnet",
        role: "主力全栈工程师：分析需求并在工作区完成代码实现（严禁执行 git commit）。",
        mode: "task",
        write: true,
        gate: {
          enabled: true,
          reviewerTarget: "codex",
          reviewerModel: "gpt-6.2-sol",
          reviewGitDiff: true,
          verifyCommand: opts.verifyCommand || "",
          criteria: "严苛审查 Git Diff 改动与边界异常。若有任何功能缺陷或潜在 Bug 则打回给 claude 返工修改，直至通过。",
          maxRetries,
        },
      },
    ],
    "parallel-plan-then-code": [
      {
        name: "环节 1A · Claude 架构方案视角 (并行)",
        target: "claude",
        model: "opus",
        role: "系统架构设计师：给出高可维护性的模块划分与接口设计。",
        mode: "task",
        write: false,
        parallelGroup: "plan",
      },
      {
        name: "环节 1B · DeepSeek 算法边界视角 (并行)",
        target: "dsh",
        model: "deepseek-v4-pro",
        role: "算法性能与边界专家：给出高性能实现要点与极端边界防护清单。",
        mode: "task",
        write: false,
        parallelGroup: "plan",
      },
      {
        name: "环节 2 · Codex 综合两家方案落地编码",
        target: "codex",
        model: "gpt-6.2-astra",
        role: "首席实现工程师：综合前两位专家的架构与算法方案，在工作区编写最终代码（严禁执行 git commit）。",
        mode: "task",
        write: true,
        gate: {
          enabled: true,
          reviewerTarget: "claude",
          reviewerModel: "opus",
          reviewGitDiff: true,
          verifyCommand: opts.verifyCommand || "",
          criteria: "审查落地代码是否完整融合了架构与算法方案且无严重 Bug，不通过则打回返工。",
          maxRetries,
        },
      },
    ],
  };

  const activeStages =
    Array.isArray(stages) && stages.length > 0
      ? stages
      : PRESETS[preset] || PRESETS["trio-relay"];

  const start = Date.now();
  const stageResults = [];
  const handoffHistory = [];
  let pipelineHalted = false;
  let haltReason = "";

  // Helper to run an intermediate Quality Gate check (shell verifyCommand + cross-model gate reviewer)
  async function evaluateStageGate(stage, stageName, stageOutput, attemptNumber) {
    const gate = stage.gate;
    if (!gate || gate.enabled === false) {
      return { passed: true, skipped: true, verdict: "APPROVE", feedback: "无中间审查关卡，直接放行" };
    }

    // 1. Optional shell verification command (e.g., unit tests, linter, typecheck)
    let cmdOutput = "";
    if (gate.verifyCommand && String(gate.verifyCommand).trim()) {
      const cmdRes = spawnSync(gate.verifyCommand, {
        cwd: cwd && fs.existsSync(cwd) ? cwd : process.cwd(),
        shell: true,
        encoding: "utf8",
        timeout: 60_000,
      });
      cmdOutput = `${cmdRes.stdout || ""}\n${cmdRes.stderr || ""}`.trim();
      if (cmdRes.status !== 0) {
        return {
          passed: false,
          verdict: "REJECT",
          reviewer: "verifyCommand (本地测试/编译门禁)",
          durationMs: 0,
          feedback: `本地验证命令 \`${gate.verifyCommand}\` 未通过 (退出码 ${cmdRes.status})，直接打回修改：\n\`\`\`\n${cmdOutput.slice(0, 4000)}\n\`\`\``,
        };
      }
    }

    // 2. If reviewerTarget is 'antigravity', pause for Antigravity host agent inspection or pass if verifyCommand succeeded
    if (!gate.reviewerTarget || gate.reviewerTarget === "antigravity") {
      return {
        passed: true,
        verdict: "APPROVE",
        reviewer: "antigravity (主控 Agent 验收)",
        durationMs: 0,
        feedback: cmdOutput
          ? `本地验证命令 \`${gate.verifyCommand}\` 通过，交由 Antigravity 主控验收。`
          : "已交由 Antigravity 主控 Agent 验收通过。",
      };
    }

    // 3. Cross-model Gatekeeper Review
    const gitCtx = gate.reviewGitDiff || stage.write ? collectGitContext(cwd) : { isGitRepo: false, status: "", diff: "" };
    const diffSection =
      gitCtx.isGitRepo && (gitCtx.diff || gitCtx.status)
        ? `\n\n### 本环节产生的工作区 Git Status\n\`\`\`\n${gitCtx.status || "(clean)"}\n\`\`\`\n\n### 本环节产生的工作区 Git Diff\n\`\`\`diff\n${gitCtx.diff || "(no diff)"}\n\`\`\``
        : "";

    const gatePrompt = [
      `你是多模型协同流水线的【中间质量关卡主审官 (Gatekeeper)】。当前正在审核【${stageName}】的第 ${attemptNumber} 次提交产出。`,
      `## 总任务目标\n${task}`,
      `## 本环节模型 (${stage.target} / ${stage.model || "default"}) 的职责\n${stage.role || "完成本阶段任务"}`,
      `## 本关卡的严格放行标准 (Gate Criteria)\n${gate.criteria || "检查产出是否完整、正确、无严重漏洞或幻觉。"}`,
      cmdOutput ? `## 本地自动化验证命令 (${gate.verifyCommand}) 输出 (已通过)\n\`\`\`\n${cmdOutput.slice(0, 2000)}\n\`\`\`` : "",
      `## 本环节模型提交的产出内容\n${(stageOutput || "(无文本输出)").slice(0, 8000)}`,
      diffSection,
      `\n## 你的裁决要求 (必须严格遵守格式)\n1. 如果本环节产出质量达标、可以放行进入下一环节，请在回复的**第一行**输出：\`VERDICT: APPROVE\`，随后简述通过理由与可传递给下一环节的要点。\n2. 如果发现严重设计缺陷、未完成核心要求、语法/逻辑 Bug 或安全隐患，必须拦截并打回重做！请在回复的**第一行**输出：\`VERDICT: REJECT\`，随后分条列出**必须修改的具体缺陷清单与修复指导**，以便原模型立即返工。`,
    ]
      .filter(Boolean)
      .join("\n\n");

    const revRes = await executeTarget(dataDir, {
      action: "council_member",
      target: gate.reviewerTarget,
      model: gate.reviewerModel || "",
      effort: gate.reviewerEffort || "",
      prompt: gatePrompt,
      systemPrompt:
        "You are a strict intermediate Quality Gatekeeper in a multi-model engineering pipeline. Start your response with either 'VERDICT: APPROVE' or 'VERDICT: REJECT'.",
      cwd,
      write: false,
      timeoutMs,
      recordHistory: false,
    });

    if (!revRes.ok) {
      return {
        passed: false,
        verdict: "GATE_ERROR",
        reviewer: `${gate.reviewerTarget} (${gate.reviewerModel || "default"})`,
        durationMs: revRes.durationMs,
        feedback: `审查官模型调用失败: ${revRes.error}`,
      };
    }

    const outText = (revRes.output || "").trim();
    const isRejected =
      /^VERDICT:\s*REJECT/im.test(outText) ||
      (!/^VERDICT:\s*APPROVE/im.test(outText) && /\b(VERDICT:\s*NEEDS_FIX|必须打回|严重缺陷)\b/i.test(outText));

    return {
      passed: !isRejected,
      verdict: isRejected ? "REJECT" : "APPROVE",
      reviewer: `${revRes.target} (${revRes.model})`,
      durationMs: revRes.durationMs,
      feedback: outText,
    };
  }

  let i = 0;
  while (i < activeStages.length) {
    const current = activeStages[i];

    // Parallel stage group
    if (current.parallelGroup) {
      const groupName = current.parallelGroup;
      const groupStages = [];
      while (i < activeStages.length && activeStages[i].parallelGroup === groupName) {
        groupStages.push({ stage: activeStages[i], index: i + 1 });
        i++;
      }

      const priorContextBlock =
        handoffHistory.length > 0
          ? `\n\n### 前序已通过审查的阶段产出 (Approved Handoff Context)\n${handoffHistory.join("\n\n---\n\n")}`
          : "";

      const parallelSettled = await Promise.all(
        groupStages.map(async ({ stage, index }) => {
          const stageName = stage.name || `Stage ${index} (${stage.target})`;
          const composedPrompt = [
            `## 总任务目标 (Shared Task Goal)\n${task}`,
            `## 你在当前协同流水线中的职责 (${stageName})\n${stage.role || "完成本阶段任务产出"}`,
            stage.subtask ? `## 本阶段专项子任务\n${stage.subtask}` : "",
            priorContextBlock,
          ]
            .filter(Boolean)
            .join("\n\n");

          const res = await executeTarget(dataDir, {
            action: "council_member",
            target: stage.target,
            model: stage.model || "",
            effort: stage.effort || "",
            prompt: composedPrompt,
            systemPrompt: stage.role || "",
            cwd,
            write: Boolean(stage.write),
            timeoutMs,
            recordHistory: false,
          });
          return { stageName, stage, res };
        })
      );

      for (const item of parallelSettled) {
        stageResults.push({
          name: item.stageName,
          target: item.res.target,
          model: item.res.model,
          role: item.stage.role || "",
          mode: item.stage.mode || "task",
          write: Boolean(item.stage.write),
          parallelGroup: groupName,
          attempts: 1,
          gateVerdict: "APPROVE",
          ok: item.res.ok,
          durationMs: item.res.durationMs,
          output: item.res.output,
          error: item.res.error,
        });
        if (item.res.ok && item.res.output) {
          handoffHistory.push(
            `#### [${item.stageName} — ${item.res.target} (${item.res.model})]\n${item.res.output.slice(0, 8000)}`
          );
        }
      }
      continue;
    }

    // Sequential stage with Intermediate Gate & Rework Loop
    const stageIndex = i + 1;
    const stageName = current.name || `环节 ${stageIndex} (${current.target})`;
    const priorContextBlock =
      handoffHistory.length > 0
        ? `\n\n### 前序已通过审查的阶段产出 (Approved Handoff from Previous Stages)\n${handoffHistory.join("\n\n---\n\n")}`
        : "";

    const stageMaxRetries =
      current.gate && typeof current.gate.maxRetries === "number"
        ? current.gate.maxRetries
        : maxRetries;
    const maxAttempts = current.gate && current.gate.enabled !== false ? Math.max(1, stageMaxRetries + 1) : 1;

    let attempt = 0;
    let stageApproved = false;
    let lastExecRes = null;
    let lastGateRes = null;
    const attemptLogs = [];
    let rejectionFeedbackHistory = "";

    while (attempt < maxAttempts && !stageApproved) {
      attempt++;
      const isRework = attempt > 1;

      const reworkBlock = isRework
        ? `\n\n### ⚠️ 【打回返工指令 — 第 ${attempt} 次尝试 (Rework Attempt #${attempt})】\n你上一轮的产出未通过中间质量关卡审查，已被打回！请严格对照以下审查官的打回意见与报错信息进行针对性修改：\n\n${rejectionFeedbackHistory}`
        : "";

      const composedPrompt = [
        `## 总任务目标 (Shared Task Goal)\n${task}`,
        `## 你在当前协同流水线中的职责 (${stageName})\n${current.role || "根据前序阶段上下文推进并完成本阶段工作"}`,
        current.subtask ? `## 本阶段具体指令\n${current.subtask}` : "",
        priorContextBlock,
        reworkBlock,
        current.write
          ? "\n注意：你当前处于工作区写模式 (write: true)，请专注创建或修改相关文件，严禁执行 git commit 或 git push。测试、构建或其他需系统权限的命令将由主控 Agent (Antigravity) 代跑；若你在本地沙箱中遇到权限/ACL 拦截，请直接说明受阻命令，切勿谎称已执行通过。"
          : "\n注意：你当前处于只读模式 (write: false)，请输出清晰完整的设计方案或结论，你的产出必须通过下一道审查关卡才能进入下一环节。",
      ]
        .filter(Boolean)
        .join("\n\n");

      if (current.target === "antigravity") {
        lastExecRes = {
          ok: true,
          target: "antigravity",
          model: current.model || "gemini-4-neon",
          durationMs: 0,
          output:
            current.antigravityOutput ||
            "由 Antigravity 主控 Agent 直接在当前工作区执行代码修改与文件操作（请结合工作区最新 Git Diff 进行关卡审查）。",
          error: "",
        };
      } else {
        lastExecRes = await executeTarget(dataDir, {
          action: "council_member",
          target: current.target,
          model: current.model || "",
          effort: current.effort || "",
          prompt: composedPrompt,
          systemPrompt: current.role || "",
          cwd,
          write: Boolean(current.write),
          timeoutMs,
          recordHistory: false,
        });
      }

      if (!lastExecRes.ok) {
        attemptLogs.push({
          attempt,
          execOk: false,
          execDurationMs: lastExecRes.durationMs,
          error: lastExecRes.error,
          ...(lastExecRes.permissionBlocked ? { permissionBlocked: true, permissionNotice: lastExecRes.permissionNotice } : {}),
        });
        break;
      }

      // Run the intermediate Quality Gate
      lastGateRes = await evaluateStageGate(current, stageName, lastExecRes.output, attempt);
      attemptLogs.push({
        attempt,
        execOk: true,
        execDurationMs: lastExecRes.durationMs,
        outputPreview: (lastExecRes.output || "").slice(0, 600),
        ...(lastExecRes.permissionBlocked ? { permissionBlocked: true, permissionNotice: lastExecRes.permissionNotice } : {}),
        gateVerdict: lastGateRes.verdict,
        gateReviewer: lastGateRes.reviewer || "",
        gateDurationMs: lastGateRes.durationMs || 0,
        gateFeedback: lastGateRes.feedback || "",
      });

      if (lastGateRes.passed) {
        stageApproved = true;
      } else {
        rejectionFeedbackHistory = `#### 第 ${attempt} 轮被打回原因 (审查官: ${lastGateRes.reviewer}):\n${lastGateRes.feedback}`;
      }
    }

    stageResults.push({
      name: stageName,
      target: lastExecRes?.target || current.target,
      model: lastExecRes?.model || current.model || "",
      role: current.role || "",
      write: Boolean(current.write),
      ok: Boolean(lastExecRes?.ok && stageApproved),
      attempts: attempt,
      reworkedCount: Math.max(0, attempt - 1),
      gateVerdict: lastGateRes?.verdict || (lastExecRes?.ok ? "APPROVE" : "EXEC_FAILED"),
      gateReviewer: lastGateRes?.reviewer || "",
      gateFeedback: lastGateRes?.feedback || "",
      attemptHistory: attemptLogs,
      durationMs: attemptLogs.reduce((acc, a) => acc + (a.execDurationMs || 0) + (a.gateDurationMs || 0), 0),
      output: lastExecRes?.output || "",
      error: lastExecRes?.error || (!stageApproved ? `未通过中间质量关卡 (${lastGateRes?.verdict})，已达最大打回次数 (${attempt} 次)` : ""),
    });

    if (lastExecRes?.ok && stageApproved) {
      handoffHistory.push(
        `#### [${stageName} (第 ${attempt} 次提交通过审查 ✅) — ${lastExecRes.target} (${lastExecRes.model})]\n${(lastExecRes.output || "").slice(0, 8000)}`
      );
    } else if (haltOnGateFail) {
      pipelineHalted = true;
      haltReason = `流水线在【${stageName}】被中间审查关卡拦截：经过 ${attempt} 次尝试仍未通过审查 (${lastGateRes?.verdict || "执行失败"})，已中止进入下一环节，请主控 Agent (Antigravity) 介入裁决。`;
      break;
    }

    i++;
  }

  const succeeded = stageResults.filter((s) => s.ok).length;
  const totalReworks = stageResults.reduce((acc, s) => acc + (s.reworkedCount || 0), 0);
  const totalDurationMs = Date.now() - start;
  const gitAfter = collectGitContext(cwd);

  const summary = {
    ok: !pipelineHalted && succeeded === stageResults.length && stageResults.length > 0,
    haltedByGate: pipelineHalted,
    haltReason,
    task,
    totalStages: stageResults.length,
    succeededStages: succeeded,
    totalReworks,
    durationMs: totalDurationMs,
    gitStatusAfter: gitAfter.isGitRepo ? gitAfter.status : "",
    stages: stageResults,
  };

  const breakdown = [];
  for (const s of stageResults) {
    const attempts = Array.isArray(s.attempts) ? s.attempts : [];
    if (attempts.length > 0) {
      attempts.forEach((a, aIdx) => {
        const suffix = attempts.length > 1 ? ` · 第${aIdx + 1}次` : "";
        breakdown.push({
          label: `${s.name || s.target}${suffix}`,
          target: s.target,
          model: s.model || "",
          durationMs: a.durationMs || 0,
          ok: Boolean(a.ok),
          note: a.gate?.verdict ? `Gate: ${a.gate.verdict}` : "",
        });
      });
    } else {
      breakdown.push({
        label: s.name || s.target,
        target: s.target,
        model: s.model || "",
        durationMs: s.durationMs || 0,
        ok: Boolean(s.ok),
        note: s.gateVerdict || "",
      });
    }
  }

  appendHistory(dataDir, {
    action: "pipeline",
    target: stageResults
      .map((s) => `${s.target}[${s.gateVerdict}${s.reworkedCount ? `:返工${s.reworkedCount}次` : ""}]`)
      .join(" ➔ "),
    model: `${succeeded}/${stageResults.length} 通过关卡`,
    prompt: String(task).slice(0, 500),
    ok: summary.ok,
    durationMs: totalDurationMs,
    outputPreview:
      haltReason ||
      stageResults
        .map((s) => `[${s.name} ✅] ${(s.output || "").slice(0, 90)}`)
        .join(" ==> "),
    breakdown,
  });

  return summary;
}
