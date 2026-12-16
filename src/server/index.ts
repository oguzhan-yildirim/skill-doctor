import path from "node:path";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { AgentSource, DiagnosisReport } from "../shared/types.js";
import { runFullDiagnosis } from "./diagnostics.js";
import { createSkillDoctorServer, VERSION } from "./mcp-server.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function parseCliFlags(argv: string[]): {
  command?: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
} {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith("-") && (key === "data-dir" || key === "app-html" || key === "home-dir")) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else if (arg === "-h") {
      flags.help = true;
    } else if (arg === "-v") {
      flags.version = true;
    } else {
      positionals.push(arg);
    }
  }

  return {
    command: positionals[0],
    positionals: positionals.slice(1),
    flags,
  };
}

function printHelp(): void {
  console.log(
    `
skill-doctor v${VERSION} — Diagnose AI agent skills, rule conflicts, unused skills & token budgets

Usage:
  skill-doctor                              Start MCP stdio server (for Antigravity, Claude Code, Cursor, Codex)
  skill-doctor check [workspaceDir]         Run full 7-check health diagnosis & score (A–F)
  skill-doctor conflicts [workspaceDir]     Detect directive contradictions, duplicates & trigger collisions
  skill-doctor budget [workspaceDir]        Analyze always-on & on-demand system prompt token budget
  skill-doctor unused [workspaceDir]        Find dormant/unused skills wasting always-on tokens across sessions

Options:
  --json               Output machine-readable JSON (for CLI subcommands)
  --data-dir=<path>    Optional plugin data directory
  --app-html=<path>    Custom path to built MCP App HTML
  --home-dir=<path>    Override home directory for scanning
  -h, --help           Show help
  -v, --version        Show version
`.trim()
  );
}

function renderBar(value: number, max: number, width = 24): string {
  if (max <= 0) return "░".repeat(width);
  const filled = Math.max(1, Math.min(width, Math.round((value / max) * width)));
  return "█".repeat(filled) + "░".repeat(Math.max(0, width - filled));
}

function printCheckCli(report: DiagnosisReport): void {
  console.log(`\nSkill Doctor — Health Grade ${report.grade} (${report.healthScore}/100)`);
  console.log(
    `Scanned: ${report.summary.totalFiles} files (${report.summary.totalSkills} skills, ${report.summary.totalRules} rules)` +
      (report.workspaceDir ? `  |  Workspace: ${report.workspaceDir}` : "")
  );
  console.log(
    `Always-On Budget: ~${report.tokenBudget.alwaysOnTokens.toLocaleString()} tok/turn` +
      ` (${report.tokenBudget.alwaysOnSkillTriggerTokens.toLocaleString()} triggers + ${report.tokenBudget.alwaysOnRuleTokens.toLocaleString()} rules)`
  );
  console.log(
    `Summary: ${report.summary.errors} errors, ${report.summary.warnings} warnings, ${report.summary.info} info\n`
  );

  if (report.diagnostics.length === 0) {
    console.log("✓ No issues detected. Your agent skills and rules are healthy.\n");
    return;
  }

  for (const d of report.diagnostics) {
    const tag = d.severity === "error" ? "[ERROR]" : d.severity === "warning" ? "[WARN] " : "[INFO] ";
    console.log(`${tag} ${d.title}`);
    for (const loc of d.locations.slice(0, 4)) {
      const stance = loc.stance ? ` [${loc.stance}]` : "";
      console.log(`        → ${loc.displayPath}:${loc.line}${stance}`);
      if (loc.snippet) console.log(`          ${loc.snippet}`);
    }
    console.log(`        Fix: ${d.recommendation}\n`);
  }
}

