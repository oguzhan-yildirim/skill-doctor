# Changelog

All notable changes to **Skill Doctor** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
