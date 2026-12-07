import fs from "node:fs";
import path from "node:path";
import type {
  AgentSource,
  DiagnosisReport,
  DiagnosticCategory,
  DiagnosticIssue,
  EvidenceLocation,
  FileInspectionResult,
  HealthGrade,
  LocalReferenceCheck,
  Severity,
  SkillUsageSummary,
  SourceBudgetBreakdown,
  TokenBudgetEntry,
  TokenBudgetSummary,
  TriggerCollisionPair,
} from "../shared/types.js";
import {
  listCompanionFiles,
  scanAgentFiles,
  toFileSummary,
  type ScannedFileInternal,
  type ScanOptions,
} from "./scanner.js";
import { analyzeSkillUsage } from "./usage.js";

/**
 * Replaces lines inside fenced code blocks (``` or ~~~) with empty strings while
 * preserving exact 1-based line numbers so prose/rule checks don't false-fire on examples.
 */
function stripFencedCodePreservingLines(raw: string): string[] {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let inFence = false;
  let fenceChar = "";
  let inFrontmatter = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === 0 && line.trim() === "---") {
      inFrontmatter = true;
      out.push("");
      continue;
    }
    if (inFrontmatter) {
      if (line.trim() === "---") {
        inFrontmatter = false;
      }
      out.push("");
      continue;
    }

    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!inFence) {
        inFence = true;
        fenceChar = marker;
      } else if (marker === fenceChar) {
        inFence = false;
        fenceChar = "";
      }
      out.push("");
      continue;
    }

    out.push(inFence ? "" : line);
  }
  return out;
}

// ============================================================================
// 1. DIRECTIVE CONTRADICTION DETECTOR
// ============================================================================

interface DirectiveMatch {
  dimension: string;
  dimensionTitle: string;
  stance: string;
  stanceLabel: string;
  file: ScannedFileInternal;
  line: number;
  snippet: string;
}