function printConflictsCli(report: DiagnosisReport): void {
  const contradictions = report.diagnostics.filter((d) => d.category === "contradiction");
  const duplicates = report.diagnostics.filter((d) => d.category === "duplicate-name");

  console.log(`\nSkill Doctor — Conflict Analysis`);
  console.log(
    `Contradictions: ${contradictions.length}  |  Duplicate Names: ${duplicates.length}  |  Trigger Collisions: ${report.collisions.length}\n`
  );

  if (contradictions.length > 0) {
    console.log("=== Directive Contradictions ===");
    for (const c of contradictions) {
      console.log(`• ${c.title}`);
      for (const loc of c.locations) {
        console.log(`  - ${loc.displayPath}:${loc.line} [${loc.stance ?? "?"}] ${loc.snippet}`);
      }
      console.log(`  Fix: ${c.recommendation}\n`);
    }
  }

  if (duplicates.length > 0) {
    console.log("=== Duplicate Skill Names ===");
    for (const d of duplicates) {
      console.log(`• ${d.title}`);
      for (const loc of d.locations) {
        console.log(`  - ${loc.displayPath} (${loc.sourceLabel})`);
      }
      console.log("");
    }
  }

  if (report.collisions.length > 0) {
    console.log("=== Trigger Collisions ===");
    for (const pair of report.collisions) {
      console.log(
        `• [${pair.severity.toUpperCase()}] ${pair.skillA.name} ↔ ${pair.skillB.name}  (Jaccard ${Math.round(pair.jaccardScore * 100)}%, overlap ${Math.round(pair.overlapRatio * 100)}%)`
      );
      console.log(`  Shared: ${pair.sharedKeywords.join(", ")}`);
      console.log(`  Files:  ${pair.skillA.displayPath} ↔ ${pair.skillB.displayPath}\n`);
    }
  }

  if (contradictions.length === 0 && duplicates.length === 0 && report.collisions.length === 0) {
    console.log("✓ No conflicts, duplicate skill names, or trigger collisions detected.\n");
  }
}

function printBudgetCli(report: DiagnosisReport): void {
  const b = report.tokenBudget;
  console.log(`\nSkill Doctor — System Prompt Token Budget`);
  console.log(`Always-On (Every Turn):   ~${b.alwaysOnTokens.toLocaleString()} tokens`);
  console.log(`  • Skill Triggers:       ~${b.alwaysOnSkillTriggerTokens.toLocaleString()} tokens`);
  console.log(`  • Always-On Rules:      ~${b.alwaysOnRuleTokens.toLocaleString()} tokens`);
  console.log(`On-Demand Skill Bodies:   ~${b.onDemandSkillBodyTokens.toLocaleString()} tokens (total if all loaded)\n`);

  const sourceLabels: Record<AgentSource, string> = {
    workspace: "Workspace",
    antigravity: "Antigravity",
    "antigravity-plugin": "Antigravity Plugins",
    claude: "Claude Code",
    cursor: "Cursor",
    codex: "Codex",
  };

  console.log("By Source:");
  for (const key of Object.keys(sourceLabels) as AgentSource[]) {
    const entry = b.bySource[key];
    if (entry.count === 0) continue;
    console.log(
      `  ${sourceLabels[key].padEnd(20)} ${String(entry.count).padStart(3)} files  |  always-on: ~${String(entry.alwaysOnTokens).padStart(6)} tok  |  bodies: ~${String(entry.bodyTokens).padStart(7)} tok`
    );
  }

  if (b.heaviestAlwaysOn.length > 0) {
    const maxAlways = b.heaviestAlwaysOn[0].tokens;
    console.log("\nHeaviest Always-On (Every Turn):");
    for (const item of b.heaviestAlwaysOn.slice(0, 10)) {
      console.log(
        `  ${renderBar(item.tokens, maxAlways, 20)} ${String(item.tokens).padStart(6)} tok  [${item.kind.padEnd(5)}] ${item.name} (${item.displayPath})`
      );
    }
  }

  if (b.heaviestBodies.length > 0) {
    const maxBody = b.heaviestBodies[0].tokens;
    console.log("\nHeaviest Full Files:");
    for (const item of b.heaviestBodies.slice(0, 10)) {
      console.log(
        `  ${renderBar(item.tokens, maxBody, 20)} ${String(item.tokens).padStart(6)} tok  [${item.kind.padEnd(5)}] ${item.name} (${item.displayPath})`
      );
    }
  }
  console.log("");
}

