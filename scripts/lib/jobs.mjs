import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";

export function getJobsRoot(dataDir) {
  return path.join(dataDir, "jobs");
}

function isPidAlive(pid) {
  if (!pid || typeof pid !== "number") return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function killProcessTree(pid) {
  if (!pid || typeof pid !== "number") return;
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        timeout: 5000,
        windowsHide: true,
      });
      return;
    } catch {
      // fallback to process.kill below
    }
  } else {
    try {
      process.kill(-pid, "SIGTERM");
      return;
    } catch {
      // fallback to single pid kill
    }
  }
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // ignore if already exited
  }
}

export function sanitizeCwd(rawCwd) {
  let s = String(rawCwd ?? "").trim();
  while (
    s.length >= 2 &&
    ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))
  ) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

export function initSyncJobRecord(dataDir, payload) {
  const jobId = `job_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
  const jobDir = path.join(getJobsRoot(dataDir), jobId);
  fs.mkdirSync(jobDir, { recursive: true });

  const cleanedCwd = sanitizeCwd(payload.cwd);
  const effectiveCwd = cleanedCwd || process.cwd();
  const normalizedPayload = cleanedCwd ? { ...payload, cwd: cleanedCwd } : payload;

  fs.writeFileSync(path.join(jobDir, "input.json"), JSON.stringify({ dataDir, ...normalizedPayload }, null, 2));
  const stageSummary = Array.isArray(normalizedPayload.stages)
    ? normalizedPayload.stages.map((s) => s?.target || "stage").join(" -> ")
    : normalizedPayload.target || normalizedPayload.preset || "";
  const meta = {
    jobId,
    status: "running",
    sync: true,
    action: normalizedPayload.action || "pipeline",
    target: stageSummary,
    model: normalizedPayload.model || "",
    cwd: effectiveCwd,
    promptPreview: String(
      normalizedPayload.task || normalizedPayload.prompt || normalizedPayload.focus || ""
    ).slice(0, 140),
    createdAt: new Date().toISOString(),
    finishedAt: null,
    pid: process.pid,
  };
  fs.writeFileSync(path.join(jobDir, "meta.json"), JSON.stringify(meta, null, 2));
  return jobId;
}

export function finalizeSyncJobRecord(dataDir, jobId, result) {
  if (!jobId) return;
  const jobDir = path.join(getJobsRoot(dataDir), jobId);
  const metaPath = path.join(jobDir, "meta.json");
  if (!fs.existsSync(metaPath)) return;
  try {
    fs.writeFileSync(path.join(jobDir, "result.json"), JSON.stringify(result || {}, null, 2));
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    meta.status = result?.paused ? "paused" : result?.ok ? "completed" : "failed";
    meta.finishedAt = new Date().toISOString();
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  } catch {
    // non-fatal
  }
}

export function startBackgroundJob(dataDir, cliEntryPath, payload) {
  const jobId = `job_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
  const jobDir = path.join(getJobsRoot(dataDir), jobId);
  fs.mkdirSync(jobDir, { recursive: true });

  const cleanedCwd = sanitizeCwd(payload.cwd);
  const effectiveCwd = cleanedCwd || process.cwd();
  const normalizedPayload = cleanedCwd ? { ...payload, cwd: cleanedCwd } : payload;

  const inputPath = path.join(jobDir, "input.json");
  const metaPath = path.join(jobDir, "meta.json");
  const resultPath = path.join(jobDir, "result.json");

  fs.writeFileSync(inputPath, JSON.stringify({ dataDir, ...normalizedPayload }, null, 2));

  const meta = {
    jobId,
    status: "running",
    action: normalizedPayload.action || "delegate",
    target:
      normalizedPayload.target ||
      (Array.isArray(normalizedPayload.targets)
        ? normalizedPayload.targets
            .map((t) => (typeof t === "string" ? t : t?.model ? `${t.target}(${t.model})` : t?.target || ""))
            .filter(Boolean)
            .join(", ")
        : ""),
    model: normalizedPayload.model || "",
    cwd: effectiveCwd,
    promptPreview: String(
      normalizedPayload.prompt || normalizedPayload.focus || normalizedPayload.goal || normalizedPayload.task || ""
    ).slice(0, 140),
    createdAt: new Date().toISOString(),
    finishedAt: null,
    pid: null,
  };

  let cwdValid = false;
  try {
    cwdValid = fs.existsSync(effectiveCwd) && fs.statSync(effectiveCwd).isDirectory();
  } catch {
    cwdValid = false;
  }

  if (!cwdValid) {
    const errMsg = `Invalid working directory (cwd): '${effectiveCwd}' does not exist or is not a directory.`;
    meta.status = "failed";
    meta.error = errMsg;
    meta.finishedAt = new Date().toISOString();
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
    fs.writeFileSync(resultPath, JSON.stringify({ ok: false, error: errMsg }, null, 2));
    return meta;
  }

  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));

  let child;
  try {
    child = spawn(process.execPath, [cliEntryPath, "_worker", jobDir], {
      cwd: effectiveCwd,
      env: { ...process.env, MODEL_ORCHESTRATOR_JOB_ID: jobId },
      detached: true,
      stdio: "ignore",
    });
  } catch (err) {
    const errMsg = `Failed to spawn background worker: ${err?.message || String(err)}`;
    meta.status = "failed";
    meta.error = errMsg;
    meta.finishedAt = new Date().toISOString();
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
    fs.writeFileSync(resultPath, JSON.stringify({ ok: false, error: errMsg }, null, 2));
    return meta;
  }

  child.on("error", (err) => {
    try {
      const current = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, "utf8")) : meta;
      if (current.status === "running") {
        const errMsg = `Failed to spawn background worker: ${err?.message || String(err)}`;
        current.status = "failed";
        current.error = errMsg;
        current.finishedAt = current.finishedAt || new Date().toISOString();
        fs.writeFileSync(metaPath, JSON.stringify(current, null, 2));
        if (!fs.existsSync(resultPath)) {
          fs.writeFileSync(resultPath, JSON.stringify({ ok: false, error: errMsg }, null, 2));
        }
      }
    } catch {
      // ignore write failures in error handler
    }
  });

  if (!child.pid) {
    const errMsg = "Failed to spawn background worker (no PID assigned).";
    meta.status = "failed";
    meta.error = errMsg;
    meta.finishedAt = new Date().toISOString();
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
    fs.writeFileSync(resultPath, JSON.stringify({ ok: false, error: errMsg }, null, 2));
    return meta;
  }

  meta.pid = child.pid;
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  child.unref();

  return meta;
}

