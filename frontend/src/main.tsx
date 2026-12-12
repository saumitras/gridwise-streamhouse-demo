import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "./index.css";
import App from "./App";
import { TenantProvider } from "./context/tenant";
import { StreamProvider } from "./context/stream";
import { ToastProvider } from "./context/toast";
import { OverlayProvider } from "./context/overlays";
import { PageMetaProvider } from "./context/page";
import { reloadForNewBuild } from "./components/ErrorBoundary";

// A page chunk from the previous build is gone after a redeploy: reload once to get the new build.
window.addEventListener("vite:preloadError", (e) => {
  if (reloadForNewBuild()) e.preventDefault();
});

const qc = new QueryClient({ defaultOptions: { queries: { staleTime: 1000 } } });

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={qc}>
      <BrowserRouter>
        <TenantProvider>
          <StreamProvider>
            <ToastProvider>
              <OverlayProvider>
                <PageMetaProvider>
                  <App />
                </PageMetaProvider>
              </OverlayProvider>
            </ToastProvider>
          </StreamProvider>
        </TenantProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </React.StrictMode>,
);