function printUnusedCli(report: DiagnosisReport): void {
  const u = report.usageSummary;
  console.log(`\nSkill Doctor — Cross-Agent Skill Usage & Dormant Audit`);
  console.log(
    `Sessions Scanned: ${u.sessionsScanned} (Antigravity: ${u.sessionsByAgent.antigravity}, Claude: ${u.sessionsByAgent.claude}, Codex: ${u.sessionsByAgent.codex})`
  );
  console.log(
    `Active Skills: ${u.activeSkillCount}  |  Unused / Dormant: ${u.dormantSkillCount} (~${u.dormantAlwaysOnTokens.toLocaleString()} recoverable tokens/turn)\n`
  );

  if (u.sessionsScanned === 0) {
    console.log("No local Antigravity, Claude Code, or Codex session transcripts found yet.\n");
    return;
  }

  const dormant = u.entries.filter((e) => e.dormant);
  if (dormant.length === 0) {
    console.log("✓ Every installed skill was invoked at least once across recent sessions.\n");
    return;
  }

  console.log("Unused / Dormant Skills (0 invocations, heaviest always-on first):");
  for (const item of dormant.slice(0, 20)) {
    console.log(
      `  • ~${String(item.alwaysOnTokens).padStart(4)} tok/turn  ${item.name.padEnd(28)} [${item.sourceLabel}] ${item.displayPath}`
    );
  }
  if (dormant.length > 20) {
    console.log(`  …and ${dormant.length - 20} more unused skill(s).`);
  }
  console.log("");
}

function runCli(
  command: string,
  positionals: string[],
  flags: Record<string, string | boolean>
): void {
  const workspaceDir = positionals[0] ? path.resolve(positionals[0]) : undefined;
  const homeDir = typeof flags["home-dir"] === "string" ? flags["home-dir"] : undefined;
  const asJson = Boolean(flags.json);

  const { report } = runFullDiagnosis({ homeDir, workspaceDir });

  switch (command) {
    case "check": {
      if (asJson) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        printCheckCli(report);
      }
      return;
    }
    case "conflicts": {
      if (asJson) {
        console.log(
          JSON.stringify(
            {
              healthScore: report.healthScore,
              grade: report.grade,
              contradictions: report.diagnostics.filter((d) => d.category === "contradiction"),
              duplicateNames: report.diagnostics.filter((d) => d.category === "duplicate-name"),
              collisions: report.collisions,
            },
            null,
            2
          )
        );
      } else {
        printConflictsCli(report);
      }
      return;
    }
    case "budget": {
      if (asJson) {
        console.log(JSON.stringify(report.tokenBudget, null, 2));
      } else {
        printBudgetCli(report);
      }
      return;
    }
    case "unused": {
      if (asJson) {
        console.log(JSON.stringify(report.usageSummary, null, 2));
      } else {
        printUnusedCli(report);
      }
      return;
    }
    default:
      console.error(`Unknown command: ${command}`);
      printHelp();
      process.exit(1);
  }
}

async function main(): Promise<void> {
  const { command, positionals, flags } = parseCliFlags(process.argv.slice(2));

  if (flags.help) {
    printHelp();
    return;
  }
  if (flags.version) {
    console.log(VERSION);
    return;
  }

  if (command && command !== "serve") {
    runCli(command, positionals, flags);
    return;
  }

  const dataDir =
    typeof flags["data-dir"] === "string"
      ? flags["data-dir"]
      : typeof flags["data_dir"] === "string"
        ? flags["data_dir"]
        : undefined;

  const homeDir = typeof flags["home-dir"] === "string" ? flags["home-dir"] : undefined;

  const appHtmlPath =
    typeof flags["app-html"] === "string"
      ? path.resolve(flags["app-html"])
      : path.resolve(__dirname, "app.html");

  const { server } = createSkillDoctorServer({
    dataDir,
    appHtmlPath,
    homeDir,
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("[skill-doctor] Fatal error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
