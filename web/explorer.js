// Data explorer: every topic as raw Kafka records (source) and as the agents read them (parsed), plus schemas,
// the Flink statements around each topic, and the reference data behind the scoring. Plain JS, no build step.
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const api = async (p) => { const r = await fetch(p); if (!r.ok) throw new Error(`${r.status} ${await r.text()}`); return r.json(); };
const ICON = {
  back: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M10 3L5 8l5 5"/></svg>',
  topic: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M2 4h12M2 8h12M2 12h8"/></svg>',
  table: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2" y="3" width="12" height="10" rx="2"/><path d="M2 7h12M6 7v6"/></svg>',
  flink: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3 13c2-6 4-9 10-10-1 6-4 8-10 10z"/></svg>',
  ref: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3 2.5h7l3 3V13.5H3z"/><path d="M10 2.5v3h3"/></svg>',
  max: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5L9 7M2.5 13.5L7 9"/></svg>',
  min: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M13 7H9V3M3 9h4v4M9 7l4.5-4.5M7 9l-4.5 4.5"/></svg>',
  close: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
};
const GROUPS = [
  ["Events and telemetry", ["device_events", "sensor_readings"]],
  ["Agent workflow", ["cases", "diagnoses", "critiques", "work_orders", "parts_reservations", "inspection_photos", "check_results", "resolutions", "lessons", "agent_traces"]],
  ["Live tables (compacted)", ["parts_inventory", "engineer_roster", "device_state"]],
  ["Flink outputs", ["anomalies", "sentinel_cases", "flink_drafts", "flink_reviews"]],
  ["Lakehouse history (Tableflow)", ["case_history"]],
];
const REFS = [
  ["chargers", "Chargers"], ["kb", "Error codes (knowledge base)"], ["links", "Code → cause links"], ["failure_modes", "Failure modes"],
  ["checks", "Checks"], ["fixes", "Fixes"], ["parts", "Parts"], ["cases", "Resolved cases"], ["bulletins", "Service bulletins"],
  ["people", "People"], ["lessons", "Lessons"], ["scoring", "Scoring model"],
];
let CAT = null, REF = null, CUR = null, TAB = "records", ROWS = [], SELROW = null, SCHEMA = null;

function fmtTime(ts) { return ts ? new Date(ts).toLocaleTimeString([], { hour12: false }) + "." + String(new Date(ts).getMilliseconds()).padStart(3, "0") : ""; }
function pretty(v) { return esc(typeof v === "string" ? v : JSON.stringify(v, null, 2)); }
function cell(v) {
  if (v == null || v === "") return '<span class="small">—</span>';
  if (Array.isArray(v)) return esc(v.map((x) => (typeof x === "object" ? JSON.stringify(x) : x)).join(", "));
  if (typeof v === "object") return `<code>${esc(JSON.stringify(v)).slice(0, 220)}</code>`;
  return esc(String(v));
}
function kvTable(obj) {
  return `<div class="fields">${Object.entries(obj).filter(([, v]) => v !== undefined).map(([k, v]) =>
    `<div class="k">${esc(k)}</div><div>${typeof v === "object" && v !== null ? `<pre class="raw">${pretty(v)}</pre>` : cell(v)}</div>`).join("")}</div>`;
}

// ------------------------------------------------------------------ sidebar
function renderSide() {
  const byName = Object.fromEntries(CAT.topics.map((t) => [t.name, t]));
  let h = "";
  for (const [label, names] of GROUPS) {
    h += `<div class="xp-group">${esc(label)}</div>`;
    for (const n of names) {
      const t = byName[n];
      if (!t) continue;
      h += `<a class="xp-item ${CUR?.kind === "topic" && CUR.name === n ? "sel" : ""}" data-topic="${n}">${t.flink_owned ? ICON.flink : t.compacted ? ICON.table : ICON.topic}
        <span>${esc(n)}</span><em>${t.seen ? t.seen.toLocaleString() : ""}</em></a>`;
    }
  }
  h += `<div class="xp-group">Reference data</div>`;
  for (const [k, label] of REFS) h += `<a class="xp-item ${CUR?.kind === "ref" && CUR.name === k ? "sel" : ""}" data-ref="${k}">${ICON.ref}<span>${esc(label)}</span></a>`;
  $("#side").innerHTML = h;
  for (const a of document.querySelectorAll("[data-topic]")) a.onclick = () => openTopic(a.dataset.topic);
  for (const a of document.querySelectorAll("[data-ref]")) a.onclick = () => openRef(a.dataset.ref);
}

