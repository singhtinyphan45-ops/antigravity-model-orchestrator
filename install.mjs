#!/usr/bin/env node
/**
 * Cross-platform zero-dependency installer & doctor for Model Orchestrator plugin.
 * Usage:
 *   node install.mjs install     # Install or update plugin into ~/.gemini/config/plugins/model-orchestrator
 *   node install.mjs doctor      # Check installed CLIs, active models, and plugin health
 *   node install.mjs uninstall   # Cleanly remove the plugin
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { listTargetsWithStatus, resolveDataDir } from "./scripts/lib/config.mjs";
import { refreshModelCatalogs } from "./scripts/lib/catalog.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PLUGIN_NAME = "model-orchestrator";
const DEFAULT_INSTALL_DIR = path.join(os.homedir(), ".gemini", "config", "plugins", PLUGIN_NAME);

const COPY_ITEMS = [
  "plugin.json",
  "mcp_config.json",
  "README.md",
  "LICENSE",
  "assets",
  "agents",
  "rules",
  "scripts",
  "skills",
  "ui",
];

function copyRecursiveSync(src, dest) {
  if (!fs.existsSync(src)) return;
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const child of fs.readdirSync(src)) {
      copyRecursiveSync(path.join(src, child), path.join(dest, child));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

async function runDoctor() {
  const dataDir = resolveDataDir();
  await refreshModelCatalogs(dataDir);
  const targets = listTargetsWithStatus(dataDir);
  const ready = targets.filter((t) => t.available);
  console.log(
    JSON.stringify(
      {
        ok: true,
        pluginInstalled: fs.existsSync(path.join(DEFAULT_INSTALL_DIR, "plugin.json")),
        installPath: DEFAULT_INSTALL_DIR,
        dataDir,
        readyCount: ready.length,
        totalTargets: targets.length,
        readyTargets: ready.map((t) => ({
          id: t.id,
          label: t.label,
          defaultModel: t.defaultModel,
          defaultEffort: t.defaultEffort,
          efforts: t.efforts,
          modelCount: t.models.length,
        })),
        allTargets: targets,
      },
      null,
      2
    )
  );
}

async function main() {
  const cmd = (process.argv[2] || "install").toLowerCase();

  if (cmd === "install" || cmd === "update") {
    try {
      fs.mkdirSync(DEFAULT_INSTALL_DIR, { recursive: true });
      for (const item of COPY_ITEMS) {
        copyRecursiveSync(path.join(__dirname, item), path.join(DEFAULT_INSTALL_DIR, item));
      }
      const dataDir = resolveDataDir();
      await refreshModelCatalogs(dataDir);
      const targets = listTargetsWithStatus(dataDir);
      const ready = targets.filter((t) => t.available).map((t) => t.id);
      console.log(
        JSON.stringify(
          {
            ok: true,
            action: "installed",
            installDir: DEFAULT_INSTALL_DIR,
            dataDir,
            readyProviders: ready,
            customizationLink: `customization://${PLUGIN_NAME}`,
            message:
              "Model Orchestrator plugin installed successfully! Open it in Antigravity via side pane '+' -> Model Orchestrator.",
          },
          null,
          2
        )
      );
    } catch (err) {
      console.error(
        JSON.stringify(
          {
            ok: false,
            error: err.message,
            hint: "If running inside a restricted sandbox, run 'node install.mjs install' in an external terminal or copy the directory to ~/.gemini/config/plugins/model-orchestrator.",
          },
          null,
          2
        )
      );
      process.exit(1);
    }
    return;
  }

  if (cmd === "doctor" || cmd === "status") {
    await runDoctor();
    return;
  }

  if (cmd === "uninstall" || cmd === "remove") {
    if (fs.existsSync(DEFAULT_INSTALL_DIR)) {
      fs.rmSync(DEFAULT_INSTALL_DIR, { recursive: true, force: true });
    }
    console.log(
      JSON.stringify(
        {
          ok: true,
          action: "uninstalled",
          removedDir: DEFAULT_INSTALL_DIR,
        },
        null,
        2
      )
    );
    return;
  }

  console.log(`Model Orchestrator Installer & Doctor
Usage:
  node install.mjs install     Install or update plugin into ~/.gemini/config/plugins/model-orchestrator
  node install.mjs doctor      Scan local CLIs, refresh latest active models, and report readiness
  node install.mjs uninstall   Remove plugin from ~/.gemini/config/plugins/model-orchestrator`);
}

main();
