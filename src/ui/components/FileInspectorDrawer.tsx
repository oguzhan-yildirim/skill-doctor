import React, { useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  FileCode2,
  FolderOpen,
  Info,
  Link2,
  Loader2,
  X,
} from "lucide-react";
import type { FileInspectionResult } from "../../shared/types.js";

interface FileInspectorDrawerProps {
  open: boolean;
  loading: boolean;
  error: string | null;
  inspection: FileInspectionResult | null;
  onClose: () => void;
}

export const FileInspectorDrawer: React.FC<FileInspectorDrawerProps> = ({
  open,
  loading,
  error,
  inspection,
  onClose,
}) => {
  const [view, setView] = useState<"overview" | "source">("overview");

  const highlightedLines = useMemo(() => {
    const map = new Map<number, "error" | "warning">();
    if (!inspection) return map;
    for (const d of inspection.diagnostics) {
      for (const loc of d.locations) {
        if (loc.filePath === inspection.file.filePath && loc.line > 0) {
          const prev = map.get(loc.line);
          if (d.severity === "error" || !prev) {
            map.set(loc.line, d.severity === "error" ? "error" : "warning");
          }
        }
      }
    }
    return map;
  }, [inspection]);

  if (!open) return null;

  const lines = inspection ? inspection.content.replace(/\r\n/g, "\n").split("\n") : [];

  return (
    <div className="sd-drawer-backdrop" onClick={onClose}>
      <div className="sd-drawer" onClick={(e) => e.stopPropagation()}>
        <div className="sd-drawer-head">
          <div style={{ minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
              <FileCode2 size={16} color="var(--sd-accent-text)" />
              <strong style={{ fontSize: 14 }}>
                {inspection ? inspection.file.name : "File Inspector"}
              </strong>
              {inspection && (
                <>
                  <span className="sd-badge sd-badge-neutral">{inspection.file.sourceLabel}</span>
                  <span className="sd-badge sd-badge-neutral">
                    {inspection.file.kind === "skill" ? "SKILL.md" : "Rule File"}
                  </span>
                </>
              )}
            </div>
            {inspection && (
              <div className="sd-mono-path" style={{ marginTop: 4 }}>
                {inspection.file.filePath}
              </div>
            )}
          </div>
          <button type="button" className="sd-btn sd-btn-sm" onClick={onClose} aria-label="Close">
            <X size={14} />
          </button>
        </div>

        {inspection && !loading && (
          <div className="sd-tabs" style={{ paddingTop: 4 }}>
            <button
              type="button"
              className={`sd-tab ${view === "overview" ? "active" : ""}`}
              onClick={() => setView("overview")}
            >
              Overview &amp; Checks
              <span className="sd-tab-count">{inspection.diagnostics.length}</span>
            </button>
            <button
              type="button"
              className={`sd-tab ${view === "source" ? "active" : ""}`}
              onClick={() => setView("source")}
            >
              Raw Source
              <span className="sd-tab-count">{inspection.file.lineCount}L</span>
            </button>
          </div>
        )}

        <div className="sd-drawer-body">
          {loading && (
            <div className="sd-empty">
              <Loader2 size={22} className="sd-spin" />
              <p>Loading file inspection…</p>
            </div>
          )}

          {error && !loading && (
            <div className="sd-banner-error">
              <AlertCircle size={15} />
              <span>{error}</span>
            </div>
          )}

          {inspection && !loading && view === "overview" && (
            <>
              <div className="sd-budget-summary">
                <div className="sd-budget-card">
                  <span className="sd-kpi-label">Always-On Cost</span>
                  <span className="sd-kpi-value">
                    ~{inspection.file.alwaysOnTokens.toLocaleString()} tok
                  </span>
                  <span className="sd-kpi-sub">
                    {inspection.file.kind === "skill"
                      ? `Trigger description (${inspection.file.descriptionWordCount}w)`
                      : inspection.file.alwaysApply
                        ? "Full rule injected every turn"
                        : "Conditional .mdc rule"}
                  </span>
                </div>
                <div className="sd-budget-card">
                  <span className="sd-kpi-label">Full File Footprint</span>
                  <span className="sd-kpi-value">
                    ~{inspection.file.totalTokens.toLocaleString()} tok
                  </span>
                  <span className="sd-kpi-sub">
                    {inspection.file.totalWordCount.toLocaleString()} words ·{" "}
                    {inspection.file.lineCount} lines
                  </span>
                </div>
              </div>

              {inspection.file.description && (
                <div>
                  <h4 className="sd-section-title">Frontmatter / Summary Description</h4>
                  <div className="sd-loc-row" style={{ fontSize: 12 }}>
                    {inspection.file.description}
                  </div>
                </div>
              )}

              {inspection.file.triggerKeywords.length > 0 && (
                <div>
                  <h4 className="sd-section-title">
                    Extracted Trigger Keywords ({inspection.file.triggerKeywords.length})
                  </h4>
                  <div className="sd-keyword-row">
                    {inspection.file.triggerKeywords.map((kw) => (
                      <span key={kw} className="sd-keyword-chip-neutral">
                        {kw}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <h4 className="sd-section-title">
                  Diagnostics Affecting This File ({inspection.diagnostics.length})
                </h4>
                {inspection.diagnostics.length === 0 ? (
                  <div className="sd-loc-row" style={{ color: "var(--sd-ok-text)" }}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <CheckCircle2 size={14} /> No issues detected for this file.
                    </span>
                  </div>
                ) : (
                  <div className="sd-issue-list">
                    {inspection.diagnostics.map((d) => (
                      <div key={d.id} className={`sd-issue-card sev-${d.severity}`}>
                        <div className="sd-issue-title-row">
                          <span className={`sd-badge sd-badge-${d.severity}`}>
                            {d.severity === "error" ? (
                              <AlertCircle size={11} />
                            ) : d.severity === "warning" ? (
                              <AlertTriangle size={11} />
                            ) : (
                              <Info size={11} />
                            )}
                            {d.severity.toUpperCase()}
                          </span>
                          <span className="sd-issue-title">{d.title}</span>
                        </div>
                        <p className="sd-issue-msg">{d.message}</p>
                        <div className="sd-fix-box">
                          <span>
                            <strong>Fix:</strong> {d.recommendation}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {inspection.localReferences.length > 0 && (
                <div>
                  <h4 className="sd-section-title">
                    <Link2 size={13} /> Local File References ({inspection.localReferences.length})
                  </h4>
                  <div className="sd-locations">
                    {inspection.localReferences.map((ref, idx) => (
                      <div key={`${ref.raw}-${idx}`} className="sd-loc-row">
                        <div className="sd-loc-top">
                          <span className="sd-mono-path">
                            L{ref.line}: {ref.raw}
                          </span>
                          <span
                            className={`sd-badge ${ref.exists ? "sd-badge-ok" : "sd-badge-error"}`}
                          >
                            {ref.exists ? "Exists" : "Missing"}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {inspection.companionFiles.length > 0 && (
                <div>
                  <h4 className="sd-section-title">
                    <FolderOpen size={13} /> Companion Files ({inspection.companionFiles.length})
                  </h4>
                  <div className="sd-keyword-row">
                    {inspection.companionFiles.map((cf) => (
                      <span key={cf} className="sd-keyword-chip-neutral">
                        {cf}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {inspection && !loading && view === "source" && (
            <div className="sd-code-view">
              {lines.map((lineText, idx) => {
                const ln = idx + 1;
                const hl = highlightedLines.get(ln);
                return (
                  <div
                    key={ln}
                    className={`sd-code-line ${hl ? `highlight-${hl}` : ""}`}
                  >
                    <span className="sd-code-ln">{ln}</span>
                    <span className="sd-code-txt">{lineText || " "}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
