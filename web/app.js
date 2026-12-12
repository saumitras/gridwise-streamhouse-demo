// Operations dashboard (GridWise on Streamhouse). Plain JS, no build step.
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (x) => (x == null ? "–" : Math.round(x * 100) + "%");
const hhmmss = (ts) => (ts ? new Date(ts).toLocaleTimeString([], { hour12: false }) : "");
let META = null, STATE = null, SEL = null, CASE = null, SAMPLE = null, PHOTO_FILE = null, CASE_SIG = "";
let LIVE = null, IMPACT = null, HIST = null;
const counts = {};

async function api(path, opts) {
  const r = await fetch(path, opts);
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return r.json();
}
const post = (path, body) => api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
function toast(msg) { const d = document.createElement("div"); d.className = "toast"; d.innerHTML = msg; $("#toast").appendChild(d); setTimeout(() => d.remove(), 5200); }

// ------------------------------------------------------------------ header
function renderHeader() {
  if (!META || !STATE) return;
  const total = Object.values(STATE.counts || {}).reduce((a, b) => a + b, 0);
  const rate = Object.values(STATE.rates || {}).reduce((a, b) => a + b, 0);
  const busy = META.agents.filter((a) => a.busy).length;
  const cloud = META.bus.label.includes("Confluent");
  const bus = cloud ? "Confluent Cloud · ap-south-1" : META.bus.label;
  $("#hdrStats").innerHTML = `
    <span class="chip ${cloud ? "cloud" : ""}" title="${esc(META.bus.label)}"><b>${esc(bus)}</b></span>
    <span class="chip live" title="Messages per second, all topics"><b>${rate.toFixed(1)}</b> msg/s</span>
    ${LIVE?.lightning?.enabled ? `<span class="chip lt" title="Lightning Tables SQL API (Global API key): average query latency. ${LIVE.lightning.stats.ok} queries ok, ${LIVE.lightning.stats.fallbacks} failed">⚡ Lightning <b>${LIVE.lightning.stats.avg_ms ?? "–"} ms</b></span>` : ""}
    ${LIVE?.rtce_url_set ? `<span class="chip" title="Calls from the Claude agents to Confluent's Real-Time Context Engine (MCP queryData)">Context Engine <b>${LIVE.rtce.calls}</b> calls</span>` : ""}
    <span class="chip" title="Agents (busy now)"><b>${META.agents.length}</b> agents · <b>${busy}</b> busy</span>
    <span class="chip" title="Deterministic scorer score_causes, calibration ${esc(META.calibration)}">route ≥ <b>${pct(META.threshold)}</b> · ${esc(META.calibration)}</span>`;
}

// ------------------------------------------------------------------ fleet
function renderFleet() {
  if (!STATE) return;
  const by = {};
  for (const d of STATE.devices) (by[d.operator] ||= []).push(d);
  let h = "";
  for (const [operator, devs] of Object.entries(by)) {
    h += `<div class="tenant">${esc(META.tenants[operator]?.name || operator)}</div><div class="tiles">`;
    for (const d of devs) {
      const lt = LIVE?.lightning?.device_state?.[d.charger_id];
      const s = d.sensors || lt || {};   // the stream is freshest; Lightning lags by Flink's commit interval
      const ct = s.connector_temp_c, cab = s.cabinet_temp_c, kw = s.output_kw;
      const badge = d.open_case ? `<span class="badge">${esc(d.open_case)}</span>` : d.watch ? `<span class="badge pv">watch</span>` : d.status === "anomaly" ? `<span class="badge" style="color:var(--amber);border-color:#f0dcb0">ML</span>` : "";
      h += `<div class="tile ${esc(d.status)}${badge ? " hb" : ""}" data-sys="${esc(d.charger_id)}" title="${esc(d.facility)}, ${esc(d.city)} · ${esc(d.model)} · firmware ${esc(d.firmware)} · cable batch ${esc(d.cable_batch)} · module batch ${esc(d.module_batch)}">
        ${badge}<div class="id">${esc(d.charger_id)}</div><div class="model">${esc(d.model)}</div>
        ${lt ? `<span class="src">⚡</span>` : ""}<div class="sens">${ct != null ? `<span class="${ct > 75 ? "hot" : ""}">plug ${(+ct).toFixed(0)}°</span>` : ""}${cab != null ? `<span class="${cab > 55 ? "hot" : ""}">cab ${(+cab).toFixed(0)}°</span>` : ""}${kw != null ? `<span>${(+kw).toFixed(0)} kW</span>` : ""}</div></div>`;
    }
    h += `</div>`;
  }
  const lts = LIVE?.lightning;
  const newest = Object.values(lts?.device_state || {}).map((r) => Date.parse(r.last_reading) || 0).reduce((a, b) => Math.max(a, b), 0);
  const lag = newest ? Math.max(0, Math.round((Date.now() - newest) / 1000)) : null;
  $("#fleetSub").textContent = lts?.updated ? `Live stream · ⚡ Lightning Table ${META.topic_prefix}device_state answers in ${lts.ms ?? "–"} ms, data ${lag ?? "–"} s behind (Flink commit)` : "Live state per charger";
  if (h === renderFleet.last) return;
  renderFleet.last = h;
  $("#fleet").innerHTML = h;
  for (const t of document.querySelectorAll(".tile")) t.onclick = () => { const d = STATE.devices.find((x) => x.charger_id === t.dataset.sys); const c = d.open_case || d.watch; if (c) selectCase(c); };
}