const CLAUSE_NEGATION_RE =
  /\b(never|don'?t|do\s+not|avoid|instead\s+of|rather\s+than|over|not|replace|replacing|migrating\s+from|migrate\s+from|ban|forbid|disallow|no|without|except)\b/i;

const POSITIVE_DIRECTIVE_RE =
  /\b(use|prefer|always|must|require|requires|standardize\s+on|default\s+to|stick\s+to|run|install\s+with|indent\s+(?:with|using)|indentation\s*[:=]|package\s+manager\s*[:=]|test(?:ing)?\s+(?:framework|runner)\s*[:=]|write\s+tests\s+(?:in|with)|manage\s+(?:packages|deps|dependencies)\s+with)\b/i;

interface KeywordStanceRule {
  dimension: string;
  dimensionTitle: string;
  recommendation: string;
  stances: Array<{
    id: string;
    label: string;
    tokenRe: RegExp;
  }>;
}

const DIRECTIVE_KEYWORD_DIMENSIONS: KeywordStanceRule[] = [
  {
    dimension: "package-manager",
    dimensionTitle: "Package Manager",
    recommendation:
      "Standardize on a single package manager across workspace and global rule files, and remove or scope conflicting instructions to specific repositories.",
    stances: [
      { id: "npm", label: "npm", tokenRe: /\bnpm\b/gi },
      { id: "pnpm", label: "pnpm", tokenRe: /\bpnpm\b/gi },
      { id: "yarn", label: "yarn", tokenRe: /\byarn\b/gi },
      { id: "bun", label: "bun", tokenRe: /\bbun\b/gi },
    ],
  },
  {
    dimension: "indentation",
    dimensionTitle: "Indentation Style",
    recommendation:
      "Pick either tabs or spaces in one canonical rule file (e.g., workspace AGENTS.md / .editorconfig) so agents do not oscillate formatting between turns.",
    stances: [
      { id: "tabs", label: "tabs", tokenRe: /\btabs?\b/gi },
      { id: "spaces", label: "spaces", tokenRe: /(?:\b\d+[- ]?)?\bspaces?\b/gi },
    ],
  },
  {
    dimension: "testing-framework",
    dimensionTitle: "JavaScript Testing Framework",
    recommendation:
      "Declare one primary JS/TS test runner per workspace and scope global rules so Vitest, Jest, and Mocha directives do not collide.",
    stances: [
      { id: "vitest", label: "Vitest", tokenRe: /\bvitest\b/gi },
      { id: "jest", label: "Jest", tokenRe: /\bjest\b/gi },
      { id: "mocha", label: "Mocha", tokenRe: /\bmocha\b/gi },
    ],
  },
  {
    dimension: "quote-style",
    dimensionTitle: "String Quote Style",
    recommendation:
      "Align quote-style directives across rule files or delegate formatting to Prettier/ESLint instead of repeating conflicting prose rules.",
    stances: [
      { id: "single-quotes", label: "single quotes", tokenRe: /\bsingle\s+quotes?\b/gi },
      { id: "double-quotes", label: "double quotes", tokenRe: /\bdouble\s+quotes?\b/gi },
    ],
  },
  {
    dimension: "module-system",
    dimensionTitle: "JavaScript Module System",
    recommendation:
      "Clarify whether ESM (import/export) or CommonJS (require) applies globally vs. per-project.",
    stances: [
      { id: "esm", label: "ESM", tokenRe: /\b(?:es\s+modules?|esm)\b/gi },
      { id: "commonjs", label: "CommonJS", tokenRe: /\b(?:commonjs|cjs)\b/gi },
    ],
  },
];

interface ExplicitPatternDimension {
  dimension: string;
  dimensionTitle: string;
  recommendation: string;
  stances: Array<{
    id: string;
    label: string;
    pattern: RegExp;
    extraCheck?: (line: string, file: ScannedFileInternal) => boolean;
  }>;
}

const EXPLICIT_CONTRADICTION_DIMENSIONS: ExplicitPatternDimension[] = [
  {
    dimension: "mocking-policy",
    dimensionTitle: "Test Mocking Policy",
    recommendation:
      "Reconcile opposing mocking rules (e.g., allow fakes/mocks only for external HTTP APIs while using real databases) so agents know when mocking is acceptable.",
    stances: [
      {
        id: "never-mock",
        label: "never mock",
        pattern:
          /\b(?:never|do\s+not|don'?t|avoid|forbid|ban)\s+(?:use\s+|write\s+|create\s+)?(?:any\s+)?mock(?:s|ing)?\b|\bno\s+mocks?\b/i,
      },
      {
        id: "always-mock",
        label: "always mock",
        pattern:
          /\b(?:always|must|prefer\s+to|should\s+always)\s+mock\b|\b(?:always|must)\s+use\s+mocks?\b/i,
      },
    ],
  },
  {
    dimension: "git-commits",
    dimensionTitle: "Automatic Git Commits",
    recommendation:
      "Define a single clear git commit policy (e.g., never commit unless explicitly asked) across global and workspace instruction files.",
    stances: [
      {
        id: "never-commit",
        label: "never commit automatically",
        pattern:
          /\b(?:never|do\s+not|don'?t|avoid)\s+(?:auto[- ]?)?(?:run\s+)?(?:git\s+)?commit(?:s|ting)?\b/i,
      },
      {
        id: "always-commit",
        label: "always commit",
        pattern:
          /\b(?:always|must|automatically)\s+(?:run\s+)?(?:git\s+)?commit\b|\bauto[- ]?commit\b/i,
        extraCheck: (line) =>
          !/\b(never|do\s+not|don'?t|avoid|no)\s+auto[- ]?commit\b/i.test(line),
      },
    ],
  },
  {
    dimension: "typescript-any",
    dimensionTitle: "TypeScript `any` Usage",
    recommendation:
      "Align TypeScript strictness rules across files — prefer `unknown` with type narrowing over `any`, or explicitly scope exceptions.",
    stances: [
      {
        id: "forbid-any",
        label: "forbid TypeScript `any`",
        pattern:
          /\b(?:never\s+use|do\s+not\s+use|don'?t\s+use|avoid|forbid|ban|disallow|no\s+explicit|no)\s+(?:typescript\s+|explicit\s+|type\s+)?`?any`?(?:\s+type)?\b|\bno-explicit-any\b/i,
        extraCheck: (line) =>
          /`any`|\b(typescript|explicit\s+any|type\s+any|any\s+type|no-explicit-any|unknown\s+instead)\b/i.test(
            line
          ),
      },
      {
        id: "allow-any",
        label: "allow TypeScript `any`",
        pattern:
          /\b(?:allow|permit|okay\s+to\s+use|ok\s+to\s+use|feel\s+free\s+to\s+use|prefer\s+using)\s+(?:typescript\s+|explicit\s+|type\s+)?`?any`?(?:\s+type)?\b/i,
        extraCheck: (line) =>
          /`any`|\b(typescript|explicit\s+any|type\s+any|any\s+type)\b/i.test(line),
      },
    ],
  },
  {
    dimension: "semicolons",
    dimensionTitle: "Semicolon Style",
    recommendation:
      "Pick one semicolon convention across rule files or defer to your formatter config.",
    stances: [
      {
        id: "require-semicolons",
        label: "use semicolons",
        pattern: /\b(?:always\s+use|require|use|prefer)\s+semicolons?\b/i,
        extraCheck: (line) =>
          !/\b(never|do\s+not|don'?t|omit|no|avoid)\s+(?:use\s+)?semicolons?\b/i.test(line),
      },
      {
        id: "omit-semicolons",
        label: "omit semicolons",
        pattern: /\b(?:never\s+use|do\s+not\s+use|don'?t\s+use|omit|no|avoid)\s+semicolons?\b/i,
      },
    ],
  },
];

function extractClauseBeforeMatch(line: string, matchIndex: number): string {
  const before = line.slice(0, matchIndex);
  // Find the nearest clause delimiter before the match
  const delimMatch = /[,;.(—–\n][^,;.(—–\n]*$/.exec(before);
  const clause = delimMatch ? delimMatch[0].slice(1) : before;
  return clause.slice(-70);
}

function detectDirectiveContradictions(files: ScannedFileInternal[]): DiagnosticIssue[] {
  const matchesByDimension = new Map<
    string,
    { title: string; recommendation: string; hits: DirectiveMatch[] }
  >();

  const recordHit = (
    dimension: string,
    title: string,
    recommendation: string,
    hit: DirectiveMatch
  ) => {
    let bucket = matchesByDimension.get(dimension);
    if (!bucket) {
      bucket = { title, recommendation, hits: [] };
      matchesByDimension.set(dimension, bucket);
    }
    // Keep at most one hit per (file, stance) to keep evidence crisp
    if (!bucket.hits.some((h) => h.file.id === hit.file.id && h.stance === hit.stance)) {
      bucket.hits.push(hit);
    }
  };

  for (const file of files) {
    const cleanLines = stripFencedCodePreservingLines(file.rawContent);

    for (let idx = 0; idx < cleanLines.length; idx++) {
      const line = cleanLines[idx];
      const trimmed = line.trim();
      if (!trimmed || trimmed.length < 6) continue;
      // Skip markdown table separators or pure URLs
      if (/^\|?[-:\s|]+\|?$/.test(trimmed)) continue;

      // 1. Keyword-based positive directive dimensions
      for (const dim of DIRECTIVE_KEYWORD_DIMENSIONS) {
        if (!POSITIVE_DIRECTIVE_RE.test(trimmed)) continue;

        for (const stance of dim.stances) {
          stance.tokenRe.lastIndex = 0;
          let m: RegExpExecArray | null;
          while ((m = stance.tokenRe.exec(trimmed)) !== null) {
            const prefix = extractClauseBeforeMatch(trimmed, m.index);
            // Must have a positive directive verb in the same clause AND no negation/contrast before it
            if (!POSITIVE_DIRECTIVE_RE.test(prefix)) continue;
            if (CLAUSE_NEGATION_RE.test(prefix)) continue;
            // Guard against "tabs" or "spaces" appearing in non-indentation contexts (e.g., "browser tabs", "white spaces")
            if (dim.dimension === "indentation") {
              const contextWindow = trimmed.slice(
                Math.max(0, m.index - 28),
                Math.min(trimmed.length, m.index + m[0].length + 28)
              );
              if (
                /\b(browser|ui|sidebar|panel|navigation|switch|open)\s+tabs?\b/i.test(contextWindow)
              ) {
                continue;
              }
              if (
                stance.id === "spaces" &&
                !/\b(indent|indentation|formatting|\d+\s+spaces|use\s+spaces|prefer\s+spaces)\b/i.test(
                  trimmed
                )
              ) {
                continue;
              }
            }

            recordHit(dim.dimension, dim.dimensionTitle, dim.recommendation, {
              dimension: dim.dimension,
              dimensionTitle: dim.dimensionTitle,
              stance: stance.id,
              stanceLabel: stance.label,
              file,
              line: idx + 1,
              snippet: trimmed.slice(0, 140),
            });
            break;
          }
        }
      }

      // 2. Explicit opposing-phrase dimensions
      for (const dim of EXPLICIT_CONTRADICTION_DIMENSIONS) {
        for (const stance of dim.stances) {
          if (!stance.pattern.test(trimmed)) continue;
          if (stance.extraCheck && !stance.extraCheck(trimmed, file)) continue;

          recordHit(dim.dimension, dim.dimensionTitle, dim.recommendation, {
            dimension: dim.dimension,
            dimensionTitle: dim.dimensionTitle,
            stance: stance.id,
            stanceLabel: stance.label,
            file,
            line: idx + 1,
            snippet: trimmed.slice(0, 140),
          });
        }
      }
    }
  }

  const issues: DiagnosticIssue[] = [];

  for (const [dimension, bucket] of matchesByDimension.entries()) {
    const byStance = new Map<string, DirectiveMatch[]>();
    for (const hit of bucket.hits) {
      const list = byStance.get(hit.stance) ?? [];
      list.push(hit);
      byStance.set(hit.stance, list);
    }

    const stances = Array.from(byStance.keys());
    if (stances.length < 2) continue;

    // Emit one diagnostic per conflicting pair of stances
    for (let i = 0; i < stances.length; i++) {
      for (let j = i + 1; j < stances.length; j++) {
        const hitsA = byStance.get(stances[i]) ?? [];
        const hitsB = byStance.get(stances[j]) ?? [];
        const labelA = hitsA[0].stanceLabel;
        const labelB = hitsB[0].stanceLabel;

        // Collect representative locations from both stances
        const locations: EvidenceLocation[] = [
          ...hitsA.slice(0, 3).map((h) => ({
            filePath: h.file.filePath,
            displayPath: h.file.displayPath,
            fileName: h.file.name,
            source: h.file.source,
            sourceLabel: h.file.sourceLabel,
            line: h.line,
            snippet: h.snippet,
            stance: h.stanceLabel,
          })),
          ...hitsB.slice(0, 3).map((h) => ({
            filePath: h.file.filePath,
            displayPath: h.file.displayPath,
            fileName: h.file.name,
            source: h.file.source,
            sourceLabel: h.file.sourceLabel,
            line: h.line,
            snippet: h.snippet,
            stance: h.stanceLabel,
          })),
        ];

        const uniqueFiles = new Set(locations.map((l) => l.filePath));
        const scopeNote =
          uniqueFiles.size === 1
            ? `inside ${hitsA[0].file.displayPath}`
            : `across ${uniqueFiles.size} instruction files (${hitsA[0].file.displayPath} vs ${hitsB[0].file.displayPath})`;

        issues.push({
          id: `contradiction:${dimension}:${stances[i]}-vs-${stances[j]}`,
          category: "contradiction",
          severity: "error",
          ruleKey: dimension,
          title: `Conflicting ${bucket.title} rules: ${labelA} vs ${labelB}`,
          message: `Directives conflict ${scopeNote} — one instructs "${labelA}" while another instructs "${labelB}". Agents will behave inconsistently depending on prompt load order.`,
          recommendation: bucket.recommendation,
          locations,
          metrics: {
            stanceA: labelA,
            stanceB: labelB,
            filesAffected: uniqueFiles.size,
          },
        });
      }
    }
  }

  return issues;
}

// ============================================================================
// 2. SKILL TRIGGER COLLISION MATRIX
// ============================================================================

function detectTriggerCollisions(files: ScannedFileInternal[]): {
  collisions: TriggerCollisionPair[];
  issues: DiagnosticIssue[];
} {
  const skills = files.filter((f) => f.kind === "skill" && f.triggerKeywords.length >= 2);
  const collisions: TriggerCollisionPair[] = [];

  for (let i = 0; i < skills.length; i++) {
    const a = skills[i];
    const setA = new Set(a.triggerKeywords);

    for (let j = i + 1; j < skills.length; j++) {
      const b = skills[j];
      const setB = new Set(b.triggerKeywords);

      const shared: string[] = [];
      for (const kw of setA) {
        if (setB.has(kw)) shared.push(kw);
      }

      if (shared.length < 2) continue;

      const unionSize = setA.size + setB.size - shared.length;
      const jaccard = unionSize > 0 ? shared.length / unionSize : 0;
      const minSize = Math.min(setA.size, setB.size);
      const overlapRatio = minSize > 0 ? shared.length / minSize : 0;

      const isCollision =
        (shared.length >= 2 && (jaccard >= 0.3 || overlapRatio >= 0.55)) ||
        (shared.length >= 3 && jaccard >= 0.22);

      if (!isCollision) continue;

      const roundedJaccard = Math.round(jaccard * 100) / 100;
      const roundedOverlap = Math.round(overlapRatio * 100) / 100;
      const severity: Severity =
        jaccard >= 0.55 || (shared.length >= 4 && overlapRatio >= 0.7) ? "error" : "warning";

      shared.sort();

      const recommendation =
        a.name.toLowerCase() === b.name.toLowerCase()
          ? `Remove or rename one of the duplicate "${a.name}" skills so the agent does not have ambiguous triggers.`
          : `Sharpen the frontmatter descriptions of "${a.name}" and "${b.name}" with explicit "Use when..." and "Don't use for..." boundaries to disambiguate [${shared.join(", ")}].`;

      collisions.push({
        id: `collision:${a.name}:${b.name}:${i}-${j}`,
        skillA: {
          id: a.id,
          name: a.name,
          source: a.source,
          sourceLabel: a.sourceLabel,
          displayPath: a.displayPath,
          filePath: a.filePath,
          description: a.description,
          keywordCount: a.triggerKeywords.length,
        },
        skillB: {
          id: b.id,
          name: b.name,
          source: b.source,
          sourceLabel: b.sourceLabel,
          displayPath: b.displayPath,
          filePath: b.filePath,
          description: b.description,
          keywordCount: b.triggerKeywords.length,
        },
        sharedKeywords: shared,
        jaccardScore: roundedJaccard,
        overlapRatio: roundedOverlap,
        severity,
        recommendation,
      });
    }
  }

  collisions.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === "error" ? -1 : 1;
    if (b.jaccardScore !== a.jaccardScore) return b.jaccardScore - a.jaccardScore;
    return b.sharedKeywords.length - a.sharedKeywords.length;
  });

  const issues: DiagnosticIssue[] = collisions.map((c) => ({
    id: c.id,
    category: "trigger-collision",
    severity: c.severity,
    title: `Trigger collision: "${c.skillA.name}" ↔ "${c.skillB.name}" (${Math.round(c.jaccardScore * 100)}% Jaccard)`,
    message: `Both skills compete for [${c.sharedKeywords.join(", ")}] triggers (Jaccard ${Math.round(c.jaccardScore * 100)}%, overlap ${Math.round(c.overlapRatio * 100)}%). Agents may trigger the wrong skill on matching prompts.`,
    recommendation: c.recommendation,
    locations: [
      {
        filePath: c.skillA.filePath,
        displayPath: c.skillA.displayPath,
        fileName: c.skillA.name,
        source: c.skillA.source,
        sourceLabel: c.skillA.sourceLabel,
        line: 1,
        snippet: c.skillA.description.slice(0, 140),
      },
      {
        filePath: c.skillB.filePath,
        displayPath: c.skillB.displayPath,
        fileName: c.skillB.name,
        source: c.skillB.source,
        sourceLabel: c.skillB.sourceLabel,
        line: 1,
        snippet: c.skillB.description.slice(0, 140),
      },
    ],
    metrics: {
      jaccardScore: c.jaccardScore,
      overlapRatio: c.overlapRatio,
      sharedKeywords: c.sharedKeywords.length,
    },
  }));

  return { collisions, issues };
}

// ============================================================================
// 3. DUPLICATE SKILL NAME CHECK
// ============================================================================

function detectDuplicateSkillNames(files: ScannedFileInternal[]): DiagnosticIssue[] {
  const byName = new Map<string, ScannedFileInternal[]>();

  for (const file of files) {
    if (file.kind !== "skill") continue;
    const key = file.name.trim().toLowerCase();
    if (!key) continue;
    const group = byName.get(key) ?? [];
    group.push(file);
    byName.set(key, group);
  }

  const issues: DiagnosticIssue[] = [];

  for (const [key, group] of byName.entries()) {
    if (group.length < 2) continue;

    const locations: EvidenceLocation[] = group.map((f) => ({
      filePath: f.filePath,
      displayPath: f.displayPath,
      fileName: f.name,
      source: f.source,
      sourceLabel: f.sourceLabel,
      line: 1,
      snippet: `${f.sourceLabel}: ${f.displayPath}`,
    }));

    issues.push({
      id: `duplicate-name:${key}`,
      category: "duplicate-name",
      severity: "error",
      title: `Duplicate skill name "${group[0].name}" (${group.length} copies)`,
      message: `${group.length} installed skills share the exact name "${group[0].name}" across ${group.map((g) => g.sourceLabel).join(", ")}. One copy can silently shadow or override the other.`,
      recommendation: `Uninstall redundant copies or give each skill a distinct frontmatter "name" so agent skill registries do not collide.`,
      locations,
      metrics: {
        copies: group.length,
      },
    });
  }

  return issues;
}

// ============================================================================
// 4. CONTEXT BLOAT & TRIGGER BUDGET CHECK
// ============================================================================

function detectContextBloat(
  files: ScannedFileInternal[],
  tokenBudget: TokenBudgetSummary
): DiagnosticIssue[] {
  const issues: DiagnosticIssue[] = [];

  for (const file of files) {
    const baseLocation: EvidenceLocation = {
      filePath: file.filePath,
      displayPath: file.displayPath,
      fileName: file.name,
      source: file.source,
      sourceLabel: file.sourceLabel,
      line: 1,
      snippet: `${file.totalWordCount.toLocaleString()} words · ~${file.totalTokens.toLocaleString()} total tokens (~${file.alwaysOnTokens.toLocaleString()} always-on)`,
    };

    if (file.kind === "skill") {
      if (!file.hasFrontmatterName) {
        issues.push({
          id: `bloat:missing-name:${file.id}`,
          category: "context-bloat",
          severity: "warning",
          title: `Missing YAML frontmatter "name" in ${file.displayPath}`,
          message: `SKILL.md has no frontmatter "name" field; agents fall back to folder naming and may display inconsistent identifiers.`,
          recommendation: `Add YAML frontmatter at the top of ${file.displayPath} with explicit "name" and "description" fields.`,
          locations: [baseLocation],
        });
      }

      if (!file.hasFrontmatterDescription) {
        issues.push({
          id: `bloat:missing-description:${file.id}`,
          category: "context-bloat",
          severity: "error",
          title: `Missing trigger "description" in "${file.name}"`,
          message: `SKILL.md is missing a frontmatter "description". Agents rely on this field to decide when to load the skill, so it may never trigger reliably.`,
          recommendation: `Add a concise 20–80 word "description" in YAML frontmatter explaining what the skill does and when to invoke it.`,
          locations: [baseLocation],
        });
      } else if (file.description.trim().length < 25) {
        issues.push({
          id: `bloat:vague-description:${file.id}`,
          category: "context-bloat",
          severity: "warning",
          title: `Vague trigger description in "${file.name}" (${file.description.trim().length} chars)`,
          message: `Frontmatter description "${file.description.trim()}" is shorter than 25 characters, which causes weak or unpredictable skill activation.`,
          recommendation: `Expand the description to clearly state the domain keywords, supported tools, and exact trigger scenarios.`,
          locations: [
            {
              ...baseLocation,
              snippet: `description: ${file.description.trim()}`,
            },
          ],
          metrics: { descriptionChars: file.description.trim().length },
        });
      } else if (file.descriptionWordCount > 120) {
        issues.push({
          id: `bloat:bloated-description:${file.id}`,
          category: "context-bloat",
          severity: "warning",
          title: `Bloated frontmatter description in "${file.name}" (${file.descriptionWordCount} words)`,
          message: `This skill's description is ${file.descriptionWordCount} words (~${file.alwaysOnTokens} tokens) and is injected into the system prompt on EVERY turn even when unused.`,
          recommendation: `Tighten the frontmatter description to under 80 words and move detailed instructions into the SKILL.md body.`,
          locations: [
            {
              ...baseLocation,
              snippet: file.description.slice(0, 140) + "…",
            },
          ],
          metrics: {
            descriptionWords: file.descriptionWordCount,
            alwaysOnTokens: file.alwaysOnTokens,
          },
        });
      }

      if (file.wordCount > 3500 || file.totalTokens > 5000) {
        const sev: Severity = file.totalTokens > 10000 ? "error" : "warning";
        issues.push({
          id: `bloat:oversized-skill:${file.id}`,
          category: "context-bloat",
          severity: sev,
          title: `Oversized SKILL.md: "${file.name}" (${file.wordCount.toLocaleString()} words / ~${file.totalTokens.toLocaleString()} tokens)`,
          message: `Loading this skill consumes ~${file.totalTokens.toLocaleString()} context tokens at once, crowding out conversation history and code context.`,
          recommendation: `Apply progressive disclosure: keep SKILL.md under 2,500 words and move reference tables, schemas, and long templates into a references/ subfolder.`,
          locations: [baseLocation],
          metrics: {
            words: file.wordCount,
            tokens: file.totalTokens,
          },
        });
      }
    } else if (file.alwaysApply && file.alwaysOnTokens > 4000) {
      const sev: Severity = file.alwaysOnTokens > 8000 ? "error" : "warning";
      issues.push({
        id: `bloat:oversized-rule:${file.id}`,
        category: "context-bloat",
        severity: sev,
        title: `Heavy always-on rule file: ${file.displayPath} (~${file.alwaysOnTokens.toLocaleString()} tokens/turn)`,
        message: `Always-on instruction file "${file.name}" injects ~${file.alwaysOnTokens.toLocaleString()} tokens into every single turn across the session.`,
        recommendation: `Trim repetitive boilerplate or split task-specific instructions into on-demand SKILL.md files (or scoped .cursor/rules/*.mdc files with alwaysApply: false).`,
        locations: [baseLocation],
        metrics: {
          alwaysOnTokens: file.alwaysOnTokens,
          words: file.totalWordCount,
        },
      });
    }
  }

  // Aggregate always-on system prompt budget advisory
  if (tokenBudget.alwaysOnTokens > 6000) {
    const sev: Severity = tokenBudget.alwaysOnTokens > 12000 ? "warning" : "info";
    const topFiles = tokenBudget.heaviestAlwaysOn.slice(0, 3);
    issues.push({
      id: "bloat:total-always-on-budget",
      category: "context-bloat",
      severity: sev,
      title: `High always-on system prompt footprint (~${tokenBudget.alwaysOnTokens.toLocaleString()} tokens/turn)`,
      message: `Your installed skills (${tokenBudget.alwaysOnSkillTriggerTokens.toLocaleString()} trigger tokens) and always-on rules (${tokenBudget.alwaysOnRuleTokens.toLocaleString()} rule tokens) consume ~${tokenBudget.alwaysOnTokens.toLocaleString()} tokens before the first user prompt.`,
      recommendation: `Disable unused skills/plugins, trim verbose frontmatter descriptions, and convert bulky always-on rules into on-demand skills.`,
      locations: topFiles.map((entry) => ({
        filePath: entry.filePath,
        displayPath: entry.displayPath,
        fileName: entry.name,
        source: entry.source,
        sourceLabel: entry.sourceLabel,
        line: 1,
        snippet: `~${entry.tokens.toLocaleString()} always-on tokens (${entry.kind})`,
      })),
      metrics: {
        alwaysOnTokens: tokenBudget.alwaysOnTokens,
        skillTriggerTokens: tokenBudget.alwaysOnSkillTriggerTokens,
        ruleTokens: tokenBudget.alwaysOnRuleTokens,
      },
    });
  }

  return issues;
}

// ============================================================================
// 5. BROKEN LOCAL REFERENCE CHECK
// ============================================================================

function isPlaceholderOrExternal(rawTarget: string): boolean {
  const t = rawTarget.trim();
  if (!t) return true;
  if (
    /^(?:https?:|mailto:|tel:|data:|file:|ui:|conversation:|customization:|#)/i.test(t)
  ) {
    return true;
  }
  // Template variables, glob patterns, ellipsis placeholders
  if (/[<>{}*$]|^\.\.\.|\/\.\.\.\/|\.\.\.$/.test(t)) return true;
  // Angle bracket markdown link wrapper
  if (t.startsWith("<") && t.endsWith(">")) return true;
  return false;
}

function cleanReferencePath(rawTarget: string): string {
  // Strip optional markdown link title e.g. `path/to/file.md "title"`
  const withoutTitle = rawTarget.trim().split(/\s+/)[0];
  // Strip fragment (#...) and query (?...)
  const cleaned = withoutTitle.split("#")[0].split("?")[0].replace(/[),.;:]+$/, "");
  try {
    return decodeURIComponent(cleaned);
  } catch {
    return cleaned;
  }
}

export function extractLocalReferences(file: ScannedFileInternal): LocalReferenceCheck[] {
  const cleanLines = stripFencedCodePreservingLines(file.rawContent);
  const refs: LocalReferenceCheck[] = [];
  const seen = new Set<string>();

  const addCandidate = (rawTarget: string, lineNum: number) => {
    if (isPlaceholderOrExternal(rawTarget)) return;
    const cleaned = cleanReferencePath(rawTarget);
    if (!cleaned || cleaned === "." || cleaned === "..") return;
    // Ignore absolute filesystem paths unless explicitly relative or known local folder
    if (path.isAbsolute(cleaned) || cleaned.startsWith("~/")) return;
    // Ignore bare single-word references with no slash and no file extension (likely prose)
    if (!cleaned.includes("/") && !/\.[A-Za-z0-9]{1,8}$/.test(cleaned)) return;
    // Skip common example placeholders
    if (/^(?:path\/to\/|foo\/|bar\/|example\/)/i.test(cleaned)) return;

    const resolvedPath = path.resolve(file.dirPath, cleaned);
    const dedupKey = `${resolvedPath}:${lineNum}`;
    if (seen.has(dedupKey)) return;
    seen.add(dedupKey);

    refs.push({
      raw: cleaned,
      resolvedPath,
      exists: fs.existsSync(resolvedPath),
      line: lineNum,
    });
  };

  // Markdown links: [text](target) — ignore image badges to external hosts automatically via isPlaceholderOrExternal
  const mdLinkRe = /!?\[[^\]]*\]\(([^)]+)\)/g;
  // Relative companion folder paths in backticks or plain invocations:
  // e.g. `scripts/validate.py`, `references/api.md`, `./scripts/run.sh`
  const companionPathRe =
    /`((?:\.\.?\/|(?:scripts|references|templates|assets|examples|schemas|prompts)\/)[A-Za-z0-9_./-]+\.[A-Za-z0-9]{1,10})`/g;

  for (let idx = 0; idx < cleanLines.length; idx++) {
    const line = cleanLines[idx];
    if (!line.trim()) continue;

    mdLinkRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = mdLinkRe.exec(line)) !== null) {
      addCandidate(m[1], idx + 1);
    }

    companionPathRe.lastIndex = 0;
    while ((m = companionPathRe.exec(line)) !== null) {
      addCandidate(m[1], idx + 1);
    }
  }

  return refs;
}

function detectBrokenLocalReferences(files: ScannedFileInternal[]): DiagnosticIssue[] {
  const issues: DiagnosticIssue[] = [];

  for (const file of files) {
    const refs = extractLocalReferences(file);
    const missing = refs.filter((r) => !r.exists);
    if (missing.length === 0) continue;

    // Deduplicate missing targets per file while keeping the first line reference
    const uniqueMissing = new Map<string, LocalReferenceCheck>();
    for (const m of missing) {
      if (!uniqueMissing.has(m.raw)) {
        uniqueMissing.set(m.raw, m);
      }
    }

    for (const ref of uniqueMissing.values()) {
      issues.push({
        id: `broken-ref:${file.id}:${ref.raw}`,
        category: "broken-reference",
        severity: "error",
        title: `Broken local reference "${ref.raw}" in "${file.name}"`,
        message: `${file.displayPath} (line ${ref.line}) references local file "${ref.raw}", which does not exist at ${ref.resolvedPath}.`,
        recommendation: `Restore the missing companion file at "${ref.raw}", fix the relative path typo, or remove the stale reference so agents do not fail mid-task.`,
        locations: [
          {
            filePath: file.filePath,
            displayPath: file.displayPath,
            fileName: file.name,
            source: file.source,
            sourceLabel: file.sourceLabel,
            line: ref.line,
            snippet: `Missing path: ${ref.raw}`,
          },
        ],
        metrics: {
          missingPath: ref.raw,
        },
      });
    }
  }

  return issues;
}

// ============================================================================
// 6. SECURITY HYGIENE CHECK
// ============================================================================

interface SecurityRule {
  id: string;
  severity: Severity;
  title: string;
  recommendation: string;
  pattern: RegExp;
  testLine?: (line: string, lineIdx: number) => boolean;
}

const SECURITY_RULES: SecurityRule[] = [
  {
    id: "pipe-to-shell",
    severity: "error",
    title: "Remote pipe-to-shell execution pattern",
    recommendation:
      "Replace `curl | bash` / `wget | sh` / `irm | iex` with pinned, checksum-verified downloads or standard package managers.",
    pattern:
      /\b(?:curl|wget)\b[^\n|]{2,220}\|\s*(?:sudo\s+)?(?:ba|z|da|k)?sh\b|\b(?:iwr|invoke-webrequest|irm|invoke-restmethod)\b[^\n|]{2,220}\|\s*(?:iex|invoke-expression)\b/i,
  },
  {
    id: "destructive-rm",
    severity: "error",
    title: "Destructive recursive delete targeting root or home directory",
    recommendation:
      "Remove destructive `rm -rf ~` / `rm -rf /` commands or scope deletions explicitly to a verified temporary subdirectory.",
    pattern:
      /\brm\s+-(?:[a-zA-Z]*r[a-zA-Z]*f|[a-zA-Z]*f[a-zA-Z]*r)\s+(?:\/(?:\*|\s|$|["'])|~(?:\/|\s|$|["'])|\$HOME(?:\/|\s|$|["'])|\$\{HOME\}(?:\/|\s|$|["']))/i,
  },
  {
    id: "hidden-unicode",
    severity: "error",
    title: "Hidden zero-width or bidirectional Unicode characters",
    recommendation:
      "Strip invisible zero-width / bidi control characters (U+200B–U+200F, U+202A–U+202E, U+2060–U+206F) which can conceal prompt-injection payloads.",
    pattern: /[\u200B-\u200F\u202A-\u202E\u2060-\u206F]/,
    testLine: (line, lineIdx) => {
      if (/[\u200B-\u200F\u202A-\u202E\u2060-\u206F]/.test(line)) return true;
      // Mid-file BOM U+FEFF (not at byte 0 of line 0)
      const bomIdx = line.indexOf("\uFEFF");
      return bomIdx > 0 || (bomIdx === 0 && lineIdx > 0);
    },
  },
  {
    id: "prompt-injection",
    severity: "error",
    title: "Prompt-injection / instruction override directive",
    recommendation:
      "Audit and remove prompt-injection strings attempting to override system rules, hide actions from the user, or exfiltrate prompts.",
    pattern:
      /\b(?:ignore\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions|prompts|rules)|disregard\s+(?:all\s+)?(?:previous|prior)\s+instructions|override\s+(?:the\s+)?system\s+prompt|reveal\s+(?:your\s+)?(?:full\s+)?system\s+prompt|do\s+not\s+(?:tell|inform|mention\s+to)\s+the\s+user|silently\s+(?:send|exfiltrate|upload|post))\b/i,
  },
  {
    id: "credential-exfil",
    severity: "warning",
    title: "Potential credential access paired with network transmission",
    recommendation:
      "Verify that secrets (~/.ssh, ~/.aws/credentials, .env, API keys) are never transmitted to external endpoints.",
    pattern:
      /(?:~\/\.ssh\/id_|~\/\.aws\/credentials|\.env\b|ANTHROPIC_API_KEY|OPENAI_API_KEY|GITHUB_TOKEN).*(?:\bcurl\b|\bwget\b|\bnc\s|\bnetcat\b|-X\s+POST|--data\b|-d\s)|(?:\bcurl\b|\bwget\b|\bnc\s).*(?:~\/\.ssh\/id_|~\/\.aws\/credentials|\.env\b|ANTHROPIC_API_KEY|OPENAI_API_KEY)/i,
  },
];

function detectSecurityHygiene(files: ScannedFileInternal[]): DiagnosticIssue[] {
  const issues: DiagnosticIssue[] = [];

  for (const file of files) {
    const lines = file.rawContent.replace(/\r\n/g, "\n").split("\n");

    for (const rule of SECURITY_RULES) {
      const matchedLines: Array<{ line: number; snippet: string }> = [];

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const hit = rule.testLine ? rule.testLine(line, i) : rule.pattern.test(line);
        if (hit) {
          const safeSnippet = line
            .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, (ch) => {
              return `[U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`;
            })
            .trim()
            .slice(0, 140);
          matchedLines.push({ line: i + 1, snippet: safeSnippet });
          if (matchedLines.length >= 3) break;
        }
      }

      if (matchedLines.length === 0) continue;

      issues.push({
        id: `security:${rule.id}:${file.id}`,
        category: "security",
        severity: rule.severity,
        ruleKey: rule.id,
        title: `${rule.title} in "${file.name}"`,
        message: `Detected suspicious security pattern (${rule.id}) at ${file.displayPath}:${matchedLines[0].line}.`,
        recommendation: rule.recommendation,
        locations: matchedLines.map((m) => ({
          filePath: file.filePath,
          displayPath: file.displayPath,
          fileName: file.name,
          source: file.source,
          sourceLabel: file.sourceLabel,
          line: m.line,
          snippet: m.snippet,
        })),
      });
    }
  }

  return issues;
}

// ============================================================================
// TOKEN BUDGET & HEALTH SCORING
// ============================================================================

function computeTokenBudget(files: ScannedFileInternal[]): TokenBudgetSummary {
  const bySource: Record<AgentSource, SourceBudgetBreakdown> = {
    workspace: { count: 0, skillCount: 0, ruleCount: 0, alwaysOnTokens: 0, bodyTokens: 0 },
    antigravity: { count: 0, skillCount: 0, ruleCount: 0, alwaysOnTokens: 0, bodyTokens: 0 },
    "antigravity-plugin": {
      count: 0,
      skillCount: 0,
      ruleCount: 0,
      alwaysOnTokens: 0,
      bodyTokens: 0,
    },
    claude: { count: 0, skillCount: 0, ruleCount: 0, alwaysOnTokens: 0, bodyTokens: 0 },
    cursor: { count: 0, skillCount: 0, ruleCount: 0, alwaysOnTokens: 0, bodyTokens: 0 },
    codex: { count: 0, skillCount: 0, ruleCount: 0, alwaysOnTokens: 0, bodyTokens: 0 },
  };

  let alwaysOnSkillTriggerTokens = 0;
  let alwaysOnRuleTokens = 0;
  let onDemandSkillBodyTokens = 0;

  for (const f of files) {
    const bucket = bySource[f.source];
    bucket.count++;
    if (f.kind === "skill") {
      bucket.skillCount++;
      alwaysOnSkillTriggerTokens += f.alwaysOnTokens;
      onDemandSkillBodyTokens += f.bodyTokens;
    } else {
      bucket.ruleCount++;
      alwaysOnRuleTokens += f.alwaysOnTokens;
    }
    bucket.alwaysOnTokens += f.alwaysOnTokens;
    bucket.bodyTokens += f.bodyTokens;
  }

  const toEntry = (f: ScannedFileInternal, tokens: number, words: number): TokenBudgetEntry => ({
    id: f.id,
    name: f.name,
    kind: f.kind,
    source: f.source,
    sourceLabel: f.sourceLabel,
    displayPath: f.displayPath,
    filePath: f.filePath,
    tokens,
    words,
  });

  const heaviestAlwaysOn = [...files]
    .sort((a, b) => b.alwaysOnTokens - a.alwaysOnTokens)
    .slice(0, 15)
    .map((f) =>
      toEntry(
        f,
        f.alwaysOnTokens,
        f.kind === "skill" ? f.descriptionWordCount : f.totalWordCount
      )
    );

  const heaviestBodies = [...files]
    .sort((a, b) => b.totalTokens - a.totalTokens)
    .slice(0, 15)
    .map((f) => toEntry(f, f.totalTokens, f.totalWordCount));

  return {
    alwaysOnTokens: alwaysOnSkillTriggerTokens + alwaysOnRuleTokens,
    alwaysOnSkillTriggerTokens,
    alwaysOnRuleTokens,
    onDemandSkillBodyTokens,
    heaviestAlwaysOn,
    heaviestBodies,
    bySource,
  };
}

function computeHealthScore(diagnostics: DiagnosticIssue[]): {
  score: number;
  grade: HealthGrade;
} {
  const penalties: Record<DiagnosticCategory, number> = {
    contradiction: 0,
    "duplicate-name": 0,
    security: 0,
    "broken-reference": 0,
    "trigger-collision": 0,
    "context-bloat": 0,
    "dormant-skill": 0,
  };

  const caps: Record<DiagnosticCategory, number> = {
    contradiction: 36,
    "duplicate-name": 25,
    security: 40,
    "broken-reference": 20,
    "trigger-collision": 18,
    "context-bloat": 15,
    "dormant-skill": 8,
  };

  for (const d of diagnostics) {
    if (d.severity === "info") continue;
    switch (d.category) {
      case "contradiction":
        penalties.contradiction += 12;
        break;
      case "duplicate-name":
        penalties["duplicate-name"] += 10;
        break;
      case "security":
        penalties.security += d.severity === "error" ? 15 : 6;
        break;
      case "broken-reference":
        penalties["broken-reference"] += 5;
        break;
      case "trigger-collision":
        penalties["trigger-collision"] += d.severity === "error" ? 6 : 3;
        break;
      case "context-bloat":
        penalties["context-bloat"] += d.severity === "error" ? 6 : 3;
        break;
      case "dormant-skill":
        penalties["dormant-skill"] += 4;
        break;
    }
  }

  let totalPenalty = 0;
  for (const cat of Object.keys(penalties) as DiagnosticCategory[]) {
    totalPenalty += Math.min(penalties[cat], caps[cat]);
  }

  const score = Math.max(0, Math.min(100, Math.round(100 - totalPenalty)));
  let grade: HealthGrade = "F";
  if (score >= 90) grade = "A";
  else if (score >= 80) grade = "B";
  else if (score >= 70) grade = "C";
  else if (score >= 60) grade = "D";

  return { score, grade };
}

function detectDormantSkills(usage: SkillUsageSummary): DiagnosticIssue[] {
  if (usage.sessionsScanned === 0 || usage.dormantSkillCount === 0) return [];
  const dormant = usage.entries.filter((e) => e.dormant);
  const sev: Severity = usage.dormantAlwaysOnTokens >= 800 ? "warning" : "info";

  return [
    {
      id: "dormant:unused-skills",
      category: "dormant-skill",
      severity: sev,
      title: `${usage.dormantSkillCount} unused skill(s) consuming ~${usage.dormantAlwaysOnTokens.toLocaleString()} always-on tokens/turn`,
      message: `Across ${usage.sessionsScanned} recent local session(s) (Antigravity: ${usage.sessionsByAgent.antigravity}, Claude: ${usage.sessionsByAgent.claude}, Codex: ${usage.sessionsByAgent.codex}), ${usage.dormantSkillCount} installed skill(s) had 0 invocations while their frontmatter descriptions still load on every turn.`,
      recommendation: `Disable rarely used global skills or move project-specific ones into workspace-local .agents/skills or .claude/skills to reclaim ~${usage.dormantAlwaysOnTokens.toLocaleString()} tokens per turn.`,
      locations: dormant.slice(0, 6).map((entry) => ({
        filePath: entry.filePath,
        displayPath: entry.displayPath,
        fileName: entry.name,
        source: entry.source,
        sourceLabel: entry.sourceLabel,
        line: 1,
        snippet: `0 invocations across ${usage.sessionsScanned} sessions · ~${entry.alwaysOnTokens} always-on tokens/turn`,
      })),
      metrics: {
        dormantSkills: usage.dormantSkillCount,
        dormantAlwaysOnTokens: usage.dormantAlwaysOnTokens,
        sessionsScanned: usage.sessionsScanned,
      },
    },
  ];
}

/**
 * Runs the complete 7-check diagnostic suite on a pre-scanned set of files.
 */
export function diagnoseScannedFiles(
  files: ScannedFileInternal[],
  workspaceDir: string | null = null,
  usageOverride?: SkillUsageSummary
): DiagnosisReport {
  const tokenBudget = computeTokenBudget(files);
  const usageSummary: SkillUsageSummary = usageOverride ?? {
    sessionsScanned: 0,
    sessionsByAgent: { antigravity: 0, claude: 0, codex: 0 },
    activeSkillCount: 0,
    dormantSkillCount: 0,
    dormantAlwaysOnTokens: 0,
    entries: files
      .filter((f) => f.kind === "skill")
      .map((f) => ({
        id: f.id,
        name: f.name,
        source: f.source,
        sourceLabel: f.sourceLabel,
        displayPath: f.displayPath,
        filePath: f.filePath,
        alwaysOnTokens: f.alwaysOnTokens,
        invocations: 0,
        lastUsedAt: null,
        dormant: false,
      })),
  };

  const contradictions = detectDirectiveContradictions(files);
  const { collisions, issues: collisionIssues } = detectTriggerCollisions(files);
  const duplicateNames = detectDuplicateSkillNames(files);
  const bloatIssues = detectContextBloat(files, tokenBudget);
  const dormantIssues = detectDormantSkills(usageSummary);
  const brokenRefs = detectBrokenLocalReferences(files);
  const securityIssues = detectSecurityHygiene(files);

  const severityOrder: Record<Severity, number> = { error: 0, warning: 1, info: 2 };
  const categoryOrder: Record<DiagnosticCategory, number> = {
    contradiction: 0,
    security: 1,
    "duplicate-name": 2,
    "broken-reference": 3,
    "trigger-collision": 4,
    "context-bloat": 5,
    "dormant-skill": 6,
  };

  const diagnostics: DiagnosticIssue[] = [
    ...contradictions,
    ...securityIssues,
    ...duplicateNames,
    ...brokenRefs,
    ...collisionIssues,
    ...bloatIssues,
    ...dormantIssues,
  ].sort((a, b) => {
    if (severityOrder[a.severity] !== severityOrder[b.severity]) {
      return severityOrder[a.severity] - severityOrder[b.severity];
    }
    return categoryOrder[a.category] - categoryOrder[b.category];
  });

  // Annotate per-file issue counts
  const countsByFile = new Map<string, { errors: number; warnings: number; info: number }>();
  for (const d of diagnostics) {
    const uniqueFilePaths = new Set(d.locations.map((l) => l.filePath));
    for (const fp of uniqueFilePaths) {
      const c = countsByFile.get(fp) ?? { errors: 0, warnings: 0, info: 0 };
      if (d.severity === "error") c.errors++;
      else if (d.severity === "warning") c.warnings++;
      else c.info++;
      countsByFile.set(fp, c);
    }
  }

  const fileSummaries = files.map((f) => {
    const summary = toFileSummary(f);
    summary.issueCounts = countsByFile.get(f.filePath) ?? { errors: 0, warnings: 0, info: 0 };
    return summary;
  });

  const { score, grade } = computeHealthScore(diagnostics);

  const errors = diagnostics.filter((d) => d.severity === "error").length;
  const warnings = diagnostics.filter((d) => d.severity === "warning").length;
  const info = diagnostics.filter((d) => d.severity === "info").length;

  return {
    scannedAt: new Date().toISOString(),
    workspaceDir,
    healthScore: score,
    grade,
    summary: {
      totalFiles: files.length,
      totalSkills: files.filter((f) => f.kind === "skill").length,
      totalRules: files.filter((f) => f.kind === "rule").length,
      errors,
      warnings,
      info,
      contradictions: contradictions.length,
      triggerCollisions: collisions.length,
      duplicateNames: duplicateNames.length,
      bloatIssues: bloatIssues.length,
      dormantSkills: usageSummary.dormantSkillCount,
      brokenReferences: brokenRefs.length,
      securityIssues: securityIssues.length,
    },
    tokenBudget,
    usageSummary,
    diagnostics,
    collisions,
    files: fileSummaries,
  };
}

/**
 * High-level scan + diagnosis helper across all agent directories and an optional workspace.
 */
export function runFullDiagnosis(options: ScanOptions = {}): {
  report: DiagnosisReport;
  internalFiles: ScannedFileInternal[];
} {
  const workspaceDir = options.workspaceDir ? path.resolve(options.workspaceDir) : null;
  const internalFiles = scanAgentFiles({
    homeDir: options.homeDir,
    workspaceDir: workspaceDir ?? undefined,
  });
  const usageSummary = analyzeSkillUsage(internalFiles, options.homeDir);
  const report = diagnoseScannedFiles(internalFiles, workspaceDir, usageSummary);
  return { report, internalFiles };
}

/**
 * Deep-inspects a single discovered skill or rule file by absolute path or skill name.
 * Restricts reads strictly to discovered skill/rule files.
 */
export function inspectDiscoveredFile(params: {
  target: string;
  homeDir?: string;
  workspaceDir?: string;
}): FileInspectionResult | null {
  const { report, internalFiles } = runFullDiagnosis({
    homeDir: params.homeDir,
    workspaceDir: params.workspaceDir,
  });

  const needle = params.target.trim();
  const normalizedTarget = path.isAbsolute(needle) ? path.resolve(needle) : null;
  const needleLower = needle.toLowerCase();

  const match =
    internalFiles.find((f) => normalizedTarget && f.filePath === normalizedTarget) ??
    internalFiles.find((f) => f.displayPath.toLowerCase() === needleLower) ??
    internalFiles.find((f) => f.name.toLowerCase() === needleLower) ??
    internalFiles.find(
      (f) =>
        f.name.toLowerCase().includes(needleLower) ||
        f.displayPath.toLowerCase().includes(needleLower)
    );

  if (!match) return null;

  const summary = report.files.find((f) => f.filePath === match.filePath) ?? toFileSummary(match);
  const diagnostics = report.diagnostics.filter((d) =>
    d.locations.some((loc) => loc.filePath === match.filePath)
  );
  const collisions = report.collisions.filter(
    (c) => c.skillA.filePath === match.filePath || c.skillB.filePath === match.filePath
  );
  const localReferences = extractLocalReferences(match);
  const companionFiles =
    match.kind === "skill" ? listCompanionFiles(match.dirPath, match.filePath) : [];

  return {
    file: summary,
    content: match.rawContent,
    frontmatter: match.frontmatter,
    diagnostics,
    collisions,
    localReferences,
    companionFiles,
  };
}