export function getCheckpointPath(dataDir, jobId) {
  return path.join(getJobsRoot(dataDir), String(jobId || "").trim(), "checkpoint.json");
}

export function readJobCheckpoint(dataDir, jobId) {
  const safeId = String(jobId || "").trim();
  if (!dataDir || !safeId) return null;
  const p = getCheckpointPath(dataDir, safeId);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

export function writeJobCheckpoint(dataDir, jobId, checkpoint) {
  const safeId = String(jobId || "").trim();
  if (!dataDir || !safeId) return false;
  const p = getCheckpointPath(dataDir, safeId);
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(checkpoint, null, 2));
    return true;
  } catch {
    return false;
  }
}

export function isJobPauseRequested(dataDir, jobId) {
  const safeId = String(jobId || "").trim();
  if (!dataDir || !safeId) return false;
  const metaPath = path.join(getJobsRoot(dataDir), safeId, "meta.json");
  if (!fs.existsSync(metaPath)) return false;
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    return Boolean(meta.pauseRequested || meta.status === "paused");
  } catch {
    return false;
  }
}

export function getJobStatus(dataDir, jobId) {
  const jobDir = path.join(getJobsRoot(dataDir), jobId);
  const metaPath = path.join(jobDir, "meta.json");
  if (!fs.existsSync(metaPath)) {
    return { found: false, error: `Job '${jobId}' not found.` };
  }
  const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  const missingPidStale =
    !meta.pid &&
    (!meta.createdAt || Number.isNaN(Date.parse(meta.createdAt)) || Date.now() - Date.parse(meta.createdAt) > 3000);
  if (meta.status === "running" && (missingPidStale || (meta.pid && !isPidAlive(meta.pid)))) {
    const resultPath = path.join(jobDir, "result.json");
    if (fs.existsSync(resultPath)) {
      const res = JSON.parse(fs.readFileSync(resultPath, "utf8"));
      meta.status = res.paused ? "paused" : res.ok ? "completed" : "failed";
      if (res.paused) meta.pauseRequested = false;
    } else if (meta.pauseRequested) {
      meta.status = "paused";
      meta.pauseRequested = false;
    } else {
      meta.status = "failed";
      meta.error = missingPidStale
        ? "Worker process never started (missing PID)."
        : "Worker process exited unexpectedly without writing a result.";
    }
    meta.finishedAt = meta.finishedAt || new Date().toISOString();
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  }

  let checkpoint = null;
  if (meta.action === "pipeline") {
    const cp = readJobCheckpoint(dataDir, jobId);
    if (cp && typeof cp.totalStages === "number" && cp.totalStages > 0) {
      const completedStages = Array.isArray(cp.completedStageResults) ? cp.completedStageResults.length : 0;
      const nextStageIndex = typeof cp.nextStageIndex === "number" ? cp.nextStageIndex : completedStages;
      checkpoint = {
        completedStages,
        totalStages: cp.totalStages,
        nextStageIndex,
        canResume: meta.status !== "running" && meta.status !== "completed" && nextStageIndex < cp.totalStages,
      };
    }
  }
  return { found: true, ...meta, ...(checkpoint ? { checkpoint } : {}) };
}

