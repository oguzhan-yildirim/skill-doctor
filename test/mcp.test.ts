import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function seedFixture(): { root: string; homeDir: string; workspaceDir: string; skillPath: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sd-mcp-e2e-"));
  const homeDir = path.join(root, "home");
  const workspaceDir = path.join(root, "workspace");

  const skillPath = path.join(homeDir, ".gemini", "config", "skills", "e2e-skill", "SKILL.md");
  fs.mkdirSync(path.dirname(skillPath), { recursive: true });
  fs.writeFileSync(
    skillPath,
    `---\nname: e2e-skill\ndescription: End-to-end Playwright and Vitest testing workflow for TypeScript projects.\n---\n# E2E Skill\nRun \`scripts/missing-runner.sh\`.\n`,
    "utf8"
  );

  const claudeRule = path.join(homeDir, ".claude", "CLAUDE.md");
  fs.mkdirSync(path.dirname(claudeRule), { recursive: true });
  fs.writeFileSync(claudeRule, `# Global Claude\nAlways use pnpm for dependency installs.\n`, "utf8");

  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.writeFileSync(
    path.join(workspaceDir, "AGENTS.md"),
    `# Workspace Rules\nAlways use npm for package installs.\n`,
    "utf8"
  );

  return { root, homeDir, workspaceDir, skillPath };
}

describe("Skill Doctor MCP Server, MCP App Protocol & CLI", () => {
  it("exposes MCP tools, Antigravity UI entrypoints, self-contained ui:// resource, and works with {}", async () => {
    const fixture = seedFixture();
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.join(repoRoot, "dist/server.js"), `--home-dir=${fixture.homeDir}`],
    });
    const client = new Client({ name: "sd-test-client", version: "1.0.0" });

    try {
      await client.connect(transport);

      const toolsRes = await client.listTools();
      const toolNames = toolsRes.tools.map((t) => t.name);
      expect(toolNames).toContain("open_skill_doctor");
      expect(toolNames).toContain("diagnose_skills");
      expect(toolNames).toContain("check_rule_conflicts");
      expect(toolNames).toContain("inspect_skill_health");
      expect(toolNames).toContain("app_diagnose");
      expect(toolNames).toContain("app_inspect_file");

      const doctorTool = toolsRes.tools.find((t) => t.name === "open_skill_doctor");
      const meta = (doctorTool as { _meta?: Record<string, unknown> })?._meta;
      expect((meta?.ui as { resourceUri?: string })?.resourceUri).toBe(
        "ui://skill-doctor/app.html"
      );
      const agyUi = meta?.["com.google.antigravity/ui"] as {
        entrypoints?: Array<{ type: string; title: string }>;
      };
      expect(agyUi?.entrypoints?.map((e) => e.type)).toEqual(["aux_pane", "global"]);

      const resourcesRes = await client.listResources();
      const uiRes = resourcesRes.resources.find((r) => r.uri === "ui://skill-doctor/app.html");
      expect(uiRes).toBeDefined();
      expect(uiRes?.mimeType).toBe("text/html;profile=mcp-app");

      const htmlRes = await client.readResource({ uri: "ui://skill-doctor/app.html" });
      const first = htmlRes.contents[0];
      expect("text" in first && first.text).toContain("<!doctype html>");
      expect("text" in first && first.text.length).toBeGreaterThan(50000);

      // Verify empty-object launch `{}` returns structured health report cleanly
      const launchRes = await client.callTool({ name: "open_skill_doctor", arguments: {} });
      expect(launchRes.isError).toBeFalsy();
      const sc = launchRes.structuredContent as {
        healthScore?: number;
        grade?: string;
        files?: unknown[];
        summary?: { brokenReferences?: number };
      };
      expect(typeof sc?.healthScore).toBe("number");
      expect(["A", "B", "C", "D", "F"]).toContain(sc?.grade);
      expect(Array.isArray(sc?.files)).toBe(true);
      expect(sc?.summary?.brokenReferences).toBe(1);

      // Verify workspace contradiction detection via check_rule_conflicts
      const conflictRes = await client.callTool({
        name: "check_rule_conflicts",
        arguments: { workspaceDir: fixture.workspaceDir },
      });
      expect(conflictRes.isError).toBeFalsy();
      const conflictSc = conflictRes.structuredContent as {
        contradictions?: Array<{ ruleKey?: string }>;
      };
      expect(conflictSc?.contradictions?.some((c) => c.ruleKey === "package-manager")).toBe(true);

      // Verify app_inspect_file inspects discovered skill cleanly
      const inspectRes = await client.callTool({
        name: "app_inspect_file",
        arguments: { filePath: fixture.skillPath, workspaceDir: fixture.workspaceDir },
      });
      expect(inspectRes.isError).toBeFalsy();
      const inspectSc = inspectRes.structuredContent as {
        file?: { name?: string };
        localReferences?: Array<{ raw: string; exists: boolean }>;
      };
      expect(inspectSc?.file?.name).toBe("e2e-skill");
      expect(inspectSc?.localReferences?.[0]).toMatchObject({
        raw: "scripts/missing-runner.sh",
        exists: false,
      });
    } finally {
      await client.close();
      fs.rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("supports check, conflicts, budget, and --version CLI subcommands", () => {
    const fixture = seedFixture();
    try {
      const serverJs = path.join(repoRoot, "dist/server.js");

      const ver = execFileSync(process.execPath, [serverJs, "--version"], {
        encoding: "utf8",
      }).trim();
      expect(ver).toBe("1.1.0");

      const unusedJson = execFileSync(
        process.execPath,
        [serverJs, "unused", `--home-dir=${fixture.homeDir}`, "--json"],
        { encoding: "utf8" }
      );
      const parsedUnused = JSON.parse(unusedJson) as { sessionsScanned: number; entries: unknown[] };
      expect(typeof parsedUnused.sessionsScanned).toBe("number");
      expect(Array.isArray(parsedUnused.entries)).toBe(true);

      const checkJson = execFileSync(
        process.execPath,
        [serverJs, "check", fixture.workspaceDir, `--home-dir=${fixture.homeDir}`, "--json"],
        { encoding: "utf8" }
      );
      const parsed = JSON.parse(checkJson) as {
        summary: { contradictions: number; brokenReferences: number };
      };
      expect(parsed.summary.contradictions).toBe(1);
      expect(parsed.summary.brokenReferences).toBe(1);

      const conflictsOut = execFileSync(
        process.execPath,
        [serverJs, "conflicts", fixture.workspaceDir, `--home-dir=${fixture.homeDir}`],
        { encoding: "utf8" }
      );
      expect(conflictsOut).toContain("Directive Contradictions");
      expect(conflictsOut).toContain("pnpm");

      const budgetOut = execFileSync(
        process.execPath,
        [serverJs, "budget", fixture.workspaceDir, `--home-dir=${fixture.homeDir}`],
        { encoding: "utf8" }
      );
      expect(budgetOut).toContain("System Prompt Token Budget");
    } finally {
      fs.rmSync(fixture.root, { recursive: true, force: true });
    }
  });
});