// ------------------------------------------------------------------ mesh
const N = {
  "t:device_events": [70, 50, "device_events"], "t:sensor_readings": [70, 105, "sensor_readings"], "t:inspection_photos": [70, 235, "inspection_photos"],
  "a:sentinel": [205, 60, "Sentinel"], "a:anomaly_watch": [205, 150, "Flink ML watch"], "a:inspector": [205, 250, "Visual Inspector"],
  "t:cases": [335, 78, "cases"], "t:check_results": [335, 235, "check_results"],
  "a:diagnosis": [470, 78, "Diagnosis"], "a:critic": [470, 185, "Critic"],
  "t:diagnoses": [600, 78, "diagnoses"], "t:critiques": [600, 185, "critiques"],
  "a:dispatch": [735, 40, "Dispatch"], "a:parts": [735, 120, "Parts"], "a:fleetwatch": [735, 200, "Fleet-watch"],
  "t:work_orders": [870, 40, "work_orders"], "t:parts_reservations": [870, 120, "parts_reservations"], "t:cases_pv": [870, 200, "cases (preventive)"],
  "t:resolutions": [600, 300, "resolutions"], "a:learning": [735, 300, "Learning"], "t:lessons": [870, 300, "lessons"],
  "c:ctx": [270, 340, "Live context · Lightning Tables via SQL and the Real-Time Context Engine (MCP)"],
};
const E = [
  ["t:device_events", "a:sentinel"], ["t:sensor_readings", "a:anomaly_watch"], ["a:anomaly_watch", "t:cases"], ["a:sentinel", "t:cases"], ["t:cases", "a:diagnosis"],
  ["a:diagnosis", "t:diagnoses"], ["t:diagnoses", "a:critic"], ["a:critic", "t:critiques"], ["t:critiques", "a:diagnosis"], ["a:critic", "t:diagnoses"],
  ["t:diagnoses", "a:dispatch"], ["t:diagnoses", "a:parts"], ["t:diagnoses", "a:fleetwatch"],
  ["a:dispatch", "t:work_orders"], ["a:parts", "t:parts_reservations"], ["a:fleetwatch", "t:cases_pv"],
  ["t:inspection_photos", "a:inspector"], ["a:inspector", "t:check_results"], ["t:check_results", "a:diagnosis"], ["a:inspector", "t:device_events"],
  ["t:resolutions", "a:learning"], ["a:learning", "t:lessons"],
];
const CTX = ["a:diagnosis", "a:critic", "a:dispatch", "a:parts", "a:fleetwatch", "a:inspector"];
function edgePath(a, b) {
  const [x1, y1] = N[a], [x2, y2] = N[b];
  if (a === "a:inspector" && b === "t:device_events") return `M${x1 - 40},${y1 - 12} C${x1 - 80},${y1 - 80} ${x2 + 40},${y2 + 90} ${x2 + 10},${y2 + 14}`;
  if (a === "t:critiques" && b === "a:diagnosis") return `M${x1 - 30},${y1 - 12} C${x1 - 60},${y1 - 60} ${x2 + 40},${y2 + 50} ${x2 + 22},${y2 + 22}`;
  if (a === "a:critic" && b === "t:diagnoses") return `M${x1 + 24},${y1 - 14} C${x1 + 60},${y1 - 50} ${x2 - 40},${y2 + 40} ${x2 - 20},${y2 + 14}`;
  if (b === "c:ctx") return `M${x1},${y1 + 24} C${x1},${y1 + 90} ${x2 + 60},${y2 - 40} ${x2 + 60},${y2 - 12}`;
  const mx = (x1 + x2) / 2;
  return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
}
function renderMesh() {
  const svg = $("#mesh");
  const rt = Object.fromEntries((META?.agents || []).map((a) => [a.name, a]));
  let h = `<g id="edges">`;
  for (const [a, b] of E) h += `<path class="edge" id="e-${a}-${b}" d="${edgePath(a, b)}"/>`;
  for (const a of CTX) h += `<path class="edge" style="stroke-dasharray:2 4" id="e-${a}-c:ctx" d="${edgePath(a, "c:ctx")}"/>`;
  h += `</g>`;
  for (const [id, [x, y, label]] of Object.entries(N)) {
    if (id.startsWith("t:")) {
      const w = Math.max(96, label.length * 6.6 + 16);
      const topic = id === "t:cases_pv" ? "cases" : id.slice(2);
      h += `<g class="n-topic" id="n-${id}"><rect x="${x - w / 2}" y="${y - 13}" width="${w}" height="26" rx="7"/><text x="${x}" y="${y + 4}" text-anchor="middle">${label}</text>
            <text class="cnt" id="c-${id}" x="${x}" y="${y + 24}" text-anchor="middle"></text></g>`;
    } else if (id.startsWith("a:")) {
      const a = rt[id.slice(2)] || {};
      const cls = a.runtime === "flink" ? "flink" : a.model === "deterministic" ? "det" : "";
      const ml = id === "a:anomaly_watch";
      h += `<g class="n-agent ${ml ? "flink" : cls}" id="n-${id}"><circle cx="${x}" cy="${y}" r="22"/><text x="${x}" y="${y - 28}" text-anchor="middle">${label}</text>
            <text class="rt" x="${x}" y="${y + 4}" text-anchor="middle">${ml ? "ARIMA" : a.runtime === "flink" ? "Flink" : a.model === "deterministic" ? "rules" : "Claude"}</text></g>`;
    } else {
      h += `<g class="n-ctx" id="n-${id}"><rect x="${x - 250}" y="${y - 14}" width="500" height="28"/><text x="${x}" y="${y + 4}" text-anchor="middle">${label}</text></g>`;
    }
  }
  h += `<g id="pulses"></g>`;
  svg.innerHTML = h;
}
function pulse(a, b, cls = "") {
  const p = document.getElementById(`e-${a}-${b}`);
  if (!p) return;
  const len = p.getTotalLength();
  const c = document.createElementNS("http://www.w3.org/2000/svg", "circle");
  c.setAttribute("r", 4); c.setAttribute("class", "pulse " + cls);
  $("#pulses").appendChild(c);
  const t0 = performance.now(), dur = 700;
  (function step(t) {
    const k = Math.min(1, (t - t0) / dur), pt = p.getPointAtLength(k * len);
    c.setAttribute("cx", pt.x); c.setAttribute("cy", pt.y);
    if (k < 1) requestAnimationFrame(step); else c.remove();
  })(t0);
}
let lastPulse = {};
function onTopic(topic, m) {
  counts[topic] = (counts[topic] || 0) + 1;
  const key = topic === "cases" && m.trigger === "fleet_watch" ? "t:cases_pv" : "t:" + topic;
  const cnt = document.getElementById("c-" + key);
  if (cnt) cnt.textContent = counts[topic].toLocaleString();
  // throttle the telemetry pulses
  const now = performance.now();
  if ((topic === "sensor_readings" || topic === "device_events") && now - (lastPulse[topic] || 0) < 350 && m.severity !== "Error") return;
  lastPulse[topic] = now;
  const red = m.severity === "Error" || topic === "cases" ? "red" : topic === "critiques" && m.verdict === "revise" ? "amber" : "";
  if (topic === "anomalies") { pulse("t:sensor_readings", "a:anomaly_watch", "amber"); return; }
  for (const [a, b] of E) {
    if (b === key && a.startsWith("a:")) {
      if (topic === "diagnoses" && a === "a:critic" && m.status !== "approved") continue;
      if (topic === "diagnoses" && a === "a:diagnosis" && m.status === "approved" && m.approved_by === "critic") continue;
      if (topic === "device_events" && a === "a:inspector" && m.source !== "screen_photo") continue;
      if (topic === "cases" && a === "a:anomaly_watch" && m.trigger !== "anomaly") continue;
      if (topic === "cases" && a === "a:sentinel" && m.trigger === "anomaly") continue;
      pulse(a, b, red);
    }
    if (a === key) {
      if (topic === "diagnoses" && b !== "a:critic" && m.status !== "approved") continue;
      if (topic === "diagnoses" && b === "a:critic" && m.status !== "draft") continue;
      if (topic === "critiques" && m.verdict !== "revise") continue;
      if (topic === "check_results" && m.status !== "confirmed") continue;
      if (topic === "cases" && m.trigger === "fleet_watch") continue;
      if (topic === "cases" && a === "a:sentinel" && m.trigger === "anomaly") continue;
      if (topic === "cases" && a === "a:anomaly_watch" && m.trigger !== "anomaly") continue;
      setTimeout(() => pulse(a, b, red), 650);
    }
  }
  if (topic === "agent_traces") {
    const g = document.getElementById("n-a:" + m.agent);
    if (g && (m.step === "model_turn" || m.step === "start" || m.step === "tool_call")) { g.classList.add("busy"); clearTimeout(g._t); g._t = setTimeout(() => g.classList.remove("busy"), 2500); }
    if (m.step === "tool_call") pulse("a:" + m.agent, "c:ctx", "violet");
  }
}

