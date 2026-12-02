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
  return { ok: true, deletedCount: deletedIds.length, deletedIds };
}
