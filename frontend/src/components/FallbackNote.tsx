/** Small note shown when a page renders data derived from /api/state because the dedicated endpoint is not live yet. */
export function FallbackNote({ endpoint, show }: { endpoint: string; show: boolean }) {
  if (!show) return null;
  return (
    <div className="mb-3 flex items-center gap-2 rounded-[10px] border border-dashed border-line2 bg-white/60 px-3 py-1.5 text-[12px] text-mute">
      <span className="inline-block h-1.5 w-1.5 rounded-full bg-amberb" />
      Showing data derived from <code className="font-mono">/api/state</code> and <code className="font-mono">/api/meta</code> until <code className="font-mono">{endpoint}</code> is live.
    </div>
  );
}
