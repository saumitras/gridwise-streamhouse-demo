// Network map: sites as circle markers on CartoDB Positron light tiles.
import { useEffect, useMemo } from "react";
import { CircleMarker, MapContainer, Rectangle, TileLayer, Tooltip, useMap } from "react-leaflet";
import type { LatLngBoundsExpression } from "leaflet";
import { useNavigate } from "react-router-dom";

// Basemap. CARTO Positron (light) is the design choice, but basemaps.cartocdn.com now answers "API KEY REQUIRED"
// tiles without a key, so: VITE_MAP_TILE_URL overrides everything; VITE_CARTO_API_KEY enables Positron;
// otherwise standard OpenStreetMap tiles are shown greyed-out to keep the calm light look.
const CARTO_KEY = import.meta.env.VITE_CARTO_API_KEY as string | undefined;
const CUSTOM_URL = import.meta.env.VITE_MAP_TILE_URL as string | undefined;
const TILES = CUSTOM_URL
  ? { url: CUSTOM_URL, attribution: (import.meta.env.VITE_MAP_ATTRIBUTION as string | undefined) || "&copy; OpenStreetMap contributors", className: "" }
  : CARTO_KEY
    ? { url: `https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png?api_key=${encodeURIComponent(CARTO_KEY)}`, attribution: "&copy; OpenStreetMap contributors &copy; CARTO", className: "" }
    : { url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png", attribution: "&copy; OpenStreetMap contributors", className: "tiles-light" };
import type { Network, Site } from "../types";

export interface NetworkMapProps {
  sites: Site[];
  depots?: Network["depots"];
  height?: number | string;
  /** smaller markers, no legend (command center) */
  compact?: boolean;
  selected?: string | null;
  onSelect?: (siteId: string) => void;
}

export const STATUS_COLOR: Record<string, string> = { ok: "#55752a", warning: "#e0a52b", anomaly: "#e0a52b", fault: "#a8324a" };
const INDIA: [number, number] = [20.6, 78.9];

function FitBounds({ points, ids }: { points: [number, number][]; ids: string }) {
  const map = useMap();
  useEffect(() => {
    if (!points.length) { map.setView(INDIA, 5); return; }
    if (points.length === 1) { map.setView(points[0], 12); return; }
    map.fitBounds(points as LatLngBoundsExpression, { padding: [30, 30], maxZoom: 12 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids, map]);
  return null;
}

export function NetworkMap({ sites, depots, height = 420, compact, selected, onSelect }: NetworkMapProps) {
  const nav = useNavigate();
  const placed = sites.filter((s) => s.lat != null && s.lon != null && !Number.isNaN(+s.lat));
  const ids = placed.map((s) => s.site_id).sort().join(",");
  const points = useMemo(() => placed.map((s) => [s.lat, s.lon] as [number, number]), [ids]); // eslint-disable-line react-hooks/exhaustive-deps
  const open = (id: string) => (onSelect ? onSelect(id) : nav(`/network/${encodeURIComponent(id)}`));
  const counts = placed.reduce<Record<string, number>>((a, s) => { const k = s.status === "anomaly" ? "warning" : s.status; a[k] = (a[k] || 0) + 1; return a; }, {});
  return (
    <div className="relative" style={{ height }}>
      <MapContainer center={INDIA} zoom={5} scrollWheelZoom={!compact} style={{ height: "100%", width: "100%" }} attributionControl>
        <TileLayer key={TILES.url} url={TILES.url} subdomains="abcd" attribution={TILES.attribution} maxZoom={19} className={TILES.className} />
        <FitBounds points={points} ids={ids} />
        {(depots || []).map((d) => {
          const k = 0.012;
          return (
            <Rectangle key={d.depot_id} bounds={[[d.lat - k * 0.7, d.lon - k], [d.lat + k * 0.7, d.lon + k]]}
              pathOptions={{ color: "#6e56cf", weight: 1.5, fillColor: "#6e56cf", fillOpacity: 0.55 }}>
              <Tooltip direction="top"><b>{d.name}</b><br /><span style={{ color: "#6b7280" }}>Parts depot · {d.city}</span></Tooltip>
            </Rectangle>
          );
        })}
        {placed.map((s) => {
          const color = STATUS_COLOR[s.status] || "#9aa1aa";
          const base = compact ? 5 : 7;
          const r = base + Math.min(10, Math.sqrt(s.bays_total || s.chargers.length || 1) * (compact ? 1.4 : 2));
          const sel = selected === s.site_id;
          return (
            <CircleMarker key={s.site_id} center={[s.lat, s.lon]} radius={r}
              pathOptions={{ color: sel ? "#d24a12" : "#fff", weight: sel ? 3 : 1.5, fillColor: color, fillOpacity: 0.85 }}
              eventHandlers={{ click: () => open(s.site_id) }}>
              <Tooltip direction="top" offset={[0, -r]}>
                <div style={{ minWidth: 160 }}>
                  <div style={{ fontWeight: 600 }}>{s.name}</div>
                  <div style={{ color: "#6b7280" }}>{s.city} · <span style={{ color, fontWeight: 600 }}>{s.status}</span></div>
                  <div>Bays free <b>{s.bays_free ?? "–"}</b> / {s.bays_total ?? s.chargers.length}{s.queue ? ` · queue ${s.queue}` : ""}</div>
                  {!!s.open_cases?.length && <div style={{ color: "#a8324a" }}>Open: {s.open_cases.join(", ")}</div>}
                  {!!s.revenue_at_risk_inr_per_h && <div style={{ color: "#a8324a" }}>₹{Math.round(s.revenue_at_risk_inr_per_h).toLocaleString("en-IN")}/h at risk</div>}
                  <div style={{ color: "#f05a1e", marginTop: 2 }}>Click to open site</div>
                </div>
              </Tooltip>
            </CircleMarker>
          );
        })}
      </MapContainer>
      {!compact && (
        <div className="pointer-events-none absolute bottom-6 left-2.5 z-[500] flex gap-3 rounded-lg border border-line bg-white/95 px-2.5 py-1.5 text-[11.5px] text-mute shadow-card">
          {[["ok", "OK"], ["warning", "Warning"], ["fault", "Fault"]].map(([k, l]) => (
            <span key={k} className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: STATUS_COLOR[k] }} />{l} <b className="text-ink">{counts[k] || 0}</b>
            </span>
          ))}
          {!!depots?.length && <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-sm bg-violet" />Depot</span>}
        </div>
      )}
    </div>
  );
}
