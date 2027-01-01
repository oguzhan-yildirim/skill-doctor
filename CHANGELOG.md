# Changelog

All notable changes to **Skill Doctor** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.1] - 2026-12-20

### Added
- **Official MCP Registry manifest (`server.json` & `mcpName`):** Added `server.json` and `"mcpName": "io.github.oguzhan-yildirim/skill-doctor"` in `package.json`, validated against `https://registry.modelcontextprotocol.io` (`mcp-publisher validate`) and bundled in npm tarballs.

### Changed & Hardened
- **Strict default-deny gating for internal `app_*` UI bridge tools**: `app_diagnose` and `app_inspect_file` are now disabled by default unless the MCP client advertises the `io.modelcontextprotocol/ui` extension capability, identifies as a known MCP App host (`antigravity` or `skill-doctor`), or runs with `SKILL_DOCTOR_FORCE_APP_TOOLS=1`. Headless and terminal MCP clients now see only the 4 public Skill Doctor tools (`open_skill_doctor`, `diagnose_skills`, `check_rule_conflicts`, `inspect_skill_health`).
- **Polished MCP Tool Definitions (Glama TDQS)**: Added crisp non-overlapping titles and descriptions, explicit parameter documentation (format, defaults, constraints), and accurate read-only MCP `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) across all public and app-bridge tools.

## [1.1.0] - 2026-12-07

### Added
- **Cross-Agent Unused & Dormant Skill Usage Tracker:** Scans local Antigravity, Claude Code, and Codex session transcripts to identify installed skills that have never been triggered and calculates total reclaimable tokens per turn.
- **CLI `unused` subcommand** (`skill-doctor unused [workspaceDir]`) for fast terminal audits.
- **Interactive `Unused & Usage` UI tab** inside the MCP App showing invocation counts, last-used dates, and per-turn token waste.

## [1.0.0] - 2026-12-05

### Added
- 6-check static linter across Antigravity, Claude Code, Cursor, Codex, and Copilot instruction files (`SKILL.md`, `AGENTS.md`, `CLAUDE.md`, `.cursorrules`).
- Detects directive contradictions, Jaccard trigger collisions, duplicate skill names, always-on context token bloat, broken local file references, and security hygiene issues.
- A–F Health Grade, CLI interface, and interactive MCP App UI.
