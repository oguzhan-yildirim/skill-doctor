import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SkillUsageEntry, SkillUsageSummary } from "../shared/types.js";
import type { ScannedFileInternal } from "./scanner.js";

interface DiscoveredTranscript {
  agent: "antigravity" | "claude" | "codex";
  filePath: string;
  mtimeMs: number;
}

const MAX_TRANSCRIPTS_TO_SCAN = 120;
const MAX_READ_BYTES_PER_FILE = 1_500_000; // 1.5 MB cap per transcript for speed

function safeReaddir(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function collectCodexJsonl(rootDir: string, out: DiscoveredTranscript[], depth = 0): void {
  if (depth > 4) return;
  for (const entry of safeReaddir(rootDir)) {
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      collectCodexJsonl(full, out, depth + 1);
    } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
      try {
        const st = fs.statSync(full);
        out.push({ agent: "codex", filePath: full, mtimeMs: st.mtimeMs });
      } catch {
        // skip unreadable
      }
    }
  }
}

function discoverRecentTranscripts(homeDir: string): DiscoveredTranscript[] {
  const found: DiscoveredTranscript[] = [];

  // 1. Antigravity: ~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl
  const agyBrain = path.join(homeDir, ".gemini", "antigravity", "brain");
  for (const entry of safeReaddir(agyBrain)) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(agyBrain, entry.name, ".system_generated", "logs", "transcript.jsonl");
    try {
      const st = fs.statSync(candidate);
      if (st.isFile() && st.size > 0) {
        found.push({ agent: "antigravity", filePath: candidate, mtimeMs: st.mtimeMs });
      }
    } catch {
      // ignore missing transcript
    }
  }

  // 2. Claude Code: ~/.claude/projects/<project>/*.jsonl
  const claudeProjects = path.join(homeDir, ".claude", "projects");
  for (const proj of safeReaddir(claudeProjects)) {
    if (!proj.isDirectory()) continue;
    const projDir = path.join(claudeProjects, proj.name);
    for (const file of safeReaddir(projDir)) {
      if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
      const full = path.join(projDir, file.name);
      try {
        const st = fs.statSync(full);
        if (st.size > 0) {
          found.push({ agent: "claude", filePath: full, mtimeMs: st.mtimeMs });
        }
      } catch {
        // ignore
      }
    }
  }

  // 3. Codex: ~/.codex/sessions/**/*.jsonl
  const codexSessions = path.join(homeDir, ".codex", "sessions");
  if (fs.existsSync(codexSessions)) {
    collectCodexJsonl(codexSessions, found, 0);
  }

  // Scan the most recent N sessions across all agents
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found.slice(0, MAX_TRANSCRIPTS_TO_SCAN);
}

