import React from "react";
import { t } from "../../i18n";
import { platformBridge } from "../../platform/bridge";

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  exportStatus: string | null;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: "",
      exportStatus: null,
    };
  }

  static getDerivedStateFromError(error: unknown): Partial<ErrorBoundaryState> {
    return {
      hasError: true,
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    console.error("[IronReign ErrorBoundary]", error, info.componentStack);
  }

  private handleExportLatestSave = async (): Promise<void> => {
    try {
      const slots = await platformBridge.listSlots();
      const latest = slots[0];
      if (!latest) {
        this.setState({ exportStatus: t("common:errorBoundary.exportEmpty") });
        return;
      }
      const raw = await platformBridge.loadSlot(latest.slotId);
      await platformBridge.exportSaveFile(
        `ironreign-emergency-${latest.slotId}.json`,
        raw
      );
      this.setState({ exportStatus: t("common:errorBoundary.exportDone") });
    } catch (err) {
      this.setState({
        exportStatus: err instanceof Error ? err.message : String(err),
      });
    }
  };

  private handleReload = (): void => {
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        className="ir-modal-backdrop"
        role="alertdialog"
        aria-modal="true"
        data-testid="app-error-boundary"
        style={{ zIndex: 9999 }}
      >
        <div
          className="ir-woodblock-panel ir-modal-card"
          style={{ width: "min(560px, 92vw)", padding: "22px 24px" }}
        >
          <h2 className="ir-modal-title" style={{ marginBottom: 10 }}>
            {t("common:errorBoundary.title")}
          </h2>
          <p style={{ fontSize: 14, lineHeight: 1.65, marginBottom: 12 }}>
            {t("common:errorBoundary.subtitle")}
          </p>
          {this.state.errorMessage && (
            <pre
              className="ir-error-banner"
              style={{
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
                fontSize: 12,
                marginBottom: 14,
                maxHeight: 160,
                overflowY: "auto",
              }}
            >
              {this.state.errorMessage}
            </pre>
          )}
          {this.state.exportStatus && (
            <div style={{ fontSize: 13, marginBottom: 12, color: "#2D4C3E" }}>
              {this.state.exportStatus}
            </div>
          )}
          <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", flexWrap: "wrap" }}>
            <button
              type="button"
              className="ir-ink-btn"
              onClick={() => void this.handleExportLatestSave()}
              data-testid="error-boundary-export-btn"
            >
              {t("common:errorBoundary.exportBtn")}
            </button>
            <button
              type="button"
              className="ir-seal-btn"
              onClick={this.handleReload}
              data-testid="error-boundary-reload-btn"
            >
              {t("common:errorBoundary.reloadBtn")}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
