import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentSource, FileKind, ScannedFileSummary } from "../shared/types.js";

export interface ScanOptions {
  homeDir?: string;
  workspaceDir?: string;
}

export interface ScannedFileInternal extends ScannedFileSummary {
  rawContent: string;
  bodyMarkdown: string;
  frontmatter: Record<string, unknown>;
}

/**
 * Dependency-free YAML frontmatter parser tailored for SKILL.md and .mdc rule files.
 * Supports key: value pairs, quoted strings, booleans, inline arrays [a, b],
 * folded/literal block scalars (>, >-, |, |-), and simple nested maps/lists.
 */
export function parseFrontmatter(raw: string): {
  frontmatter: Record<string, unknown>;
  body: string;
  hasFrontmatter: boolean;
} {
  const normalized = raw.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { frontmatter: {}, body: normalized, hasFrontmatter: false };
  }

  const endIdx = normalized.indexOf("\n---", 4);
  if (endIdx === -1) {
    return { frontmatter: {}, body: normalized, hasFrontmatter: false };
  }

  const fmBlock = normalized.slice(4, endIdx);
  const afterClose = normalized.slice(endIdx + 4);
  const body = afterClose.replace(/^\n+/, "");

  const frontmatter: Record<string, unknown> = {};
  const lines = fmBlock.split("\n");

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith("#")) {
      i++;
      continue;
    }

    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) {
      i++;
      continue;
    }

    const key = match[1];
    const rest = match[2].trim();

    if (rest === ">" || rest === ">-" || rest === "|" || rest === "|-") {
      const folded = rest.startsWith(">");
      const blockLines: string[] = [];
      i++;
      while (i < lines.length) {
        const nextLine = lines[i];
        if (nextLine.trim() === "") {
          blockLines.push("");
          i++;
          continue;
        }
        if (/^\s+/.test(nextLine)) {
          blockLines.push(nextLine.replace(/^\s+/, ""));
          i++;
        } else {
          break;
        }
      }
      frontmatter[key] = folded
        ? blockLines.join(" ").replace(/\s+/g, " ").trim()
        : blockLines.join("\n").trim();
      continue;
    }

    if (rest === "") {
      const nestedObj: Record<string, string> = {};
      const nestedList: string[] = [];
      i++;
      while (i < lines.length) {
        const nextLine = lines[i];
        if (nextLine.trim() === "") {
          i++;
          continue;
        }
        if (!/^\s+/.test(nextLine)) break;
        const trimmed = nextLine.trim();
        if (trimmed.startsWith("- ")) {
          nestedList.push(unquote(trimmed.slice(2).trim()));
        } else {
          const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed);
          if (kv) {
            nestedObj[kv[1]] = unquote(kv[2].trim());
          }
        }
        i++;
      }
      if (nestedList.length > 0) {
        frontmatter[key] = nestedList;
      } else if (Object.keys(nestedObj).length > 0) {
        frontmatter[key] = nestedObj;
      } else {
        frontmatter[key] = "";
      }
      continue;
    }

    if (rest.startsWith("[") && rest.endsWith("]")) {
      frontmatter[key] = rest
        .slice(1, -1)
        .split(",")
        .map((v) => unquote(v.trim()))
        .filter(Boolean);
      i++;
      continue;
    }

    const unquoted = unquote(rest);
    if (unquoted === "true") {
      frontmatter[key] = true;
    } else if (unquoted === "false") {
      frontmatter[key] = false;
    } else {
      frontmatter[key] = unquoted;
    }
    i++;
  }

  return { frontmatter, body, hasFrontmatter: true };
}

function unquote(val: string): string {
  if (
    (val.startsWith('"') && val.endsWith('"')) ||
    (val.startsWith("'") && val.endsWith("'"))
  ) {
    return val.slice(1, -1);
  }
  return val;
}

/**
 * BPE-calibrated token estimator for technical Markdown, YAML frontmatter, and code.
 * Tracks closely with cl100k_base / Gemini tokenizers without native binary dependencies.
 */
