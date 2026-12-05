---
name: skill-doctor
description: >-
  Diagnose conflicting AI agent rules, skill trigger collisions, duplicate skill
  names, context token bloat, broken local file references, and security hygiene
  issues across Antigravity, Claude Code, Cursor, Codex, and project workspace
  instruction files. Use whenever the user asks to audit, lint, debug, or check
  the health of their installed skills, AGENTS.md, CLAUDE.md, or Cursor rules.
---

# Skill Doctor

Use the `skill-doctor` MCP tools to inspect and diagnose a user's AI agent skills
and rule files across Antigravity, Claude Code, Cursor, Codex, and the active
project workspace.

## Available MCP Tools

1. **`open_skill_doctor`** — Opens the interactive Skill Doctor diagnostic
   dashboard UI (side pane, full-page sidebar, or inline) with the Workspace
   Health Grade, grouped diagnostics, trigger collision matrix, token budget
   charts, and searchable file inventory.
2. **`diagnose_skills`** — Runs the full 6-check diagnostic suite (directive
   contradictions, trigger collisions, duplicate skill names, context bloat,
   broken local references, and security hygiene) and returns a structured
   health report with a 0–100 score and A–F grade.
3. **`check_rule_conflicts`** — Focuses specifically on directive contradictions
   across rule/skill files, duplicate skill names, and overlapping skill trigger
   descriptions, citing exact file paths and line numbers.
4. **`inspect_skill_health`** — Deep-inspects a single installed skill or rule
   file by path or name, reporting its always-on and on-demand token footprint,
   extracted trigger keywords, companion files, local reference verification,
   and every diagnostic affecting it.

## Recommended Workflow

1. **Full checkup**: Pass the user's current `workspaceDir` (when working inside
   a project) to `diagnose_skills` or `open_skill_doctor` so workspace rules
   (`AGENTS.md`, `CLAUDE.md`, `.cursorrules`, `.cursor/rules/*.mdc`,
   `.github/copilot-instructions.md`, `.agents/skills/*/SKILL.md`) are checked
   alongside global agent directories.
2. **Prioritize Errors first**: Resolve directive contradictions, duplicate skill
   names, broken local references, and security hygiene errors before tuning
   trigger overlaps or token bloat warnings.
3. **Inspect before editing**: Call `inspect_skill_health` on any flagged file
   to examine exact line numbers, local references, and conflicting lines before
   proposing fixes.
