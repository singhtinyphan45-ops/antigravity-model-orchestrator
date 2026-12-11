#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  listTargetsWithStatus,
  resolveDataDir,
  saveUserTarget,
  deleteUserTarget,
  getConfigPath,
} from "./lib/config.mjs";
import { executeTarget, runCodeReview, runCouncil, runPipeline, testTargetConnection } from "./lib/runner.mjs";
import { refreshModelCatalogs } from "./lib/catalog.mjs";
import {
  cancelJob,
  getJobResult,
  getJobStatus,
  listJobs,
  startBackgroundJob,
} from "./lib/jobs.mjs";

const __filename = fileURLToPath(import.meta.url);

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

async function runWorker(jobDir) {
  const inputPath = path.join(jobDir, "input.json");
  const metaPath = path.join(jobDir, "meta.json");
  const resultPath = path.join(jobDir, "result.json");

  const payload = JSON.parse(fs.readFileSync(inputPath, "utf8"));
  const dataDir = payload.dataDir || resolveDataDir();
  const jobId = path.basename(jobDir);

  let result;
  try {
    if (payload.action === "review") {
      result = await runCodeReview(dataDir, payload);
    } else if (payload.action === "council") {
      result = await runCouncil(dataDir, payload);
    } else if (payload.action === "pipeline") {
      result = await runPipeline(dataDir, { ...payload, _jobId: jobId, _jobDir: jobDir });
    } else {
      result = await executeTarget(dataDir, payload);
    }
  } catch (err) {
    result = { ok: false, error: err.message, output: "" };
  }

  fs.writeFileSync(resultPath, JSON.stringify(result, null, 2));
  if (fs.existsSync(metaPath)) {
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    if (result.paused) {
      meta.status = "paused";
      meta.pauseRequested = false;
      meta.pausedAt = new Date().toISOString();
    } else {
      meta.status = result.ok ? "completed" : "failed";
      meta.pauseRequested = false;
    }
    meta.finishedAt = new Date().toISOString();
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  }
}