export function listJobs(dataDir, limit = 20) {
  const root = getJobsRoot(dataDir);
  if (!fs.existsSync(root)) return [];
  const dirs = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort()
    .reverse()
    .slice(0, limit);

  return dirs.map((id) => getJobStatus(dataDir, id)).filter((j) => j.found);
}

export function getJobResult(dataDir, jobId) {
  const status = getJobStatus(dataDir, jobId);
  if (!status.found) return status;

  const resultPath = path.join(getJobsRoot(dataDir), jobId, "result.json");
  if (!fs.existsSync(resultPath)) {
    return {
      found: true,
      jobId,
      status: status.status,
      ready: false,
      message: status.status === "running" ? "Job is still running." : "No result file produced.",
    };
  }
  const result = JSON.parse(fs.readFileSync(resultPath, "utf8"));
  return {
    found: true,
    jobId,
    status: status.status,
    ready: true,
    meta: status,
    result,
  };
}

export function cancelJob(dataDir, jobId) {
  const status = getJobStatus(dataDir, jobId);
  if (!status.found) return status;
  if (status.status !== "running") {
    return { found: true, jobId, cancelled: false, status: status.status, message: `Job already ${status.status}.` };
  }

  if (status.pid && isPidAlive(status.pid)) {
    killProcessTree(status.pid);
  }

  const metaPath = path.join(getJobsRoot(dataDir), jobId, "meta.json");
  const updated = {
    ...status,
    status: "cancelled",
    pauseRequested: false,
    finishedAt: new Date().toISOString(),
  };
  delete updated.found;
  delete updated.checkpoint;
  fs.writeFileSync(metaPath, JSON.stringify(updated, null, 2));
  return { found: true, jobId, cancelled: true, status: "cancelled" };
}