function setTabs(list) {
  $("#tabs").innerHTML = list.map(([k, l]) => `<button class="tab ${TAB === k ? "on" : ""}" data-tab="${k}">${esc(l)}</button>`).join("");
  for (const b of document.querySelectorAll("[data-tab]")) b.onclick = () => { TAB = b.dataset.tab; CUR.kind === "topic" ? openTopic(CUR.name, true) : null; };
}

// ------------------------------------------------------------------ topic views
async function openTopic(name, keepTab) {
  if (!keepTab && CUR?.name !== name) { TAB = "records"; SELROW = null; }
  CUR = { kind: "topic", name };
  history.replaceState(null, "", `#topic=${name}`);
  renderSide();
  const t = CAT.topics.find((x) => x.name === name);
  $("#xTitle").innerHTML = `<code class="tname">${esc(t.topic)}</code>`;
  $("#xSub").textContent = t.description;
  setTabs([["records", "Records"], ["schema", "Schema"], ["flink", "Flink & lineage"]]);
  const head = `<div class="xp-meta">
      <span class="chip">key <b>${esc(t.key)}</b></span>
      <span class="chip">${t.compacted ? "<b>compacted</b> (latest per key)" : "<b>append-only</b>, 7-day retention"}</span>
      <span class="chip"><b>${Object.keys(t.columns).length + (t.flink_owned ? 0 : 1)}</b> columns</span>
      <span class="chip live"><b>${t.rate}</b> msg/s</span>
      <span class="chip"><b>${t.seen.toLocaleString()}</b> seen this session</span></div>
    <div class="flow"><div><div class="small">Written by</div>${t.producers.map((p) => `<span class="pill">${esc(p)}</span>`).join("")}</div>
      <div class="arrow">→ <code>${esc(t.topic)}</code> →</div>
      <div><div class="small">Read by</div>${t.consumers.map((p) => `<span class="pill">${esc(p)}</span>`).join("")}</div></div>`;
  if (TAB === "records") {
    $("#xBody").innerHTML = head + `<div class="empty">Reading the latest records from the cluster…</div>`;
    let data;
    try { data = await api(`/api/explorer/messages?name=${encodeURIComponent(name)}&limit=60`); } catch (e) { $("#xBody").innerHTML = head + `<div class="empty">${esc(e.message)}</div>`; return; }
    if (CUR.name !== name || TAB !== "records") return;
    ROWS = data.rows;
    renderRecords(head, data, t);
  } else if (TAB === "schema" || TAB === "flink") {
    $("#xBody").innerHTML = head + `<div class="empty">Loading…</div>`;
    SCHEMA = await api(`/api/explorer/schema?name=${encodeURIComponent(name)}`);
    if (CUR.name !== name) return;
    if (TAB === "schema") {
      const reg = SCHEMA.registry_parts || {};
      $("#xBody").innerHTML = head + `<div class="xp-two">
        <div class="card"><h4>Schema Registry <span class="small">${reg.value ? "registered" : "not registered (in-process bus)"}</span></h4>
          ${Object.values(reg).map((r) => kvTable({ subject: r.subject, schema_id: r.schema_id, version: r.version, type: r.type })).join("<hr>") || ""}
          <div class="msg-sec">Value schema (JSON Schema)</div><pre class="raw">${pretty(reg.value?.schema || SCHEMA.local_schema)}</pre>
          ${reg.key ? `<div class="msg-sec">Key schema</div><pre class="raw">${pretty(reg.key.schema)}</pre>` : ""}</div>
        <div class="card"><h4>As a Flink table</h4><pre class="raw sql">${esc(SCHEMA.flink_table)}</pre>
          <div class="small">Python code reads and writes these flat columns; everything else in a message travels in <code>body</code> (JSON), so Flink, Tableflow and Lightning Tables see a typed table.</div></div></div>`;
    } else {
      $("#xBody").innerHTML = head + (SCHEMA.flink_statements.length ? SCHEMA.flink_statements.map((s) =>
        `<div class="card"><h4><code>${esc(s.name)}</code><span class="small">flink/${esc(s.group)}.sql</span></h4><pre class="raw sql">${esc(s.sql)}</pre></div>`).join("")
        : `<div class="empty">No Flink statement reads or writes this topic; Python agents and the live-state view use it.</div>`);
    }
  }
}

