import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { DashboardTab, DiagnosisReport, Severity } from "../shared/types.js";
import { inspectDiscoveredFile, runFullDiagnosis } from "./diagnostics.js";

export const APP_URI = "ui://skill-doctor/app.html";
export const APP_MIME_TYPE = "text/html;profile=mcp-app";

const PANE_META: Record<string, unknown> = {
  ui: { resourceUri: APP_URI },
  "com.google.antigravity/ui": {
    entrypoints: [
      { type: "aux_pane", title: "Skill Doctor" },
      { type: "global", title: "Skill Doctor" },
    ],
  },
};

const INLINE_META: Record<string, unknown> = {
  ui: { resourceUri: APP_URI },
};

const APP_ONLY_META: Record<string, unknown> = {
  ui: { visibility: ["app"] },
};

const TabEnum = z.enum(["diagnostics", "collisions", "budget", "usage", "files"]);
const SeverityFilterEnum = z.enum(["all", "error", "warning", "info"]);

export interface CreateServerOptions {
  dataDir?: string;
  appHtmlPath: string;
  homeDir?: string;
}

function loadAppHtml(appHtmlPath: string): string {
  const override = process.env.SKILL_DOCTOR_APP_HTML;
  const resolved = override ? path.resolve(override) : appHtmlPath;
  if (fs.existsSync(resolved)) {
    return fs.readFileSync(resolved, "utf8");
  }
  return `<!doctype html><html><body style="font-family:system-ui;padding:24px;"><h2>Skill Doctor UI not built</h2><p>Run <code>npm run build</code> to generate <code>dist/app.html</code>.</p></body></html>`;
}

function formatReportMarkdown(report: DiagnosisReport, severityFilter?: Severity | "all"): string {
  const lines: string[] = [];
  lines.push(
    `### Skill Doctor Health Report — Grade **${report.grade}** (${report.healthScore}/100)`
  );
  lines.push(
    `- **Scanned**: ${report.summary.totalFiles} files (${report.summary.totalSkills} skills, ${report.summary.totalRules} rules)${report.workspaceDir ? ` · Workspace: \`${report.workspaceDir}\`` : ""}`
  );
  lines.push(
    `- **Always-On Token Footprint**: ~${report.tokenBudget.alwaysOnTokens.toLocaleString()} tokens/turn (${report.tokenBudget.alwaysOnSkillTriggerTokens.toLocaleString()} skill triggers + ${report.tokenBudget.alwaysOnRuleTokens.toLocaleString()} always-on rules)`
  );
  lines.push(
    `- **Findings**: ${report.summary.errors} errors · ${report.summary.warnings} warnings · ${report.summary.info} info`
  );
  lines.push(
    `  - Contradictions: ${report.summary.contradictions} · Trigger Collisions: ${report.summary.triggerCollisions} · Duplicate Names: ${report.summary.duplicateNames} · Broken Refs: ${report.summary.brokenReferences} · Bloat: ${report.summary.bloatIssues} · Unused Skills: ${report.summary.dormantSkills} · Security: ${report.summary.securityIssues}`
  );
  if (report.usageSummary.sessionsScanned > 0) {
    lines.push(
      `- **Skill Usage (${report.usageSummary.sessionsScanned} local sessions scanned)**: ${report.usageSummary.activeSkillCount} active · ${report.usageSummary.dormantSkillCount} unused (~${report.usageSummary.dormantAlwaysOnTokens.toLocaleString()} recoverable tokens/turn)`
    );
  }

  const filtered =
    severityFilter && severityFilter !== "all"
      ? report.diagnostics.filter((d) => d.severity === severityFilter)
      : report.diagnostics;

  if (filtered.length === 0) {
    lines.push("");
    lines.push("No issues detected matching this filter. Your skills and rules look clean.");
  } else {
    lines.push("");
    lines.push("#### Top Diagnostics");
    for (const issue of filtered.slice(0, 15)) {
      const locs = issue.locations
        .slice(0, 2)
        .map((l) => `\`${l.displayPath}:${l.line}\`${l.stance ? ` (${l.stance})` : ""}`)
        .join(" vs ");
      lines.push(
        `- **[${issue.severity.toUpperCase()}] ${issue.title}**\n  ${locs ? `Locations: ${locs}\n  ` : ""}${issue.message}\n  _Fix_: ${issue.recommendation}`
      );
    }
    if (filtered.length > 15) {
      lines.push(`\n_…and ${filtered.length - 15} more diagnostic(s)._`);
    }
  }

  return lines.join("\n");
}

