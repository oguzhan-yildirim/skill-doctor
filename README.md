<p align="center">
  <img src="assets/logo.svg" alt="Skill Doctor Logo" width="96" height="96" />
</p>

<h1 align="center">Skill Doctor</h1>

<p align="center">
  <strong>Lint, debug, and optimize your AI agent skills and rule files before they silently sabotage your prompts.</strong><br/>
  Detect conflicting directives, skill trigger collisions, duplicate names, context token bloat, broken local references, and security hazards across <strong>Antigravity</strong>, <strong>Claude Code</strong>, <strong>Cursor</strong>, and <strong>Codex</strong>.
</p>

<p align="center">
  <a href="https://github.com/oguzhan-yildirim/skill-doctor/actions/workflows/ci.yml"><img src="https://github.com/oguzhan-yildirim/skill-doctor/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/oguzhan-yildirim/skill-doctor/releases"><img src="https://img.shields.io/github/v/release/oguzhan-yildirim/skill-doctor?style=flat-square&color=10b981" alt="Latest Release" /></a>
  <a href="https://www.npmjs.com/package/@oguzhan-yildirim/skill-doctor"><img src="https://img.shields.io/npm/v/@oguzhan-yildirim/skill-doctor?style=flat-square&color=cb3837&label=npm" alt="npm" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-0ea5e9?style=flat-square" alt="MIT License" /></a>
  <a href="https://glama.ai/mcp/servers/oguzhan-yildirim/skill-doctor"><img src="https://glama.ai/mcp/servers/oguzhan-yildirim/skill-doctor/badges/score.svg" alt="Skill Doctor on Glama" /></a>
  <a href="https://www.tensorblock.co/mcp/servers/github-oguzhan-yildirim-skill-doctor-7d35a24e"><img src="https://mcp-index.tensorblock.co/v1/servers/github-oguzhan-yildirim-skill-doctor-7d35a24e/badge.svg" alt="Indexed on TensorBlock MCP Index" /></a>
  <img src="https://img.shields.io/badge/MCP_App-SEP--1865-14b8a6?style=flat-square" alt="MCP App" />
  <img src="https://img.shields.io/badge/Node-%3E%3D20-34d399?style=flat-square" alt="Node 20+" />
</p>

<p align="center">
  <img src="assets/preview.svg" alt="Skill Doctor 7-Check Rule Conflict and Unused Skill Usage Tracker Preview" width="880" />
</p>

---

## Why Skill Doctor?

Modern coding agents pull instructions from **everywhere at once**: global `SKILL.md` folders, installed plugins, `~/.claude/CLAUDE.md`, repo-level `AGENTS.md`, `.cursorrules`, `.cursor/rules/*.mdc`, and `.github/copilot-instructions.md`.

When your agent starts behaving erratically — switching between `pnpm` and `npm`, loading the wrong skill, hitting missing helper scripts, or burning 10,000+ system-prompt tokens before your first message — the culprit is almost always hidden inside those files.

**Skill Doctor** gives you a single cross-agent checkup engine, interactive MCP App dashboard, universal MCP server, and standalone CLI:

1. **Directive Contradiction Detector** — Catches opposing rules across global and workspace files (`npm` vs `pnpm`/`yarn`/`bun`, `tabs` vs `spaces`, `vitest` vs `jest`, `never mock` vs `always mock`, `never commit` vs `always commit`, TypeScript `forbid any` vs `allow any`, quote/semicolon/ESM-vs-CJS conflicts) with exact file paths and line numbers — while safely ignoring negated comparisons (`"use pnpm, never npm"`) and fenced code examples.
2. **Skill Trigger Collision Matrix** — Extracts domain trigger keywords from every `SKILL.md` frontmatter description and flags pairs of installed skills competing for the same triggers with **Jaccard similarity** and **overlap scores**.
3. **Duplicate Skill Name Detector** — Flags skills sharing the exact same `name` across Antigravity, plugins, Claude Code, Cursor, Codex, and project `.agents/skills` before one silently shadows another.
4. **Context Bloat & Always-On Token Budget** — Separates **always-on token tax** (skill trigger descriptions + always-applied rule files loaded on *every single turn*) from **on-demand skill bodies**, flagging bloated frontmatter (>120 words), oversized skills (>3,500 words / >5,000 tokens), and missing/vague descriptions (<25 chars).
5. **Broken Local Reference Checker** — Scans Markdown links and companion script/reference paths (`scripts/...`, `references/...`, `templates/...`) inside each skill folder and flags referenced files that don't exist on disk.
6. **Security Hygiene Scanner** — Flags remote pipe-to-shell commands (`curl | bash`), destructive recursive deletions (`rm -rf ~`, `rm -rf /`), hidden zero-width / bidirectional Unicode characters, prompt-injection override strings, and suspicious credential exfiltration patterns.
7. **Unused / Dormant Skill Tracker (`v1.1`)** — Scans recent local transcripts across Antigravity, Claude Code, and Codex to count real invocations per skill, flags dormant skills (`0 invocations`) still eating always-on trigger tokens every turn, and reports exact recoverable tokens/turn.

All 7 checks roll up into a transparent **Workspace Health Score (0–100)** and **Grade (`A`–`F`)**.

---

## Scanned Locations