function summaryCols(name, cols) {
  const keep = Object.keys(cols).filter((c) => !["ts", "operator"].includes(c));
  return keep.slice(0, name === "agent_traces" ? 5 : 6);
}
function renderRecords(head, data, t) {
  const cols = summaryCols(t.name, t.columns);
  const q = ($("#search").value || "").toLowerCase();
  const rows = ROWS.filter((r) => !q || JSON.stringify(r.parsed).toLowerCase().includes(q));
  $("#xBody").innerHTML = head + `<div class="small" style="margin:6px 0 8px">${esc(data.source)}${data.watermarks ? ` · end offsets ${esc(JSON.stringify(data.watermarks))}` : ""}</div>
    <div class="xp-split">
      <div class="xp-list"><table class="grid-t"><thead><tr><th>time</th><th>p/offset</th>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
        <tbody>${rows.map((r, i) => `<tr data-i="${ROWS.indexOf(r)}" class="${SELROW === ROWS.indexOf(r) ? "sel" : ""}"><td>${fmtTime(r.timestamp)}</td><td>${r.partition}/${r.offset}</td>
          ${cols.map((c) => `<td>${cell(r.parsed?.[c])}</td>`).join("")}</tr>`).join("") || `<tr><td colspan="9" class="small">No records yet.</td></tr>`}</tbody></table></div>
      <div class="xp-detail" id="recDetail"><div class="empty">Click a record to see it on the wire and parsed.</div></div>
    </div>`;
  for (const tr of document.querySelectorAll("tr[data-i]")) tr.onclick = () => { SELROW = +tr.dataset.i; document.querySelectorAll("tr.sel").forEach((x) => x.classList.remove("sel")); tr.classList.add("sel"); renderRecord(t, ROWS[SELROW]); };
  if (SELROW != null && ROWS[SELROW]) renderRecord(t, ROWS[SELROW]); else if (rows[0]) { SELROW = ROWS.indexOf(rows[0]); document.querySelector(`tr[data-i="${SELROW}"]`)?.classList.add("sel"); renderRecord(t, rows[0]); }
}

