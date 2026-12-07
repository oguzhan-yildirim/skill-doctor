import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  FileSearch,
  FolderSearch,
  GitCompareArrows,
  Info,
  Lightbulb,
  Loader2,
  Play,
  Search,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import type {
  AgentSource,
  DashboardTab,
  DiagnosisReport,
  DiagnosticCategory,
  DiagnosticIssue,
  FileInspectionResult,
  FileKind,
  Severity,
} from "../shared/types.js";
import { FileInspectorDrawer } from "./components/FileInspectorDrawer.js";

const CATEGORY_LABELS: Record<DiagnosticCategory, string> = {
  contradiction: "Contradictions",
  "trigger-collision": "Trigger Collisions",
  "duplicate-name": "Duplicate Names",
  "broken-reference": "Broken Refs",
  "context-bloat": "Context Bloat",
  "dormant-skill": "Unused Skills",
  security: "Security Hygiene",
};

const SOURCE_LABELS: Record<AgentSource, string> = {
  workspace: "Workspace",
  antigravity: "Antigravity",
  "antigravity-plugin": "Plugins",
  claude: "Claude Code",
  cursor: "Cursor",
  codex: "Codex",
};

const BrandLogo: React.FC = () => (
  <svg
    className="sd-brand-icon"
    viewBox="0 0 256 256"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <defs>
      <linearGradient id="sd-ui-bg" x1="26" y1="26" x2="230" y2="230" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#0F172A" />
        <stop offset="100%" stopColor="#09151C" />
      </linearGradient>
      <linearGradient id="sd-ui-b" x1="26" y1="26" x2="230" y2="230" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#34D399" />
        <stop offset="100%" stopColor="#0EA5E9" />
      </linearGradient>
    </defs>
    <rect x="12" y="12" width="232" height="232" rx="52" fill="url(#sd-ui-bg)" stroke="url(#sd-ui-b)" strokeWidth="10" />
    <path
      d="M128 52 L190 76 V128 C190 168 162 194 128 206 C94 194 66 168 66 128 V76 L128 52 Z"
      fill="#10B981"
      fillOpacity="0.16"
      stroke="url(#sd-ui-b)"
      strokeWidth="8"
      strokeLinejoin="round"
    />
    <path
      d="M62 136 H94 L108 110 L124 160 L141 96 L156 136 H194"
      fill="none"
      stroke="#6EE7B7"
      strokeWidth="12"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const AppView: React.FC = () => {
  const [report, setReport] = useState<DiagnosisReport | null>(null);
  const [activeTab, setActiveTab] = useState<DashboardTab>("diagnostics");
  const [workspaceInput, setWorkspaceInput] = useState("");
  const [loading, setLoading] = useState(true);
  const [bannerError, setBannerError] = useState<string | null>(null);

  // Diagnostics filters
  const [severityFilter, setSeverityFilter] = useState<Severity | "all">("all");
  const [categoryFilter, setCategoryFilter] = useState<DiagnosticCategory | "all">("all");

  // Token budget mode
  const [budgetMode, setBudgetMode] = useState<"always-on" | "body">("always-on");

  // Usage tab filter
  const [usageFilter, setUsageFilter] = useState<"dormant" | "active" | "all">("dormant");

  // All Files filters
  const [fileQuery, setFileQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<AgentSource | "all">("all");
  const [kindFilter, setKindFilter] = useState<FileKind | "all">("all");

  // File Inspector Drawer
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [inspection, setInspection] = useState<FileInspectionResult | null>(null);

  const receivedInitialRef = useRef(false);

  const hydrateReport = useCallback((next: DiagnosisReport) => {
    receivedInitialRef.current = true;
    setReport(next);
    if (next.workspaceDir) {
      setWorkspaceInput(next.workspaceDir);
    }
    if (next.initialTab) {
      setActiveTab(next.initialTab);
    }
    setBannerError(null);
    setLoading(false);
  }, []);

  const { app, isConnected, error: connectError } = useApp({
    appInfo: { name: "Skill Doctor", version: "1.1.0" },
    capabilities: {},
    onAppCreated: (createdApp) => {
      createdApp.ontoolinput = (params) => {
        setLoading(true);
        const args = params.arguments as Record<string, unknown> | undefined;
        if (typeof args?.workspaceDir === "string") {
          setWorkspaceInput(args.workspaceDir);
        }
      };
      createdApp.ontoolresult = (result) => {
        const sc = result.structuredContent as unknown as DiagnosisReport | undefined;
        if (sc && typeof sc.healthScore === "number" && Array.isArray(sc.files)) {
          hydrateReport(sc);
        } else {
          setLoading(false);
        }
      };
      createdApp.ontoolcancelled = () => {
        setLoading(false);
      };
    },
  });

  useHostStyles(app, app?.getHostContext());

  const callTool = useCallback(
    async <T,>(name: string, args: Record<string, unknown>): Promise<T> => {
      if (!app) throw new Error("Not connected to MCP host");
      const res = await app.callServerTool({ name, arguments: args });
      if (res.isError) {
        const errText =
          res.content?.find((c) => c.type === "text")?.text || `Tool ${name} failed`;
        throw new Error(errText);
      }
      return res.structuredContent as unknown as T;
    },
    [app]
  );

  const runDiagnosis = useCallback(
    async (wsOverride?: string) => {
      if (!app) return;
      const ws = (wsOverride !== undefined ? wsOverride : workspaceInput).trim();
      setLoading(true);
      setBannerError(null);
      try {
        const next = await callTool<DiagnosisReport>("app_diagnose", {
          workspaceDir: ws || undefined,
        });
        hydrateReport(next);
      } catch (err) {
        setBannerError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      }
    },
    [app, workspaceInput, callTool, hydrateReport]
  );

  const openFileInspector = useCallback(
    async (filePath: string) => {
      if (!app) return;
      setDrawerOpen(true);
      setInspectLoading(true);
      setInspectError(null);
      setInspection(null);
      try {
        const res = await callTool<FileInspectionResult>("app_inspect_file", {
          filePath,
          workspaceDir: report?.workspaceDir ?? (workspaceInput.trim() || undefined),
        });
        setInspection(res);
      } catch (err) {
        setInspectError(err instanceof Error ? err.message : String(err));
      } finally {
        setInspectLoading(false);
      }
    },
    [app, callTool, report?.workspaceDir, workspaceInput]
  );

  // Auto-run initial diagnosis if host mounted the app directly without pushing ontoolresult
  useEffect(() => {
    if (!isConnected || !app) return;
    const timer = window.setTimeout(() => {
      if (!receivedInitialRef.current) {
        void runDiagnosis("");
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [isConnected, app, runDiagnosis]);

  const filteredDiagnostics = useMemo(() => {
    if (!report) return [];
    return report.diagnostics.filter((d) => {
      if (severityFilter !== "all" && d.severity !== severityFilter) return false;
      if (categoryFilter !== "all" && d.category !== categoryFilter) return false;
      return true;
    });
  }, [report, severityFilter, categoryFilter]);

  const groupedDiagnostics = useMemo(() => {
    const groups: Record<Severity, DiagnosticIssue[]> = {
      error: [],
      warning: [],
      info: [],
    };
    for (const d of filteredDiagnostics) {
      groups[d.severity].push(d);
    }
    return groups;
  }, [filteredDiagnostics]);

  const filteredFiles = useMemo(() => {
    if (!report) return [];
    const q = fileQuery.trim().toLowerCase();
    return report.files.filter((f) => {
      if (sourceFilter !== "all" && f.source !== sourceFilter) return false;
      if (kindFilter !== "all" && f.kind !== kindFilter) return false;
      if (!q) return true;
      return (
        f.name.toLowerCase().includes(q) ||
        f.displayPath.toLowerCase().includes(q) ||
        f.description.toLowerCase().includes(q) ||
        f.sourceLabel.toLowerCase().includes(q) ||
        f.triggerKeywords.some((k) => k.toLowerCase().includes(q))
      );
    });
  }, [report, fileQuery, sourceFilter, kindFilter]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runDiagnosis();
  };

  const budgetBars = useMemo(() => {
    if (!report) return [];
    return budgetMode === "always-on"
      ? report.tokenBudget.heaviestAlwaysOn
      : report.tokenBudget.heaviestBodies;
  }, [report, budgetMode]);

  const maxBarTokens = budgetBars.length > 0 ? budgetBars[0].tokens : 1;

  return (
    <div className="sd-shell">
      <header className="sd-header">
        <div className="sd-header-top">
          <div className="sd-brand">
            <BrandLogo />
            <div>
              <h1 className="sd-brand-title">
                Skill Doctor
                {report && (
                  <span className="sd-badge sd-badge-ok" style={{ fontSize: 10 }}>
                    {report.summary.totalFiles} files
                  </span>
                )}
              </h1>
              <p className="sd-brand-sub">
                Cross-agent skill &amp; rule diagnostics · Antigravity, Claude, Cursor &amp; Codex
              </p>
            </div>
          </div>
        </div>

        <form className="sd-scan-form" onSubmit={handleSubmit}>
          <div className="sd-input-wrap">
            <FolderSearch size={14} className="sd-input-icon" />
            <input
              type="text"
              className="sd-input"
              placeholder="Optional workspace directory path (e.g. /path/to/repo)…"
              value={workspaceInput}
              onChange={(e) => setWorkspaceInput(e.target.value)}
            />
            {workspaceInput && (
              <button
                type="button"
                className="sd-input-clear"
                onClick={() => {
                  setWorkspaceInput("");
                  void runDiagnosis("");
                }}
                title="Clear workspace path"
              >
                <X size={13} />
              </button>
            )}
          </div>
          <button
            type="submit"
            className="sd-btn sd-btn-primary"
            disabled={loading || !isConnected}
          >
            {loading ? <Loader2 size={14} className="sd-spin" /> : <Play size={13} />}
            Run Diagnosis
          </button>
        </form>
      </header>

      {/* KPI Cards */}
      {report && (
        <section className="sd-kpi-grid" aria-label="Health Summary">
          <div className="sd-kpi">
            <div className={`sd-grade-badge sd-grade-${report.grade}`}>{report.grade}</div>
            <div className="sd-kpi-meta">
              <span className="sd-kpi-label">Health Score</span>
              <span className="sd-kpi-value">{report.healthScore}/100</span>
              <span className="sd-kpi-sub">
                {report.grade === "A"
                  ? "Excellent hygiene"
                  : report.grade === "B"
                    ? "Minor tuning needed"
                    : "Attention needed"}
              </span>
            </div>
          </div>

          <div className="sd-kpi">
            <div className="sd-kpi-meta">
              <span className="sd-kpi-label">Skills &amp; Rules</span>
              <span className="sd-kpi-value">{report.summary.totalFiles}</span>
              <span className="sd-kpi-sub">
                {report.summary.totalSkills} skills · {report.summary.totalRules} rules
              </span>
            </div>
          </div>

          <div className="sd-kpi">
            <div className="sd-kpi-meta">
              <span className="sd-kpi-label">Always-On Budget</span>
              <span className="sd-kpi-value">
                ~{report.tokenBudget.alwaysOnTokens.toLocaleString()}
              </span>
              <span className="sd-kpi-sub">tokens loaded every turn</span>
            </div>
          </div>

          <div className="sd-kpi">
            <div className="sd-kpi-meta">
              <span className="sd-kpi-label">Errors</span>
              <span
                className="sd-kpi-value"
                style={{
                  color: report.summary.errors > 0 ? "var(--sd-err-text)" : "var(--sd-ok-text)",
                }}
              >
                {report.summary.errors}
              </span>
              <span className="sd-kpi-sub">
                {report.summary.contradictions} conflicts · {report.summary.brokenReferences} broken refs
              </span>
            </div>
          </div>

          <div className="sd-kpi">
            <div className="sd-kpi-meta">
              <span className="sd-kpi-label">Warnings</span>
              <span
                className="sd-kpi-value"
                style={{
                  color: report.summary.warnings > 0 ? "var(--sd-warn-text)" : "var(--sd-ok-text)",
                }}
              >
                {report.summary.warnings}
              </span>
              <span className="sd-kpi-sub">
                {report.summary.triggerCollisions} collisions · {report.summary.bloatIssues} bloat
              </span>
            </div>
          </div>
        </section>
      )}

      {/* Navigation Tabs */}
      <nav className="sd-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "diagnostics"}
          className={`sd-tab ${activeTab === "diagnostics" ? "active" : ""}`}
          onClick={() => setActiveTab("diagnostics")}
        >
          <ShieldAlert size={14} />
          Diagnostics
          <span className="sd-tab-count">{report?.diagnostics.length ?? 0}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "collisions"}
          className={`sd-tab ${activeTab === "collisions" ? "active" : ""}`}
          onClick={() => setActiveTab("collisions")}
        >
          <GitCompareArrows size={14} />
          Trigger Collisions
          <span className="sd-tab-count">{report?.collisions.length ?? 0}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "budget"}
          className={`sd-tab ${activeTab === "budget" ? "active" : ""}`}
          onClick={() => setActiveTab("budget")}
        >
          <BarChart3 size={14} />
          Token Budget
          <span className="sd-tab-count">
            {report ? `${Math.round(report.tokenBudget.alwaysOnTokens / 100) / 10}k` : "—"}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "usage"}
          className={`sd-tab ${activeTab === "usage" ? "active" : ""}`}
          onClick={() => setActiveTab("usage")}
        >
          <Activity size={14} />
          Unused &amp; Usage
          <span className="sd-tab-count">
            {report ? report.usageSummary.dormantSkillCount : 0}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "files"}
          className={`sd-tab ${activeTab === "files" ? "active" : ""}`}
          onClick={() => setActiveTab("files")}
        >
          <FileSearch size={14} />
          All Files
          <span className="sd-tab-count">{report?.files.length ?? 0}</span>
        </button>
      </nav>

      {/* Main Content */}
      <main className="sd-main">
        {(bannerError || connectError) && (
          <div className="sd-banner-error">
            <AlertCircle size={15} />
            <span>{bannerError || connectError?.message}</span>
          </div>
        )}

        {loading && !report && (
          <div className="sd-empty">
            <Loader2 size={24} className="sd-spin" color="var(--sd-accent)" />
            <h3>Running Skill Doctor checkup…</h3>
            <p>
              Scanning Antigravity, plugins, Claude Code, Cursor, Codex, and workspace instruction
              files.
            </p>
          </div>
        )}

        {/* TAB 1: DIAGNOSTICS */}
        {report && activeTab === "diagnostics" && (
          <>
            <div className="sd-filter-bar">
              <div className="sd-pill-group">
                {(["all", "error", "warning", "info"] as const).map((sev) => (
                  <button
                    key={sev}
                    type="button"
                    className={`sd-pill ${severityFilter === sev ? "active" : ""}`}
                    onClick={() => setSeverityFilter(sev)}
                  >
                    {sev === "all"
                      ? `All (${report.diagnostics.length})`
                      : sev === "error"
                        ? `Errors (${report.summary.errors})`
                        : sev === "warning"
                          ? `Warnings (${report.summary.warnings})`
                          : `Info (${report.summary.info})`}
                  </button>
                ))}
              </div>

              <div className="sd-pill-group">
                <button
                  type="button"
                  className={`sd-pill ${categoryFilter === "all" ? "active" : ""}`}
                  onClick={() => setCategoryFilter("all")}
                >
                  All Checks
                </button>
                {(Object.keys(CATEGORY_LABELS) as DiagnosticCategory[]).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={`sd-pill ${categoryFilter === cat ? "active" : ""}`}
                    onClick={() => setCategoryFilter(cat)}
                  >
                    {CATEGORY_LABELS[cat]}
                  </button>
                ))}
              </div>
            </div>

            {filteredDiagnostics.length === 0 ? (
              <div className="sd-empty">
                <CheckCircle2 size={28} color="var(--sd-ok-text)" />
                <h3>All clear!</h3>
                <p>
                  {report.diagnostics.length === 0
                    ? "No contradictions, duplicate names, broken references, bloat, or security issues were detected."
                    : "No diagnostics match the active severity/category filter."}
                </p>
              </div>
            ) : (
              (["error", "warning", "info"] as Severity[]).map((sev) => {
                const items = groupedDiagnostics[sev];
                if (items.length === 0) return null;
                return (
                  <section key={sev}>
                    <h2 className="sd-section-title">
                      {sev === "error" ? (
                        <AlertCircle size={13} color="var(--sd-err-text)" />
                      ) : sev === "warning" ? (
                        <AlertTriangle size={13} color="var(--sd-warn-text)" />
                      ) : (
                        <Info size={13} color="var(--sd-info-text)" />
                      )}
                      {sev === "error"
                        ? `Errors (${items.length})`
                        : sev === "warning"
                          ? `Warnings (${items.length})`
                          : `Info (${items.length})`}
                    </h2>
                    <div className="sd-issue-list">
                      {items.map((issue) => (
                        <article key={issue.id} className={`sd-issue-card sev-${issue.severity}`}>
                          <div className="sd-issue-head">
                            <div className="sd-issue-title-row">
                              <span className={`sd-badge sd-badge-${issue.severity}`}>
                                {issue.severity.toUpperCase()}
                              </span>
                              <span className="sd-badge sd-badge-neutral">
                                {CATEGORY_LABELS[issue.category]}
                              </span>
                              <h3 className="sd-issue-title">{issue.title}</h3>
                            </div>
                          </div>

                          <p className="sd-issue-msg">{issue.message}</p>

                          {issue.locations.length > 0 && (
                            <div className="sd-locations">
                              {issue.locations.map((loc, idx) => (
                                <div key={`${loc.filePath}-${loc.line}-${idx}`} className="sd-loc-row">
                                  <div className="sd-loc-top">
                                    <button
                                      type="button"
                                      className="sd-file-link"
                                      onClick={() => void openFileInspector(loc.filePath)}
                                    >
                                      {loc.displayPath}:{loc.line}
                                    </button>
                                    <div style={{ display: "flex", gap: 5, alignItems: "center" }}>
                                      {loc.stance && (
                                        <span className="sd-badge sd-badge-warning">
                                          stance: {loc.stance}
                                        </span>
                                      )}
                                      <span className="sd-badge sd-badge-neutral">
                                        {loc.sourceLabel}
                                      </span>
                                    </div>
                                  </div>
                                  {loc.snippet && <div className="sd-snippet">{loc.snippet}</div>}
                                </div>
                              ))}
                            </div>
                          )}

                          <div className="sd-fix-box">
                            <Lightbulb size={14} className="sd-fix-icon" />
                            <span>
                              <strong>Recommendation:</strong> {issue.recommendation}
                            </span>
                          </div>
                        </article>
                      ))}
                    </div>
                  </section>
                );
              })
            )}
          </>
        )}

        {/* TAB 2: TRIGGER COLLISIONS */}
        {report && activeTab === "collisions" && (
          <>
            {report.collisions.length === 0 ? (
              <div className="sd-empty">
                <Sparkles size={26} color="var(--sd-ok-text)" />
                <h3>No trigger collisions detected</h3>
                <p>
                  Every installed skill has distinct trigger keywords with low routing ambiguity.
                </p>
              </div>
            ) : (
              <div className="sd-collision-list">
                {report.collisions.map((pair) => {
                  const jaccardPct = Math.round(pair.jaccardScore * 100);
                  const overlapPct = Math.round(pair.overlapRatio * 100);
                  return (
                    <article key={pair.id} className="sd-collision-card">
                      <div className="sd-issue-head">
                        <div className="sd-issue-title-row">
                          <span className={`sd-badge sd-badge-${pair.severity}`}>
                            {pair.severity === "error" ? "HIGH COLLISION" : "OVERLAP"}
                          </span>
                          <span className="sd-badge sd-badge-neutral">
                            Jaccard {jaccardPct}%
                          </span>
                          <span className="sd-badge sd-badge-neutral">
                            Overlap {overlapPct}%
                          </span>
                        </div>
                        <span style={{ fontSize: 11, color: "var(--sd-text-muted)" }}>
                          {pair.sharedKeywords.length} shared trigger keywords
                        </span>
                      </div>

                      <div className="sd-collision-pair">
                        <div className="sd-skill-box">
                          <div className="sd-skill-box-name">
                            <button
                              type="button"
                              className="sd-file-link"
                              onClick={() => void openFileInspector(pair.skillA.filePath)}
                            >
                              {pair.skillA.name}
                            </button>
                            <span className="sd-badge sd-badge-neutral">
                              {pair.skillA.sourceLabel}
                            </span>
                          </div>
                          <span className="sd-mono-path">{pair.skillA.displayPath}</span>
                        </div>

                        <div className="sd-collision-vs">
                          <GitCompareArrows size={16} />
                          <span>{jaccardPct}%</span>
                        </div>

                        <div className="sd-skill-box">
                          <div className="sd-skill-box-name">
                            <button
                              type="button"
                              className="sd-file-link"
                              onClick={() => void openFileInspector(pair.skillB.filePath)}
                            >
                              {pair.skillB.name}
                            </button>
                            <span className="sd-badge sd-badge-neutral">
                              {pair.skillB.sourceLabel}
                            </span>
                          </div>
                          <span className="sd-mono-path">{pair.skillB.displayPath}</span>
                        </div>
                      </div>

                      <div className="sd-score-bar-track">
                        <div
                          className={`sd-score-bar-fill ${jaccardPct >= 55 ? "high" : ""}`}
                          style={{ width: `${Math.min(100, Math.max(8, jaccardPct))}%` }}
                        />
                      </div>

                      <div className="sd-keyword-row">
                        <span style={{ fontSize: 11, color: "var(--sd-text-muted)" }}>
                          Competing triggers:
                        </span>
                        {pair.sharedKeywords.map((kw) => (
                          <span key={kw} className="sd-keyword-chip">
                            {kw}
                          </span>
                        ))}
                      </div>

                      <div className="sd-fix-box">
                        <Lightbulb size={14} className="sd-fix-icon" />
                        <span>{pair.recommendation}</span>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </>
        )}

        {/* TAB 3: TOKEN BUDGET */}
        {report && activeTab === "budget" && (
          <>
            <div className="sd-budget-summary">
              <div className="sd-budget-card">
                <span className="sd-kpi-label">Total Always-On (Every Turn)</span>
                <span className="sd-kpi-value" style={{ color: "var(--sd-accent-text)" }}>
                  ~{report.tokenBudget.alwaysOnTokens.toLocaleString()} tok
                </span>
                <span className="sd-kpi-sub">Injected into system prompt before turn 1</span>
              </div>
              <div className="sd-budget-card">
                <span className="sd-kpi-label">Skill Trigger Descriptions</span>
                <span className="sd-kpi-value">
                  ~{report.tokenBudget.alwaysOnSkillTriggerTokens.toLocaleString()} tok
                </span>
                <span className="sd-kpi-sub">
                  Across {report.summary.totalSkills} installed skills
                </span>
              </div>
              <div className="sd-budget-card">
                <span className="sd-kpi-label">Always-On Rule Files</span>
                <span className="sd-kpi-value">
                  ~{report.tokenBudget.alwaysOnRuleTokens.toLocaleString()} tok
                </span>
                <span className="sd-kpi-sub">
                  Across {report.summary.totalRules} rule files
                </span>
              </div>
              <div className="sd-budget-card">
                <span className="sd-kpi-label">On-Demand Skill Bodies</span>
                <span className="sd-kpi-value">
                  ~{report.tokenBudget.onDemandSkillBodyTokens.toLocaleString()} tok
                </span>
                <span className="sd-kpi-sub">Loaded only when a skill activates</span>
              </div>
            </div>

            <section>
              <h2 className="sd-section-title">
                <Activity size={13} /> Footprint by Agent Source
              </h2>
              <div className="sd-source-grid">
                {(Object.keys(SOURCE_LABELS) as AgentSource[]).map((src) => {
                  const b = report.tokenBudget.bySource[src];
                  if (b.count === 0) return null;
                  return (
                    <div key={src} className="sd-source-tile">
                      <strong style={{ fontSize: 12 }}>{SOURCE_LABELS[src]}</strong>
                      <span style={{ fontSize: 11, color: "var(--sd-text-muted)" }}>
                        {b.skillCount} skills · {b.ruleCount} rules
                      </span>
                      <span
                        style={{
                          fontFamily: "var(--sd-mono)",
                          fontSize: 11.5,
                          color: "var(--sd-accent-text)",
                          marginTop: 2,
                        }}
                      >
                        ~{b.alwaysOnTokens.toLocaleString()} always-on tok
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>

            <section>
              <div className="sd-filter-bar" style={{ marginBottom: 8 }}>
                <h2 className="sd-section-title" style={{ margin: 0 }}>
                  <BarChart3 size={13} /> Heaviest Skills &amp; Rules (click to inspect)
                </h2>
                <div className="sd-pill-group">
                  <button
                    type="button"
                    className={`sd-pill ${budgetMode === "always-on" ? "active" : ""}`}
                    onClick={() => setBudgetMode("always-on")}
                  >
                    Always-On / Turn
                  </button>
                  <button
                    type="button"
                    className={`sd-pill ${budgetMode === "body" ? "active" : ""}`}
                    onClick={() => setBudgetMode("body")}
                  >
                    Full File Size
                  </button>
                </div>
              </div>

              {budgetBars.length === 0 ? (
                <div className="sd-empty">
                  <p>No files scanned yet.</p>
                </div>
              ) : (
                <div className="sd-bar-list">
                  {budgetBars.map((entry) => {
                    const pct = Math.max(4, Math.round((entry.tokens / maxBarTokens) * 100));
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        className="sd-bar-item"
                        onClick={() => void openFileInspector(entry.filePath)}
                      >
                        <div className="sd-bar-top">
                          <span className="sd-bar-name">
                            <span className="sd-badge sd-badge-neutral">
                              {entry.kind === "skill" ? "SKILL" : "RULE"}
                            </span>
                            {entry.name}
                          </span>
                          <span className="sd-bar-tokens">
                            ~{entry.tokens.toLocaleString()} tok
                          </span>
                        </div>
                        <div className="sd-bar-track">
                          <div
                            className={`sd-bar-fill ${entry.kind === "rule" ? "rule" : ""}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <div className="sd-bar-sub">
                          <span>{entry.displayPath}</span>
                          <span>
                            {entry.sourceLabel} · {entry.words.toLocaleString()}w
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}

        {/* TAB 4: UNUSED & USAGE */}
        {report && activeTab === "usage" && (
          <>
            <section className="sd-source-grid">
              <div className="sd-source-tile">
                <strong style={{ fontSize: 12 }}>Sessions Scanned</strong>
                <span style={{ fontFamily: "var(--sd-mono)", fontSize: 18, fontWeight: 700 }}>
                  {report.usageSummary.sessionsScanned}
                </span>
                <span style={{ fontSize: 11, color: "var(--sd-text-muted)" }}>
                  Agy {report.usageSummary.sessionsByAgent.antigravity} · Claude{" "}
                  {report.usageSummary.sessionsByAgent.claude} · Codex{" "}
                  {report.usageSummary.sessionsByAgent.codex}
                </span>
              </div>
              <div className="sd-source-tile">
                <strong style={{ fontSize: 12 }}>Active Skills</strong>
                <span
                  style={{
                    fontFamily: "var(--sd-mono)",
                    fontSize: 18,
                    fontWeight: 700,
                    color: "var(--sd-ok-text)",
                  }}
                >
                  {report.usageSummary.activeSkillCount}
                </span>
                <span style={{ fontSize: 11, color: "var(--sd-text-muted)" }}>
                  Invoked in recent sessions
                </span>
              </div>
              <div className="sd-source-tile">
                <strong style={{ fontSize: 12 }}>Unused / Dormant</strong>
                <span
                  style={{
                    fontFamily: "var(--sd-mono)",
                    fontSize: 18,
                    fontWeight: 700,
                    color: "var(--sd-warn-text)",
                  }}
                >
                  {report.usageSummary.dormantSkillCount}
                </span>
                <span style={{ fontSize: 11, color: "var(--sd-text-muted)" }}>
                  0 invocations across scanned logs
                </span>
              </div>
              <div className="sd-source-tile">
                <strong style={{ fontSize: 12 }}>Recoverable Tokens/Turn</strong>
                <span
                  style={{
                    fontFamily: "var(--sd-mono)",
                    fontSize: 18,
                    fontWeight: 700,
                    color: "var(--sd-accent-text)",
                  }}
                >
                  ~{report.usageSummary.dormantAlwaysOnTokens.toLocaleString()}
                </span>
                <span style={{ fontSize: 11, color: "var(--sd-text-muted)" }}>
                  Always-on trigger tokens from unused skills
                </span>
              </div>
            </section>

            <div className="sd-filter-bar">
              <div className="sd-pill-group">
                <button
                  type="button"
                  className={`sd-pill ${usageFilter === "dormant" ? "active" : ""}`}
                  onClick={() => setUsageFilter("dormant")}
                >
                  Unused Only ({report.usageSummary.dormantSkillCount})
                </button>
                <button
                  type="button"
                  className={`sd-pill ${usageFilter === "active" ? "active" : ""}`}
                  onClick={() => setUsageFilter("active")}
                >
                  Active ({report.usageSummary.activeSkillCount})
                </button>
                <button
                  type="button"
                  className={`sd-pill ${usageFilter === "all" ? "active" : ""}`}
                  onClick={() => setUsageFilter("all")}
                >
                  All Skills ({report.usageSummary.entries.length})
                </button>
              </div>
            </div>

            {report.usageSummary.sessionsScanned === 0 ? (
              <div className="sd-empty">
                <Activity size={26} color="var(--sd-text-muted)" />
                <h3>No local session transcripts found</h3>
                <p>
                  Usage analysis scans local Antigravity, Claude Code, and Codex JSONL logs to
                  identify unused skills wasting context tokens.
                </p>
              </div>
            ) : (
              <div className="sd-bar-list">
                {report.usageSummary.entries
                  .filter((e) =>
                    usageFilter === "dormant"
                      ? e.dormant
                      : usageFilter === "active"
                        ? e.invocations > 0
                        : true
                  )
                  .map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      className="sd-bar-item"
                      onClick={() => void openFileInspector(entry.filePath)}
                    >
                      <div className="sd-bar-top">
                        <span className="sd-bar-name">
                          <span
                            className={`sd-badge ${
                              entry.dormant ? "sd-badge-warning" : "sd-badge-neutral"
                            }`}
                          >
                            {entry.dormant ? "UNUSED · 0×" : `USED · ${entry.invocations}×`}
                          </span>
                          {entry.name}
                        </span>
                        <span className="sd-bar-tokens">
                          ~{entry.alwaysOnTokens.toLocaleString()} tok/turn
                        </span>
                      </div>
                      <div className="sd-bar-sub">
                        <span>{entry.displayPath}</span>
                        <span>
                          {entry.sourceLabel}
                          {entry.lastUsedAt
                            ? ` · last used ${entry.lastUsedAt.slice(0, 10)}`
                            : " · never invoked"}
                        </span>
                      </div>
                    </button>
                  ))}
              </div>
            )}
          </>
        )}

        {/* TAB 5: ALL FILES */}
        {report && activeTab === "files" && (
          <>
            <div className="sd-filter-bar">
              <div className="sd-input-wrap" style={{ maxWidth: 320 }}>
                <Search size={14} className="sd-input-icon" />
                <input
                  type="text"
                  className="sd-input"
                  placeholder="Filter by name, path, or keyword…"
                  value={fileQuery}
                  onChange={(e) => setFileQuery(e.target.value)}
                />
                {fileQuery && (
                  <button
                    type="button"
                    className="sd-input-clear"
                    onClick={() => setFileQuery("")}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>

              <div className="sd-pill-group">
                {(["all", "skill", "rule"] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    className={`sd-pill ${kindFilter === k ? "active" : ""}`}
                    onClick={() => setKindFilter(k)}
                  >
                    {k === "all" ? "All Types" : k === "skill" ? "Skills" : "Rules"}
                  </button>
                ))}
              </div>
            </div>

            <div className="sd-pill-group">
              <button
                type="button"
                className={`sd-pill ${sourceFilter === "all" ? "active" : ""}`}
                onClick={() => setSourceFilter("all")}
              >
                All Agents ({report.files.length})
              </button>
              {(Object.keys(SOURCE_LABELS) as AgentSource[]).map((src) => {
                const count = report.tokenBudget.bySource[src].count;
                if (count === 0) return null;
                return (
                  <button
                    key={src}
                    type="button"
                    className={`sd-pill ${sourceFilter === src ? "active" : ""}`}
                    onClick={() => setSourceFilter(src)}
                  >
                    {SOURCE_LABELS[src]} ({count})
                  </button>
                );
              })}
            </div>

            {filteredFiles.length === 0 ? (
              <div className="sd-empty">
                <FileSearch size={24} />
                <h3>No matching files</h3>
                <p>Try clearing filters or entering a workspace path above.</p>
              </div>
            ) : (
              <div className="sd-file-list">
                {filteredFiles.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    className="sd-file-row"
                    onClick={() => void openFileInspector(f.filePath)}
                  >
                    <div className="sd-file-row-top">
                      <span className="sd-file-row-name">
                        <span className="sd-badge sd-badge-neutral">
                          {f.kind === "skill" ? "SKILL" : "RULE"}
                        </span>
                        {f.name}
                      </span>
                      <div style={{ display: "flex", gap: 5, alignItems: "center", flexWrap: "wrap" }}>
                        {f.issueCounts.errors > 0 && (
                          <span className="sd-badge sd-badge-error">
                            {f.issueCounts.errors} err
                          </span>
                        )}
                        {f.issueCounts.warnings > 0 && (
                          <span className="sd-badge sd-badge-warning">
                            {f.issueCounts.warnings} warn
                          </span>
                        )}
                        {f.issueCounts.errors === 0 && f.issueCounts.warnings === 0 && (
                          <span className="sd-badge sd-badge-ok">Clean</span>
                        )}
                        <span className="sd-badge sd-badge-neutral">{f.sourceLabel}</span>
                      </div>
                    </div>

                    <div className="sd-mono-path">{f.displayPath}</div>

                    <div className="sd-file-row-meta">
                      <span>~{f.alwaysOnTokens.toLocaleString()} always-on tok</span>
                      <span>·</span>
                      <span>~{f.totalTokens.toLocaleString()} total tok</span>
                      <span>·</span>
                      <span>
                        {f.totalWordCount.toLocaleString()}w / {f.lineCount}L
                      </span>
                    </div>

                    {f.triggerKeywords.length > 0 && (
                      <div className="sd-keyword-row" style={{ marginTop: 2 }}>
                        {f.triggerKeywords.slice(0, 7).map((kw) => (
                          <span key={kw} className="sd-keyword-chip-neutral">
                            {kw}
                          </span>
                        ))}
                        {f.triggerKeywords.length > 7 && (
                          <span className="sd-keyword-chip-neutral">
                            +{f.triggerKeywords.length - 7}
                          </span>
                        )}
                      </div>
                    )}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </main>

      <FileInspectorDrawer
        open={drawerOpen}
        loading={inspectLoading}
        error={inspectError}
        inspection={inspection}
        onClose={() => setDrawerOpen(false)}
      />
    </div>
  );
};
