export type AgentSource =
  | "antigravity"
  | "antigravity-plugin"
  | "claude"
  | "cursor"
  | "codex"
  | "workspace";

export type FileKind = "skill" | "rule";

export type Severity = "error" | "warning" | "info";

export type DiagnosticCategory =
  | "contradiction"
  | "trigger-collision"
  | "duplicate-name"
  | "context-bloat"
  | "dormant-skill"
  | "broken-reference"
  | "security";

export type HealthGrade = "A" | "B" | "C" | "D" | "F";

export type DashboardTab = "diagnostics" | "collisions" | "budget" | "usage" | "files";

export interface ScannedFileSummary {
  id: string;
  name: string;
  hasFrontmatterName: boolean;
  description: string;
  hasFrontmatterDescription: boolean;
  kind: FileKind;
  source: AgentSource;
  sourceLabel: string;
  pluginName?: string;
  filePath: string;
  displayPath: string;
  dirPath: string;
  wordCount: number;
  totalWordCount: number;
  descriptionWordCount: number;
  lineCount: number;
  byteSize: number;
  alwaysOnTokens: number;
  bodyTokens: number;
  totalTokens: number;
  alwaysApply: boolean;
  triggerKeywords: string[];
  headings: string[];
  issueCounts: {
    errors: number;
    warnings: number;
    info: number;
  };
}

export interface EvidenceLocation {
  filePath: string;
  displayPath: string;
  fileName: string;
  source: AgentSource;
  sourceLabel: string;
  line: number;
  snippet: string;
  stance?: string;
}

export interface DiagnosticIssue {
  id: string;
  category: DiagnosticCategory;
  severity: Severity;
  title: string;
  message: string;
  recommendation: string;
  ruleKey?: string;
  locations: EvidenceLocation[];
  metrics?: Record<string, string | number>;
}

export interface CollisionSkillRef {
  id: string;
  name: string;
  source: AgentSource;
  sourceLabel: string;
  displayPath: string;
  filePath: string;
  description: string;
  keywordCount: number;
}

export interface TriggerCollisionPair {
  id: string;
  skillA: CollisionSkillRef;
  skillB: CollisionSkillRef;
  sharedKeywords: string[];
  jaccardScore: number;
  overlapRatio: number;
  severity: Severity;
  recommendation: string;
}

export interface TokenBudgetEntry {
  id: string;
  name: string;
  kind: FileKind;
  source: AgentSource;
  sourceLabel: string;
  displayPath: string;
  filePath: string;
  tokens: number;
  words: number;
}

export interface SourceBudgetBreakdown {
  count: number;
  skillCount: number;
  ruleCount: number;
  alwaysOnTokens: number;
  bodyTokens: number;
}

export interface TokenBudgetSummary {
  alwaysOnTokens: number;
  alwaysOnSkillTriggerTokens: number;
  alwaysOnRuleTokens: number;
  onDemandSkillBodyTokens: number;
  heaviestAlwaysOn: TokenBudgetEntry[];
  heaviestBodies: TokenBudgetEntry[];
  bySource: Record<AgentSource, SourceBudgetBreakdown>;
}

export interface SkillUsageEntry {
  id: string;
  name: string;
  source: AgentSource;
  sourceLabel: string;
  displayPath: string;
  filePath: string;
  alwaysOnTokens: number;
  invocations: number;
  lastUsedAt: string | null;
  dormant: boolean;
}

export interface SkillUsageSummary {
  sessionsScanned: number;
  sessionsByAgent: {
    antigravity: number;
    claude: number;
    codex: number;
  };
  activeSkillCount: number;
  dormantSkillCount: number;
  dormantAlwaysOnTokens: number;
  entries: SkillUsageEntry[];
}

export interface DiagnosisSummaryCounts {
  totalFiles: number;
  totalSkills: number;
  totalRules: number;
  errors: number;
  warnings: number;
  info: number;
  contradictions: number;
  triggerCollisions: number;
  duplicateNames: number;
  bloatIssues: number;
  dormantSkills: number;
  brokenReferences: number;
  securityIssues: number;
}

export interface DiagnosisReport {
  scannedAt: string;
  workspaceDir: string | null;
  initialTab?: DashboardTab;
  healthScore: number;
  grade: HealthGrade;
  summary: DiagnosisSummaryCounts;
  tokenBudget: TokenBudgetSummary;
  usageSummary: SkillUsageSummary;
  diagnostics: DiagnosticIssue[];
  collisions: TriggerCollisionPair[];
  files: ScannedFileSummary[];
}

export interface LocalReferenceCheck {
  raw: string;
  resolvedPath: string;
  exists: boolean;
  line: number;
}

export interface FileInspectionResult {
  file: ScannedFileSummary;
  content: string;
  frontmatter: Record<string, unknown>;
  diagnostics: DiagnosticIssue[];
  collisions: TriggerCollisionPair[];
  localReferences: LocalReferenceCheck[];
  companionFiles: string[];
}