// ------------------------------------------------------------------ stream
let PAUSED = false, SEL_ROW = null;
function streamLine(topic, m) {
  if (PAUSED) return;
  if ((topic === "sensor_readings" || topic === "device_state") && !$("#showTelemetry").checked) return;
  if (topic === "device_events" && m.severity === "Info" && !$("#showTelemetry").checked) return;
  if (topic === "agent_traces" && !$("#showTraces").checked) return;
  let txt;
  switch (topic) {
    case "device_events": txt = `${m.charger_id} <span class="sev${(m.severity || "")[0]}">${m.severity}</span> ${m.code} ${esc((m.evt_text || "").slice(0, 90))}${m.source === "screen_photo" ? " · from screen photo" : ""}`; break;
    case "sensor_readings": txt = `${m.charger_id} ${m.sensor}=${m.value}`; break;
    case "cases": txt = `${m.case_id} ${m.priority} ${m.trigger} · ${esc(m.title)}`; break;
    case "diagnoses": txt = `${m.case_id} v${m.version} ${m.status} · ${(m.causes || [])[0]?.name} ${pct(m.top_confidence)} · ${m.decision}`; break;
    case "critiques": txt = `${m.case_id} v${m.version} ${m.verdict.toUpperCase()} · ${esc((m.issues || [])[0] || m.note || "")}`; break;
    case "work_orders": txt = `${m.case_id} ${m.wo_id} ${m.status} · ${m.decision} → ${esc(m.assignee_name || m.assignee)}`; break;
    case "parts_reservations": txt = `${m.case_id} ${m.part} ×${m.qty} ${m.status}`; break;
    case "parts_inventory": txt = `${m.part} on hand ${m.on_hand}, reserved ${m.reserved}`; break;
    case "engineer_roster": txt = `${esc(m.name)} ${m.on_shift ? "on shift" : "off shift"} · ${m.active_cases} active case(s)`; break;
    case "resolutions": txt = `${m.case_id} resolved · ${m.root_cause} · ${esc(m.fix)}`; break;
    case "lessons": txt = `${m.lesson_id} ${m.status} · ${esc((m.text || "").slice(0, 100))}`; break;
    case "device_state": txt = `${m.charger_id || "(key)"} plug ${m.connector_temp_c ?? "–"}° · cab ${m.cabinet_temp_c ?? "–"}° · ${m.output_kw ?? "–"} kW (Flink upsert table)`; break;
    case "anomalies": txt = `${m.charger_id} ${m.sensor} ${(+m.actual).toFixed(1)} vs expected ${(+m.expected).toFixed(1)} (band ${(+m.lower_bound).toFixed(1)}–${(+m.upper_bound).toFixed(1)}) · forecast 40 s ${(+m.fc_40s).toFixed(1)} (Flink ML)`; break;
    case "sentinel_cases": txt = `${m.case_id} ${m.charger_id} ${m.mode} · ${m.n_events} events, ${m.n_errors} errors (Flink SQL Sentinel)`; break;
    case "flink_drafts": txt = `${m.case_id} ${m.charger_id} Flink drafter ${m.status}`; break;
    case "flink_reviews": txt = `${m.case_id} ${m.charger_id} Flink critic: ${/APPROVED/i.test(m.critic || "") && !/NOT APPROVED/i.test(m.critic || "") ? "approved" : "sent back"}`; break;
    case "inspection_photos": txt = `${m.case_id || m.charger_id} ${m.kind === "error_screen" ? "screen photo" : "inspection photo"} ${m.check_id || ""}`; break;
    case "check_results": txt = `${m.case_id} ${m.check_id} ${m.result} (${m.status}, ${m.source})`; break;
    case "agent_traces": txt = `${m.agent} ${m.step}${m.tool ? " " + m.tool : ""}${m.ms ? " " + m.ms + "ms" : ""} ${m.case_id !== "-" ? m.case_id : ""}`; break;
    default: txt = esc(JSON.stringify(m).slice(0, 160));
  }
  const el = $("#stream");
  const row = document.createElement("div");
  row.className = "row";
  const img = m.url || m.photo_url;
  row.innerHTML = `<span class="t">${hhmmss(m.ts)}</span><span class="tp ${topic}">${META?.topic_prefix || ""}${topic}</span>${img ? `<img class="thumb" src="${esc(img)}" alt="">` : ""}<span class="txt">${txt}</span>`;
  row.onclick = () => { if (SEL_ROW) SEL_ROW.classList.remove("sel"); SEL_ROW = row; row.classList.add("sel"); openMessage(topic, m); };
  el.appendChild(row);
  while (el.childNodes.length > 400) el.firstChild.remove();
  if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) el.scrollTop = el.scrollHeight;
}

// ------------------------------------------------------------------ cases list
function stageOf(c) {
  if (c.status === "resolved") return "resolved";
  if (c.trigger === "fleet_watch") return "preventive · " + (c.recommended_check?.name || "inspect");
  const d = c.diagnoses?.[c.diagnoses.length - 1];
  const w = c.work_orders?.filter((x) => x.status !== "cancelled").slice(-1)[0];
  if (w) return `work order ${w.status} → ${w.assignee_name || w.assignee}`;
  if (d) return `diagnosis v${d.version} ${d.status}`;
  return "diagnosing…";
}
function renderCases() {
  if (!STATE) return;
  const cs = [...STATE.cases].filter((c) => c.charger_id).sort((a, b) => (b.ts || "").localeCompare(a.ts || ""));
  const caseHtml = cs.length ? cs.map((c) => `<div class="case ${c.case_id === SEL ? "sel" : ""}" data-id="${esc(c.case_id)}">
      <div class="top"><span class="cid">${esc(c.case_id)}</span><span>${esc(c.charger_id)} <span class="pri ${esc(c.priority)}">${esc(c.priority)}</span></span></div>
      <div class="ttl">${esc(c.title)}</div><div class="stage">${esc(stageOf(c))}</div></div>`).join("") : `<div class="small">No cases yet.</div>`;
  if (caseHtml !== renderCases.lastCases) {
    renderCases.lastCases = caseHtml;
    $("#caseList").innerHTML = caseHtml;
    for (const el of document.querySelectorAll(".case")) el.onclick = () => selectCase(el.dataset.id);
  }
  const ls = [...STATE.lessons].filter((l) => l.source_case).sort((a, b) => (b.ts || "").localeCompare(a.ts || ""));
  const base = STATE.lessons.filter((l) => !l.source_case).length;
  const lessonHtml = ls.map((l) => `<div class="lesson"><div class="st">${esc(l.lesson_id)} · ${esc(l.status)} · from ${esc(l.source_case)}</div>${esc(l.text)}
      ${l.status === "proposed" ? `<div style="margin-top:6px"><button class="btn ok sm" data-lesson="${esc(l.lesson_id)}">Approve (senior engineer)</button></div>` : ""}</div>`).join("") +
    `<div class="small">${base} approved lessons from earlier cases are already in the scoring payload.</div>`;
  if (lessonHtml === renderCases.lastLessons) return;
  renderCases.lastLessons = lessonHtml;
  $("#lessons").innerHTML = lessonHtml;
  for (const b of document.querySelectorAll("[data-lesson]")) b.onclick = async () => { await post(`/api/lesson/${b.dataset.lesson}`, { status: "approved" }); toast("Lesson approved: it now feeds score_causes for this tenant, and the case joins the similar-case library."); };
}