async function main() {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const cmd = positionals[0] || "help";

  if (cmd === "_worker") {
    const jobDir = positionals[1];
    if (!jobDir) {
      console.error("Missing jobDir for _worker");
      process.exit(1);
    }
    await runWorker(jobDir);
    return;
  }

  const dataDir = resolveDataDir(flags["data-dir"]);

  if (cmd === "list" || cmd === "doctor") {
    const targets = listTargetsWithStatus(dataDir);
    console.log(
      JSON.stringify(
        {
          dataDir,
          configPath: getConfigPath(dataDir),
          targets,
        },
        null,
        2
      )
    );
    return;
  }

  if (cmd === "delegate") {
    const target = flags.target || positionals[1];
    const prompt = flags.prompt || positionals.slice(flags.target ? 1 : 2).join(" ");
    if (!target || !prompt) {
      console.error("Usage: orchestrator-cli.mjs delegate --target <id> --prompt \"...\" [--model <m>] [--write] [--background] [--cwd <dir>]");
      process.exit(1);
    }
    const payload = {
      action: "delegate",
      target,
      prompt,
      systemPrompt: flags.system || "",
      model: flags.model || "",
      cwd: flags.cwd || process.cwd(),
      write: Boolean(flags.write),
      timeoutMs: flags.timeout ? Number(flags.timeout) : undefined,
    };
    if (flags.background) {
      const job = startBackgroundJob(dataDir, __filename, payload);
      console.log(JSON.stringify(job, null, 2));
      return;
    }
    const res = await executeTarget(dataDir, payload);
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exit(1);
    return;
  }

  if (cmd === "review") {
    const target = flags.target || positionals[1];
    if (!target) {
      console.error("Usage: orchestrator-cli.mjs review --target <id> [--base main] [--focus \"...\"] [--adversarial] [--background] [--cwd <dir>]");
      process.exit(1);
    }
    const payload = {
      action: "review",
      target,
      model: flags.model || "",
      cwd: flags.cwd || process.cwd(),
      base: flags.base || "",
      focus: flags.focus || "",
      adversarial: Boolean(flags.adversarial),
      timeoutMs: flags.timeout ? Number(flags.timeout) : undefined,
    };
    if (flags.background) {
      const job = startBackgroundJob(dataDir, __filename, payload);
      console.log(JSON.stringify(job, null, 2));
      return;
    }
    const res = await runCodeReview(dataDir, payload);
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exit(1);
    return;
  }

  if (cmd === "council") {
    const targetsRaw = flags.targets || "";
    const prompt = flags.prompt || positionals.slice(1).join(" ");
    const targets = targetsRaw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (targets.length === 0 || !prompt) {
      console.error("Usage: orchestrator-cli.mjs council --targets codex,claude,deepseek --prompt \"...\" [--background]");
      process.exit(1);
    }
    const payload = {
      action: "council",
      targets,
      prompt,
      systemPrompt: flags.system || "",
      cwd: flags.cwd || process.cwd(),
      timeoutMs: flags.timeout ? Number(flags.timeout) : undefined,
    };
    if (flags.background) {
      const job = startBackgroundJob(dataDir, __filename, payload);
      console.log(JSON.stringify(job, null, 2));
      return;
    }
    const res = await runCouncil(dataDir, payload);
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exit(1);
    return;
  }

  if (cmd === "configure") {
    const id = flags.id || positionals[1];
    const type = flags.type || "openai-compat";
    if (!id) {
      console.error("Usage: orchestrator-cli.mjs configure --id <name> --type openai-compat|anthropic-api|custom-cli --base-url <url> --model <m> [--api-key-env ENV] [--binary bin]");
      process.exit(1);
    }
    const spec = {
      label: flags.label || id,
      type,
      ...(flags["base-url"] ? { baseUrl: flags["base-url"] } : {}),
      ...(flags.model ? { defaultModel: flags.model } : {}),
      ...(flags["api-key-env"] ? { apiKeyEnv: flags["api-key-env"] } : {}),
      ...(flags["api-key"] ? { apiKey: flags["api-key"] } : {}),
      ...(flags.binary ? { binary: flags.binary } : {}),
      ...(flags["no-key"] ? { requireApiKey: false } : {}),
    };
    const saved = saveUserTarget(dataDir, id, spec);
    const sanitized = { ...saved, ...(saved.apiKey ? { apiKey: "***redacted***" } : {}) };
    console.log(JSON.stringify({ saved: sanitized, configPath: getConfigPath(dataDir) }, null, 2));
    return;
  }

  if (cmd === "job-status") {
    const jobId = flags.id || positionals[1];
    if (!jobId) {
      console.log(JSON.stringify({ jobs: listJobs(dataDir) }, null, 2));
      return;
    }
    console.log(JSON.stringify(getJobStatus(dataDir, jobId), null, 2));
    return;
  }

  if (cmd === "job-result") {
    const jobId = flags.id || positionals[1];
    if (!jobId) {
      console.error("Usage: orchestrator-cli.mjs job-result <jobId>");
      process.exit(1);
    }
    console.log(JSON.stringify(getJobResult(dataDir, jobId), null, 2));
    return;
  }

  if (cmd === "job-cancel") {
    const jobId = flags.id || positionals[1];
    if (!jobId) {
      console.error("Usage: orchestrator-cli.mjs job-cancel <jobId>");
      process.exit(1);
    }
    console.log(JSON.stringify(cancelJob(dataDir, jobId), null, 2));
    return;
  }

  if (cmd === "test") {
    const target = flags.target || positionals[1];
    if (!target) {
      console.error("Usage: orchestrator-cli.mjs test <targetId>");
      process.exit(1);
    }
    const res = await testTargetConnection(dataDir, target);
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exit(1);
    return;
  }

  if (cmd === "refresh-models") {
    const target = flags.target || positionals[1] || "";
    const res = await refreshModelCatalogs(dataDir, { target });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "pipeline") {
    const task = flags.task || flags.prompt || positionals.slice(1).join(" ");
    if (!task) {
      console.error(
        'Usage: orchestrator-cli.mjs pipeline --task "..." [--preset trio-relay|pair-coder-reviewer|parallel-plan-then-code] [--stages-json \'[...]\'] [--auto-fix] [--cwd <dir>] [--background]'
      );
      process.exit(1);
    }
    let stages = [];
    if (flags["stages-json"]) {
      try {
        stages = JSON.parse(flags["stages-json"]);
      } catch (e) {
        console.error("Invalid --stages-json:", e.message);
        process.exit(1);
      }
    }
    const payload = {
      action: "pipeline",
      task,
      preset: flags.preset || "trio-relay",
      stages,
      cwd: flags.cwd || process.cwd(),
      autoFixOnReview: Boolean(flags["auto-fix"]),
      timeoutMs: flags.timeout ? Number(flags.timeout) : undefined,
    };
    if (flags.background) {
      const job = startBackgroundJob(dataDir, __filename, payload);
      console.log(JSON.stringify(job, null, 2));
      return;
    }
    const res = await runPipeline(dataDir, payload);
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exit(1);
    return;
  }

  if (cmd === "delete") {
    const target = flags.id || positionals[1];
    if (!target) {
      console.error("Usage: orchestrator-cli.mjs delete <targetId>");
      process.exit(1);
    }
    console.log(JSON.stringify(deleteUserTarget(dataDir, target), null, 2));
    return;
  }

  console.log(`Model Orchestrator CLI
Commands:
  list | doctor                Show available CLI & API models
  refresh-models [targetId]    Scan latest models & prune retired models
  test <targetId>              Test connectivity / CLI version for a target
  delegate --target <id> ...   Delegate a task (foreground or --background)
  review --target <id> ...     Run read-only or --adversarial git diff review
  council --targets a,b ...    Query multiple models in parallel
  configure --id <name> ...    Save a custom provider to models.json
  delete <targetId>            Delete or reset a provider configuration
  job-status [jobId]           Check background job status or list jobs
  job-result <jobId>           Fetch completed background job output
  job-cancel <jobId>           Cancel a running background job`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