export function estimateTokens(text: string): number {
  if (!text || !text.trim()) return 0;
  const chunks = text.match(/[A-Za-z0-9]+|[^\sA-Za-z0-9]+/g);
  if (!chunks) return 0;
  let tokens = 0;
  for (const chunk of chunks) {
    if (/^[A-Za-z0-9]+$/.test(chunk)) {
      tokens += chunk.length <= 6 ? 1 : Math.ceil(chunk.length / 4.5);
    } else {
      tokens += Math.ceil(chunk.length / 2.4);
    }
  }
  return tokens;
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

/**
 * Canonical domain / technology trigger patterns for collision detection.
 * Maps synonyms and variations into normalized trigger tokens.
 */
const CANONICAL_TRIGGER_PATTERNS: Array<{ tag: string; pattern: RegExp }> = [
  { tag: "react", pattern: /\b(react|reactjs|react\.js|jsx|tsx)\b/i },
  { tag: "nextjs", pattern: /\b(next\.?js|nextjs|app\s+router)\b/i },
  { tag: "vue", pattern: /\b(vue|vuejs|vue\.js|nuxt|nuxtjs)\b/i },
  { tag: "svelte", pattern: /\b(svelte|sveltekit)\b/i },
  { tag: "angular", pattern: /\bangular\b/i },
  { tag: "tailwind", pattern: /\b(tailwind|tailwindcss)\b/i },
  { tag: "css", pattern: /\b(css|scss|sass|styling|stylesheets?)\b/i },
  { tag: "frontend", pattern: /\b(frontend|front-end|web\s+ui|browser\s+ui)\b/i },
  { tag: "typescript", pattern: /\b(typescript|tsconfig)\b/i },
  { tag: "javascript", pattern: /\b(javascript|ecmascript|node\.?js|nodejs)\b/i },
  { tag: "python", pattern: /\b(python|pytest|pip|poetry|uv|django|fastapi|flask)\b/i },
  { tag: "rust", pattern: /\b(rust|cargo|rustc)\b/i },
  { tag: "golang", pattern: /\b(golang|go\s+sdk|go\s+modules?)\b/i },
  { tag: "java", pattern: /\b(java|spring\s+boot|maven|gradle)\b/i },
  { tag: "postgres", pattern: /\b(postgres|postgresql|pgvector|pg_cron|psql)\b/i },
  { tag: "supabase", pattern: /\bsupabase\b/i },
  { tag: "database", pattern: /\b(database|sql|migrations?|schema|rls|prisma|drizzle|sqlite|mysql|mongodb|redis)\b/i },
  { tag: "docker", pattern: /\b(docker|dockerfile|containers?|docker-compose)\b/i },
  { tag: "kubernetes", pattern: /\b(kubernetes|k8s|helm|kubectl)\b/i },
  { tag: "terraform", pattern: /\b(terraform|iac|pulumi)\b/i },
  { tag: "devops", pattern: /\b(devops|ci\/cd|github\s+actions?|deployment|deploy)\b/i },
  { tag: "playwright", pattern: /\bplaywright\b/i },
  { tag: "cypress", pattern: /\bcypress\b/i },
  { tag: "vitest", pattern: /\bvitest\b/i },
  { tag: "jest", pattern: /\bjest\b/i },
  { tag: "testing", pattern: /\b(testing|unit\s+tests?|e2e|integration\s+tests?|test\s+suite|tdd|qa)\b/i },
  { tag: "debugging", pattern: /\b(debug|debugging|troubleshoot|troubleshooting|diagnose|diagnostics?|audit)\b/i },
  { tag: "blender", pattern: /\b(blender|bpy|\.blend)\b/i },
  { tag: "3d-modeling", pattern: /\b(modeling|sculpting|retopology|mesh|topology|hard-surface|uv\s+unwrap)\b/i },
  { tag: "3d-rigging", pattern: /\b(rigging|armature|skinning|weights?|blendshapes?|shapekeys?|rigify)\b/i },
  { tag: "3d-animation", pattern: /\b(keyframe|mocap|nla|animation|retargeting)\b/i },
  { tag: "3d-materials", pattern: /\b(pbr|materials?|texturing|texture\s+baking|shaders?|bsdf|cel\s+shading|npr)\b/i },
  { tag: "3d-rendering", pattern: /\b(cycles|eevee|rendering|lighting|look-?dev|turntables?|compositor)\b/i },
  { tag: "3d-export", pattern: /\b(glb|gltf|fbx|usd|export\s+pipelines?|game\s+optimization|lod)\b/i },
  { tag: "3d-simulation", pattern: /\b(cloth\s+sim|rigid\s+bod|mantaflow|physics|hair\s+dynamics|weather\s+fx)\b/i },
  { tag: "git", pattern: /\b(git|github|pull\s+requests?|commits?|branches?|rebase|merge)\b/i },
  { tag: "security", pattern: /\b(security|owasp|vulnerabilit|pentest|secret\s+scan|prompt\s+injection|auth|oauth|jwt)\b/i },
  { tag: "mcp", pattern: /\b(mcp|model\s+context\s+protocol|mcp\s+app|mcp\s+server)\b/i },
  { tag: "plugin", pattern: /\b(plugins?|extensions?|marketplace|customizations?)\b/i },
  { tag: "skill-mgmt", pattern: /\b(skill\.md|agent\s+skills?|install\s+skills?|skill\s+finder)\b/i },
  { tag: "workflow", pattern: /\b(workflows?|pipelines?|orchestrat|automation|cron|scheduled)\b/i },
  { tag: "gemini", pattern: /\b(gemini|google-genai|@google\/genai|genie\s*4|live\s+api)\b/i },
  { tag: "video", pattern: /\b(video|ffmpeg|vse|sequencer|motion\s+tracking|text-to-video)\b/i },
  { tag: "audio", pattern: /\b(audio|tts|speech|voice|music|transcription)\b/i },
  { tag: "image", pattern: /\b(image\s+generation|svg|logos?|icons?|diagrams?|mermaid|charts?|visualization)\b/i },
  { tag: "pdf", pattern: /\b(pdf|docx|xlsx|pptx|spreadsheets?|presentations?)\b/i },
  { tag: "api", pattern: /\b(rest\s+api|graphql|webhooks?|websocket|http|endpoints?|sdk)\b/i },
  { tag: "performance", pattern: /\b(performance|optimization|optimize|profiling|latency|bundle\s+size|token\s+budget)\b/i },
  { tag: "ui-design", pattern: /\b(design\s+system|figma|canva|wireframe|html\s+widgets?|interactive\s+ui|ux)\b/i },
  { tag: "rules-lint", pattern: /\b(agents\.md|claude\.md|cursorrules|rule\s+conflicts?|contradictions?|lint)\b/i },
  { tag: "mobile", pattern: /\b(ios|android|react\s+native|flutter|swiftui|mobile)\b/i },
  { tag: "seo", pattern: /\b(seo|meta\s+tags?|sitemap|structured\s+data)\b/i },
  { tag: "code-review", pattern: /\b(code\s+review|refactor|refactoring|clean\s+code|architecture)\b/i },
];

const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "before", "being", "best", "between",
  "both", "build", "building", "by", "can", "check", "checks", "clear", "code", "common",
  "complete", "comprehensive", "config", "configure", "create", "creating", "current",
  "custom", "data", "default", "design", "detailed", "detect", "direct", "directly",
  "do", "does", "done", "each", "edit", "editing", "end", "ensure", "every", "example",
  "existing", "file", "files", "find", "first", "fix", "fixing", "flow", "for", "from",
  "full", "general", "generate", "generating", "get", "give", "good", "guide", "handle",
  "has", "have", "help", "helps", "high", "how", "if", "in", "include", "including", "info",
  "input", "inside", "inspect", "install", "installed", "into", "is", "it", "its", "just",
  "keep", "key", "large", "like", "list", "local", "locally", "make", "manage", "managing",
  "many", "may", "mode", "more", "most", "multi", "must", "need", "needs", "new", "no",
  "not", "now", "of", "off", "on", "one", "only", "open", "or", "other", "our", "out",
  "output", "over", "own", "page", "part", "path", "pattern", "patterns", "per", "plus",
  "practices", "project", "projects", "provide", "provides", "quick", "read", "real",
  "reference", "related", "report", "repo", "repos", "request", "requests", "required",
  "result", "results", "review", "right", "rule", "rules", "run", "running", "safe",
  "same", "scan", "scanning", "script", "scripts", "search", "see", "server", "set",
  "setup", "should", "show", "simple", "single", "skill", "skills", "so", "some", "source",
  "specific", "standard", "start", "state", "step", "steps", "structured", "style",
  "support", "system", "target", "task", "tasks", "text", "than", "that", "the", "their",
  "them", "then", "there", "these", "they", "this", "through", "time", "to", "tool",
  "tools", "top", "turn", "type", "types", "under", "unit", "up", "update", "use", "used",
  "user", "users", "uses", "using", "valid", "validate", "validation", "value", "verify",
  "version", "via", "view", "want", "wants", "way", "web", "well", "what", "when",
  "whenever", "where", "whether", "which", "while", "who", "why", "will", "with",
  "within", "without", "work", "working", "workspace", "write", "writing", "your",
  "antigravity", "claude", "cursor", "codex", "agent", "agents", "ai", "across", "all",
  "also", "always", "any", "app", "apps", "ask", "asks", "auto", "automatic", "based",
]);