function formatConflictsMarkdown(report: DiagnosisReport): string {
  const contradictions = report.diagnostics.filter((d) => d.category === "contradiction");
  const duplicates = report.diagnostics.filter((d) => d.category === "duplicate-name");
  const collisions = report.collisions;

  const lines: string[] = [];
  lines.push(`### Skill Doctor Conflict Report`);
  lines.push(
    `- **Directive Contradictions**: ${contradictions.length} · **Duplicate Skill Names**: ${duplicates.length} · **Trigger Collisions**: ${collisions.length}`
  );

  if (contradictions.length > 0) {
    lines.push("\n#### Directive Contradictions");
    for (const c of contradictions) {
      lines.push(`- **${c.title}**`);
      for (const loc of c.locations) {
        lines.push(
          `  - \`${loc.displayPath}:${loc.line}\`${loc.stance ? ` [${loc.stance}]` : ""}: \`${loc.snippet}\``
        );
      }
      lines.push(`  - _Fix_: ${c.recommendation}`);
    }
  }

  if (duplicates.length > 0) {
    lines.push("\n#### Duplicate Skill Names");
    for (const d of duplicates) {
      lines.push(`- **${d.title}**`);
      for (const loc of d.locations) {
        lines.push(`  - \`${loc.displayPath}\` (${loc.sourceLabel})`);
      }
      lines.push(`  - _Fix_: ${d.recommendation}`);
    }
  }

  if (collisions.length > 0) {
    lines.push("\n#### Trigger Collisions");
    for (const pair of collisions.slice(0, 12)) {
      lines.push(
        `- **[${pair.severity.toUpperCase()}] \`${pair.skillA.name}\` ↔ \`${pair.skillB.name}\`** — Jaccard ${Math.round(pair.jaccardScore * 100)}%, overlap ${Math.round(pair.overlapRatio * 100)}%\n  Shared triggers: \`${pair.sharedKeywords.join("`, `")}\`\n  Files: \`${pair.skillA.displayPath}\` ↔ \`${pair.skillB.displayPath}\``
      );
    }
  }

  if (contradictions.length === 0 && duplicates.length === 0 && collisions.length === 0) {
    lines.push("\nNo directive contradictions, duplicate skill names, or trigger collisions found.");
  }

  return lines.join("\n");
}