// ------------------------------------------------------------------ case detail
async function selectCase(id) { SEL = id; CASE_SIG = ""; PHOTO_FILE = null; SAMPLE = null; renderCases(); await loadCase(); }
async function loadCase() {
  if (!SEL) return;
  try { CASE = await api(`/api/case/${encodeURIComponent(SEL)}`); } catch { return; }
  // redraw only when something changed, so scrolling, selections and file inputs survive
  const pv = STATE.cases.filter((x) => x.source_case === CASE.case_id).map((x) => x.case_id + x.ts).join();
  const sig = JSON.stringify([CASE.case_id, CASE.status, CASE.diagnoses, CASE.critiques, CASE.work_orders, CASE.parts, CASE.checks, CASE.photos, (CASE.traces || []).length, pv]);
  if (sig === CASE_SIG) return;
  CASE_SIG = sig;
  renderDetail();
}
function bars(d) {
  const prov = d.provisional;
  return (d.causes || []).map((c) => `<div class="bar" title="${esc((c.for || []).join(" · "))}"><span>${esc(c.name)} <span class="small">${esc(c.mode)}</span></span>
    <div class="track"><div class="fill ${prov ? "prov" : ""}" style="width:${Math.round(c.confidence * 100)}%"></div><div class="thr"></div></div><span class="pct">${pct(c.confidence)}</span></div>`).join("");
}
function factors(d) {
  const used = new Set(d.factors_used || []);
  const all = ["signature", "similar_cases", "graph", "sensor", "context"];
  return `<div class="factors">${all.map((f) => `<div class="factor ${used.has(f) ? "used" : "missing"}">${used.has(f) ? "✓" : "✗"} ${f.replace("_", " ")}</div>`).join("")}</div>`;
}
function renderDetail() {
  const c = CASE;
  if (!c) return;
  const card = META.systems.find((s) => s.charger_id === c.charger_id) || {};
  const crit = Object.fromEntries((c.critiques || []).map((x) => [x.version, x]));
  const vers = [...(c.diagnoses || [])].reverse();
  const diag = vers.map((d) => {
    const cr = crit[d.version];
    const tag = d.status === "approved" ? `<span class="vtag approved">approved${d.approved_by === "critic" ? " by Critic" : ""}</span>` : `<span class="vtag draft">draft</span>`;
    return `<div class="ver ${d.status} ${d.provisional ? "provisional" : ""}">
      <div><span class="vtag">v${d.version}</span>${tag}${d.provisional ? `<span class="vtag prov">provisional · partial evidence</span>` : ""}
        <span class="small">${esc(d.trigger_reason?.replace(/_/g, " "))} · ${hhmmss(d.ts)} · decision <b>${esc(d.decision)}</b></span></div>
      ${bars(d)}${factors(d)}
      <div class="summary">${esc(d.summary)}</div>
      ${d.changes ? `<div class="small"><b>Changed:</b> ${esc(d.changes)}</div>` : ""}
      ${d.next_check ? `<div class="small">Next check: <b>${esc(d.next_check.check_id)}</b> ${esc(d.next_check.name)} (${d.next_check.minutes} min)</div>` : ""}
      ${cr ? `<div class="crit ${cr.verdict}"><b>Critic: ${cr.verdict.toUpperCase()}</b> ${esc(cr.note || "")}
          ${(cr.issues || []).length ? `<ul class="tight">${cr.issues.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : ""}
          ${(cr.requests || []).length ? `<div class="small">Requests: ${cr.requests.map(esc).join(" · ")}</div>` : ""}</div>` : ""}
    </div>`;
  }).join("") || `<div class="small">Diagnosis agent is drafting…</div>`;

  const wos = (c.work_orders || []).filter((w) => w.status !== "cancelled");
  const wo = wos.map((w) => `<div class="kv"><span class="k">Work order</span><span><b>${esc(w.wo_id)}</b> · ${esc(w.status)}</span>
      <span class="k">Decision</span><span>${w.decision === "route_to_engineer" ? "Route to field technician" : "Escalate to senior engineer (L2)"}</span>
      <span class="k">Assignee</span><span>${esc(w.assignee_name || w.assignee)}${w.eta_minutes ? ` · ETA ${w.eta_minutes} min` : ""}</span></div>
      <div class="summary small">${esc(w.brief)}</div>
      ${w.status === "proposed" ? `<button class="btn ok sm" data-wo="${esc(w.wo_id)}">Technician accepts</button>` : ""}`).join("<hr>") || `<div class="small">Waiting for an approved diagnosis.</div>`;
  const parts = (c.parts || []).map((p) => `<div class="kv"><span class="k">${esc(p.part)}</span><span>${esc(p.description || "")} ×${p.qty} · <b>${esc(p.status)}</b><br><span class="small">${esc(p.reason || "")}</span></span></div>`).join("") || `<div class="small">No parts reserved yet.</div>`;
  const pv = STATE.cases.filter((x) => x.source_case === c.case_id).map((x) => `<div class="kv"><span class="k">${esc(x.charger_id)}</span><span><span class="pri ${esc(x.priority)}">${esc(x.priority)}</span> ${esc(x.reason)}<br><span class="small">Check: ${esc(x.recommended_check?.name || "")}</span></span></div>`).join("") ||
    (c.source_case ? `<div class="small">Preventive case raised from ${esc(c.source_case)}: ${esc(c.reason || "")}</div>` : `<div class="small">No fleet actions yet.</div>`);

  // inspection
  const d0 = c.diagnoses?.[c.diagnoses.length - 1];
  const chk = d0?.next_check?.check_id || "CHK-01";
  const results = (c.checks || []);
  const photos = (c.photos || []).slice().reverse();
  const photoHtml = photos.map((p) => {
    const r = results.filter((x) => x.photo_id === p.photo_id).slice(-1)[0];
    const boxes = (r?.regions || []).map((b) => `<div class="box" style="left:${b.x * 100}%;top:${b.y * 100}%;width:${b.w * 100}%;height:${b.h * 100}%"><span>${esc(b.label)}</span></div>`).join("");
    return `<div class="card"><div class="photo"><img src="${esc(p.url)}" data-zoom="${esc(p.photo_id)}" alt="inspection photo">${boxes}</div>
      ${r ? `<div class="finding"><span class="res-${esc(r.result)}">${esc(r.result.toUpperCase())}</span> ${esc(r.check_id)} · ${pct(r.confidence)} · ${esc(r.status)} (${esc(r.source)})<br>${esc(r.finding)}</div>
      ${r.status === "proposed" ? `<div style="margin-top:6px;display:flex;gap:6px"><button class="btn ok sm" data-confirm="${esc(p.photo_id)}">Confirm finding</button><button class="btn bad sm" data-reject="${esc(p.photo_id)}">Reject</button></div>` : ""}`
        : `<div class="small">Visual Inspector is looking at the photo…</div>`}</div>`;
  }).join("");
  const samples = META.samples.filter((s) => !s.startsWith("error_screen")).map((s) => `<img src="/assets/photos/${esc(s)}" data-sample="${esc(s)}" class="${SAMPLE === s ? "sel" : ""}" title="${esc(s)}">`).join("");
  const insp = c.trigger === "fleet_watch" ? "" : `<div class="card"><h4>Visual inspection <span class="small">photo → S3 link on Kafka → Claude vision</span></h4>
      <div class="small">Check: <select id="chkSel">${Object.values(META.checks).map((k) => `<option value="${k.check_id}" ${k.check_id === chk ? "selected" : ""}>${k.check_id} ${esc(k.name)}</option>`).join("")}</select></div>
      <div class="samples">${samples}</div>
      <div style="display:flex;gap:6px;align-items:center"><label class="chip" style="cursor:pointer">📷 ${PHOTO_FILE ? esc(PHOTO_FILE.name) : "Take / choose photo"}<input type="file" id="photoFile" accept="image/*" capture="environment" style="display:none"></label>
      <button class="btn primary sm" id="sendPhoto">Send photo</button></div></div>${photoHtml}`;
  const resolved = c.status === "resolved";
  const traces = (c.traces || []).slice(-80).reverse().map((t) => `<div class="tr"><span class="ag">${esc(t.agent)}</span> ${esc(t.step)}
      ${t.tool ? `<span class="tool">${esc(t.tool)}</span> <span class="small">${esc(t.input || "")}</span>` : ""}
      ${t.tool_calls ? `→ <span class="tool">${esc(t.tool_calls.join(", "))}</span>` : ""} <span class="ms">${t.ms ? t.ms + " ms" : ""}${t.input_tokens ? ` · ${t.input_tokens}/${t.output_tokens} tok` : ""}</span>
      ${t.text ? `<div class="small">${esc(t.text)}</div>` : ""}${t.output ? `<div class="small" style="color:#5f7895">${esc(t.output.slice(0, 260))}</div>` : ""}</div>`).join("");
  $("#detailTitle").innerHTML = `Case ${esc(c.case_id)} <span class="pri ${esc(c.priority)}">${esc(c.priority)}</span>`;
  $("#detailSub").textContent = `${c.charger_id} · ${card.model || ""} · ${card.facility || ""}, ${card.city || ""} · ${c.trigger} — ${c.title}`;
  const an = c.anomaly;
  const early = an ? `<div class="card early"><h4>Early warning · Flink ML <span class="small">ML_DETECT_ANOMALIES + ML_FORECAST on ${esc(META.topic_prefix)}sensor_readings</span></h4>
      <div class="big">${esc(an.sensor)} ${(+an.actual).toFixed(1)} ${esc(an.unit)} vs expected ${(+an.expected).toFixed(1)} (band ${an.band != null ? (+an.band).toFixed(1) : "–"})</div>
      <div class="small">Forecast: +12 s ${(+an.fc_12s).toFixed(1)} · +24 s ${(+an.fc_24s).toFixed(1)} · +40 s ${(+an.fc_40s).toFixed(1)} ${esc(an.unit)}
        ${an.eta_to_limit_s != null ? ` · reaches the ${an.limit} ${esc(an.unit)} limit in <b>~${an.eta_to_limit_s} s</b>` : ""}</div>
      ${c.lead_s ? `<div style="margin-top:6px"><b>${c.lead_s} s</b> later the charger reported the fault: ${esc(c.escalation || "")}</div>` : `<div class="small" style="margin-top:6px">No fault code from the charger yet.</div>`}</div>` : "";
  const jr = (IMPACT?.journeys || []).find((j) => j.case_id === c.case_id);
  const journey = jr ? `<div class="card"><h4>Fault → fix, measured <span class="small">seconds since the case opened (Kafka timestamps)</span></h4><div class="journey">${jr.steps.map((s) =>
      `<div class="st ${s.step === "opened" && String(c.trigger).startsWith("anomaly") ? "amber" : s.step === "fault codes" ? "red" : ""}"><div class="t">+${s.t}s</div><div>${esc(s.step)}</div><div class="n">${esc(s.note || "")}</div></div>`).join("")}</div></div>` : "";
  $("#detail").innerHTML = `
    <div class="dgrid">
      <div>
        ${early}${journey}
        <div class="card"><h4>Diagnosis ⇄ Critic <span class="small">confidence from score_causes, never from the model</span></h4>${diag}</div>
        <div class="card"><h4>Timeline</h4><div class="timeline">${(c.timeline || []).map((e) => `<div class="ev"><span class="small">${hhmmss(e.ts)}</span><span class="k">${esc(e.kind)}</span><span>${esc(e.text)}</span></div>`).join("")}</div></div>
      </div>
      <div>
        <div class="card"><h4>Dispatch</h4>${wo}</div>
        <div class="card"><h4>Parts</h4>${parts}</div>
        <div class="card"><h4>Fleet-watch</h4>${pv}</div>
        ${insp}
        ${c.trigger !== "fleet_watch" ? `<div class="card"><h4>Resolve</h4>${resolved ? `<div class="small">Resolved: ${esc(c.resolution?.root_cause)} — ${esc(c.resolution?.fix)}</div>` :
          `<div style="display:flex;gap:6px;flex-wrap:wrap"><select id="rootSel">${Object.entries(META.modes).map(([k, v]) => `<option value="${k}" ${k === d0?.top_mode ? "selected" : ""}>${k} ${esc(v)}</option>`).join("")}</select>
           <input type="text" id="resNotes" placeholder="Technician notes" style="flex:1;min-width:140px"><button class="btn primary sm" id="resolveBtn">Resolve case</button></div>`}</div>` : ""}
      </div>
      <div class="card"><h4>Glass box <span class="small">every model turn and tool call (agent_traces)</span></h4><div class="trace">${traces || '<span class="small">…</span>'}</div></div>
    </div>`;
  // wire actions
  for (const b of document.querySelectorAll("[data-wo]")) b.onclick = async () => { await post(`/api/workorder/${c.case_id}/${b.dataset.wo}`, { status: "accepted" }); toast("Work order accepted (event on work_orders)."); };
  for (const b of document.querySelectorAll("[data-confirm]")) b.onclick = async () => { await post(`/api/check/${c.case_id}`, { photo_id: b.dataset.confirm, decision: "confirm" }); toast("Finding confirmed → check_results. Diagnosis re-ranks; Parts and Fleet-watch react."); };
  for (const b of document.querySelectorAll("[data-reject]")) b.onclick = async () => { await post(`/api/check/${c.case_id}`, { photo_id: b.dataset.reject, decision: "reject" }); toast("Finding rejected: the score is unchanged."); };
  for (const im of document.querySelectorAll("[data-sample]")) im.onclick = () => { SAMPLE = SAMPLE === im.dataset.sample ? null : im.dataset.sample; PHOTO_FILE = null; renderDetail(); };
  const pf = $("#photoFile");
  if (pf) pf.onchange = () => { PHOTO_FILE = pf.files[0] || null; SAMPLE = null; renderDetail(); };
  for (const im of document.querySelectorAll("#detail [data-zoom]")) im.onclick = () => {
    const p = (c.photos || []).find((x) => x.photo_id === im.dataset.zoom);
    const r = (c.checks || []).filter((x) => x.photo_id === im.dataset.zoom).slice(-1)[0];
    openLightbox(p.url, r?.regions, r ? `${r.result.toUpperCase()} · ${r.check_id} · ${pct(r.confidence)} — ${r.finding}` : "Visual Inspector is looking at the photo…");
  };
  const sp = $("#sendPhoto");
  if (sp) sp.onclick = async () => {
    const fd = new FormData();
    fd.append("case_id", c.case_id); fd.append("check_id", $("#chkSel").value); fd.append("kind", "inspection");
    const f = PHOTO_FILE;
    if (f) fd.append("file", f); else if (SAMPLE) fd.append("sample", SAMPLE); else return toast("Pick a sample photo or choose a file.");
    sp.disabled = true;
    try { await api("/api/photo", { method: "POST", body: fd }); toast("Photo stored; its link went to inspection_photos. Visual Inspector is on it."); } catch (e) { toast(esc(e.message)); }
    sp.disabled = false; SAMPLE = null; PHOTO_FILE = null;
  };
  const rb = $("#resolveBtn");
  if (rb) rb.onclick = async () => { await post(`/api/resolve/${c.case_id}`, { root_cause: $("#rootSel").value, notes: $("#resNotes").value }); toast("Resolved → resolutions. The Learning agent drafts a lesson."); };
}

// ------------------------------------------------------------------ screen-photo entry (machine without a log feed)
function addScreenButton() {
  const s = META.samples.find((x) => x.startsWith("error_screen"));
  if (!s) return;
  const unit = s.replace(/^error_screen_/, "").replace(/\.[a-z]+$/, "");
  const b = document.createElement("button");
  b.textContent = "Screen photo";
  b.className = "btn";
  b.title = `Send a photo of the display of ${unit}, which has lost its backend connection. The Visual Inspector reads the codes and publishes them as charger events.`;
  b.onclick = async () => {
    const fd = new FormData(); fd.append("kind", "error_screen"); fd.append("charger_id", unit); fd.append("sample", s);
    await api("/api/photo", { method: "POST", body: fd });
    toast("Screen photo sent: the Visual Inspector will read the codes and publish them to device_events.");
  };
  $(".inject").appendChild(b);
}


// ------------------------------------------------------------------ panels: collapse and full screen
const ICON = {
  collapse: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 10l4-4 4 4"/></svg>',
  expand: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 6l4 4 4-4"/></svg>',
  max: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5L9 7M2.5 13.5L7 9"/></svg>',
  min: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M13 7H9V3M3 9h4v4M9 7l4.5-4.5M7 9l-4.5 4.5"/></svg>',
  close: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
};
function setMax(panel, on) {
  document.querySelectorAll(".panel.max").forEach((p) => { if (p !== panel) { p.classList.remove("max"); syncCtl(p); } });
  panel.classList.toggle("max", on);
  if (on) panel.classList.remove("collapsed");
  document.body.classList.toggle("has-max", !!document.querySelector(".panel.max"));
  syncCtl(panel);
}
function syncCtl(panel) {
  const c = panel.querySelector('[data-act="collapse"]'), m = panel.querySelector('[data-act="max"]');
  if (c) { c.innerHTML = panel.classList.contains("collapsed") ? ICON.expand : ICON.collapse; c.title = panel.classList.contains("collapsed") ? "Expand" : "Collapse"; }
  if (m) { m.innerHTML = panel.classList.contains("max") ? ICON.min : ICON.max; m.title = panel.classList.contains("max") ? "Exit full screen (Esc)" : "Full screen"; }
}
function initPanels() {
  const saved = JSON.parse(localStorage.getItem("collapsed") || "[]");
  for (const panel of document.querySelectorAll(".panel[data-panel]")) {
    const ctl = panel.querySelector(".pctl");
    ctl.innerHTML = `<button class="icon-btn" data-act="collapse"></button><button class="icon-btn" data-act="max"></button>`;
    if (saved.includes(panel.dataset.panel)) panel.classList.add("collapsed");
    ctl.querySelector('[data-act="collapse"]').onclick = () => {
      panel.classList.toggle("collapsed");
      if (panel.classList.contains("collapsed") && panel.classList.contains("max")) setMax(panel, false);
      localStorage.setItem("collapsed", JSON.stringify([...document.querySelectorAll(".panel.collapsed")].map((p) => p.dataset.panel)));
      syncCtl(panel);
    };
    ctl.querySelector('[data-act="max"]').onclick = () => setMax(panel, !panel.classList.contains("max"));
    panel.querySelector(".phead h2").ondblclick = () => setMax(panel, !panel.classList.contains("max"));
    syncCtl(panel);
  }
  $("#msgClose").innerHTML = ICON.close; $("#msgMax").innerHTML = ICON.max; $("#lbClose").innerHTML = ICON.close;
  $("#msgClose").onclick = closeMessage;
  $("#msgMax").onclick = () => { const d = $("#drawer"); d.classList.toggle("max"); $("#msgMax").innerHTML = d.classList.contains("max") ? ICON.min : ICON.max; };
  $("#lbClose").onclick = closeLightbox;
  $("#lightbox").onclick = (e) => { if (e.target.id === "lightbox") closeLightbox(); };
  $("#pauseBtn").onclick = () => { PAUSED = !PAUSED; $("#pauseBtn").textContent = PAUSED ? "Resume" : "Pause"; $("#pauseBtn").classList.toggle("primary", PAUSED); };
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if ($("#lightbox").classList.contains("open")) return closeLightbox();
    if ($("#drawer").classList.contains("open")) return closeMessage();
    const m = document.querySelector(".panel.max");
    if (m) setMax(m, false);
  });
}

// ------------------------------------------------------------------ image preview
function boxesHtml(regions) {
  return (regions || []).map((b) => `<div class="box" style="left:${b.x * 100}%;top:${b.y * 100}%;width:${b.w * 100}%;height:${b.h * 100}%"><span>${esc(b.label)}</span></div>`).join("");
}
function openLightbox(url, regions, caption) {
  $("#lbPhoto").innerHTML = `<img src="${esc(url)}" alt="">${boxesHtml(regions)}`;
  $("#lbCap").innerHTML = caption ? esc(caption) : "";
  $("#lightbox").classList.add("open");
}
function closeLightbox() { $("#lightbox").classList.remove("open"); }

// ------------------------------------------------------------------ message inspector (human-readable view of one topic message)
const SENSOR_LABEL = { connector_temp_c: ["Connector temperature", "°C"], cabinet_temp_c: ["Cabinet temperature", "°C"], fan_rpm: ["Fan speed", "rpm"], output_kw: ["Output power", "kW"] };
const DECISION = { route_to_engineer: "route to a field technician", escalate_l2: "escalate to the senior engineer (L2)", provisional: "provisional: no routing on partial evidence" };
const person = (id) => META?.people?.[id]?.name || id;
const modeName = (m) => (m && META?.modes?.[m]) ? `${META.modes[m]} (${m})` : (m || "");
const checkName = (id) => META?.checks?.[id] ? `${id} ${META.checks[id].name}` : (id || "");
function fmt(v) {
  if (v == null || v === "") return '<span class="small">—</span>';
  if (Array.isArray(v)) return v.length && typeof v[0] !== "object" ? esc(v.join(", ")) : `<pre class="raw">${esc(JSON.stringify(v, null, 2))}</pre>`;
  if (typeof v === "object") return `<pre class="raw">${esc(JSON.stringify(v, null, 2))}</pre>`;
  if (typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v)) return `${esc(new Date(v).toLocaleString())}`;
  if (typeof v === "string" && (v.startsWith("{") || v.startsWith("["))) { try { return `<pre class="raw">${esc(JSON.stringify(JSON.parse(v), null, 2))}</pre>`; } catch {} }
  return esc(String(v));
}
function fieldsTable(obj, keys) {
  const ks = (keys || Object.keys(obj)).filter((k) => obj[k] !== undefined);
  return `<div class="fields">${ks.map((k) => `<div class="k">${esc(k.replace(/_/g, " "))}</div><div>${fmt(obj[k])}</div>`).join("")}</div>`;
}
function photoBlock(url, regions) {
  return url ? `<div class="msg-sec">Photo</div><div class="photo"><img src="${esc(url)}" data-lb="1" alt="">${boxesHtml(regions)}</div>` : "";
}
function humanize(topic, m) {
  const kb = META?.kb?.[m.code] || {};
  const tag = (sev) => `<span class="tag ${(sev || "")[0]}">${esc(sev)}</span>`;
  switch (topic) {
    case "device_events":
      return { title: `${m.code} on ${m.charger_id}`, lead: `Charger <b>${esc(m.charger_id)}</b> reported <code>${esc(m.code)}</code> ${tag(m.severity)}${kb.meaning ? ` — ${esc(kb.meaning)}` : ""}${m.source === "screen_photo" ? " <i>(read from a photo of the charger's screen)</i>" : ""}`,
        body: fieldsTable({ charger: m.charger_id, operator: META?.tenants?.[m.operator]?.name || m.operator, time: m.ts, severity: m.severity, ocpp_error: kb.ocpp_error, subsystem: m.subsystem, what_to_do: kb.action, source: m.source, raw_status_line: m.evt_text }) };
    case "sensor_readings": {
      const [label, unit] = SENSOR_LABEL[m.sensor] || [m.sensor, ""];
      return { title: `${label} · ${m.charger_id}`, lead: `<b>${esc(m.charger_id)}</b>: ${esc(label)} is <b>${esc(m.value)} ${unit}</b>`, body: fieldsTable({ charger: m.charger_id, sensor: m.sensor, value: `${m.value} ${unit}`, time: m.ts }) };
    }
    case "cases":
      return { title: `Case ${m.case_id}`, lead: m.trigger === "fleet_watch" ? `Fleet-watch opened preventive case <b>${esc(m.case_id)}</b> on <b>${esc(m.charger_id)}</b>: ${esc(m.reason || m.title)}` : `Case <b>${esc(m.case_id)}</b> opened (${esc(m.trigger)}, ${esc(m.priority)}) on <b>${esc(m.charger_id)}</b>: ${esc(m.title)}`,
        body: fieldsTable({ priority: m.priority, status: m.status, trigger: m.trigger, rule: m.rule, event_codes: m.codes ? Object.entries(m.codes).map(([k, v]) => `${k} ×${v}`) : undefined, recommended_check: m.recommended_check ? `${m.recommended_check.check_id} ${m.recommended_check.name}` : undefined, source_case: m.source_case, time: m.ts }) + `<div style="margin-top:10px"><button class="btn sm" onclick="selectCase('${esc(m.case_id)}'); closeMessage();">Open case</button></div>` };
    case "diagnoses":
      return { title: `Diagnosis v${m.version} · ${m.case_id}`, lead: `Diagnosis <b>v${m.version}</b> (${esc(m.status)}${m.provisional ? ", provisional" : ""}) for case <b>${esc(m.case_id)}</b>: most likely <b>${esc(m.causes?.[0]?.name || m.top_mode)}</b> at <b>${pct(m.top_confidence)}</b> → ${esc(DECISION[m.decision] || m.decision)}.`,
        body: `${bars(m)}${factors(m)}<div class="summary">${esc(m.summary || "")}</div>${(m.reasoning || []).length ? `<div class="msg-sec">Reasoning</div><ul class="tight">${m.reasoning.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>` : ""}
          ${m.changes ? `<div class="msg-sec">What changed</div><div>${esc(m.changes)}</div>` : ""}<div class="msg-sec">Details</div>${fieldsTable({ next_check: m.next_check ? `${m.next_check.check_id} ${m.next_check.name} (${m.next_check.minutes} min)` : undefined, trigger: m.trigger_reason, approved_by: m.approved_by, tools_used: m.tools_used, similar_cases: m.similar_case_ids, checks_applied: (m.checks_applied || []).map((c) => `${c.check_id} ${c.result}`), model: m.model, time: m.ts })}` };
    case "critiques":
      return { title: `Critic · ${m.case_id} v${m.version}`, lead: m.verdict === "approve" ? `The Critic <b>approved</b> diagnosis v${m.version} of case ${esc(m.case_id)}. ${esc(m.note || "")}` : `The Critic <b>sent back</b> diagnosis v${m.version} of case ${esc(m.case_id)}.`,
        body: `${(m.issues || []).length ? `<div class="msg-sec">Issues</div><ul class="tight">${m.issues.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : ""}${(m.requests || []).length ? `<div class="msg-sec">Requests</div><ul class="tight">${m.requests.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : ""}<div class="msg-sec">Details</div>${fieldsTable({ verdict: m.verdict, tools_used: m.tools_used, runtime: m.runtime, time: m.ts })}` };
    case "work_orders":
      return { title: `Work order ${m.wo_id}`, lead: `Work order <b>${esc(m.wo_id)}</b> is <b>${esc(m.status)}</b>: ${esc(DECISION[m.decision] || m.decision)} → <b>${esc(m.assignee_name || person(m.assignee))}</b>${m.eta_minutes ? `, ETA ${m.eta_minutes} min` : ""}.`,
        body: `${m.brief ? `<div class="msg-sec">Brief for the technician</div><div style="white-space:pre-wrap">${esc(m.brief)}</div>` : ""}<div class="msg-sec">Details</div>${fieldsTable({ case: m.case_id, priority: m.priority, diagnosis_version: m.diagnosis_version, reason: m.reason, time: m.ts })}` };
    case "parts_reservations":
      return { title: `Part ${m.part}`, lead: `<b>${esc(m.description || m.part)}</b> ×${m.qty} <b>${esc(m.status)}</b> for case ${esc(m.case_id)}.`, body: fieldsTable({ part: m.part, reason: m.reason, lead_time: m.lead_days != null ? `${m.lead_days} days` : undefined, diagnosis_version: m.diagnosis_version, time: m.ts }) };
    case "parts_inventory":
      return { title: `Stock · ${m.part}`, lead: `<b>${esc(META?.parts?.[m.part]?.description || m.part)}</b>: ${m.on_hand} on hand, ${m.reserved} reserved.`, body: fieldsTable({ part: m.part, on_hand: m.on_hand, reserved: m.reserved, available: m.on_hand - m.reserved, time: m.ts }) };
    case "engineer_roster":
      return { title: `Roster · ${m.name}`, lead: `<b>${esc(m.name)}</b> (${esc((m.role || "").replace("_", " "))}, ${esc(m.level)}) is ${m.on_shift ? "<b>on shift</b>" : "off shift"} with ${m.active_cases} active case(s).`, body: fieldsTable({ operator: META?.tenants?.[m.operator]?.name || m.operator, region: m.region, certified_for: m.certs, time: m.ts }) };
    case "inspection_photos":
      return { title: m.kind === "error_screen" ? `Screen photo · ${m.charger_id}` : `Inspection photo · ${m.case_id}`, lead: m.kind === "error_screen" ? `A technician photographed the display of <b>${esc(m.charger_id)}</b>. The Visual Inspector reads the codes and publishes them as charger events.` : `A technician sent a photo for <b>${esc(checkName(m.check_id))}</b> on case ${esc(m.case_id)}. Only this link travels on Kafka; the image stays in object storage.`,
        body: photoBlock(m.url) + `<div class="msg-sec">Details</div>` + fieldsTable({ photo_id: m.photo_id, charger: m.charger_id, link: m.url, time: m.ts }) };
    case "check_results":
      return { title: `${m.check_id} · ${m.case_id}`, lead: `<b>${esc(checkName(m.check_id))}</b>: <span class="res-${esc(m.result)}">${esc((m.result || "").toUpperCase())}</span> — ${esc(m.status)} by ${esc(m.source === "vision" ? "the Visual Inspector" : m.source)}${m.confidence != null ? ` (${pct(m.confidence)})` : ""}.`,
        body: `${m.finding ? `<div class="msg-sec">Finding</div><div>${esc(m.finding)}</div>` : ""}${photoBlock(m.photo_url, m.regions)}<div class="msg-sec">Details</div>${fieldsTable({ case: m.case_id, confirmed_by: m.confirmed_by, model: m.model, time: m.ts })}` };
    case "resolutions":
      return { title: `Resolved · ${m.case_id}`, lead: `Case <b>${esc(m.case_id)}</b> resolved: root cause <b>${esc(modeName(m.root_cause))}</b> — ${esc(m.fix)}.`, body: fieldsTable({ notes: m.notes, engineer: m.engineer, time: m.ts }) };
    case "lessons":
      return { title: `Lesson ${m.lesson_id}`, lead: `Lesson <b>${esc(m.lesson_id)}</b> (${esc(m.status)}): ${esc(m.text)}`, body: fieldsTable({ covers: m.covers, source_case: m.source_case, agent_was_right: m.agent_was_right, approved_by: m.approved_by, time: m.ts }) };
    case "agent_traces":
      if (m.step === "tool_call") return { title: `${m.agent} · ${m.tool}`, lead: `<b>${esc(m.agent)}</b> called the tool <code>${esc(m.tool)}</code>${m.case_id !== "-" ? ` for case ${esc(m.case_id)}` : ""} (${m.ms} ms).`, body: `<div class="msg-sec">Input</div>${fmt(m.input)}<div class="msg-sec">Output</div>${fmt(m.output)}` };
      if (m.step === "model_turn") return { title: `${m.agent} · model turn ${m.turn}`, lead: `<b>${esc(m.agent)}</b> asked ${esc(m.model)} (turn ${m.turn}, ${m.ms} ms, ${m.input_tokens} tokens in / ${m.output_tokens} out)${(m.tool_calls || []).length ? `, which chose: <code>${esc(m.tool_calls.join(", "))}</code>` : ""}.`, body: m.text ? `<div class="msg-sec">Model text</div><div>${esc(m.text)}</div>` : "" };
      return { title: `${m.agent} · ${m.step}`, lead: `<b>${esc(m.agent)}</b>: ${esc(m.step.replace(/_/g, " "))}${m.case_id !== "-" ? ` (case ${esc(m.case_id)})` : ""}.`, body: fieldsTable(Object.fromEntries(Object.entries(m).filter(([k]) => !["agent", "step", "case_id"].includes(k)))) };
    default:
      return { title: topic, lead: `Message on <code>${esc(topic)}</code>.`, body: fieldsTable(m) };
  }
}
function openMessage(topic, m) {
  const h = humanize(topic, m);
  $("#msgTitle").textContent = h.title;
  $("#msgSub").textContent = `${META?.topic_prefix || ""}${topic} · ${m.ts ? new Date(m.ts).toLocaleTimeString([], { hour12: false }) : ""}`;
  $("#msgBody").innerHTML = `<div class="msg-lead">${h.lead}</div>${h.body || ""}
    <details style="margin-top:14px"><summary class="link">Raw message (as on the topic)</summary><pre class="raw">${esc(JSON.stringify(m, null, 2))}</pre></details>`;
  for (const im of document.querySelectorAll("#msgBody [data-lb]")) im.onclick = () => openLightbox(im.getAttribute("src"), topic === "check_results" ? m.regions : null, m.finding || "");
  $("#drawer").classList.add("open");
}
function closeMessage() { $("#drawer").classList.remove("open"); if (SEL_ROW) { SEL_ROW.classList.remove("sel"); SEL_ROW = null; } }

// ------------------------------------------------------------------ boot
async function refreshLive() {
  try { [LIVE, IMPACT] = await Promise.all([api("/api/live"), api("/api/impact")]); } catch { return; }
  renderKpis();
}
function renderKpis() {
  const k = IMPACT;
  if (!k) return;
  const fmtS = (x) => (x == null ? "–" : x < 120 ? `${Math.round(x)}<small>s</small>` : `${(x / 60).toFixed(1)}<small>min</small>`);
  const items = [
    ["teal", fmtS(k.fault_to_work_order_s), `Fault → work order (median of ${k.work_orders})`, "From case opened to a technician's work order, measured on Kafka timestamps"],
    ["", k.early_warning_lead_s != null ? `${Math.round(k.early_warning_lead_s)}<small>s</small>` : (k.early_warnings ? `${k.early_warnings}<small>open</small>` : "–"), "Early warning before the fault code", "Flink ML_DETECT_ANOMALIES flagged the sensor this long before the charger reported a fault"],
    ["red", `₹${(k.revenue_at_risk_inr_per_h || 0).toLocaleString("en-IN")}<small>/h</small>`, `Revenue at risk · ${k.chargers_down} charger(s) down`, `Down chargers' kW × ${k.assumptions.utilisation * 100}% utilisation × ₹${k.assumptions.tariff_inr_per_kwh}/kWh`],
    ["violet", `${k.preventive_cases}`, "Preventive cases (same batch / firmware)", "Fleet-watch flagged peers before they fail"],
    ["", k.parts_ready_rate == null ? "–" : `${Math.round(k.parts_ready_rate * 100)}<small>%</small>`, "Parts reserved before dispatch", "Work orders whose parts were reserved by the time the technician was assigned (first-time fix)"],
    ["", k.history_downtime_h == null ? "<small>open Lakehouse</small>" : `${k.history_downtime_h}<small>h</small>`, "Avg downtime before (Tableflow history)", "Average downtime of past resolved cases, from a Flink snapshot query over the Iceberg table"],
  ];
  const h = items.map(([cls, v, l, t]) => `<div class="kpi ${cls}" title="${esc(t)}"><div class="v">${v}</div><div class="l">${esc(l)}</div></div>`).join("");
  if (h !== renderKpis.last) { renderKpis.last = h; $("#kpis").innerHTML = h; }
}

// ------------------------------------------------------------------ lakehouse (Tableflow)
function renderLake() {
  const b = $("#lakeBody");
  const r = HIST?.result;
  const cal = HIST?.calibration || {};
  if (HIST?.running) { b.innerHTML = `<div class="small">Running Flink snapshot queries over the Tableflow tables…</div>`; return; }
  if (!r) { b.innerHTML = `<div class="small">${HIST?.error ? esc(HIST.error) : "Run the queries to read the history from Iceberg (Tableflow) with Flink snapshot mode."}</div>`; return; }
  const calRows = r.calibration.map((x) => `<span>${Math.round(x.band * 100)}–${Math.round(x.band * 100 + 20)}%</span>
      <div class="tr" title="predicted ${pct(x.predicted)} · measured ${pct(x.measured)} · ${x.n} cases"><div class="p" style="width:${x.predicted * 100}%"></div><div class="m" style="width:${x.measured * 100}%"></div></div>
      <span>${pct(x.measured)} <span class="small">n=${x.n}</span></span>`).join("");
  const modes = r.by_mode.map((x) => `<tr><td>${esc(x.root_cause)}</td><td>${esc(x.name)}</td><td>${x.n}</td><td>${x.downtime_h.toFixed(1)} h</td><td>${x.labor_h.toFixed(1)} h</td><td>${pct(x.first_time_fix)}</td></tr>`).join("");
  const live = r.live_cases.map((x) => `<span class="chip"><b>${x.n}</b> ${esc(x.trigger)}</span>`).join(" ");
  b.innerHTML = `
    <div class="card"><h4>Is the confidence honest? <span class="small">predicted vs measured accuracy per band · ${esc(META.topic_prefix)}case_history</span></h4>
      <div class="legend"><span><i style="background:var(--line2)"></i>predicted</span><span><i style="background:var(--teal)"></i>measured</span></div>
      <div class="cal">${calRows}</div>
      <div style="display:flex;gap:8px;align-items:center;margin-top:10px;flex-wrap:wrap">
        <span class="small">Scoring uses <b>${esc(cal.version)}</b>${cal.source ? ` (${esc(cal.source)})` : ""}: ${(cal.points || []).map((p) => `${p[0]}→${p[1]}`).join(" · ")}</span>
        <button class="btn primary sm" id="recal">Recalibrate from lakehouse</button>${cal.previous ? `<button class="btn sm" id="calReset">Reset to ${esc(cal.previous.version)}</button>` : ""}
      </div></div>
    <div class="card"><h4>Downtime and first-time fix by failure mode <span class="small">history before agents</span></h4>
      <table class="grid-t"><thead><tr><th>Mode</th><th>Failure</th><th>Cases</th><th>Downtime</th><th>Labour</th><th>First-time fix</th></tr></thead><tbody>${modes}</tbody></table></div>
    <div class="card"><h4>Live cases in the same lakehouse <span class="small">${esc(META.topic_prefix)}cases, Iceberg + newest Kafka records</span></h4>${live}</div>
    <div class="card"><h4>SQL <span class="small">Flink, 'sql.snapshot.mode' = 'now' · ${r.seconds} s for all three</span></h4>${Object.values(r.sql).map((q) => `<pre class="sql">${esc(q)}</pre>`).join("")}</div>`;
  const rc = $("#recal");
  if (rc) rc.onclick = async () => { try { const n = await post("/api/recalibrate"); toast(`Calibration <b>${esc(n.version)}</b> applied: score_causes now uses what the lakehouse measured.`); await loadLake(); } catch (e) { toast(esc(e.message)); } };
  const rs = $("#calReset");
  if (rs) rs.onclick = async () => { await post("/api/calibration/reset"); toast("Calibration reset."); await loadLake(); };
}
async function loadLake() { HIST = await api("/api/history"); renderLake(); }
async function runLake() {
  await post("/api/history/run"); HIST = { ...(HIST || {}), running: true }; renderLake();
  for (let i = 0; i < 90; i++) { await new Promise((r) => setTimeout(r, 1500)); HIST = await api("/api/history"); if (!HIST.running) break; }
  renderLake(); refreshLive();
}
function initLake() {
  $("#lakeClose").innerHTML = $("#msgClose").innerHTML;
  $("#lakeBtn").onclick = async () => { $("#lake").classList.add("open"); await loadLake(); if (!HIST?.result && !HIST?.running) runLake(); };
  $("#lakeClose").onclick = () => $("#lake").classList.remove("open");
  $("#lakeRun").onclick = runLake;
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") $("#lake").classList.remove("open"); });
}

async function refresh() {
  try { STATE = await api("/api/state"); } catch { return; }
  renderHeader(); renderFleet(); renderCases();
  if (SEL) loadCase();
}
async function boot() {
  META = await api("/api/meta");
  $("#appName").textContent = META.app_name; document.title = `${META.app_name} on Streamhouse`;
  $("#logo").textContent = META.app_name.replace(/[^A-Z]/g, "").slice(0, 3) || META.app_name.slice(0, 2);
  $("#scenario").innerHTML = Object.entries(META.scenarios).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join("");
  $("#injectBtn").onclick = async () => {
    const r = await post("/api/inject", { scenario: $("#scenario").value });
    toast(`<b>Fault injected:</b> ${esc(r.label)}<br><span class="small">Expect: ${esc(r.expect)}</span>`);
  };
  addScreenButton();
  initPanels();
  initLake();
  renderMesh();
  await refreshLive();
  await refresh();
  setInterval(refresh, 1500);
  setInterval(refreshLive, 3000);
  setInterval(async () => { META = { ...META, ...(await api("/api/meta")) }; }, 5000);
  const es = new EventSource("/api/stream");
  es.onmessage = (e) => {
    const { topic, m } = JSON.parse(e.data);
    onTopic(topic, m); streamLine(topic, m);
    if (topic === "cases" && m.trigger !== "fleet_watch" && !SEL) selectCase(m.case_id);
    if (topic === "cases" && m.trigger === "anomaly") toast(`<b>${esc(m.case_id)}</b> early warning on ${esc(m.charger_id)}: Flink ML flagged ${esc(m.anomaly?.sensor || "a sensor")} before any fault code`);
    else if (topic === "cases" && m.trigger === "anomaly+sentinel") toast(`<b>${esc(m.case_id)}</b>: fault codes arrived ${m.lead_s ?? "?"} s after the early warning`);
    else if (topic === "cases" && m.trigger !== "fleet_watch") toast(`<b>${esc(m.case_id)}</b> opened by ${m.trigger === "screen_photo" ? "a screen photo" : "Sentinel"} on ${esc(m.charger_id)}`);
  };
}
boot();
