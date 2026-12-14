import React, { useMemo } from "react";
import changelogRaw from "../../../CHANGELOG.md?raw";
import { playCue } from "../../audio/pentatonicSynth";
import {
  APP_BUILD_TIME,
  APP_GIT_SHA,
  APP_RELEASES_URL,
  APP_VERSION,
  parseChangelog,
} from "../../version";

export interface ChangelogModalProps {
  onClose: () => void;
}

function renderFormattedItem(text: string): React.ReactNode {
  // Highlight leading **bold title** and inline `code` cleanly without dangerous HTML
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={idx} style={{ color: "#1d1813" }}>
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code
          key={idx}
          style={{
            padding: "1px 5px",
            borderRadius: 3,
            fontSize: "0.9em",
            backgroundColor: "rgba(43, 37, 31, 0.08)",
            border: "1px solid rgba(92, 72, 48, 0.22)",
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
          }}
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const ChangelogModal: React.FC<ChangelogModalProps> = ({ onClose }) => {
  const releases = useMemo(() => parseChangelog(changelogRaw), []);

  return (
    <div
      className="ir-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="版本更新日志"
      data-testid="changelog-modal"
      style={{ zIndex: 70 }}
    >
      <div
        className="ir-woodblock-panel ir-modal-card"
        style={{ width: "min(820px, 94vw)", maxHeight: "88vh" }}
      >
        <div className="ir-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <h2 className="ir-modal-title">版本更新日志 · 演进纪要</h2>
            <span className="ir-badge" data-testid="changelog-current-version">
              当前版本 v{APP_VERSION}
            </span>
            <span
              className="ir-badge"
              style={{ opacity: 0.85, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}
            >
              {APP_GIT_SHA}
              {APP_BUILD_TIME ? ` · ${APP_BUILD_TIME}` : ""}
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <a
              href={APP_RELEASES_URL}
              target="_blank"
              rel="noreferrer"
              className="ir-ink-btn"
              style={{ textDecoration: "none", fontSize: 12 }}
            >
              GitHub Releases ↗
            </a>
            <button
              type="button"
              className="ir-ink-btn"
              onClick={() => {
                playCue("wood_clack");
                onClose();
              }}
              data-testid="changelog-close-btn"
            >
              合卷退席
            </button>
          </div>
        </div>

        <div
          className="ir-modal-body"
          style={{ display: "flex", flexDirection: "column", gap: 14 }}
        >
          {releases.map((rel, relIdx) => {
            const isCurrent = rel.version === APP_VERSION;
            return (
              <section
                key={rel.version}
                className="ir-aged-card"
                style={{
                  padding: "14px 16px",
                  borderColor: isCurrent ? "#b8312a" : "rgba(110, 88, 58, 0.35)",
                  borderWidth: isCurrent ? 1.5 : 1,
                }}
                data-testid={`changelog-release-${rel.version}`}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 8,
                    paddingBottom: 8,
                    marginBottom: 10,
                    borderBottom: "1px solid rgba(92, 72, 48, 0.22)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <strong style={{ fontSize: 17, color: isCurrent ? "#8F221D" : "#1d1813" }}>
                      v{rel.version}
                    </strong>
                    {isCurrent && (
                      <span
                        className="ir-badge"
                        style={{
                          backgroundColor: "#b8312a",
                          borderColor: "#8f221d",
                          color: "#fff5e4",
                          fontWeight: 700,
                        }}
                      >
                        当前运行
                      </span>
                    )}
                    {relIdx === 0 && !isCurrent && (
                      <span className="ir-badge">最新</span>
                    )}
                  </div>
                  {rel.date && (
                    <span style={{ fontSize: 12, color: "#5B5146" }}>发布日期：{rel.date}</span>
                  )}
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {rel.sections.map((sec) => (
                    <div key={sec.heading}>
                      <div
                        style={{
                          fontSize: 13,
                          fontWeight: 700,
                          color:
                            sec.heading.includes("修复")
                              ? "#2E5B88"
                              : sec.heading.includes("优化")
                              ? "#4B6D5B"
                              : "#8F221D",
                          marginBottom: 5,
                        }}
                      >
                        【{sec.heading}】
                      </div>
                      <ul
                        style={{
                          margin: 0,
                          paddingLeft: 20,
                          display: "flex",
                          flexDirection: "column",
                          gap: 5,
                          fontSize: 13,
                          lineHeight: 1.6,
                          color: "#332a22",
                        }}
                      >
                        {sec.items.map((item, i) => (
                          <li key={i}>{renderFormattedItem(item)}</li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
};