function boxes(regions) {
  return (regions || []).map((b) => `<div class="box" style="left:${b.x * 100}%;top:${b.y * 100}%;width:${b.w * 100}%;height:${b.h * 100}%"><span>${esc(b.label)}</span></div>`).join("");
}
function renderRecord(t, r) {
  const v = r.value || {}, k = r.key || {};
  const p = r.parsed || {};
  const cols = Object.keys(t.columns);
  const flat = Object.fromEntries(cols.map((c) => [c, p[c]]));
  const body = Object.fromEntries(Object.entries(p).filter(([c]) => !cols.includes(c)));
  const img = p.url || p.photo_url;
  const x = r.extra || {};
  $("#recDetail").innerHTML = `
    <div class="xp-two tight">
      <div class="card src"><h4>Source <span class="small">the Kafka record, as stored</span></h4>
        ${kvTable({ topic: t.topic, partition: r.partition, offset: r.offset, timestamp: r.timestamp, key: k.json ?? k.text ?? (k.null ? "null" : ""), "key framing": k.framing,
                     "value size": v.size != null ? `${v.size} bytes` : undefined, framing: v.framing, "schema id": v.schema_id, "first bytes (hex)": v.hex_head })}
        <div class="msg-sec">Value bytes as text${v.schema_id != null ? " (after the 5-byte Schema Registry header)" : ""}</div>
        <pre class="raw">${esc(v.text ?? "")}</pre></div>
      <div class="card"><h4>Parsed <span class="small">what the agents read</span></h4>
        <div class="msg-sec">Typed columns (what Flink sees)</div>${kvTable(flat)}
        ${Object.keys(body).length ? `<div class="msg-sec">Unpacked from <code>body</code></div>${kvTable(body)}` : ""}
        ${x.ocpp ? `<div class="msg-sec">OCPP status line, parsed</div>${kvTable(x.ocpp)}` : ""}
        ${x.knowledge_base ? `<div class="msg-sec">Knowledge base</div>${kvTable(x.knowledge_base)}` : ""}
        ${x.indicates?.length ? `<div class="msg-sec">Indicates (knowledge graph)</div>${kvTable(Object.fromEntries(x.indicates.map((i) => [`${i.mode} ${i.name}`, `weight ${i.weight}`])))}` : ""}
        ${img ? `<div class="msg-sec">Photo (the image stays in object storage; only the link is on Kafka)</div><div class="photo"><img src="${esc(img)}" data-lb alt="">${boxes(p.regions)}</div>` : ""}
      </div></div>`;
  const im = $("#recDetail [data-lb]");
  if (im) im.onclick = () => openLightbox(img, p.regions, p.finding || "");
}