/**
 * Extracts canonical domain trigger keywords plus salient technical terms from a skill's
 * name and frontmatter description (the exact metadata agents use for trigger routing).
 */
export function extractTriggerKeywords(name: string, description: string): string[] {
  const combined = `${name} ${description}`.trim();
  if (!combined) return [];

  const keywords = new Set<string>();

  for (const entry of CANONICAL_TRIGGER_PATTERNS) {
    if (entry.pattern.test(combined)) {
      keywords.add(entry.tag);
    }
  }

  // Also capture explicit technical terms from the skill name (hyphen/underscore segments)
  // and distinct technical keywords in description that aren't generic prose stopwords.
  const nameSegments = name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length >= 3 && !STOPWORDS.has(tok) && !/^\d+$/.test(tok));

  for (const seg of nameSegments) {
    if (!keywords.has(seg)) {
      // Avoid duplicating if a canonical synonym already covers it
      const mapped = CANONICAL_TRIGGER_PATTERNS.find((p) => p.pattern.test(seg));
      keywords.add(mapped ? mapped.tag : seg);
    }
  }

  // Extract explicit capitalized/technical domain tokens from description (e.g., Stripe, Shopify, GraphQL, WebRTC, Remix, Astro)
  const descTokens = description.match(/\b[A-Za-z][A-Za-z0-9.+-]{2,24}\b/g) ?? [];
  for (const rawTok of descTokens) {
    const clean = rawTok.toLowerCase().replace(/^\.+|\.+$/g, "");
    if (clean.length < 3 || STOPWORDS.has(clean) || /^\d+$/.test(clean)) continue;
    const mapped = CANONICAL_TRIGGER_PATTERNS.find((p) => p.pattern.test(clean));
    if (mapped) {
      keywords.add(mapped.tag);
      continue;
    }
    // Keep proper-noun / framework / acronym / hyphenated domain tokens (e.g. Stripe, WebRTC, ARKit, OpenGL, Mixamo, Remix)
    const isProperOrTech =
      /^[A-Z][a-z]+[A-Z]/.test(rawTok) || // CamelCase like SwiftUI, WebRTC, GraphQL, OpenGL
      /^[A-Z]{2,6}$/.test(rawTok) || // Acronyms like ORM, PBR, DOF, ARKit, EXR, VRM
      /[.+-]/.test(rawTok); // Dotted/hyphenated tech names like Next.js, Node.js, C++, ci-cd
    if (isProperOrTech) {
      keywords.add(clean);
    }
  }

  return Array.from(keywords).sort();
}