export function pauseJob(dataDir, jobId, { immediate = false } = {}) {
  const status = getJobStatus(dataDir, jobId);
  if (!status.found) return status;
  if (status.status !== "running") {
    return { ok: false, found: true, jobId, paused: false, status: status.status, message: `Job is not running (status=${status.status}).` };
  }

  const metaPath = path.join(getJobsRoot(dataDir), jobId, "meta.json");
  const now = new Date().toISOString();

  if (immediate) {
    if (status.pid && isPidAlive(status.pid)) {
      killProcessTree(status.pid);
    }
    // Also stop any active liveRuns bound to this jobId
    for (const r of listLiveRuns(dataDir, 50)) {
      if (r.status === "running" && r.jobId === jobId) {
        stopLiveRun(dataDir, r.runId);
      }
    }
    const updated = {
      ...status,
      status: "paused",
      pauseRequested: false,
      pausedAt: now,
      finishedAt: now,
    };
    delete updated.found;
    delete updated.checkpoint;
    fs.writeFileSync(metaPath, JSON.stringify(updated, null, 2));
    return {
      ok: true,
      found: true,
      jobId,
      paused: true,
      immediate: true,
      status: "paused",
      message: "已立即中止当前阶段并暂停流水线（前序已通过阶段已保留在断点中，可随时点击续跑）。",
    };
  }

  // Graceful pause: finish current stage then pause before next stage
  const updated = {
    ...status,
    pauseRequested: true,
    pauseRequestedAt: now,
  };
  delete updated.found;
  delete updated.checkpoint;
  fs.writeFileSync(metaPath, JSON.stringify(updated, null, 2));
  return {
    ok: true,
    found: true,
    jobId,
    paused: false,
    pauseRequested: true,
    status: "running",
    message: "已标记暂停：当前阶段执行完毕后将自动暂停并保存断点（如需立刻停下可再点「立即暂停」）。",
  };
}