// ------------------------------------------------------------------ reference data
const REF_COLS = {
  chargers: ["charger_id", "operator", "model", "max_kw", "firmware", "facility", "city", "bay", "cable_batch", "module_batch", "age_months"],
  kb: ["code", "severity", "ocpp_error", "subsystem", "meaning", "action"], links: ["code", "mode", "name", "weight"],
  failure_modes: ["mode", "name", "component"], checks: ["check_id", "name", "confirms", "rules_out", "minutes"],
  fixes: ["mode", "name", "fix", "parts", "labor_hours"], parts: ["part", "description", "batch", "cost", "lead_days"],
  cases: ["case_id", "operator", "charger_id", "codes", "symptom", "root_cause", "fix", "engineer", "resolved_at", "notes"],
  bulletins: ["bulletin_id", "manufacturer", "title", "text", "applies_to_software"], people: ["user_id", "operator", "name", "role", "level", "certs", "region"],
  lessons: ["lesson_id", "operator", "status", "text", "covers", "source_case", "approved_by"],
};
async function openRef(key) {
  CUR = { kind: "ref", name: key };
  history.replaceState(null, "", `#ref=${key}`);
  renderSide();
  REF = REF || await api("/api/explorer/reference");
  const label = REFS.find((r) => r[0] === key)[1];
  $("#xTitle").textContent = label;
  $("#tabs").innerHTML = "";
  if (key === "scoring") {
    $("#xSub").textContent = "How score_causes turns evidence into a calibrated confidence (deterministic, never set by a model)";
    $("#xBody").innerHTML = `<div class="xp-two">
      <div class="card"><h4>Evidence factor weights</h4>${kvTable(REF.weights)}<div class="msg-sec">Routing threshold</div>${kvTable({ "route to a technician at or above": `${REF.threshold * 100}%`, "calibration": REF.calibration.version })}
        <div class="msg-sec">Calibration table (relative probability → confidence)</div>${kvTable(Object.fromEntries(REF.calibration.points.map(([a, b]) => [a, b])))}</div>
      <div class="card"><h4>Which sensor trend supports which cause</h4>${kvTable(REF.sensor_rules)}<div class="msg-sec">Context rules</div>${kvTable(REF.context_rules)}</div></div>`;
    return;
  }
  const rows = REF[key] || [];
  const cols = REF_COLS[key] || Object.keys(rows[0] || {});
  const q = ($("#search").value || "").toLowerCase();
  const shown = rows.filter((r) => !q || JSON.stringify(r).toLowerCase().includes(q));
  $("#xSub").textContent = `${shown.length} of ${rows.length} rows · synthetic demo data`;
  $("#xBody").innerHTML = `<div class="xp-list full"><table class="grid-t"><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
    <tbody>${shown.map((r) => `<tr>${cols.map((c) => `<td>${cell(r[c])}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}

// ------------------------------------------------------------------ lightbox, full screen, boot
function openLightbox(url, regions, caption) {
  $("#lbPhoto").innerHTML = `<img src="${esc(url)}" alt="">${boxes(regions)}`;
  $("#lbCap").textContent = caption || "";
  $("#lightbox").classList.add("open");
}
async function boot() {
  $("#backBtn").innerHTML = ICON.back;
  $("#lbClose").innerHTML = ICON.close;
  $("#lbClose").onclick = () => $("#lightbox").classList.remove("open");
  $("#lightbox").onclick = (e) => { if (e.target.id === "lightbox") $("#lightbox").classList.remove("open"); };
  const panel = $(".xp-main");
  $(".xp-main .pctl").innerHTML = `<button class="icon-btn" id="xMax" title="Full screen">${ICON.max}</button>`;
  $("#xMax").onclick = () => { panel.classList.toggle("max"); document.body.classList.toggle("has-max", panel.classList.contains("max")); $("#xMax").innerHTML = panel.classList.contains("max") ? ICON.min : ICON.max; };
  document.addEventListener("keydown", (e) => { if (e.key !== "Escape") return; if ($("#lightbox").classList.contains("open")) return $("#lightbox").classList.remove("open"); if (panel.classList.contains("max")) $("#xMax").click(); });
  $("#refresh").onclick = () => { if (!CUR) return; if (CUR.kind === "topic") openTopic(CUR.name, true); else { REF = null; openRef(CUR.name); } };
  let to;
  $("#search").oninput = () => { clearTimeout(to); to = setTimeout(() => { if (!CUR) return; if (CUR.kind === "ref") openRef(CUR.name); else if (TAB === "records") { const t = CAT.topics.find((x) => x.name === CUR.name); const head = $("#xBody .xp-meta")?.outerHTML + $("#xBody .flow")?.outerHTML; renderRecords(head, { source: $("#xBody .small")?.textContent || "" }, t); } }, 200); };
  CAT = await api("/api/explorer/topics");
  const meta = await api("/api/meta");
  $("#logo").textContent = meta.app_name.replace(/[^A-Z]/g, "").slice(0, 3);
  document.title = `Data explorer · ${meta.app_name} on Streamhouse`;
  $("#busLabel").textContent = `${CAT.bus} · topics ${CAT.prefix}*`;
  $("#hdrStats").innerHTML = `<span class="chip cloud"><b>${CAT.topics.length}</b> topics</span><span class="chip"><b>${CAT.topics.filter((t) => t.flink_owned).length}</b> written by Flink</span>
    <span class="chip"><b>${CAT.topics.filter((t) => t.compacted).length}</b> compacted</span><span class="chip">Schema Registry: <b>JSON Schema</b></span>`;
  renderSide();
  const m = location.hash.match(/#(topic|ref)=(\w+)/);
  if (m) m[1] === "topic" ? openTopic(m[2]) : openRef(m[2]); else openTopic("device_events");
  setInterval(async () => { CAT = await api("/api/explorer/topics"); renderSide(); }, 5000);
}
boot();