export function createSkillDoctorServer(options: CreateServerOptions): {
  server: McpServer;
} {
  const effectiveHome = options.homeDir ?? process.env.SKILL_DOCTOR_HOME ?? undefined;

  const server = new McpServer(
    {
      name: "skill-doctor",
      version: "1.1.0",
    },
    {
      capabilities: {
        resources: {},
        tools: {},
      },
    }
  );

  // Register interactive MCP App UI resource
  server.registerResource(
    "skill-doctor-ui",
    APP_URI,
    {
      title: "Skill Doctor UI",
      description:
        "Interactive diagnostic dashboard for AI agent skills, rule contradictions, trigger collisions, and system-prompt token budgets",
      mimeType: APP_MIME_TYPE,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    } as Record<string, unknown>,
    async () => ({
      contents: [
        {
          uri: APP_URI,
          mimeType: APP_MIME_TYPE,
          text: loadAppHtml(options.appHtmlPath),
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    })
  );

  // 1. Primary Pane / Sidebar / Inline Entrypoint Tool (works cleanly with `{}`)
  server.registerTool(
    "open_skill_doctor",
    {
      title: "Skill Doctor",
      description:
        "Open the interactive Skill Doctor diagnostic dashboard to audit installed skills and rules across Antigravity, Claude Code, Cursor, Codex, and an optional project workspace.",
      inputSchema: {
        workspaceDir: z
          .string()
          .optional()
          .describe("Optional absolute path to a project workspace directory to include workspace rules (AGENTS.md, CLAUDE.md, .cursorrules, .cursor/rules/*.mdc, copilot-instructions.md, .agents/skills)"),
        tab: TabEnum.optional().describe("Optional initial dashboard tab (default: diagnostics)"),
      },
      _meta: PANE_META,
    },
    async (args) => {
      const { report } = runFullDiagnosis({
        homeDir: effectiveHome,
        workspaceDir: args?.workspaceDir?.trim() || undefined,
      });
      const payload: DiagnosisReport = {
        ...report,
        initialTab: (args?.tab as DashboardTab | undefined) ?? "diagnostics",
      };
      return {
        content: [{ type: "text", text: formatReportMarkdown(payload) }],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    }
  );

  // 2. Full Diagnosis Tool (renders inline MCP App + rich markdown summary)
  server.registerTool(
    "diagnose_skills",
    {
      title: "Diagnose Skills & Rules",
      description:
        "Scan all installed AI agent skills and rule files across Antigravity, Claude Code, Cursor, Codex, and an optional workspace; compute a 0–100 Health Score and detect contradictions, trigger collisions, duplicate names, context bloat, broken local references, and security hazards.",
      inputSchema: {
        workspaceDir: z
          .string()
          .optional()
          .describe("Optional project workspace path to include repo-local rules and skills"),
        severityFilter: SeverityFilterEnum.optional().describe(
          "Optional filter for markdown output (all, error, warning, info)"
        ),
      },
      _meta: INLINE_META,
    },
    async (args) => {
      const { report } = runFullDiagnosis({
        homeDir: effectiveHome,
        workspaceDir: args?.workspaceDir?.trim() || undefined,
      });
      return {
        content: [
          {
            type: "text",
            text: formatReportMarkdown(
              report,
              (args?.severityFilter as Severity | "all" | undefined) ?? "all"
            ),
          },
        ],
        structuredContent: report as unknown as Record<string, unknown>,
      };
    }
  );

  // 3. Focused Conflict Checker
  server.registerTool(
    "check_rule_conflicts",
    {
      title: "Check Rule Conflicts & Trigger Collisions",
      description:
        "Check installed skills and workspace/global rule files specifically for directive contradictions (package manager, indentation, testing, mocking, git commits, TypeScript any), duplicate skill names, and overlapping skill trigger keywords.",
      inputSchema: {
        workspaceDir: z
          .string()
          .optional()
          .describe("Optional project workspace directory path"),
      },
    },
    async (args) => {
      const { report } = runFullDiagnosis({
        homeDir: effectiveHome,
        workspaceDir: args?.workspaceDir?.trim() || undefined,
      });
      const contradictions = report.diagnostics.filter((d) => d.category === "contradiction");
      const duplicateNames = report.diagnostics.filter((d) => d.category === "duplicate-name");
      return {
        content: [{ type: "text", text: formatConflictsMarkdown(report) }],
        structuredContent: {
          healthScore: report.healthScore,
          grade: report.grade,
          workspaceDir: report.workspaceDir,
          contradictions,
          duplicateNames,
          collisions: report.collisions,
        } as unknown as Record<string, unknown>,
      };
    }
  );

  // 4. Deep Single-File Health Inspector
  server.registerTool(
    "inspect_skill_health",
    {
      title: "Inspect Skill or Rule Health",
      description:
        "Inspect a single discovered skill or rule file by name or file path: reports token footprint (always-on vs body), extracted trigger keywords, companion files, broken local reference checks, collisions, and targeted diagnostics.",
      inputSchema: {
        target: z
          .string()
          .describe("Skill name (e.g. 'find-my-skill') or discovered file path"),
        workspaceDir: z
          .string()
          .optional()
          .describe("Optional project workspace directory path"),
      },
    },
    async (args) => {
      const inspected = inspectDiscoveredFile({
        target: args.target,
        homeDir: effectiveHome,
        workspaceDir: args.workspaceDir?.trim() || undefined,
      });

      if (!inspected) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `No discovered skill or rule file matched "${args.target}". Run diagnose_skills to list discovered files.`,
            },
          ],
        };
      }

      const f = inspected.file;
      const lines = [
        `### ${f.name} (\`${f.displayPath}\`)`,
        `- **Source**: ${f.sourceLabel} (${f.kind})`,
        `- **Size**: ${f.totalWordCount.toLocaleString()} words, ${f.lineCount} lines`,
        `- **Token Footprint**: ~${f.alwaysOnTokens.toLocaleString()} always-on/turn · ~${f.bodyTokens.toLocaleString()} body tokens`,
        `- **Trigger Keywords**: ${f.triggerKeywords.length > 0 ? inspected.file.triggerKeywords.join(", ") : "None"}`,
        `- **Companion Files**: ${inspected.companionFiles.length > 0 ? inspected.companionFiles.join(", ") : "None"}`,
        `- **Local References**: ${inspected.localReferences.length} found (${inspected.localReferences.filter((r) => !r.exists).length} missing)`,
        `- **Diagnostics**: ${inspected.diagnostics.length} issue(s) · **Collisions**: ${inspected.collisions.length}`,
      ];

      if (inspected.diagnostics.length > 0) {
        lines.push("\n#### Diagnostics for this file");
        for (const d of inspected.diagnostics) {
          lines.push(`- **[${d.severity.toUpperCase()}] ${d.title}** — ${d.recommendation}`);
        }
      }

      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: inspected as unknown as Record<string, unknown>,
      };
    }
  );

  // =========================================================================
  // APP-ONLY TOOLS (invoked strictly by the interactive MCP App UI iframe)
  // =========================================================================

  server.registerTool(
    "app_diagnose",
    {
      title: "UI Run Diagnosis",
      description: "App-only full skill & rule diagnosis refresh",
      inputSchema: {
        workspaceDir: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const { report } = runFullDiagnosis({
        homeDir: effectiveHome,
        workspaceDir: args?.workspaceDir?.trim() || undefined,
      });
      return {
        content: [
          {
            type: "text",
            text: `Scanned ${report.summary.totalFiles} files — Grade ${report.grade} (${report.healthScore}/100).`,
          },
        ],
        structuredContent: report as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    "app_inspect_file",
    {
      title: "UI Inspect File",
      description: "App-only deep file inspection for discovered skills and rules",
      inputSchema: {
        filePath: z.string(),
        workspaceDir: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const inspected = inspectDiscoveredFile({
        target: args.filePath,
        homeDir: effectiveHome,
        workspaceDir: args.workspaceDir?.trim() || undefined,
      });

      if (!inspected) {
        return {
          isError: true,
          content: [{ type: "text", text: `File not found in discovered skills/rules: ${args.filePath}` }],
        };
      }

      return {
        content: [{ type: "text", text: `Inspected ${inspected.file.displayPath}` }],
        structuredContent: inspected as unknown as Record<string, unknown>,
      };
    }
  );

  return { server };
}