export function resumeJob(dataDir, cliEntryPath, jobId, { extraPrompt = "" } = {}) {
  const safeId = String(jobId || "").trim();
  const status = getJobStatus(dataDir, safeId);
  if (!status.found) return { ok: false, ...status };
  if (status.status === "running") {
    return { ok: false, jobId: safeId, status: "running", error: "Job is already running." };
  }

  const jobDir = path.join(getJobsRoot(dataDir), safeId);
  const inputPath = path.join(jobDir, "input.json");
  const metaPath = path.join(jobDir, "meta.json");
  const resultPath = path.join(jobDir, "result.json");
  if (!fs.existsSync(inputPath)) {
    return { ok: false, jobId: safeId, error: `Missing input.json for job '${safeId}'.` };
  }

  const payload = JSON.parse(fs.readFileSync(inputPath, "utf8"));
  const action = payload.action || status.action || "delegate";
  const trimmedExtra = String(extraPrompt || "").trim();
  let prevRes = null;
  if (fs.existsSync(resultPath)) {
    try {
      prevRes = JSON.parse(fs.readFileSync(resultPath, "utf8"));
    } catch {
      prevRes = null;
    }
  }

  let resumeSummaryMsg = "已启动断点续跑！";
  let extraReturnFields = {};

  if (action === "pipeline") {
    const totalStages = Array.isArray(payload.stages) ? payload.stages.length : 0;
    let cp = readJobCheckpoint(dataDir, safeId);
    if (!cp && prevRes) {
      const approved = Array.isArray(prevRes.stages) ? prevRes.stages.filter((s) => s.ok) : [];
      const handoff = approved.map(
        (s) => `#### [${s.name} (已通过审查 ✅) — ${s.target} (${s.model || "default"})]\n${String(s.output || "").slice(0, 8000)}`
      );
      cp = {
        nextStageIndex: approved.length,
        totalStages: totalStages || approved.length,
        completedStageResults: approved,
        handoffHistory: handoff,
        updatedAt: new Date().toISOString(),
        statusHint: "backfilled_from_result",
      };
      writeJobCheckpoint(dataDir, safeId, cp);
    }
    if (trimmedExtra) {
      payload.extraPrompt = [payload.extraPrompt, trimmedExtra].filter(Boolean).join("\n\n");
    }
    const startStage = Math.min((cp?.nextStageIndex ?? 0) + 1, Math.max(1, cp?.totalStages || totalStages || 1));
    extraReturnFields = { resumeFromStage: startStage, totalStages: cp?.totalStages || totalStages };
    resumeSummaryMsg = `已从第 ${startStage}/${cp?.totalStages || totalStages || "?"} 阶段断点续跑${trimmedExtra ? "（已附带补充提示词）" : ""}！`;
  } else if (action === "council") {
    const prevResults = Array.isArray(prevRes?.results)
      ? prevRes.results
      : Array.isArray(payload.resumeFromResults)
      ? payload.resumeFromResults
      : [];
    if (prevResults.length > 0) {
      payload.resumeFromResults = prevResults;
    }
    if (trimmedExtra) {
      payload.extraPrompt = trimmedExtra;
    } else {
      delete payload.extraPrompt;
    }
    const reusedOk = !trimmedExtra ? prevResults.filter((r) => r?.ok).length : 0;
    const partialKept = prevResults.filter((r) => !r?.ok && r?.output && !/^\s*\{"type"\s*:/.test(r.output)).length;
    extraReturnFields = { reusedSucceededSeats: reusedOk, preservedPartialSeats: partialKept };
    resumeSummaryMsg = `已续跑 Council（复用 ${reusedOk} 个已成功席位，保留 ${partialKept} 个席位的已有阶段输出${trimmedExtra ? "，已附带补充提示词" : ""}）！`;
  } else {
    // delegate / review
    const prevOut = String(prevRes?.output || "").trim();
    const isRawJson = /^\s*\{"type"\s*:/.test(prevOut);
    const blocks = [payload.prompt || ""];
    if (prevOut && !isRawJson) {
      blocks.push(`### 上一轮已产出的阶段性结果（请在此基础上继续完善，避免重复已完成部分）\n${prevOut.slice(0, 8000)}`);
    }
    if (trimmedExtra) {
      blocks.push(`### 用户补充提示词 / 追加指令\n${trimmedExtra}`);
    }
    payload.prompt = blocks.filter(Boolean).join("\n\n");
    resumeSummaryMsg = `已带着上一轮上下文续跑 ${action} 任务${trimmedExtra ? "（已附带补充提示词）" : ""}！`;
  }

  fs.writeFileSync(inputPath, JSON.stringify(payload, null, 2));

  const effectiveCwd = sanitizeCwd(payload.cwd || status.cwd || process.cwd());
  if (fs.existsSync(resultPath)) {
    try {
      fs.rmSync(resultPath, { force: true });
    } catch {
      // ignore
    }
  }

  const now = new Date().toISOString();
  const updatedMeta = {
    ...status,
    status: "running",
    pauseRequested: false,
    resumedAt: now,
    finishedAt: null,
    error: "",
  };
  delete updatedMeta.found;
  delete updatedMeta.checkpoint;
  fs.writeFileSync(metaPath, JSON.stringify(updatedMeta, null, 2));

  let child;
  try {
    child = spawn(process.execPath, [cliEntryPath, "_worker", jobDir], {
      cwd: effectiveCwd,
      env: { ...process.env, MODEL_ORCHESTRATOR_JOB_ID: safeId },
      detached: true,
      stdio: "ignore",
    });
  } catch (err) {
    updatedMeta.status = "failed";
    updatedMeta.error = `Failed to spawn resumed worker: ${err?.message || String(err)}`;
    updatedMeta.finishedAt = new Date().toISOString();
    fs.writeFileSync(metaPath, JSON.stringify(updatedMeta, null, 2));
    return { ok: false, jobId: safeId, error: updatedMeta.error };
  }

  updatedMeta.pid = child.pid || null;
  fs.writeFileSync(metaPath, JSON.stringify(updatedMeta, null, 2));
  child.unref();

  return {
    ok: true,
    resumed: true,
    jobId: safeId,
    status: "running",
    pid: updatedMeta.pid,
    ...extraReturnFields,
    message: resumeSummaryMsg,
  };
}

export function deleteJob(dataDir, jobId) {
  const safeId = String(jobId || "").trim();
  if (!safeId || safeId.includes("/") || safeId.includes("\\") || safeId.includes("..")) {
    return { ok: false, deleted: false, error: `Invalid jobId '${jobId}'.` };
  }
  const jobDir = path.join(getJobsRoot(dataDir), safeId);
  if (!fs.existsSync(jobDir)) {
    return { ok: false, deleted: false, jobId: safeId, error: `Job '${safeId}' not found.` };
  }
  const status = getJobStatus(dataDir, safeId);
  if (status.found && status.status === "running" && status.pid && isPidAlive(status.pid)) {
    killProcessTree(status.pid);
  }
  fs.rmSync(jobDir, { recursive: true, force: true });
  const liveDeleted = deleteLiveRunsByJobId(dataDir, safeId, status);
  return { ok: true, deleted: true, jobId: safeId, deletedLiveRuns: liveDeleted.deletedCount };
}

export function clearFinishedJobs(dataDir) {
  const jobs = listJobs(dataDir, 200);
  const deletedIds = [];
  for (const job of jobs) {
    if (job.status !== "running") {
      const res = deleteJob(dataDir, job.jobId);
      if (res.deleted) deletedIds.push(job.jobId);
    }
  }
  clearFinishedLiveRuns(dataDir);
  return { ok: true, deletedCount: deletedIds.length, deletedIds };
}

// ============================================================================
// Live Agent Run Monitor (Real-time streaming log & heartbeat for any CLI run)
// ============================================================================
export function getLiveRoot(dataDir) {
  return path.join(dataDir, "live");
}

function sanitizeRunId(runId) {
  const s = String(runId || "").trim();
  if (!s || s.includes("/") || s.includes("\\") || s.includes("..")) return "";
  return s;
}

export function beginLiveRun(dataDir, { target = "", model = "", action = "delegate", prompt = "", cwd = "", pid = null, jobId = "" } = {}) {
  if (!dataDir) return "";
  try {
    const root = getLiveRoot(dataDir);
    fs.mkdirSync(root, { recursive: true });
    const runId = `live_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
    const now = new Date().toISOString();
    const resolvedJobId = String(jobId || process.env.MODEL_ORCHESTRATOR_JOB_ID || "").trim();
    const meta = {
      runId,
      jobId: resolvedJobId,
      target,
      model,
      action,
      cwd: cwd || process.cwd(),
      promptPreview: String(prompt || "").slice(0, 180),
      status: "running",
      pid,
      startedAt: now,
      lastActivityAt: now,
      finishedAt: null,
      lastLine: "已启动进程，等待调用商输出...",
      bytesWritten: 0,
      exitCode: null,
      error: "",
    };
    fs.writeFileSync(path.join(root, `${runId}.json`), JSON.stringify(meta, null, 2));
    fs.writeFileSync(
      path.join(root, `${runId}.log`),
      `[${now}] ▶ 启动 ${target} (${model || "default"}) · PID=${pid || "-"} · CWD=${meta.cwd}\n`
    );
    return runId;
  } catch {
    return "";
  }
}

export function appendLiveLog(dataDir, runId, chunk, stream = "stdout") {
  const safeId = sanitizeRunId(runId);
  if (!dataDir || !safeId || !chunk) return;
  try {
    const root = getLiveRoot(dataDir);
    const logPath = path.join(root, `${safeId}.log`);
    const metaPath = path.join(root, `${safeId}.json`);
    const text = String(chunk);
    const prefix = stream === "stderr" ? "[stderr] " : "";
    const toWrite = prefix ? text.replace(/^/gm, prefix) : text;
    fs.appendFileSync(logPath, toWrite, "utf8");

    if (fs.existsSync(metaPath)) {
      const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
      const now = new Date().toISOString();
      const lines = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      meta.lastActivityAt = now;
      meta.bytesWritten = (meta.bytesWritten || 0) + Buffer.byteLength(toWrite, "utf8");
      if (lines.length > 0) {
        meta.lastLine = lines[lines.length - 1].slice(0, 180);
      }
      fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
    }
  } catch {
    // non-fatal observability write
  }
}

export function finishLiveRun(dataDir, runId, { ok = true, exitCode = 0, error = "", timedOut = false } = {}) {
  const safeId = sanitizeRunId(runId);
  if (!dataDir || !safeId) return;
  try {
    const root = getLiveRoot(dataDir);
    const logPath = path.join(root, `${safeId}.log`);
    const metaPath = path.join(root, `${safeId}.json`);
    const now = new Date().toISOString();
    const status = timedOut ? "timeout" : ok ? "completed" : "failed";
    fs.appendFileSync(
      logPath,
      `\n[${now}] ■ 结束 (${status}, exitCode=${exitCode}${error ? `, error=${String(error).slice(0, 160)}` : ""})\n`,
      "utf8"
    );
    if (fs.existsSync(metaPath)) {
      const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
      meta.status = status;
      meta.finishedAt = now;
      meta.lastActivityAt = now;
      meta.exitCode = exitCode;
      meta.error = error ? String(error).slice(0, 300) : "";
      fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
    }
  } catch {
    // ignore
  }
}

export function listLiveRuns(dataDir, limit = 15) {
  if (!dataDir) return [];
  const root = getLiveRoot(dataDir);
  if (!fs.existsSync(root)) return [];
  const files = fs
    .readdirSync(root)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .reverse()
    .slice(0, limit);

  const runs = [];
  for (const f of files) {
    const p = path.join(root, f);
    try {
      const meta = JSON.parse(fs.readFileSync(p, "utf8"));
      if (meta.status === "running" && meta.pid && !isPidAlive(meta.pid)) {
        meta.status = "exited";
        meta.finishedAt = meta.finishedAt || new Date().toISOString();
        fs.writeFileSync(p, JSON.stringify(meta, null, 2));
      }
      runs.push(meta);
    } catch {
      // skip corrupt metadata
    }
  }
  runs.sort((a, b) => {
    if (a.status === "running" && b.status !== "running") return -1;
    if (b.status === "running" && a.status !== "running") return 1;
    return (Date.parse(b.startedAt || "") || 0) - (Date.parse(a.startedAt || "") || 0);
  });
  return runs;
}

export function readLiveRunLog(dataDir, runId, { tailChars = 14000 } = {}) {
  const safeId = sanitizeRunId(runId);
  if (!dataDir || !safeId) return { found: false, error: "Invalid runId." };
  const root = getLiveRoot(dataDir);
  const metaPath = path.join(root, `${safeId}.json`);
  const logPath = path.join(root, `${safeId}.log`);
  if (!fs.existsSync(metaPath)) {
    return { found: false, runId: safeId, error: `Live run '${safeId}' not found.` };
  }
  let meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  if (meta.status === "running" && meta.pid && !isPidAlive(meta.pid)) {
    meta.status = "exited";
    meta.finishedAt = meta.finishedAt || new Date().toISOString();
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  }
  let log = "";
  if (fs.existsSync(logPath)) {
    const raw = fs.readFileSync(logPath, "utf8");
    log = raw.length > tailChars ? `...[仅展示最近 ${tailChars} 字符]\n` + raw.slice(-tailChars) : raw;
  }
  return { found: true, meta, log };
}

export function stopLiveRun(dataDir, runId) {
  const safeId = sanitizeRunId(runId);
  if (!dataDir || !safeId) return { ok: false, error: "Invalid runId." };
  const root = getLiveRoot(dataDir);
  const metaPath = path.join(root, `${safeId}.json`);
  if (!fs.existsSync(metaPath)) return { ok: false, error: `Live run '${safeId}' not found.` };
  const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  if (meta.pid && isPidAlive(meta.pid)) {
    killProcessTree(meta.pid);
  }
  meta.status = "cancelled";
  meta.finishedAt = new Date().toISOString();
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  return { ok: true, runId: safeId, status: "cancelled" };
}

export function deleteLiveRun(dataDir, runId) {
  const safeId = sanitizeRunId(runId);
  if (!dataDir || !safeId) return { ok: false, deleted: false, error: `Invalid liveRunId '${runId}'.` };
  const root = getLiveRoot(dataDir);
  const metaPath = path.join(root, `${safeId}.json`);
  const logPath = path.join(root, `${safeId}.log`);
  if (!fs.existsSync(metaPath) && !fs.existsSync(logPath)) {
    return { ok: false, deleted: false, runId: safeId, error: `Live run '${safeId}' not found.` };
  }
  try {
    if (fs.existsSync(metaPath)) {
      const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
      if (meta.status === "running" && meta.pid && isPidAlive(meta.pid)) {
        killProcessTree(meta.pid);
      }
    }
  } catch {
    // ignore metadata parse/kill errors during deletion
  }
  fs.rmSync(metaPath, { force: true });
  fs.rmSync(logPath, { force: true });
  return { ok: true, deleted: true, runId: safeId };
}

export function deleteLiveRunsByJobId(dataDir, jobId, jobMeta = null) {
  const safeJobId = String(jobId || "").trim();
  if (!dataDir || !safeJobId) return { ok: true, deletedCount: 0, deletedIds: [] };
  const runs = listLiveRuns(dataDir, 200);
  const deletedIds = [];
  const jStart = Date.parse(jobMeta?.createdAt || "") || 0;
  const jEnd = Date.parse(jobMeta?.finishedAt || "") || (jStart ? jStart + 3600_000 : 0);
  const jPromptHead = String(jobMeta?.promptPreview || "").trim().slice(0, 32);

  for (const r of runs) {
    let matched = Boolean(r.jobId && r.jobId === safeJobId);
    // Fallback for legacy liveRuns recorded before jobId tagging
    if (!matched && !r.jobId && jStart) {
      const rStart = Date.parse(r.startedAt || "") || 0;
      const inWindow = rStart >= jStart - 5000 && rStart <= jEnd + 15000;
      const sameCwd = !jobMeta?.cwd || !r.cwd || r.cwd === jobMeta.cwd;
      const promptHit = jPromptHead && String(r.promptPreview || "").includes(jPromptHead);
      if (inWindow && sameCwd && (promptHit || (jobMeta?.target && r.target === jobMeta.target))) {
        matched = true;
      }
    }
    if (matched) {
      const res = deleteLiveRun(dataDir, r.runId);
      if (res.deleted) deletedIds.push(r.runId);
    }
  }
  return { ok: true, deletedCount: deletedIds.length, deletedIds };
}

export function clearFinishedLiveRuns(dataDir) {
  if (!dataDir) return { ok: true, deletedCount: 0 };
  const root = getLiveRoot(dataDir);
  if (!fs.existsSync(root)) return { ok: true, deletedCount: 0 };
  const runs = listLiveRuns(dataDir, 200);
  let deletedCount = 0;
  for (const r of runs) {
    if (r.status !== "running") {
      try {
        fs.rmSync(path.join(root, `${r.runId}.json`), { force: true });
        fs.rmSync(path.join(root, `${r.runId}.log`), { force: true });
        deletedCount++;
      } catch {
        // ignore
      }
    }
  }
  return { ok: true, deletedCount };
}