function readBoundedText(filePath: string): string {
  let fd: number | null = null;
  try {
    const st = fs.statSync(filePath);
    const bytesToRead = Math.min(st.size, MAX_READ_BYTES_PER_FILE);
    if (bytesToRead <= 0) return "";
    fd = fs.openSync(filePath, "r");
    const buf = Buffer.allocUnsafe(bytesToRead);
    const bytesRead = fs.readSync(fd, buf, 0, bytesToRead, 0);
    return buf.toString("utf8", 0, bytesRead);
  } catch {
    return "";
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

interface SkillMatcher {
  file: ScannedFileInternal;
  pathNeedles: string[];
  claudeSkillNeedles: string[];
  slashNeedle: string | null;
}

function buildSkillMatchers(skills: ScannedFileInternal[]): SkillMatcher[] {
  return skills.map((file) => {
    const normalizedPath = file.filePath.replace(/\\/g, "/");
    const folderSlug = path.basename(file.dirPath);
    const pathNeedles = new Set<string>();
    pathNeedles.add(normalizedPath.toLowerCase());
    if (folderSlug && folderSlug !== "." && folderSlug !== "/") {
      pathNeedles.add(`/${folderSlug.toLowerCase()}/skill.md`);
      pathNeedles.add(`skills/${folderSlug.toLowerCase()}/skill.md`);
    }

    const nameLower = file.name.trim().toLowerCase();
    const claudeSkillNeedles: string[] = [];
    if (nameLower.length >= 2) {
      claudeSkillNeedles.push(`"skill":"${nameLower}"`);
      claudeSkillNeedles.push(`"skill": "${nameLower}"`);
      claudeSkillNeedles.push(`"skill_name":"${nameLower}"`);
      claudeSkillNeedles.push(`"skill_name": "${nameLower}"`);
      claudeSkillNeedles.push(`$${nameLower}`);
    }

    const slashNeedle =
      nameLower.length >= 3 && /^[a-z0-9][a-z0-9_-]*$/.test(nameLower)
        ? `/${nameLower}`
        : null;

    return {
      file,
      pathNeedles: Array.from(pathNeedles),
      claudeSkillNeedles,
      slashNeedle,
    };
  });
}

function transcriptMentionsSkill(lowerContent: string, matcher: SkillMatcher): boolean {
  for (const needle of matcher.pathNeedles) {
    if (lowerContent.includes(needle)) return true;
  }
  for (const needle of matcher.claudeSkillNeedles) {
    if (lowerContent.includes(needle)) return true;
  }
  if (matcher.slashNeedle) {
    // Match explicit slash command boundaries (e.g. " /skill-doctor", "\"/skill-doctor")
    const escaped = matcher.slashNeedle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(?:^|[\\s"'\`])${escaped}(?:$|[\\s"'\`,.;:!?])`);
    if (re.test(lowerContent)) return true;
  }
  return false;
}

/**
 * Scans recent local Antigravity, Claude Code, and Codex transcripts to measure
 * how often each installed SKILL.md was actually invoked vs. sitting dormant
 * while still consuming always-on trigger tokens every turn.
 */
export function analyzeSkillUsage(
  files: ScannedFileInternal[],
  homeDir?: string
): SkillUsageSummary {
  const effectiveHome = homeDir || os.homedir();
  const skills = files.filter((f) => f.kind === "skill");
  const transcripts = discoverRecentTranscripts(effectiveHome);

  const sessionsByAgent = {
    antigravity: 0,
    claude: 0,
    codex: 0,
  };

  for (const t of transcripts) {
    sessionsByAgent[t.agent] += 1;
  }

  const matchers = buildSkillMatchers(skills);
  const invocationsById = new Map<string, number>();
  const lastUsedById = new Map<string, number>();

  for (const t of transcripts) {
    const raw = readBoundedText(t.filePath);
    if (!raw) continue;
    const lower = raw.toLowerCase();

    for (const matcher of matchers) {
      if (transcriptMentionsSkill(lower, matcher)) {
        const id = matcher.file.id;
        invocationsById.set(id, (invocationsById.get(id) ?? 0) + 1);
        const prevMtime = lastUsedById.get(id) ?? 0;
        if (t.mtimeMs > prevMtime) {
          lastUsedById.set(id, t.mtimeMs);
        }
      }
    }
  }

  const sessionsScanned = transcripts.length;
  const entries: SkillUsageEntry[] = skills.map((skill) => {
    const invocations = invocationsById.get(skill.id) ?? 0;
    const lastUsedMs = lastUsedById.get(skill.id);
    return {
      id: skill.id,
      name: skill.name,
      source: skill.source,
      sourceLabel: skill.sourceLabel,
      displayPath: skill.displayPath,
      filePath: skill.filePath,
      alwaysOnTokens: skill.alwaysOnTokens,
      invocations,
      lastUsedAt: lastUsedMs ? new Date(lastUsedMs).toISOString() : null,
      dormant: sessionsScanned > 0 && invocations === 0,
    };
  });

  // Sort: dormant heaviest-token-wasters first, then active skills by invocation count
  entries.sort((a, b) => {
    if (a.dormant !== b.dormant) return a.dormant ? -1 : 1;
    if (a.dormant) return b.alwaysOnTokens - a.alwaysOnTokens;
    if (b.invocations !== a.invocations) return b.invocations - a.invocations;
    return b.alwaysOnTokens - a.alwaysOnTokens;
  });

  const dormantEntries = entries.filter((e) => e.dormant);
  const activeSkillCount = entries.filter((e) => e.invocations > 0).length;
  const dormantAlwaysOnTokens = dormantEntries.reduce((sum, e) => sum + e.alwaysOnTokens, 0);

  return {
    sessionsScanned,
    sessionsByAgent,
    activeSkillCount,
    dormantSkillCount: dormantEntries.length,
    dormantAlwaysOnTokens,
    entries,
  };
}