function formatDisplayPath(filePath: string, homeDir: string, workspaceDir?: string): string {
  const normalizedHome = path.resolve(homeDir);
  const normalizedFile = path.resolve(filePath);
  if (workspaceDir) {
    const normalizedWs = path.resolve(workspaceDir);
    if (normalizedFile.startsWith(normalizedWs + path.sep)) {
      return "./" + path.relative(normalizedWs, normalizedFile).split(path.sep).join("/");
    }
  }
  if (normalizedFile.startsWith(normalizedHome + path.sep)) {
    return "~/" + path.relative(normalizedHome, normalizedFile).split(path.sep).join("/");
  }
  return normalizedFile;
}

function safeReadDir(dirPath: string): fs.Dirent[] {
  try {
    if (!fs.existsSync(dirPath)) return [];
    return fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }
}

function safeIsFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function safeIsDir(dirPath: string): boolean {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function buildScannedFile(params: {
  filePath: string;
  kind: FileKind;
  source: AgentSource;
  sourceLabel: string;
  pluginName?: string;
  fallbackName: string;
  homeDir: string;
  workspaceDir?: string;
}): ScannedFileInternal | null {
  let rawContent: string;
  let byteSize: number;
  try {
    const stat = fs.statSync(params.filePath);
    if (!stat.isFile()) return null;
    byteSize = stat.size;
    rawContent = fs.readFileSync(params.filePath, "utf8");
  } catch {
    return null;
  }

  const normalizedPath = path.resolve(params.filePath);
  const { frontmatter, body } = parseFrontmatter(rawContent);
  const lines = rawContent.replace(/\r\n/g, "\n").split("\n");

  const headings: string[] = [];
  for (const line of body.split("\n")) {
    const m = /^#{1,3}\s+(.+)$/.exec(line.trim());
    if (m) headings.push(m[1].trim());
  }

  const hasFrontmatterName =
    typeof frontmatter.name === "string" && frontmatter.name.trim().length > 0;
  const hasFrontmatterDescription =
    typeof frontmatter.description === "string" && frontmatter.description.trim().length > 0;

  const name = hasFrontmatterName
    ? String(frontmatter.name).trim()
    : params.kind === "skill"
      ? params.fallbackName
      : path.basename(normalizedPath);

  let description = hasFrontmatterDescription ? String(frontmatter.description).trim() : "";
  if (!description && params.kind === "rule") {
    const firstSummary = body
      .split("\n\n")
      .map((p) => p.trim())
      .find((p) => p && !p.startsWith("#") && !p.startsWith("```") && !p.startsWith("<!--"));
    description = firstSummary ? firstSummary.replace(/\s+/g, " ").slice(0, 180) : "";
  }

  const wordCount = countWords(body);
  const totalWordCount = countWords(rawContent);
  const descriptionWordCount = countWords(description);
  const totalTokens = estimateTokens(rawContent);
  const bodyTokens = estimateTokens(body);

  // Determine whether this file is injected in full on every turn (always-on)
  let alwaysApply = false;
  let alwaysOnTokens = 0;

  if (params.kind === "skill") {
    alwaysApply = false;
    // Skill triggers: agent loads skill name, description, and location metadata on every turn
    const triggerText = `${name}: ${description}`.trim();
    alwaysOnTokens = estimateTokens(triggerText) + 12;
  } else {
    // Rule files (AGENTS.md, CLAUDE.md, .cursorrules, copilot-instructions.md, .cursor/rules/*.mdc)
    const isConditionalMdc =
      normalizedPath.endsWith(".mdc") &&
      frontmatter.alwaysApply === false &&
      (Boolean(frontmatter.globs) || hasFrontmatterDescription);

    if (isConditionalMdc) {
      alwaysApply = false;
      alwaysOnTokens = estimateTokens(`${name}: ${description}`) + 10;
    } else {
      alwaysApply = true;
      alwaysOnTokens = totalTokens;
    }
  }

  const triggerKeywords =
    params.kind === "skill" ? extractTriggerKeywords(name, description) : [];

  return {
    id: normalizedPath,
    name,
    hasFrontmatterName,
    description,
    hasFrontmatterDescription,
    kind: params.kind,
    source: params.source,
    sourceLabel: params.sourceLabel,
    pluginName: params.pluginName,
    filePath: normalizedPath,
    displayPath: formatDisplayPath(normalizedPath, params.homeDir, params.workspaceDir),
    dirPath: path.dirname(normalizedPath),
    wordCount,
    totalWordCount,
    descriptionWordCount,
    lineCount: lines.length,
    byteSize,
    alwaysOnTokens,
    bodyTokens,
    totalTokens,
    alwaysApply,
    triggerKeywords,
    headings: headings.slice(0, 20),
    issueCounts: { errors: 0, warnings: 0, info: 0 },
    rawContent,
    bodyMarkdown: body,
    frontmatter,
  };
}

/**
 * Scans all installed skills and rule files across Antigravity, Claude Code,
 * Cursor, Codex, and an optional project workspace directory.
 */
export function scanAgentFiles(options: ScanOptions = {}): ScannedFileInternal[] {
  const homeDir = path.resolve(options.homeDir ?? os.homedir());
  const workspaceDir = options.workspaceDir ? path.resolve(options.workspaceDir) : undefined;
  const results: ScannedFileInternal[] = [];
  const seenPaths = new Set<string>();

  const addFile = (params: {
    filePath: string;
    kind: FileKind;
    source: AgentSource;
    sourceLabel: string;
    pluginName?: string;
    fallbackName: string;
  }) => {
    const resolved = path.resolve(params.filePath);
    if (seenPaths.has(resolved)) return;
    if (!safeIsFile(resolved)) return;
    seenPaths.add(resolved);
    const entry = buildScannedFile({
      ...params,
      filePath: resolved,
      homeDir,
      workspaceDir,
    });
    if (entry) results.push(entry);
  };

  const scanSkillFolders = (
    skillsRoot: string,
    source: AgentSource,
    sourceLabel: string,
    pluginName?: string
  ) => {
    for (const entry of safeReadDir(skillsRoot)) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      if (entry.name.startsWith(".")) continue;
      const skillFile = path.join(skillsRoot, entry.name, "SKILL.md");
      addFile({
        filePath: skillFile,
        kind: "skill",
        source,
        sourceLabel,
        pluginName,
        fallbackName: entry.name,
      });
    }
  };

  // 1. Antigravity: ~/.gemini/config/skills/*/SKILL.md
  scanSkillFolders(
    path.join(homeDir, ".gemini", "config", "skills"),
    "antigravity",
    "Antigravity"
  );

  // 2. Antigravity Plugins: ~/.gemini/config/plugins/*/skills/*/SKILL.md & rules/AGENTS.md
  const pluginsRoot = path.join(homeDir, ".gemini", "config", "plugins");
  for (const pluginEntry of safeReadDir(pluginsRoot)) {
    if (!pluginEntry.isDirectory() && !pluginEntry.isSymbolicLink()) continue;
    if (pluginEntry.name.startsWith(".")) continue;
    const pluginDir = path.join(pluginsRoot, pluginEntry.name);
    const label = `Plugin (${pluginEntry.name})`;

    scanSkillFolders(
      path.join(pluginDir, "skills"),
      "antigravity-plugin",
      label,
      pluginEntry.name
    );

    const rulesDir = path.join(pluginDir, "rules");
    addFile({
      filePath: path.join(rulesDir, "AGENTS.md"),
      kind: "rule",
      source: "antigravity-plugin",
      sourceLabel: label,
      pluginName: pluginEntry.name,
      fallbackName: `${pluginEntry.name}/AGENTS.md`,
    });
    for (const ruleEntry of safeReadDir(rulesDir)) {
      if (ruleEntry.isFile() && ruleEntry.name.endsWith(".md") && ruleEntry.name !== "AGENTS.md") {
        addFile({
          filePath: path.join(rulesDir, ruleEntry.name),
          kind: "rule",
          source: "antigravity-plugin",
          sourceLabel: label,
          pluginName: pluginEntry.name,
          fallbackName: `${pluginEntry.name}/${ruleEntry.name}`,
        });
      }
    }
  }

  // 3. Claude Code: ~/.claude/skills/*/SKILL.md & ~/.claude/CLAUDE.md
  scanSkillFolders(path.join(homeDir, ".claude", "skills"), "claude", "Claude Code");
  addFile({
    filePath: path.join(homeDir, ".claude", "CLAUDE.md"),
    kind: "rule",
    source: "claude",
    sourceLabel: "Claude Code",
    fallbackName: "CLAUDE.md",
  });

  // 4. Cursor: ~/.cursor/skills/*/SKILL.md
  scanSkillFolders(path.join(homeDir, ".cursor", "skills"), "cursor", "Cursor");

  // 5. Codex: ~/.codex/skills/*/SKILL.md
  scanSkillFolders(path.join(homeDir, ".codex", "skills"), "codex", "Codex");

  // 6. Workspace Rules & Project-Local Skills
  if (workspaceDir && safeIsDir(workspaceDir)) {
    const workspaceRuleFiles = [
      { rel: "AGENTS.md", fallback: "AGENTS.md" },
      { rel: "CLAUDE.md", fallback: "CLAUDE.md" },
      { rel: ".cursorrules", fallback: ".cursorrules" },
      { rel: path.join(".github", "copilot-instructions.md"), fallback: "copilot-instructions.md" },
    ];

    for (const rf of workspaceRuleFiles) {
      addFile({
        filePath: path.join(workspaceDir, rf.rel),
        kind: "rule",
        source: "workspace",
        sourceLabel: "Workspace",
        fallbackName: rf.fallback,
      });
    }

    const cursorRulesDir = path.join(workspaceDir, ".cursor", "rules");
    for (const entry of safeReadDir(cursorRulesDir)) {
      if (entry.isFile() && entry.name.endsWith(".mdc")) {
        addFile({
          filePath: path.join(cursorRulesDir, entry.name),
          kind: "rule",
          source: "workspace",
          sourceLabel: "Workspace",
          fallbackName: entry.name,
        });
      }
    }

    scanSkillFolders(
      path.join(workspaceDir, ".agents", "skills"),
      "workspace",
      "Workspace"
    );
  }

  // Stable sort: workspace first, then rules, then skills alphabetically
  const sourceOrder: Record<AgentSource, number> = {
    workspace: 0,
    antigravity: 1,
    "antigravity-plugin": 2,
    claude: 3,
    cursor: 4,
    codex: 5,
  };

  results.sort((a, b) => {
    if (sourceOrder[a.source] !== sourceOrder[b.source]) {
      return sourceOrder[a.source] - sourceOrder[b.source];
    }
    if (a.kind !== b.kind) return a.kind === "rule" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return results;
}

/**
 * Lists companion files inside a skill directory (scripts, references, templates, etc.).
 */
export function listCompanionFiles(dirPath: string, selfFilePath: string): string[] {
  const out: string[] = [];
  const normalizedSelf = path.resolve(selfFilePath);

  const walk = (current: string, depth: number) => {
    if (depth > 3 || out.length >= 50) return;
    for (const entry of safeReadDir(current)) {
      if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "dist") {
        continue;
      }
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && path.resolve(full) !== normalizedSelf) {
        out.push(path.relative(dirPath, full).split(path.sep).join("/"));
      }
    }
  };

  walk(dirPath, 0);
  return out.sort();
}

export function toFileSummary(file: ScannedFileInternal): ScannedFileSummary {
  const { rawContent: _raw, bodyMarkdown: _body, frontmatter: _fm, ...summary } = file;
  return summary;
}
