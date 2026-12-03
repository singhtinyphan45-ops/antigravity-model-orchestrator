import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";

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

export function startBackgroundJob(dataDir, cliEntryPath, payload) {
  const jobId = `job_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
  const jobDir = path.join(getJobsRoot(dataDir), jobId);
  fs.mkdirSync(jobDir, { recursive: true });

  const inputPath = path.join(jobDir, "input.json");
  const metaPath = path.join(jobDir, "meta.json");

  fs.writeFileSync(inputPath, JSON.stringify({ dataDir, ...payload }, null, 2));

  const meta = {
    jobId,
    status: "running",
    action: payload.action || "delegate",
    target: payload.target || (Array.isArray(payload.targets) ? payload.targets.join(",") : ""),
    model: payload.model || "",
    cwd: payload.cwd || process.cwd(),
    promptPreview: String(payload.prompt || payload.focus || "").slice(0, 140),
    createdAt: new Date().toISOString(),
    finishedAt: null,
    pid: null,
  };
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));

  const child = spawn(process.execPath, [cliEntryPath, "_worker", jobDir], {
    cwd: payload.cwd || process.cwd(),
    env: process.env,
    detached: true,
    stdio: "ignore",
  });

  meta.pid = child.pid;
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  child.unref();

  return meta;
}

export function getJobStatus(dataDir, jobId) {
  const jobDir = path.join(getJobsRoot(dataDir), jobId);
  const metaPath = path.join(jobDir, "meta.json");
  if (!fs.existsSync(metaPath)) {
    return { found: false, error: `Job '${jobId}' not found.` };
  }
  const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  if (meta.status === "running" && meta.pid && !isPidAlive(meta.pid)) {
    const resultPath = path.join(jobDir, "result.json");
    if (fs.existsSync(resultPath)) {
      const res = JSON.parse(fs.readFileSync(resultPath, "utf8"));
      meta.status = res.ok ? "completed" : "failed";
    } else {
      meta.status = "failed";
      meta.error = "Worker process exited unexpectedly without writing a result.";
    }
    meta.finishedAt = meta.finishedAt || new Date().toISOString();
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  }
  return { found: true, ...meta };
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
    try {
      process.kill(status.pid, "SIGTERM");
    } catch {
      // ignore if already gone
    }
  }

  const metaPath = path.join(getJobsRoot(dataDir), jobId, "meta.json");
  const updated = {
    ...status,
    status: "cancelled",
    finishedAt: new Date().toISOString(),
  };
  delete updated.found;
  fs.writeFileSync(metaPath, JSON.stringify(updated, null, 2));
  return { found: true, jobId, cancelled: true, status: "cancelled" };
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
    try {
      process.kill(status.pid, "SIGTERM");
    } catch {
      // ignore if already gone
    }
  }
  fs.rmSync(jobDir, { recursive: true, force: true });
  return { ok: true, deleted: true, jobId: safeId };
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

export function beginLiveRun(dataDir, { target = "", model = "", action = "delegate", prompt = "", cwd = "", pid = null } = {}) {
  if (!dataDir) return "";
  try {
    const root = getLiveRoot(dataDir);
    fs.mkdirSync(root, { recursive: true });
    const runId = `live_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
    const now = new Date().toISOString();
    const meta = {
      runId,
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
    try {
      process.kill(meta.pid, "SIGTERM");
    } catch {
      // ignore
    }
  }
  meta.status = "cancelled";
  meta.finishedAt = new Date().toISOString();
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  return { ok: true, runId: safeId, status: "cancelled" };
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
