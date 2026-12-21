import React from "react";
import ReactDOM from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { i18n, initAppI18n } from "../i18n";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import "./styles/inkTheme.css";

if (typeof window !== "undefined") {
  window.addEventListener("error", (event) => {
    console.error("[IronReign UncaughtError]", event.error ?? event.message);
  });
  window.addEventListener("unhandledrejection", (event) => {
    console.error("[IronReign UnhandledRejection]", event.reason);
  });
}

async function bootstrap(): Promise<void> {
  await initAppI18n();
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <I18nextProvider i18n={i18n}>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
      </I18nextProvider>
    </React.StrictMode>
  );
}

void bootstrap();