| Ecosystem | Discovered Paths |
| :--- | :--- |
| **Antigravity** | `~/.gemini/config/skills/*/SKILL.md` |
| **Antigravity Plugins** | `~/.gemini/config/plugins/*/skills/*/SKILL.md`, `~/.gemini/config/plugins/*/rules/AGENTS.md` |
| **Claude Code** | `~/.claude/skills/*/SKILL.md`, `~/.claude/CLAUDE.md` |
| **Cursor** | `~/.cursor/skills/*/SKILL.md` |
| **Codex** | `~/.codex/skills/*/SKILL.md` |
| **Project Workspace** *(optional path)* | `AGENTS.md`, `CLAUDE.md`, `.cursorrules`, `.cursor/rules/*.mdc`, `.github/copilot-instructions.md`, `.agents/skills/*/SKILL.md` |

---

## Quick Start

### 1. Google Antigravity Plugin (Full Interactive MCP App Dashboard)

```bash
git clone https://github.com/oguzhan-yildirim/skill-doctor.git
cd skill-doctor
npm install
npm run build
npm run install:antigravity
```

Antigravity discovers the plugin automatically:
- Launch **Skill Doctor** from the left **Sidebar** or side pane **`+`** menu.
- Or ask in chat: *"Open Skill Doctor and run a full health diagnosis on my skills and rules."*

### 2. Claude Code / Cursor / Codex (Universal MCP Server)

Add `skill-doctor` to your MCP client configuration:

```json
{
  "mcpServers": {
    "skill-doctor": {
      "command": "npx",
      "args": ["-y", "github:oguzhan-yildirim/skill-doctor"]
    }
  }
}
```

Or point directly to a local build:

```json
{
  "mcpServers": {
    "skill-doctor": {
      "command": "node",
      "args": ["/absolute/path/to/skill-doctor/dist/server.js"]
    }
  }
}
```

### 3. Standalone CLI

```bash
# Run full 7-check health diagnosis (optionally include a workspace repo)
node dist/server.js check
node dist/server.js check /path/to/your/project

# Check directive contradictions, duplicate skill names & trigger collisions
node dist/server.js conflicts /path/to/your/project

# Inspect always-on & on-demand system-prompt token budget
node dist/server.js budget /path/to/your/project

# Find unused/dormant skills wasting always-on tokens across Antigravity, Claude & Codex
node dist/server.js unused /path/to/your/project

# Machine-readable JSON output for CI pipelines
node dist/server.js check /path/to/your/project --json
```

---

## MCP Tools Reference

| Tool | Visibility | Description |
| :--- | :--- | :--- |
| `open_skill_doctor` | Model + UI Entrypoint | Launches the interactive Skill Doctor dashboard (side pane, full-page sidebar, or inline). Works with `{}`. |
| `diagnose_skills` | Model + Inline UI | Runs the full 6-check health report with 0–100 score, A–F grade, and structured findings. |
| `check_rule_conflicts` | Model | Checks directive contradictions, duplicate skill names, and trigger collisions with exact line citations. |
| `inspect_skill_health` | Model | Deep-inspects a specific skill or rule file (tokens, keywords, companion files, reference validation, targeted issues). |
| `app_diagnose` | App-only | Refreshes full diagnosis from the interactive dashboard UI with an optional workspace path. |
| `app_inspect_file` | App-only | Loads full file inspection & line-highlighted source for the slide-over File Inspector drawer. |

---

## Architecture

```mermaid
flowchart LR
  Host["Antigravity / Claude / Cursor / Codex"] <-->|MCP stdio| Server["Skill Doctor MCP Server"]
  Host <-->|ui://skill-doctor/app.html| UI["Interactive React MCP App"]
  UI <-->|app_diagnose / app_inspect_file| Server
  Server --> Scanner["Cross-Agent Scanner\n(Frontmatter + Token Estimator)"]
  Scanner --> FS["~/.gemini · ~/.claude · ~/.cursor · ~/.codex · Workspace"]
  Scanner --> Engine["6-Check Diagnostic Engine"]
  Engine --> C1["Directive Contradictions"]
  Engine --> C2["Trigger Collision Matrix"]
  Engine --> C3["Duplicate Names & Bloat"]
  Engine --> C4["Broken Local Refs & Security"]
```

---

## Development

```bash
npm install
npm run typecheck   # Strict TypeScript check
npm run build       # Bundles single-file dist/app.html + standalone dist/server.js
npm test            # Runs scanner, 6-check diagnostic, CLI & MCP stdio E2E tests
npm run install:antigravity
```

---

## Agent Toolkit Suite

Skill Doctor is part of the open-source **Agent Toolkit Suite** for Antigravity, Claude Code, Cursor, and Codex:

| Project | Purpose |
| :--- | :--- |
| [**find-my-skill**](https://github.com/oguzhan-yildirim/find-my-skill) | Discover, security-audit, preview, and one-click install AI Agent Skills (`SKILL.md`) from GitHub. |
| [**skill-doctor**](https://github.com/oguzhan-yildirim/skill-doctor) | Diagnose conflicting agent rules, skill trigger collisions, token bloat, broken references & security hazards. |
| [**mcp-xray**](https://github.com/oguzhan-yildirim/mcp-xray) | Live MCP protocol traffic inspector, latency profiler, and schema debugger. |
| [**agent-blackbox**](https://github.com/oguzhan-yildirim/agent-blackbox) | Flight recorder & replay timeline for agent tool calls, file mutations, and failures. |
| [**mcp-switchboard**](https://github.com/oguzhan-yildirim/mcp-switchboard) | Profile-based MCP server router and dynamic tool-surface manager. |

## License

MIT © 2026 [Oğuzhan Yıldırım](https://github.com/oguzhan-yildirim)
