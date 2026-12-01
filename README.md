# Antigravity Model Orchestrator — 多模型与本地 Coding CLI 侧边栏协同调度插件 (v1.2.0)

[![Version](https://img.shields.io/badge/version-1.2.0-3b82f6.svg)](https://github.com/singhtinyphan45-ops/antigravity-model-orchestrator)
[![Antigravity](https://img.shields.io/badge/Antigravity-2.35%2B%20MCP%20App-8b5cf6.svg)](https://github.com/singhtinyphan45-ops/antigravity-model-orchestrator)
[![Node](https://img.shields.io/badge/node-%3E%3D18.18%20(Zero%20Deps)-339933.svg)](https://nodejs.org/)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)](https://github.com/singhtinyphan45-ops/antigravity-model-orchestrator)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

面向 **Google Antigravity** 的零依赖多模型与本地 Coding Agent CLI 协同编排插件。自带 **内嵌侧边栏可视化控制台（MCP App）**，支持将 **Antigravity 原生模型池（Gemini 4 Argon / Neon / Hydrogen / Carbon / 3.8 Flash 全系）** 与本地三大 Coding CLI（**OpenAI Codex CLI**、**Claude Code CLI**、**DeepSeek CLI `dsh`**）以及任意云端/本地 API（**DeepSeek / OpenAI / Anthropic / Kimi / 通义千问 / SiliconFlow / OpenRouter / Ollama**）自由组队——支持**单/多模型接力流水线、中间质量审查关卡（通过放行、未通过自动打回重改循环）、基础型号与思考等级（`Effort`）独立控制，以及一键自动扫描更新最新在役型号**。

---

## ✨ 核心特性

- **🖥️ 原生侧边栏可视化控制台（零端口占用）**：基于 Antigravity MCP App (`ui://orchestrator/app.html`) 协议直接内嵌于右侧边栏或对话流中，无需手动开启本地网页服务，自适应客户端深浅色主题。
- **🧠 基础型号与「思考等级 (`Effort`)」独立联动控制**：拒绝将同一模型的不同思考档位拆成一堆冗余型号！将「调用商 (`target`)」➔「基础模型型号 (`model`)」➔「思考等级 (`effort`)」解耦为三级智能联动下拉框：
  - **Antigravity (内置 Gemini 全系)**：`gemini-4-argon` / `neon` / `hydrogen` / `carbon` / `3.8-flash` + 独立档位 `low` / `medium` / `high` / `xhigh`
  - **OpenAI Codex CLI (`codex`)**：`gpt-6.2-astra` / `gpt-6.2-sol` / `gpt-6.1-sol` / `gpt-6.1-terra` / `gpt-6-astra` / `gpt-6-luna` + 独立透传 `-c model_reasoning_effort="none|low|medium|high|xhigh|max|ultra"`
  - **Claude Code CLI (`claude`)**：`fable` / `opus` / `sonnet` (`5.5` / `5.2`) + 独立透传 `--effort low|medium|high|xhigh|max`
  - **DeepSeek CLI (`dsh`)**：`deepseek-flash` (`V41-Flash`) / `deepseek-v4-pro` (`V4-Pro`) + 动态 `--patch` 注入 `reasoningEffort: off|low|high|max`
- **🛡️ 带中间审查关卡与自动打回循环的协同流水线 (`run_pipeline`)**：
  - 统一融合单模型委派（1 个环节）与多模型接力流水线（N 个环节）。
  - **双向角色互换**：既可以让外部模型写代码、由 Antigravity (Gemini) 把关审查；也可以让 **Antigravity (Gemini) 亲自下场写代码、由外部模型 (`codex` / `claude` / `dsh`) 担任审查官挑刺审查并打回重改**！
  - **硬门禁 + 跨模型主审官双保险**：每个环节结束后可先自动运行本地测试/编译命令（如 `npm test`），再由审查官模型检验产出与 `git diff`；若判定 `VERDICT: REJECT` 自动附带报错与缺陷清单**打回原模型循环返工**（支持设置最大打回次数 `maxRetries`），只有拿到 `VERDICT: APPROVE` 才放行进入下一环节。
- **🔄 一键扫描最新在役型号 & 自动清理下架模型 (`refresh_models`)**：
  - 自动解包本机 `codex.exe` 内嵌目录、`claude.exe` 最新世代型号、`dsh` 官方目录及在线 `/v1/models` 端点，自动将已下架或老旧型号（如 `gpt-5.4`、`claude-sonnet-4-6` 等）静默清理并无缝迁移至最新现役主力型号。
- **📦 纯 Node.js 零第三方依赖 & 跨平台兼容**：无需 `npm install` 任何依赖包；针对 Windows PowerShell 脚本执行策略限制自动解析 `.cmd` / `.exe` 入口并为 `dsh` 自动配置沙箱友好的 `DSH_HOME`。

---

## 🔄 多模型关卡审查与打回循环架构

```mermaid
flowchart TD
    User["👤 用户下达任务 (或从侧边栏卡片一键生成指令)"] --> S1["⚙️ 环节 #1 (工作执行者)\n可选: Antigravity (Gemini 4) / Codex / Claude / DeepSeek dsh\n独立选择: 基础型号 (model) + 思考等级 (effort)"]
    
    S1 --> Gate1{"🛡️ 中间审查关卡 Gate #1\n1. 本地验证命令 (verifyCommand, 如 npm test)\n2. 跨家族审查官模型检验产出与 Git Diff"}
    
    Gate1 -->|"❌ VERDICT: REJECT (未通过)\n自动注入报错日志与整改清单打回返工 (最多 maxRetries 轮)"| S1
    
    Gate1 -->|"✅ VERDICT: APPROVE (通过)\n签发本环节产出并自动传递上下文"| S2["⚙️ 环节 #2 / 后续环节 (或直接完成验收交付)"]
```

---

## 🚀 一键安装与使用指南（让你的 AI Agent 自动部署）

### 一、前置环境
- **Node.js `>= 18.18.0`**（推荐 `>= 20` 或 `22`，无需安装任何 npm 依赖，开箱即用）。
- 按需安装或配置你常用的外部 AI CLI 或 API Key（任选其一或多个即可，插件会自动检测就绪状态）：
  - **OpenAI Codex CLI**：`npm i -g @openai/codex`
  - **Claude Code CLI**：`npm i -g @anthropic-ai/claude-code`
  - **DeepSeek CLI (`dsh`)**：`npm i -g @deepseek-ai/dsh`
  - **或任意 HTTP API Key**：支持在侧边栏卡片中一键套用 **DeepSeek API / Kimi / 通义千问 / SiliconFlow / OpenRouter / Ollama** 预设模板。

### 二、复制以下引导词发给你的 Antigravity Agent（10 秒一键安装）

> **💬 复制发给 Antigravity（一键安装 Model Orchestrator 插件）**：  
> 请帮我克隆 `https://github.com/singhtinyphan45-ops/antigravity-model-orchestrator.git`（或读取我已下载的仓库目录），按以下步骤完成安装与验证：  
> 1. 将仓库安装到 Antigravity 全局插件目录 `~/.gemini/config/plugins/model-orchestrator`（可直接运行仓库内的 `node install.mjs install`，或在沙箱内将仓库文件复制到插件目录）。  
> 2. 运行 `node install.mjs doctor`（或 `node scripts/orchestrator-cli.mjs refresh-models`）自动扫描我本机已安装的 Coding CLI（`codex`、`claude`、`dsh`）并同步最新在役模型目录。  
> 3. 为我在对话中内嵌打开 `ui/app.html` 侧边栏可视化控制台卡片，并向我汇报当前已就绪的调用商、默认型号与思考等级。

### 三、终端手动安装命令（macOS / Linux / Windows 通用）

```bash
git clone https://github.com/singhtinyphan45-ops/antigravity-model-orchestrator.git
cd antigravity-model-orchestrator

# 1. 一键安装到 ~/.gemini/config/plugins/model-orchestrator 并自动扫描本机最新模型
node install.mjs install

# 2. 查看本机已就绪的 CLI、模型与思考等级状态
node install.mjs doctor
```

---

## 📊 各调用商「基础型号」与「独立思考等级 (`Effort`)」对照表

| 调用商 ID (`target`) | 现役基础模型型号 (`model`) | 支持的独立思考等级 (`effort`) | 底层参数透传机制 |
| :--- | :--- | :--- | :--- |
| **`antigravity`**<br>宿主内置原生模型池 | • `gemini-4-argon`（默认均衡主力）<br>• `gemini-4-neon`（高阶工程与极限推理）<br>• `gemini-4-hydrogen`（深度复杂推理）<br>• `gemini-4-carbon`（核心编码）<br>• `gemini-3.8-flash`（高速轻量）<br>• `gemini-pro-orchestrator` (`-argon`/`-neon`)<br>• `claude-opus-5-5`、`claude-sonnet-5-5`、`gpt-oss-120b` | • **`low`、`medium`、`high`**（通用三档）<br>• **`xhigh`**（`gemini-4-neon` 与 `gemini-4-hydrogen` 专属超深思考档） | 自动映射为宿主原生模型档位 ID |
| **`codex`**<br>OpenAI Codex CLI | • `gpt-6.2-astra`（默认最强复杂编码与专业任务旗舰）<br>• `gpt-6.2-sol`（最新高速日常与编码首选主力）<br>• `gpt-6.1-sol`、`gpt-6.1-terra`、`gpt-6-astra`、`gpt-6-luna` | • **`low`、`medium`、`high`、`xhigh`、`max`**<br>• **`ultra`**（`gpt-6.2-astra` / `gpt-6-astra` 专属：极限推理+自动子任务委派）<br>• **`none`**（`gpt-6-luna` 支持关闭思考直出） | 自动附加 `codex exec -m <model> -c model_reasoning_effort="<effort>"` |
| **`claude`**<br>Claude Code CLI | • 动态别名：`fable`、`opus`、`sonnet`<br>• 固定版本：`claude-fable-5-2`、`claude-opus-5-5`、`claude-sonnet-5-5`、`claude-haiku-5-5` | • **`low`、`medium`、`high`、`xhigh`、`max`** | 自动附加 `claude -p --model <model> --effort <effort>` |
| **`dsh`**<br>DeepSeek CLI | • `deepseek-flash`（`DeepSeek-V41-Flash`，1M 上下文主力）<br>• `deepseek-v4-pro`（`DeepSeek-V4-Pro`，高阶推理与编码旗舰） | • **`off`**（关闭思考）<br>• **`low`**（轻量低延迟）<br>• **`high`**（默认深度思考）<br>• **`max`**（最高质量极限思考） | 自动生成临时 YAML 通过 `dsh --patch` 注入 `model` 与 `reasoningEffort` |
| **`deepseek` / `openai` / `anthropic` / `openrouter` / `ollama`** | 对应厂商最新在役型号（支持自定义增改） | `none`/`off`、`low`、`medium`、`high`、`xhigh`、`max` | HTTP 请求体 `reasoning_effort` / `thinking` 字段 |

---

## 💡 常用对话指令与 CLI 速查

装好插件后，你既可以在 **侧边栏可视化卡片** 中点选下拉框一键复制指令，也可以直接在聊天框里对 Antigravity 说：

1. **我 (Gemini) 写代码 ➔ 外部模型 (Codex / Claude) 审查并打回修改**：
   > *“请按多模型关卡流程执行任务：环节 1 由你 (`antigravity`，型号 `gemini-4-argon`，思考等级 `high`) 完成代码实现；关卡 1 交给 `codex` (型号 `gpt-6.2-astra`，思考等级 `xhigh`) 审查 Git Diff，若未通过则打回给你重改，直到通过为止。”*
2. **三剑客接力流水线（DeepSeek 定架构 ➔ Gate 1 ➔ Codex 写代码 ➔ Gate 2）**：
   > *“启动三模型带关卡接力：环节 1 让 `dsh` (`deepseek-v4-pro`, `max`) 设计架构方案，由你把关审查；通过后环节 2 交给 `codex` (`gpt-6.2-astra`, `high`, `write:true`) 落地写代码，并由 `claude` (`opus`, `xhigh`) 做对抗式代码审查，不达标自动打回重改。”*
3. **多模型评审团同题并行会诊 (`run_council`)**：
   > *“召集多模型评审团：`antigravity (gemini-4-neon · xhigh)` + `codex (gpt-6.2-astra · ultra)` + `claude (fable · max)` + `dsh (deepseek-v4-pro · max)`，并行评估当前架构方案的优缺点与潜在盲区。”*
4. **刷新本机最新在役模型列表 (`refresh_models`)**：
   > *“帮我刷新一下各调用商的最新模型列表。”*

### 独立终端 CLI 命令速查

```bash
# 1. 扫描本机 CLI 与 API，自动更新最新在役型号并清理已下架型号
node scripts/orchestrator-cli.mjs refresh-models

# 2. 查看所有调用商、基础型号与思考等级状态
node scripts/orchestrator-cli.mjs list

# 3. 测试某个调用商的连通性与版本延迟
node scripts/orchestrator-cli.mjs test codex
node scripts/orchestrator-cli.mjs test claude
node scripts/orchestrator-cli.mjs test dsh

# 4. 运行带中间审查关卡与自动打回循环的多模型协同流水线
node scripts/orchestrator-cli.mjs pipeline --task "实现带指数退避重试的任务调度器" --preset trio-relay
```

---

## 📁 仓库目录结构

```text
antigravity-model-orchestrator/
├── plugin.json                              # Antigravity 官方插件清单
├── mcp_config.json                          # 内置 stdio MCP Server 配置
├── install.mjs                              # 跨平台零依赖一键安装 / 诊断 / 卸载脚本
├── README.md                                # 开源说明与 Agent 部署引导文档
├── LICENSE                                  # MIT 开源许可证
├── assets/
│   └── logo.svg                             # 插件图标
├── ui/
│   └── app.html                             # 内嵌侧边栏可视化控制台 (MCP App 单文件前端)
├── scripts/
│   ├── mcp-server.mjs                       # MCP Server (暴露工具与 ui://orchestrator/app.html 资源)
│   ├── orchestrator-cli.mjs                 # 命令行工具入口
│   └── lib/
│       ├── config.mjs                       # 调用商、基础型号与思考等级配置管理
│       ├── catalog.mjs                      # 自动解包 CLI 二进制最新型号与清理下架型号引擎
│       ├── runner.mjs                       # 单模型委派、评审团、代码审查与带关卡打回流水线执行器
│       └── jobs.mjs                         # 后台异步作业队列管理
├── skills/
│   ├── model-orchestrator/SKILL.md          # 核心多模型编排与关卡打回工作流技能
│   ├── model-council/SKILL.md               # 多模型评审团并行会诊技能
│   └── model-review/SKILL.md                # 独立/对抗式代码审查技能
├── agents/
│   └── model-dispatcher.md                  # 多模型后台调度子代理
└── rules/
    └── multi-model-guardrails.md            # 多模型协同安全护栏规则
```

---

## 📜 开源许可 (License)

本项目基于 [MIT License](LICENSE) 开源。欢迎 Fork、提 PR 或在你的 Antigravity 工作流中自由改装使用！
