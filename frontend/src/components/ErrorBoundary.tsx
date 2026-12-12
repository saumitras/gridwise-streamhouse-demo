import { Component, type ReactNode } from "react";

// A tab opened before a redeploy still asks for the old build's page chunks, which no longer exist.
const STALE_CHUNK = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i;
const RELOADED_AT = "gw.chunkReloadAt";

export function isStaleChunk(error: unknown): boolean {
  return STALE_CHUNK.test(String((error as Error)?.message ?? error));
}

/** Reload once to pick up the new build. Returns false if we already did in the last 30 s (so a real outage can't loop). */
export function reloadForNewBuild(): boolean {
  const last = Number(sessionStorage.getItem(RELOADED_AT) || 0);
  if (Date.now() - last < 30_000) return false;
  sessionStorage.setItem(RELOADED_AT, String(Date.now()));
  window.location.reload();
  return true;
}

/** Keeps one broken page (e.g. an unexpected API shape) from blanking the whole console. */
export class ErrorBoundary extends Component<{ children: ReactNode; resetKey?: string }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidUpdate(prev: { resetKey?: string }) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null });
  }
  componentDidCatch(error: Error) {
    if (isStaleChunk(error) && reloadForNewBuild()) return;
    console.error("Page error:", error);
  }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (isStaleChunk(error)) {
      return (
        <div className="rounded-card border border-line bg-white px-5 py-6 shadow-card">
          <div className="text-[14px] font-semibold">The console was updated</div>
          <div className="mt-1 text-[12.5px] text-mute">This tab is still on the previous version. Reload to get the new one.</div>
          <button className="btn sm mt-3" onClick={() => window.location.reload()}>Reload</button>
        </div>
      );
    }
    return (
      <div className="rounded-card border border-red-100 bg-white px-5 py-6 shadow-card">
        <div className="text-[14px] font-semibold text-red">This view hit an error</div>
        <div className="mt-1 text-[12.5px] text-mute">Probably an unexpected response shape from the backend. The rest of the console still works.</div>
        <pre className="raw mt-3">{String(error.stack || error.message).slice(0, 1200)}</pre>
        <button className="btn sm mt-2" onClick={() => this.setState({ error: null })}>Try again</button>
      </div>
    );
  }
}
