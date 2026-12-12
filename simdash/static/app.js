"use strict";

// ---------- helpers ----------
const $ = (s, root = document) => root.querySelector(s);
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function fmtLap(t) {
  if (t == null || t <= 0) return "–";
  const m = Math.floor(t / 60);
  const s = (t - m * 60).toFixed(3).padStart(6, "0");
  return `${m}:${s}`;
}
// signed difference: +1.20, −0.35, ±0.00 when it rounds to zero
function fmtDiff(v, digits = 0) {
  const a = Math.abs(v).toFixed(digits);
  return (+a === 0 ? "±" : v > 0 ? "+" : "−") + a;
}
const fmtSec = (t) => (t == null || t <= 0 ? "–" : t.toFixed(3));
function fmtDur(s) {
  if (s == null) return "–";
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}h${String(m).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}
function fmtClock(s) {
  if (s == null) return "";
  s = Math.max(0, Math.round(s));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} left`;
}
const pref = {
  get(k, d) { try { const v = localStorage.getItem("simdash." + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("simdash." + k, JSON.stringify(v)); } catch { /* private mode */ } },
};

function fitCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

// ---------- tabs ----------
let currentTab = "live";
function showTab(name) {
  currentTab = name;
  document.querySelectorAll("nav button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === "tab-" + name));
  if (name === "history") loadSessions();
  if (name === "progress") loadProgress();
  if (name === "genie") loadPilotTab();
  if (name === "edges") loadEdges(true);
  if (name !== "genie" && pf.replay) stopPilotReplay();
  if (name !== "genie" && typeof gp !== "undefined" && gp.playing) gcPlayStop();
  if (name === "shakers" && !sh.dirty) loadShakers();
  if (name === "shakers") { loadHaptics(); loadShaping(); } else if (hp.timer) { clearInterval(hp.timer); hp.timer = null; }
  if (name === "system") { loadSystem(); loadSystemLog(); }
  if (name === "leds") loadLeds(); else if (led.timer) stopLeds();
  if (name === "motion") loadMotion(); else if (mo) { stopMotionDemo(); clearTimeout(mo.pollT); $("#mo-geo-unlock").checked = false; lockGeometry(); }
  // drop a link's hash once its tab is left (#session=… belongs to history)
  const own = { history: /^#session=/, progress: /^#progress(=|$)/, genie: /^#genie$/, edges: /^#edges$/, shakers: /^#(shakers|haptics)$/, system: /^#system$/, leds: /^#leds$/, motion: /^#motion$/ }[name];
  if (location.hash && !own?.test(location.hash)) history.replaceState(null, "", location.pathname);
  live.dirty = true;
}
document.querySelectorAll("nav button").forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));

// ---------- map transform (shared by live, replay and lap maps) ----------
// Screen coordinates with y pointing down. Default: world -x right, +z down.
let mapMirror = pref.get("mapMirror", false);
let mapRot = pref.get("mapRot", 0);
// AMS2 world axes are left-handed: negate x so tracks are not drawn mirrored
function mapXY(x, z) {
  let X = mapMirror ? x : -x, Y = z;
  for (let k = 0; k < mapRot; k++) [X, Y] = [-Y, X];
  return [X, Y];
}
// natural colours (grass, gravel, kerbs, tarmac) on the canvas maps that have mapped track edges
let mapNatural = pref.get("edNatural", true);
function setMapNatural(on) {
  mapNatural = on;
  pref.set("edNatural", on);
  if (typeof ed !== "undefined") ed.natural = on;
  $("#map-natural").classList.toggle("on", on);
  if (typeof renderEdgeLook === "function") renderEdgeLook();
  redrawMaps();
}
$("#map-natural").onclick = () => setMapNatural(!mapNatural);
$("#map-natural").classList.toggle("on", mapNatural);
$("#map-mirror").onclick = () => { mapMirror = !mapMirror; pref.set("mapMirror", mapMirror); redrawMaps(); };
$("#map-rotate").onclick = () => { mapRot = (mapRot + 1) % 4; pref.set("mapRot", mapRot); redrawMaps(); };
function redrawMaps() {
  live.dirty = true;
  if (hist.lapData) drawLapMap();
  if (replay.cars) drawReplay();
  rp.lastDraw = -1;
  if (currentTab === "edges") drawEdgeMap();
  if (currentTab === "genie" && typeof gc !== "undefined") { drawGcMap(); drawGcHeat(); }
}

// view (optional), in map coordinates: { bounds: [x0, x1, y0, y1], marks: [{ p: [X, Y], color }],
//   labels: [{ p, text }] (corner names), ticks: [{ a, b, text }] (sector start lines) }
function drawMap(canvas, outline, cars, startLine, view = null) {
  const { ctx, w, h } = fitCanvas(canvas);
  const pts = (outline || []).map((p) => mapXY(p[0], p[1]));
  const carPts = cars.map((c) => ({ ...c, p: mapXY(c.x, c.z) }));
  const boundPts = pts.length > 20 ? pts : pts.concat(carPts.map((c) => c.p));
  if (!boundPts.length) {
    ctx.fillStyle = css("--muted");
    ctx.font = "13px system-ui";
    ctx.textAlign = "center";
    ctx.fillText("No track outline yet: it is drawn as you drive", w / 2, h / 2);
    return;
  }
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  if (view?.bounds) [x0, x1, y0, y1] = view.bounds;
  else for (const [X, Y] of boundPts) { x0 = Math.min(x0, X); x1 = Math.max(x1, X); y0 = Math.min(y0, Y); y1 = Math.max(y1, Y); }
  const pad = 22;
  const sc = Math.min((w - 2 * pad) / Math.max(x1 - x0, 1), (h - 2 * pad) / Math.max(y1 - y0, 1));
  const ox = (w - (x1 - x0) * sc) / 2, oy = (h - (y1 - y0) * sc) / 2;
  const S = ([X, Y]) => [ox + (X - x0) * sc, oy + (Y - y0) * sc];
  canvas.mapS = S;  // for hover lookups (track edges map)

  if (view?.natural && view.edges) drawNatural(ctx, S, sc, pts, view.edges, w, h);
  if (pts.length > 1) {
    ctx.lineJoin = ctx.lineCap = "round";
    ctx.strokeStyle = css("--neutral");
    ctx.lineWidth = 9;
    ctx.beginPath();
    if (view?.edges) ctx.lineWidth = view.natural ? 1 : view.edges.colours ? 3 : 4;
    if (view?.natural) { ctx.strokeStyle = css("--text-2"); ctx.setLineDash([4, 6]); }
    pts.forEach((p, i) => { const [a, b] = S(p); i ? ctx.lineTo(a, b) : ctx.moveTo(a, b); });
    ctx.stroke();
    ctx.setLineDash([]);
    if (view?.edges && !view.natural) drawEdges(ctx, S, view.edges);
    if (startLine && pts.length > 3) {
      const [ax, ay] = S(pts[0]), [bx, by] = S(pts[3]);
      const len = Math.hypot(bx - ax, by - ay) || 1;
      const nx = -(by - ay) / len, ny = (bx - ax) / len;
      ctx.strokeStyle = css("--text");
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(ax - nx * 9, ay - ny * 9);
      ctx.lineTo(ax + nx * 9, ay + ny * 9);
      ctx.stroke();
    }
  }
  if (pts.length > 1) {
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.font = "600 11px system-ui";
    ctx.lineWidth = 2;
    for (const t of view?.ticks || []) {
      const [ax, ay] = S(t.a), [bx, by] = S(t.b);
      ctx.strokeStyle = css("--text-2");
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
      ctx.fillStyle = css("--text-2");
      ctx.fillText(t.text, bx + 3, by);
    }
    ctx.textAlign = "center";
    ctx.font = "11px system-ui";
    ctx.lineWidth = 3;
    ctx.strokeStyle = css("--surface");
    ctx.fillStyle = css("--text");
    for (const l of view?.labels || []) {
      const [a, b] = S(l.p), half = ctx.measureText(l.text).width / 2 + 3;
      if (a < 0 || a > w || b < 0 || b > h) continue;  // corner outside a zoomed map
      const x = clamp(a, half, w - half), y = clamp(b - 14, 8, h - 8);  // keep names near the edge readable
      ctx.strokeText(l.text, x, y);
      ctx.fillText(l.text, x, y);
    }
  }
  if (view?.missing && pts.length > 1) drawMissing(ctx, S, outline, view.missing, view.length, sc);
  for (const m of view?.marks || []) {
    const [a, b] = S(m.p);
    ctx.beginPath();
    ctx.arc(a, b, 6, 0, 2 * Math.PI);
    ctx.strokeStyle = m.color;
    ctx.lineWidth = 3;
    ctx.stroke();
  }
  carPts.sort((a, b) => (a.player ? 1 : 0) - (b.player ? 1 : 0));
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const c of carPts) {
    const [a, b] = S(c.p);
    const r = c.player ? 11 : 9;
    ctx.globalAlpha = c.pit ? 0.45 : 1;
    ctx.beginPath();
    ctx.arc(a, b, r + 2, 0, 2 * Math.PI);
    ctx.fillStyle = css("--surface");
    ctx.fill();
    ctx.beginPath();
    ctx.arc(a, b, r, 0, 2 * Math.PI);
    ctx.fillStyle = c.player ? css("--s-speed") : css("--car");
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.font = `600 ${c.player ? 11 : 10}px system-ui`;
    ctx.fillText(c.pos || "", a, b + 0.5);
  }
  ctx.globalAlpha = 1;
}

// edges: { left: [[[x, z, d], ...], ...], right: [...], colours } — the track's mapped borders
function drawEdges(ctx, S, edges) {
  ctx.lineWidth = edges.colours ? 2 : 1.5;
  for (const side of ["left", "right"]) {
    ctx.strokeStyle = edges.colours ? css(side === "left" ? "--s-spin" : "--s-speed") : css("--text-2");
    for (const seg of edges[side] || []) {
      ctx.beginPath();
      seg.forEach((p, i) => { const [a, b] = S(mapXY(p[0], p[1])); i ? ctx.lineTo(a, b) : ctx.moveTo(a, b); });
      ctx.stroke();
    }
  }
}

// Natural colours: grass everywhere, what lies beyond each mapped edge (gravel, run-off...) as a band
// outside it, tarmac between the edges (or the racing line widened where an edge is missing),
// red and white kerbs where tyres ran on them. Edge point: [x, z, d, y, kerb, beyond].
const NAT_BEYOND_M = 10, NAT_KERB_M = 1.2;
function drawNatural(ctx, S, sc, pts, edges, w, h) {
  const P = (x, z) => S(mapXY(x, z));
  ctx.fillStyle = css("--nat-grass");
  ctx.fillRect(0, 0, w, h);
  // track width where both edges are known, for the stretches with one edge or none
  const byD = { left: new Map(), right: new Map() };
  for (const side of ["left", "right"]) for (const seg of edges[side] || []) for (const p of seg) byD[side].set(p[2], p);
  const widths = [];
  for (const [dd, l] of byD.left) { const r = byD.right.get(dd); if (r) widths.push(Math.hypot(l[0] - r[0], l[1] - r[1])); }
  widths.sort((a, b) => a - b);
  const width = widths.length > 20 ? widths[widths.length >> 1] : 11;
  if (pts.length > 1) {
    ctx.lineJoin = ctx.lineCap = "round";
    ctx.strokeStyle = css("--nat-road");
    ctx.lineWidth = Math.max(width * sc, 2);
    ctx.beginPath();
    pts.forEach((p, i) => { const [a, b] = S(p); i ? ctx.lineTo(a, b) : ctx.moveTo(a, b); });
    ctx.stroke();
  }
  const quad = (a, b, c, d, fill) => {
    ctx.fillStyle = fill;
    ctx.strokeStyle = fill;  // closes the hairline seams between quads
    ctx.lineWidth = 0.6;
    ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.lineTo(...c); ctx.lineTo(...d); ctx.closePath();
    ctx.fill(); ctx.stroke();
  };
  const beyondCol = { grass: css("--nat-grass"), gravel: css("--nat-gravel"), runoff: css("--nat-runoff"), wall: css("--nat-wall"), other: css("--nat-other") };
  const normals = (seg, out) => seg.map((p, i) => {
    const a = seg[Math.max(i - 1, 0)], b = seg[Math.min(i + 1, seg.length - 1)];
    const fx = b[0] - a[0], fz = b[1] - a[1], n = Math.hypot(fx, fz) || 1;
    return [(-fz / n) * out, (fx / n) * out];  // left of travel is (-fz, fx) in AMS2's x/z
  });
  const layers = [];
  for (const side of ["left", "right"]) {
    const out = side === "left" ? 1 : -1;
    for (const seg of edges[side] || []) layers.push({ seg, nm: normals(seg, out) });
  }
  // 1. beyond the edges (also hides the widened racing line where it spills past a real edge)
  for (const { seg, nm } of layers) for (let i = 0; i + 1 < seg.length; i++) {
    const p = seg[i], q = seg[i + 1], col = beyondCol[p[5]] || beyondCol.grass;
    quad(P(p[0], p[1]), P(q[0], q[1]), P(q[0] + nm[i + 1][0] * NAT_BEYOND_M, q[1] + nm[i + 1][1] * NAT_BEYOND_M),
      P(p[0] + nm[i][0] * NAT_BEYOND_M, p[1] + nm[i][1] * NAT_BEYOND_M), col);
  }
  // 2. tarmac between the two edges
  const road = css("--nat-road");
  for (const [dd, l] of byD.left) {
    const r = byD.right.get(dd), l2 = byD.left.get(dd + BIN_M), r2 = byD.right.get(dd + BIN_M);
    if (r && l2 && r2) quad(P(l[0], l[1]), P(l2[0], l2[1]), P(r2[0], r2[1]), P(r[0], r[1]), road);
  }
  // 3. kerbs, just inside the edge
  const k1 = css("--nat-kerb"), k2 = css("--nat-kerb-2");
  for (const { seg, nm } of layers) for (let i = 0; i + 1 < seg.length; i++) {
    const p = seg[i], q = seg[i + 1];
    if (!p[4] || !q[4]) continue;
    quad(P(p[0], p[1]), P(q[0], q[1]), P(q[0] - nm[i + 1][0] * NAT_KERB_M, q[1] - nm[i + 1][1] * NAT_KERB_M),
      P(p[0] - nm[i][0] * NAT_KERB_M, p[1] - nm[i][1] * NAT_KERB_M), (p[2] / BIN_M) % 2 ? k1 : k2);
  }
}
const BIN_M = 3;  // edges.py BIN

// red dots where an edge is still missing, on that side of the track (missing: { left: [[from_m, to_m]], right })
// lap distance of each outline point: distance along the outline, scaled to the track length
function outlineDist(outline, length) {
  const cum = [0];
  for (let i = 1; i < outline.length; i++) cum.push(cum[i - 1] + Math.hypot(outline[i][0] - outline[i - 1][0], outline[i][1] - outline[i - 1][1]));
  const k = length && cum[cum.length - 1] ? length / cum[cum.length - 1] : 1;
  return cum.map((c) => c * k);
}

function drawMissing(ctx, S, outline, missing, length, sc) {
  const pts = outline.map((p) => mapXY(p[0], p[1]));
  const cum = outlineDist(outline, length), k = 1;
  const off = Math.max(7, 5.5 * sc);  // px: about half the track width, never closer than 7 px to the line
  ctx.fillStyle = css("--critical");
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 1;
  for (const side of ["left", "right"]) {
    const gaps = missing[side] || [];
    let next = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const dd = cum[i] * k;
      if (dd < next || !gaps.some(([a, b]) => dd >= a && dd <= b)) continue;
      next = dd + 15;  // one dot every 15 m
      // that side of the car, in AMS2's x/z: left of travel is (-fz, fx)
      const a = outline[Math.max(i - 1, 0)], b = outline[Math.min(i + 1, outline.length - 1)];
      const fx = b[0] - a[0], fz = b[1] - a[1], n = Math.hypot(fx, fz) || 1, sgn = side === "left" ? 1 : -1;
      const [x0, y0] = S(pts[i]), [x1, y1] = S(mapXY(outline[i][0] - (fz / n) * sgn, outline[i][1] + (fx / n) * sgn));
      const m = Math.hypot(x1 - x0, y1 - y0) || 1;
      ctx.beginPath();
      ctx.arc(x0 + (x1 - x0) / m * off, y0 + (y1 - y0) / m * off, 3.5, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
    }
  }
}
const ALL_MISSING = { left: [[0, 1e9]], right: [[0, 1e9]] };
const edgeGaps = (e) => (e ? e.gaps : ALL_MISSING);

// ---------- live ----------
const live = { data: null, trace: [], dirty: false, trackRev: -1, outline: null, outlineSrc: "", lastTrackFetch: 0, lastTable: 0,
  edges: null, edgesKey: "", edgesFetch: 0 };

function connect() {
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/live`);
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.type === "backlog") { live.trace = m.trace; m.trace.forEach((r) => { focusRow(r); pilotRow(r, false); }); }
    else {
      live.data = m.live;
      if (m.live?.session && m.live.lap) refreshFocusRef(m.live);  // the corner recap works from any tab
      for (const r of m.trace) { live.trace.push(r); focusRow(r); pilotRow(r, true); }
      const last = live.trace.length ? live.trace[live.trace.length - 1][0] : 0;
      let cut = 0;
      while (cut < live.trace.length && live.trace[cut][0] < last - 60) cut++;
      if (cut) live.trace.splice(0, cut);
    }
    live.dirty = true;
  };
  ws.onclose = () => {
    setStatus("", "simdash offline, retrying…");
    setTimeout(connect, 1500);
  };
}

function setStatus(cls, text) {
  $("#status").className = "status " + cls;
  $("#status-text").textContent = text;
}

async function refreshOutline() {
  live.lastTrackFetch = performance.now();
  try {
    const t = await (await fetch("/api/live/track")).json();
    live.outline = t.points;
    live.outlineSrc = t.source;
    live.trackRev = t.rev;
    $("#map-src").textContent = t.source === "lap" ? `outline from a ${fmtLap(t.lap_time)} lap` : "outline: your path so far";
    live.dirty = true;
  } catch { /* retried on next frame */ }
}

async function refreshLiveEdges(s, key) {
  live.edgesKey = key;
  live.edgesFetch = performance.now();
  try {
    const r = await (await fetch(`/api/edges/track?track=${encodeURIComponent(s.track)}&variation=${encodeURIComponent(s.variation)}`)).json();
    if (live.edgesKey === key) { live.edges = r.edges; live.dirty = true; }
  } catch { /* next time */ }
}

function renderLive() {
  const d = live.data;
  if (!d) return;
  const st = d.status;
  setStatus(st === "recording" ? "recording" : st === "mapping" ? "mapping" : st === "paused" ? "paused" : "",
    st === "recording" ? "Recording" : st === "mapping" ? "Mapping edges (not recording)" : st === "paused" ? "Paused" : d.detail || st);
  const liveSh = {};
  for (const [ch, [a, fx]] of Object.entries(d.shakers || {})) liveSh[ch] = { a, fx };
  paintShakerCar("#live-car .spot", liveSh, d.status === "recording" || d.status === "mapping");
  paintPedals("#live-car .pedal-g", d.pedals || {});
  if (!d.car) {
    $("#session-line").innerHTML = `<span class="muted">${esc(d.detail || "Waiting for AMS2")}</span>`;
    drawTrace();
    return;
  }
  const s = d.session, c = d.car, l = d.lap;
  const fl = d.flag || {};
  const flag = fl.colour && fl.colour !== "none" && !/^unknown|^\d/.test(fl.colour)
    ? ` <span class="race-flag flag-${fl.colour.split(" ")[0]}${fl.colour.startsWith("double") ? " flag-yellow" : ""}" title="Race flag${fl.reason && fl.reason !== "none" ? ": " + esc(fl.reason) : ""}">⚑ ${esc(fl.colour)}${fl.reason && fl.reason !== "none" ? ` · ${esc(fl.reason)}` : ""}</span>` : "";
  $("#session-line").innerHTML = flag + ` <b>${esc(s.type)}</b> · ${esc(s.track)} ${esc(s.variation)} · ${esc(s.car)}`
    + ` <span class="muted">(${esc(s.car_class)}) · air ${s.air_temp}° · track ${s.track_temp}°${s.rain > 0 ? " · rain " + Math.round(s.rain * 100) + "%" : ""}</span>`;

  $("#t-speed").textContent = Math.round(c.speed);
  $("#t-gear").textContent = c.gear;
  $("#t-rpm").textContent = `${c.rpm} rpm`;
  const rf = c.max_rpm ? c.rpm / c.max_rpm : 0;
  $("#rpmbar div").style.width = `${clamp(rf, 0, 1) * 100}%`;
  $("#rpmbar").classList.toggle("shift", rf > 0.95);
  $("#t-pos").textContent = l.pos ? `P${l.pos}` : "–";
  $("#t-cars").textContent = s.num_cars > 1 ? `of ${s.num_cars}` : "";
  $("#t-lap").textContent = s.laps_in_event ? `${l.lap}/${s.laps_in_event}` : l.lap || "–";
  $("#t-left").textContent = s.laps_in_event ? "" : fmtClock(s.time_left);
  $("#t-cur").textContent = fmtLap(l.current);
  $("#t-cur").classList.toggle("invalid", l.invalid);
  $("#t-dist").textContent = l.length ? `${l.dist} / ${l.length} m` : "";
  $("#t-last").textContent = fmtLap(l.last);
  $("#t-best").textContent = fmtLap(l.best);
  $("#t-fuel").textContent = c.fuel_l.toFixed(1);

  const bar = (id, v, txt) => { $(id).style.height = `${clamp(v, 0, 1) * 100}%`; $(txt).textContent = Math.round(v * 100); };
  bar("#b-thr", c.throttle, "#v-thr");
  bar("#b-brk", c.brake, "#v-brk");
  bar("#b-clu", c.clutch, "#v-clu");
  const sv = clamp(c.steer, -1, 1);
  Object.assign($("#b-steer").style, { left: `${50 + Math.min(0, sv) * 50}%`, width: `${Math.abs(sv) * 50}%` });
  $("#v-steer").textContent = Math.round(sv * 100);
  $("#abs").classList.toggle("on", c.abs);

  $("#v-g").textContent = `${Math.hypot(c.g_lat, c.g_long).toFixed(2)} g`;
  drawGG();

  for (let i = 0; i < 4; i++) {
    const el = $("#ty" + i), v = c.slip ? c.slip[i] : null;
    if (v == null) {
      el.querySelector(".pct").textContent = "–";
      el.style.backgroundColor = "";
    } else {
      el.querySelector(".pct").textContent = `${v > 0 ? "+" : ""}${Math.round(v * 100)}%`;
      const col = v > 0 ? "var(--s-spin)" : "var(--s-lock)";
      const p = Math.round(clamp(Math.abs(v) / 0.25, 0, 1) * 75);
      el.style.backgroundColor = p > 4 ? `color-mix(in srgb, ${col} ${p}%, var(--surface-2))` : "";
    }
    el.querySelector(".t").textContent = `${["FL", "FR", "RL", "RR"][i]} · ${c.tyre_temp[i]}° · brake ${c.brake_temp[i]}°`;
  }
  $("#slip-note").textContent = c.slip ? "+ wheelspin   − lock-up"
    : "Learning wheel size: coast straight above 50 km/h off the pedals for about 1 s.";
  const a = clamp(c.slip_angle, -15, 15);
  Object.assign($("#b-angle").style, { left: `${50 + Math.min(0, a) / 15 * 50}%`, width: `${Math.abs(a) / 15 * 50}%` });
  $("#v-angle").textContent = c.slip_angle.toFixed(1);
  // rear slip angle, red once past the Oversteer effect's start
  const ov = sh.effects.find((e) => e.effect === "Oversteer");
  $("#v-rear").textContent = (c.rear_slip ?? 0).toFixed(1);
  $("#v-rear").style.color = c.rear_slip > (ov?.threshold ?? 5) ? "var(--critical)" : "";

  drawTrace();

  if (d.track_rev !== live.trackRev || (live.outlineSrc === "trail" && performance.now() - live.lastTrackFetch > 4000)) {
    if (performance.now() - live.lastTrackFetch > 1000) refreshOutline();
  }
  refreshFocusRef(d);
  const ek = `${s.track}|${s.variation}`;
  if (ek !== live.edgesKey || (d.mapping && performance.now() - live.edgesFetch > 5000)) refreshLiveEdges(s, ek);
  const lv = liveMapView();
  drawMap($("#map"), live.outline, d.cars, live.outlineSrc === "lap", live.edges || d.mapping
    ? { ...(lv || {}), edges: live.edges, natural: mapNatural && !!live.edges }
    : lv);
  if (focus.corners[focus.corner] && performance.now() - focus.lastDraw > 300) {
    focus.lastDraw = performance.now();
    drawCornerFocus();
  }

  if (performance.now() - live.lastTable > 250) {
    live.lastTable = performance.now();
    $("#standings tbody").innerHTML = d.cars.map((r) => `<tr class="${r.player ? "player" : ""}">
      <td class="r">${r.pos || ""}</td><td>${esc(r.name)}</td><td class="r">${r.lap}</td>
      <td class="r">${r.player ? "" : (r.gap > 0 ? "+" : "") + r.gap.toFixed(1)}</td>
      <td class="r">${fmtLap(r.last)}</td><td class="r">${fmtLap(r.best)}</td>
      <td class="muted">${esc(r.pit || (r.state !== "racing" && r.state !== "not started" ? r.state : ""))}</td></tr>`).join("");
  }
}

// ---------- corner names and sectors ----------
// AMS2 has no corner names: the user names corners, saved per track layout and matched to the
// detected corners by apex distance. Sector starts come from each lap's recorded sector number.
const cornerNames = {};  // "track|variation" -> [{ apex, name }]
async function loadCornerNames(track, variation) {
  try {
    const r = await fetch(`/api/corners?track=${encodeURIComponent(track)}&variation=${encodeURIComponent(variation)}`);
    cornerNames[`${track}|${variation}`] = r.ok ? await r.json() : [];
  } catch { /* keep the C1, C2... numbers */ }
}
const namedCorner = (tk, c) => (cornerNames[tk] || []).find((n) => Math.abs(n.apex - c.apex) <= 80);
const cornerName = (tk, c, k) => namedCorner(tk, c)?.name || `C${k + 1}`;

async function renameCorner(tk, c, k) {
  const [track, variation] = tk.split("|");
  const name = prompt(`Name for C${k + 1} (apex at ${Math.round(c.apex)} m). Leave empty to go back to C${k + 1}.`,
    namedCorner(tk, c)?.name || "");
  if (name === null) return;
  const r = await fetch("/api/corners", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ track, variation, apex: c.apex, name }) });
  if (!r.ok) return;
  cornerNames[tk] = await r.json();
  if (tk === hist.trackKey && hist.lapData) { drawCorners(); drawLapMap(); drawTraces(); if (replay.cars) drawReplay(); }
  if (tk === focus.trackKey) { liveCornerOptions(); focus.lastDraw = 0; live.dirty = true; }
}

// corner names at each apex and a short line across the track where each sector starts, in map coordinates
function trackMarks(L, tk) {
  if (!L?.lap_dist?.length) return { labels: [], ticks: [] };
  const P = (i) => mapXY(L.x[i], L.z[i]);
  const labels = findCorners(L).map((c, k) => ({ p: P(sampleAt(L, c.apex)), text: cornerName(tk, c, k) }));
  const ticks = [0, ...(L.sectors || [])].map((dd, n) => {
    const i = sampleAt(L, dd), [ax, ay] = P(Math.max(0, i - 3)), [bx, by] = P(Math.min(L.x.length - 1, i + 3));
    const len = Math.hypot(bx - ax, by - ay) || 1, nx = (-(by - ay) / len) * 18, ny = ((bx - ax) / len) * 18, [cx, cy] = P(i);
    return { a: [cx - nx, cy - ny], b: [cx + nx, cy + ny], text: `S${n + 1}` };
  });
  return { labels, ticks };
}
const sectorOf = (L, dd) => 1 + (L.sectors || []).filter((b) => b <= dd).length;

// ---------- live corner focus ----------
// The reference is your best lap on this track layout with this car, from any session. Picking one of
// its corners zooms the track map on it and compares every pass through it with the reference.
// Live trace rows: [ts, speed, throttle, brake, steer, g_lat, g_long, slip_angle, spin, lock,
//                   laps_completed, lap_dist, lap_time, gear, x, z]
const LT = { lap: 10, dist: 11, time: 12, gear: 13 };
const focus = { key: null, lastKey: null, fetching: false, trackKey: "", ref: null, refLabel: "", corners: [], corner: null,
  buf: [], bufLap: null, passDone: true, passes: [], lastDraw: 0 };

const rowsAsLap = (rows) => ({ lap_dist: rows.map((r) => r[LT.dist]), speed: rows.map((r) => r[1]), throttle: rows.map((r) => r[2]),
  brake: rows.map((r) => r[3]), gear: rows.map((r) => r[LT.gear]), lap_time: rows.map((r) => r[LT.time]) });
// part of the lap shown around a corner
const cornerWindow = (c) => [Math.max(c.s, c.apex - 300), Math.min(c.e, c.apex + 200)];

function focusRow(r) {
  if (r.length <= LT.gear) return;
  if (r[LT.lap] !== focus.bufLap) {
    finishPass();
    focus.bufLap = r[LT.lap];
    focus.buf = [];
    focus.passDone = false;
  }
  focus.buf.push(r);
  const c = focus.corners[focus.corner];
  if (c && !focus.passDone && r[LT.dist] > c.e) finishPass();
}

// a pass counts only if it was seen from the corner's segment start (or the lap start) to its end
function finishPass() {
  const c = focus.corners[focus.corner], rows = focus.buf;
  if (!c || focus.passDone || !focus.ref || !rows.length) return;
  focus.passDone = true;
  if (rows[0][LT.dist] > Math.max(c.s, 0) + 100 || (c.e !== Infinity && rows[rows.length - 1][LT.dist] < c.e)) return;
  const a = cornerStats(rowsAsLap(rows), c), b = cornerStats(focus.ref, c);
  if (!a) return;
  const [from, to] = cornerWindow(c);
  focus.passes.unshift({ lap: focus.bufLap + 1, a, dt: b ? a.time - b.time : null,
    rows: rows.filter((r) => r[LT.dist] >= from && r[LT.dist] <= to) });
  focus.passes.length = Math.min(focus.passes.length, 8);
}

async function refreshFocusRef(d) {
  const s = d.session, key = `${s.track}|${s.variation}|${s.car}|${d.lap.best ?? ""}`;
  if (key === focus.key || focus.fetching) return;
  focus.fetching = true;
  try {
    const r = await (await fetch("/api/live/reference")).json();
    focus.key = key;
    // a new best lap may reach the database just after the game reports it: look once more shortly after
    if (key !== focus.lastKey) setTimeout(() => { if (focus.key === key) focus.key = null; }, 3000);
    focus.lastKey = key;
    focus.ref = r.samples?.ts.length ? r.samples : null;
    focus.refLabel = focus.ref ? `vs best ${fmtLap(r.lap_time)} (${new Date(r.started_at * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" })})` : "";
    // the selected corner is kept by apex distance: a new reference can number the corners differently
    const trackKey = `${s.track}|${s.variation}`, sameTrack = trackKey === focus.trackKey;
    const apex = sameTrack && focus.corner != null ? focus.corners[focus.corner].apex
      : pref.get("cornerApex." + trackKey, null);
    focus.corners = focus.ref ? findCorners(focus.ref) : [];
    focus.trackKey = trackKey;
    await loadCornerNames(s.track, s.variation);
    const k = apex == null ? -1 : focus.corners.findIndex((c) => Math.abs(c.apex - apex) <= 80);
    if (k >= 0 && focus.corner != null && sameTrack) focus.corner = k;  // same corner: keep its passes
    else if (k >= 0) setCorner(k);
    else if (focus.corner != null) setCorner(null);
    liveCornerOptions();
  } catch { /* retried on the next frame */ } finally {
    focus.fetching = false;
  }
}

function liveCornerOptions() {
  $("#live-corner").innerHTML = `<option value="">Whole track</option>` + (focus.corners.length
    ? focus.corners.map((c, k) => `<option value="${k}">${esc(cornerName(focus.trackKey, c, k))} · ${Math.round(c.apex)} m</option>`).join("")
    : `<option disabled>corners: drive a valid lap first</option>`);
  $("#live-corner").value = focus.corner ?? "";
}

function setCorner(k) {
  const c = focus.corners[k];
  focus.corner = c ? k : null;
  focus.passes = [];
  // already past this corner's start on the current lap: wait for the next lap
  const last = focus.buf[focus.buf.length - 1];
  focus.passDone = !c || !last || last[LT.dist] > Math.max(c.s, 0) + 100;
  $("#live-corner").value = focus.corner ?? "";
  pref.set("cornerApex." + focus.trackKey, c ? c.apex : null);
  $("#corner-card").hidden = !c;
  if (!c) Plotly.purge("corner-plot");
  focus.lastDraw = 0;
  live.dirty = true;
}
$("#corner-title").onclick = (e) => {
  if (e.target.closest(".rename")) renameCorner(focus.trackKey, focus.corners[focus.corner], focus.corner);
};
$("#live-corner").onchange = (e) => setCorner(e.target.value === "" ? null : +e.target.value);

// corner names and sector lines from the reference lap; with a corner picked, the map zooms on it
// and marks the reference's braking point (red) and apex (blue)
function liveMapView() {
  const c = focus.corners[focus.corner], R = focus.ref;
  if (!R) return null;
  const view = trackMarks(R, focus.trackKey);
  if (!c) return view;
  const [from, to] = cornerWindow(c);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  R.lap_dist.forEach((dd, i) => {
    if (dd < from || dd > to) return;
    const [X, Y] = mapXY(R.x[i], R.z[i]);
    x0 = Math.min(x0, X); x1 = Math.max(x1, X); y0 = Math.min(y0, Y); y1 = Math.max(y1, Y);
  });
  if (x0 === Infinity) return view;
  const pad = Math.max(x1 - x0, y1 - y0) * 0.1 + 15;
  const b = cornerStats(R, c), at = (dd) => { const i = sampleAt(R, dd); return mapXY(R.x[i], R.z[i]); };
  return { ...view, bounds: [x0 - pad, x1 + pad, y0 - pad, y1 + pad],
    marks: [...(b.brake != null ? [{ p: at(b.brake), color: css("--s-brake") }] : []), { p: at(c.apex), color: css("--s-speed") }] };
}

function drawCornerFocus() {
  const c = focus.corners[focus.corner], R = focus.ref;
  const [from, to] = cornerWindow(c);
  $("#corner-title").innerHTML = `${esc(cornerName(focus.trackKey, c, focus.corner))} · apex ${Math.round(c.apex)} m · S${sectorOf(R, c.apex)}`
    + ` <a class="rename" title="Name this corner">✎</a>`;
  $("#corner-ref").textContent = focus.refLabel;
  const inWin = (L) => L.lap_dist.map((dd, i) => i).filter((i) => L.lap_dist[i] >= from && L.lap_dist[i] <= to);
  const series = (L, idx, key, color, dash, width, opacity = 1, yaxis = "y") => ({
    x: idx.map((i) => L.lap_dist[i]), y: idx.map((i) => L[key][i] * (key === "speed" ? 1 : 100)), yaxis,
    type: "scatter", mode: "lines", hoverinfo: "skip", opacity, line: { color: css(color), dash, width } });
  const traces = [];
  // reference dotted, previous pass faint, current lap solid
  const cur = rowsAsLap(focus.buf), prev = focus.passes.find((p) => p.lap !== focus.bufLap + 1);
  for (const [L, dash, width, opacity] of [[R, "dot", 2, 1], [prev && rowsAsLap(prev.rows), "solid", 1.5, 0.35], [cur, "solid", 2.5, 1]]) {
    if (!L) continue;
    const idx = inWin(L);
    traces.push(series(L, idx, "speed", "--s-speed", dash, width, opacity),
      series(L, idx, "throttle", "--s-throttle", dash, width, opacity, "y2"),
      series(L, idx, "brake", "--s-brake", dash, width, opacity, "y2"));
  }
  Plotly.react("corner-plot", traces, plotLayout({
    showlegend: false, margin: { l: 40, r: 8, t: 6, b: 24 }, uirevision: `${focus.trackKey}:${focus.corner}`,
    xaxis: { ...axisStyle(), range: [from, to], fixedrange: true },
    yaxis: { ...axisStyle(), domain: [0.42, 1], fixedrange: true, title: { text: "km/h", font: { size: 10, color: css("--muted") } } },
    yaxis2: { ...axisStyle(), domain: [0, 0.36], range: [-5, 105], fixedrange: true, title: { text: "%", font: { size: 10, color: css("--muted") } } },
  }), { displayModeBar: false, responsive: true, staticPlot: true });

  const b = cornerStats(R, c);
  const diff = (v, r, unit = "") => (v != null && r != null ? ` <span class="muted">${fmtDiff(v - r)}${unit}</span>` : "");
  const brake = (a) => a.brake == null ? `<span class="muted">lift</span>` : `${Math.round(a.brake)} m`
    + (b.brake != null && a !== b ? ` <span class="muted">${Math.abs(a.brake - b.brake) < 3 ? "same" : `${Math.round(Math.abs(a.brake - b.brake))} m ${a.brake > b.brake ? "later" : "earlier"}`}</span>` : "");
  const row = (name, a, dt, cls = "") => `<tr class="${cls}"><td>${name}</td><td class="r">${brake(a)}</td>
    <td class="r">${Math.round(a.entry)}${a === b ? "" : diff(a.entry, b.entry)}</td>
    <td class="r">${Math.round(a.min)}${a === b ? "" : diff(a.min, b.min)}</td>
    <td class="r">${Math.round(a.exit)}${a === b ? "" : diff(a.exit, b.exit)}</td><td class="r">${a.gear ?? ""}</td>
    <td class="r ${dt == null ? "" : dt > 0.005 ? "lost" : dt < -0.005 ? "gained" : ""}">${dt == null ? "" : fmtDiff(dt, 2)}</td></tr>`;
  $("#corner-passes tbody").innerHTML = (b ? row("Reference", b, null, "ref") : "")
    + focus.passes.map((p) => row(`Lap ${p.lap}`, p.a, p.dt)).join("")
    + (focus.passes.length ? "" : `<tr><td colspan="7" class="empty">Drive through the corner: each pass shows up here.</td></tr>`);
}

function drawGG() {
  const { ctx, w, h } = fitCanvas($("#gg"));
  const now = live.trace.length ? live.trace[live.trace.length - 1][0] : 0;
  const recent = live.trace.filter((r) => r[0] > now - 3);
  let maxg = 2;
  for (const r of recent) maxg = Math.min(4, Math.max(maxg, Math.ceil(Math.hypot(r[5], r[6]))));
  const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - 16, k = R / maxg;
  ctx.strokeStyle = css("--grid");
  ctx.lineWidth = 1;
  for (let g = 1; g <= maxg; g++) { ctx.beginPath(); ctx.arc(cx, cy, g * k, 0, 2 * Math.PI); ctx.stroke(); }
  ctx.strokeStyle = css("--axis");
  ctx.beginPath(); ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy); ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R); ctx.stroke();
  ctx.fillStyle = css("--muted");
  ctx.font = "10px system-ui";
  ctx.textAlign = "center";
  ctx.fillText("accel", cx, 9);
  ctx.fillText("brake", cx, h - 3);
  ctx.textAlign = "left"; ctx.fillText("L", 1, cy - 4);
  ctx.textAlign = "right"; ctx.fillText("R", w - 1, cy - 4);
  ctx.fillText(`${maxg} g`, cx + R * 0.71 + 18, cy - R * 0.71);
  // x = lateral (right +), y = longitudinal (accel up)
  const P = (r) => [cx + r[5] * k, cy - r[6] * k];
  ctx.strokeStyle = css("--s-speed");
  ctx.lineWidth = 2;
  ctx.globalAlpha = 0.45;
  ctx.beginPath();
  recent.forEach((r, i) => { const [a, b] = P(r); i ? ctx.lineTo(a, b) : ctx.moveTo(a, b); });
  ctx.stroke();
  ctx.globalAlpha = 1;
  if (recent.length) {
    const [a, b] = P(recent[recent.length - 1]);
    ctx.beginPath(); ctx.arc(a, b, 7, 0, 2 * Math.PI); ctx.fillStyle = css("--surface"); ctx.fill();
    ctx.beginPath(); ctx.arc(a, b, 5, 0, 2 * Math.PI); ctx.fillStyle = css("--s-speed"); ctx.fill();
  }
}

function drawTrace() {
  const { ctx, w, h } = fitCanvas($("#trace"));
  const tr = live.trace;
  if (!tr.length) return;
  const t1 = tr[tr.length - 1][0], t0 = t1 - 30;
  const rows = tr.filter((r) => r[0] >= t0);
  let vmax = 100;
  for (const r of rows) vmax = Math.max(vmax, r[1]);
  vmax = Math.ceil((vmax * 1.05) / 50) * 50;
  const strips = [
    { name: "Speed", unit: "km/h", lo: 0, hi: vmax, frac: 0.3, series: [{ i: 1, c: "--s-speed" }] },
    { name: "Pedals", unit: "%", lo: 0, hi: 1, frac: 0.25, scale: 100, series: [{ i: 2, c: "--s-throttle" }, { i: 3, c: "--s-brake" }] },
    { name: "Wheel slip", unit: "%", lo: -0.3, hi: 0.3, frac: 0.25, scale: 100, zero: true,
      series: [{ f: (r) => (r[8] == null ? null : Math.max(0, r[8])), c: "--s-spin" }, { f: (r) => (r[9] == null ? null : Math.min(0, r[9])), c: "--s-lock" }] },
    { name: "Slip angle", unit: "°", lo: -15, hi: 15, frac: 0.2, zero: true, series: [{ i: 7, c: "--s-angle" }] },
  ];
  const left = 4, right = w - 4, X = (t) => left + ((t - t0) / 30) * (right - left);
  let y = 0;
  ctx.font = "11px system-ui";
  for (const s of strips) {
    const sh = h * s.frac, top = y + 14, bot = y + sh - 4;
    const Y = (v) => bot - ((clamp(v, s.lo, s.hi) - s.lo) / (s.hi - s.lo)) * (bot - top);
    ctx.strokeStyle = css("--grid");
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(left, bot + 0.5); ctx.lineTo(right, bot + 0.5); ctx.stroke();
    if (s.zero) { ctx.strokeStyle = css("--axis"); ctx.beginPath(); ctx.moveTo(left, Y(0) + 0.5); ctx.lineTo(right, Y(0) + 0.5); ctx.stroke(); }
    const last = rows[rows.length - 1];
    const vals = s.series.map((se) => (se.f ? se.f(last) : last[se.i]));
    ctx.fillStyle = css("--text-2");
    ctx.textAlign = "left";
    ctx.fillText(s.name, left, y + 10);
    ctx.textAlign = "right";
    ctx.fillText(vals.map((v) => (v == null ? "–" : (v * (s.scale || 1)).toFixed(s.unit === "°" ? 1 : 0))).join(" / ") + " " + s.unit, right, y + 10);
    for (const se of s.series) {
      ctx.strokeStyle = css(se.c);
      ctx.lineWidth = 2;
      ctx.beginPath();
      let pen = false;
      for (const r of rows) {
        const v = se.f ? se.f(r) : r[se.i];
        if (v == null) { pen = false; continue; }
        const px = X(r[0]), py = Y(v);
        pen ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
        pen = true;
      }
      ctx.stroke();
    }
    y += sh;
  }
}

function frame() {
  if (live.dirty && currentTab === "live") {
    live.dirty = false;
    renderLive();
  }
  requestAnimationFrame(frame);
}
window.addEventListener("resize", () => { live.dirty = true; if (replay.cars) drawReplay(); if (currentTab === "genie" && typeof gc !== "undefined") { drawGcMap(); drawGcHeat(); } });

// ---------- history ----------
// cmp: compare lap number in this session, or null; a lap from another session has only cmpData / cmpLabel
const hist = { sessions: [], ref: null, detail: null, lap: null, lapData: null, cmp: null, cmpData: null, cmpLabel: null,
  lapReq: {}, loaded: {}, shown: new Set(), zoomDist: null, mapRev: null, mapMarker: 0 };

// ---- circuit countries: AMS2 sends only the track and layout names, so the country comes from this table ----
// keys are matched inside the track name (then the layout name), lower case, letters and digits only
const TRACK_COUNTRY = {
  // United Kingdom
  brandshatch: "GB", cadwell: "GB", donington: "GB", knockhill: "GB", oultonpark: "GB", silverstone: "GB", snetterton: "GB",
  thruxton: "GB", croft: "GB", goodwood: "GB", lydden: "GB",
  // United States
  daytona: "US", lagunaseca: "US", roadamerica: "US", roadatlanta: "US", watkinsglen: "US", midohio: "US", longbeach: "US",
  cleveland: "US", indianapolis: "US", fontana: "US", autoclub: "US", virginia: "US", vir: "US", sebring: "US",
  talladega: "US", texasmotor: "US", cota: "US", circuitoftheamericas: "US", sonoma: "US", lasvegas: "US",
  // Brazil
  interlagos: "BR", jacarepagua: "BR", brasilia: "BR", campogrande: "BR", cascavel: "BR", curitiba: "BR", goiania: "BR",
  guapore: "BR", londrina: "BR", salvador: "BR", santacruz: "BR", taruma: "BR", velocitta: "BR", velopark: "BR",
  granjaviana: "BR", speedland: "BR", ascurra: "BR", foz: "BR",
  // rest of Europe
  spielberg: "AT", redbullring: "AT", osterreichring: "AT", spa: "BE", francorchamps: "BE", zolder: "BE",
  hockenheim: "DE", nurburgring: "DE", nordschleife: "DE", norisring: "DE", sachsenring: "DE", oschersleben: "DE",
  monza: "IT", imola: "IT", mugello: "IT", misano: "IT", vallelunga: "IT", ortona: "IT", lemans: "FR", sarthe: "FR",
  paulricard: "FR", magnycours: "FR", dijon: "FR", barcelona: "ES", catalunya: "ES", jerez: "ES", aragon: "ES",
  valencia: "ES", estoril: "PT", portimao: "PT", algarve: "PT", zandvoort: "NL", assen: "NL", hungaroring: "HU",
  brno: "CZ", slovakiaring: "SK", azure: "MC", monaco: "MC", montecarlo: "MC", anderstorp: "SE", mantorp: "SE",
  // rest of the world
  bathurst: "AU", mountpanorama: "AU", adelaide: "AU", phillipisland: "AU", sandown: "AU", kyalami: "ZA",
  buenosaires: "AR", termas: "AR", riohondo: "AR", cordoba: "AR", montreal: "CA", gillesvilleneuve: "CA",
  mosport: "CA", canadiantire: "CA", kansai: "JP", suzuka: "JP", fuji: "JP", sugo: "JP", motegi: "JP", okayama: "JP",
  zhuhai: "CN", shanghai: "CN", ibarra: "EC", yahuarcocha: "EC", sepang: "MY", bahrain: "BH", sakhir: "BH",
  yasmarina: "AE", mexico: "MX", hermanosrodriguez: "MX",
};
const trackNorm = (t) => (t || "").toLowerCase().normalize("NFD").replace(/[^a-z0-9]/g, "");
const TRACK_KEYS = Object.keys(TRACK_COUNTRY).map((k) => [trackNorm(k), TRACK_COUNTRY[k]]).sort((a, b) => b[0].length - a[0].length);
function trackCountry(track, variation) {
  for (const name of [track, variation]) {
    const n = trackNorm(name);
    // short keys (vir, spa, foz...) must be the whole name or its start, not any substring
    const hit = n && TRACK_KEYS.find(([k]) => (k.length <= 4 ? n === k || n.startsWith(k) : n.includes(k)));
    if (hit) return hit[1];
  }
  return null;
}
// flag emoji from a two-letter code (regional indicator letters); a chequered flag when unknown
const countryFlag = (cc) => (cc ? String.fromCodePoint(...[...cc].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)) : "🏁");
const countryNames = (() => { try { return new Intl.DisplayNames(["en"], { type: "region" }); } catch { return null; } })();
const countryName = (cc) => (cc ? countryNames?.of(cc) || cc : "Other");
const NO_CC = "-";  // value of the "Other" country: tracks missing from TRACK_COUNTRY
const ccKey = (cc) => cc || NO_CC, ccOf = (k) => (k === NO_CC ? null : k);
const byCountryName = (a, b) => (a === NO_CC) - (b === NO_CC) || countryName(ccOf(a)).localeCompare(countryName(ccOf(b)));
const trackLabel = (t) => `${countryFlag(trackCountry(t.track, t.variation))} ${esc(t.track)}${t.variation && t.variation !== t.track ? ` · ${esc(t.variation)}` : ""}`;
// a country <select>: "All countries" and each country of the items with a flag and a count
function countrySelect(el, items, cur, noun) {
  const n = new Map();
  for (const x of items) { const k = ccKey(trackCountry(x.track, x.variation)); n.set(k, (n.get(k) || 0) + 1); }
  const keys = [...n.keys()].sort(byCountryName);
  const plural = (k) => (noun ? `${k} ${noun}${k > 1 ? "s" : ""}` : `${k}`);
  el.innerHTML = `<option value="">🌍 All countries (${plural(items.length)})</option>`
    + keys.map((k) => `<option value="${k}">${countryFlag(ccOf(k))} ${esc(countryName(ccOf(k)))} (${plural(n.get(k))})</option>`).join("");
  el.value = keys.includes(cur) ? cur : "";
  return el.value;
}
const inCountry = (x, cc) => !cc || ccKey(trackCountry(x.track, x.variation)) === cc;
// <option>s of the items: grouped under each country's name when no country is picked
function countryOptions(items, cc, opt) {
  if (cc) return items.map(opt).join("");
  const groups = new Map();
  for (const x of items) { const k = ccKey(trackCountry(x.track, x.variation)); groups.set(k, [...(groups.get(k) || []), x]); }
  return [...groups].sort((a, b) => byCountryName(a[0], b[0]))
    .map(([k, xs]) => `<optgroup label="${esc(countryName(ccOf(k)))}">${xs.map(opt).join("")}</optgroup>`).join("");
}

async function loadSessions() {
  try {
    hist.sessions = await (await fetch("/api/sessions")).json();
  } catch {
    return;
  }
  const days = [...new Set(hist.sessions.map((s) => s.day))];
  const sel = $("#f-day"), cur = sel.value;
  sel.innerHTML = `<option value="">All days</option>` + days.map((d) => `<option ${d === cur ? "selected" : ""}>${d}</option>`).join("");
  hist.country = countrySelect($("#f-country"), hist.sessions, hist.country ?? pref.get("sessionsCountry", ""), "session");
  renderSessionTracks();
  renderSessions();
  const m = location.hash.match(/session=([\d-]+:\d+)/);
  if (m && m[1] !== hist.ref) openSession(m[1]);
}

// the track filter: the tracks of the chosen country (all of them grouped by country), with their sessions
function renderSessionTracks() {
  const cur = $("#f-track").value, by = new Map();
  for (const s of hist.sessions.filter((x) => inCountry(x, hist.country))) {
    const k = `${s.track}|${s.variation}`;
    const t = by.get(k) || { key: k, track: s.track, variation: s.variation, n: 0 };
    t.n++;
    by.set(k, t);
  }
  const tracks = [...by.values()].sort((a, b) => a.track.localeCompare(b.track) || a.variation.localeCompare(b.variation));
  $("#f-track").innerHTML = `<option value="">All tracks</option>` + countryOptions(tracks, hist.country,
    (t) => `<option value="${esc(t.key)}">${trackLabel(t)} (${t.n})</option>`);
  $("#f-track").value = by.has(cur) ? cur : "";
}
function renderSessions() {
  const q = $("#f-search").value.trim().toLowerCase();
  const type = $("#f-type").value, day = $("#f-day").value, track = $("#f-track").value;
  const rows = hist.sessions.filter((s) => (!type || s.session_type === type) && (!day || s.day === day)
    && inCountry(s, hist.country) && (!track || `${s.track}|${s.variation}` === track)
    && (!q || [s.track, s.variation, s.car, s.car_class, s.session_type, countryName(trackCountry(s.track, s.variation))].join(" ").toLowerCase().includes(q)));
  $("#f-count").textContent = `${rows.length} session${rows.length === 1 ? "" : "s"}`;
  const tb = $("#sessions-table tbody");
  if (!rows.length) {
    tb.innerHTML = `<tr><td colspan="9" class="empty">${hist.sessions.length ? "No session matches." : "No sessions recorded yet. Drive in AMS2 with simdash running."}</td></tr>`;
    return;
  }
  tb.innerHTML = rows.map((s) => {
    const t = new Date(s.started_at * 1000);
    const pos = s.session_type === "Race" && s.start_pos ? `P${s.start_pos} → P${s.final_pos ?? "?"}` : s.final_pos ? `P${s.final_pos}` : "";
    return `<tr data-ref="${s.ref}" class="${s.ref === hist.ref ? "sel" : ""}">
      <td>${s.day}</td><td>${t.toTimeString().slice(0, 5)}</td>
      <td><span class="pill ${esc((s.session_type || "").toLowerCase())}">${esc(s.session_type)}</span></td>
      <td><span title="${esc(countryName(trackCountry(s.track, s.variation)))}">${countryFlag(trackCountry(s.track, s.variation))}</span> ${esc(s.track)} <span class="muted">${esc(s.variation)}</span></td><td>${esc(s.car)}</td>
      <td class="r">${s.laps ?? 0}</td><td class="r">${fmtLap(s.best_lap)}</td><td class="r">${pos}</td>
      <td class="r">${s.ended_at ? fmtDur(s.driving_s) : "live"}</td></tr>`;
  }).join("");
}
$("#sessions-table tbody").onclick = (e) => { const tr = e.target.closest("tr[data-ref]"); if (tr) openSession(tr.dataset.ref); };
$("#f-search").oninput = renderSessions;
$("#f-type").onchange = renderSessions;
$("#f-day").onchange = renderSessions;
$("#f-country").onchange = (e) => {
  hist.country = e.target.value;
  pref.set("sessionsCountry", hist.country);
  renderSessionTracks();
  renderSessions();
};
$("#f-track").onchange = renderSessions;
$("#f-refresh").onclick = loadSessions;

async function openSession(ref) {
  const r = await fetch(`/api/sessions/${ref}`);
  if (!r.ok) return;
  const d = await r.json();
  hist.ref = ref;
  hist.detail = d;
  hist.trackKey = `${d.session.track}|${d.session.variation}`;
  hist.edges = null;
  fetch(`/api/edges/track?track=${encodeURIComponent(d.session.track)}&variation=${encodeURIComponent(d.session.variation)}`)
    .then((r) => r.json()).then((t) => {
      if (hist.ref !== ref || !t.edges) return;
      hist.edges = t.edges;
      if (hist.lapData) drawLapMap();
      if (replay.cars) drawReplay();
    }).catch(() => {});
  loadCornerNames(d.session.track, d.session.variation).then(() => {
    if (hist.ref === ref && hist.lapData) { drawCorners(); drawLapMap(); drawTraces(); if (replay.cars) drawReplay(); }
  });
  history.replaceState(null, "", `#session=${ref}`);
  renderSessions();
  const s = d.session;
  $("#session-detail").hidden = false;
  $("#d-title").textContent = `${s.session_type} · ${countryFlag(trackCountry(s.track, s.variation))} ${s.track} ${s.variation}`;
  $("#d-sub").textContent = `${s.car} (${s.car_class}) · ${new Date(s.started_at * 1000).toLocaleString()}${d.live ? " · recording now" : ""}`;
  $("#d-csv").href = `/api/sessions/${ref}/samples.csv`;
  $("#d-progress").href = `#progress=${encodeURIComponent(comboKey(s))}`;
  const tile = (label, value, sub = "") => `<div class="tile"><div class="label">${label}</div><div class="value">${value}</div><div class="sub">${sub}</div></div>`;
  $("#d-tiles").innerHTML = [
    tile("Best lap", fmtLap(s.best_lap)),
    tile("Laps", s.laps ?? 0, s.laps_in_event ? `of ${s.laps_in_event}` : ""),
    tile("Position", s.final_pos ? `P${s.final_pos}` : "–", s.start_pos && s.session_type === "Race" ? `started P${s.start_pos}` : ""),
    tile("Result", esc(s.result || "–")),
    tile("Driving", fmtDur(s.driving_s)),
    tile("Cars", s.num_cars ?? "–"),
    tile("Air / track", `${Math.round(s.air_temp)}° / ${Math.round(s.track_temp)}°`, s.rain > 0 ? `rain ${Math.round(s.rain * 100)}%` : ""),
  ].join("");

  const timed = d.laps.filter((l) => l.lap_time);
  const best = timed.filter((l) => l.valid).reduce((a, l) => (!a || l.lap_time < a.lap_time ? l : a), null);
  hist.bestLap = best ? best.lap : null;
  renderLaps();
  $("#compare").value = "";
  fillCompare([]);
  fetch(`/api/sessions/${ref}/references`).then((r) => (r.ok ? r.json() : [])).then((refs) => { if (hist.ref === ref) fillCompare(refs); });
  hist.cmp = null;
  hist.cmpData = null;
  hist.cmpLabel = null;
  hist.lapReq = {};
  hist.loaded = {};
  hist.shown = new Set(d.laps.map((l) => l.lap));
  hist.zoomDist = null;
  d.laps.forEach((l) => getLap(l.lap).then(scheduleLapMap));
  const first = best || timed[timed.length - 1] || d.laps[d.laps.length - 1];
  if (first) selectLap(first.lap);
  else {
    hist.lapData = null;
    Plotly.purge("lap-map");
    Plotly.purge("lap-traces");
    hist.mapRev = null;
    $("#map-laps").innerHTML = "";
    $("#lap-map").innerHTML = $("#lap-traces").innerHTML = `<div class="empty">No completed lap in this session.</div>`;
    $("#corners-table tbody").innerHTML = "";
  }

  $("#results-table tbody").innerHTML = d.participants.map((p) => `<tr class="${p.is_player ? "player" : ""}">
    <td class="r">${p.pos ?? ""}</td><td>${esc(p.name)}</td><td>${esc(p.car)}</td><td class="r">${p.laps_completed ?? ""}</td>
    <td class="r">${fmtLap(p.best_lap)}</td><td class="muted">${esc(p.race_state)}</td></tr>`).join("")
    || `<tr><td colspan="6" class="empty">No participant data.</td></tr>`;
  initReplay(d);
  loadPositions(d);
}

function renderLaps() {
  const d = hist.detail;
  $("#laps-table tbody").innerHTML = d.laps.map((l) => `<tr data-lap="${l.lap}" class="${l.lap === hist.lap ? "sel" : ""}">
    <td class="r">${l.lap}</td>
    <td class="r ${l.lap === hist.bestLap ? "best" : l.valid ? "" : "invalid"}">${fmtLap(l.lap_time)}</td>
    <td class="r">${fmtSec(l.s1)}</td><td class="r">${fmtSec(l.s2)}</td><td class="r">${fmtSec(l.s3)}</td>
    <td class="r">${l.position ?? ""}</td><td class="r">${l.top_speed ? Math.round(l.top_speed) : ""}</td>
    <td class="r">${l.fuel_used ? l.fuel_used.toFixed(2) : ""}</td></tr>`).join("")
    || `<tr><td colspan="8" class="empty">No completed laps.</td></tr>`;
}
$("#laps-table tbody").onclick = (e) => { const tr = e.target.closest("tr[data-lap]"); if (tr) selectLap(+tr.dataset.lap); };
// compare picker values: "N" for lap N of this session, "<ref>/N" for lap N of another session
function fillCompare(refs) {
  const d = hist.detail, cur = $("#compare").value;
  const day = (r) => new Date(r.started_at * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  $("#compare").innerHTML = `<option value="">none</option><optgroup label="This session">`
    + d.laps.map((l) => `<option value="${l.lap}">Lap ${l.lap} · ${fmtLap(l.lap_time)}${l.valid ? "" : " (invalid)"}</option>`).join("")
    + `</optgroup>` + (refs.length ? `<optgroup label="Best laps, other sessions (same track and car)">`
    + refs.map((r) => `<option value="${r.ref}/${r.lap}" data-label="${esc(`${day(r)} lap ${r.lap}`)}">${day(r)} · ${esc(r.session_type)} · lap ${r.lap} · ${fmtLap(r.lap_time)}</option>`).join("")
    + `</optgroup>` : "");
  $("#compare").value = cur;
}
const extLaps = {};
$("#compare").onchange = async (e) => {
  const v = e.target.value, [ref, n] = v.includes("/") ? v.split("/") : [null, v];
  hist.cmp = v && !ref ? +n : null;
  hist.cmpLabel = !v ? null : ref ? e.target.selectedOptions[0].dataset.label : `lap ${n}`;
  hist.cmpData = !v ? null : ref ? await (extLaps[v] ??= fetchLap(n, ref)) : await getLap(hist.cmp);
  drawTraces();
  drawLapMap();
  drawCorners();
};
$("#map-color").onchange = () => drawLapMap();
$("#traces-zoom").onclick = (e) => {
  if (e.target.id === "traces-unzoom") Plotly.relayout("lap-map", { "xaxis.autorange": true, "yaxis.autorange": true });
};
// laps arrive one by one: redraw the map once per frame at most
let lapMapQueued = false;
function scheduleLapMap() {
  if (lapMapQueued) return;
  lapMapQueued = true;
  requestAnimationFrame(() => { lapMapQueued = false; if (hist.lapData) drawLapMap(); });
}

async function fetchLap(n, ref = hist.ref) {
  return (await fetch(`/api/sessions/${ref}/lap/${n}`)).json();
}
// one request per lap, shared by the map, the traces and the compare picker
function getLap(n) {
  const ref = hist.ref;
  hist.lapReq[n] ??= fetchLap(n).then((L) => { if (hist.ref === ref) hist.loaded[n] = L; return L; });
  return hist.lapReq[n];
}

async function selectLap(n) {
  hist.lap = n;
  hist.shown.add(n);
  renderLaps();
  hist.lapData = await getLap(n);
  drawLapMap();
  drawTraces();
  drawCorners();
}

function plotLayout(extra) {
  return {
    paper_bgcolor: css("--surface"), plot_bgcolor: css("--surface"),
    font: { family: "system-ui, sans-serif", size: 11, color: css("--text-2") },
    margin: { l: 48, r: 12, t: 8, b: 30 },
    hoverlabel: { bgcolor: css("--surface-2"), bordercolor: css("--axis"), font: { color: css("--text") } },
    ...extra,
  };
}
const axisStyle = () => ({ gridcolor: css("--grid"), zerolinecolor: css("--axis"), linecolor: css("--axis"), tickfont: { color: css("--muted") } });

function worstSlip(L) {
  return L.ts.map((_, i) => {
    const w = [L.slip_fl[i], L.slip_fr[i], L.slip_rl[i], L.slip_rr[i]].filter((v) => v != null);
    if (!w.length) return 0;
    const hi = Math.max(...w), lo = Math.min(...w);
    return hi > -lo ? hi : lo;
  });
}

// analysed lap blue, compare lap orange, the other laps cycle through the remaining series colours
const LAP_COLOURS = ["--s-throttle", "--s-angle", "--s-lock", "--s-clutch", "--s-brake"];
function lapSwatch(n) {
  if (n === hist.lap) return css("--s-speed");
  if (n === hist.cmp) return css("--s-spin");
  const others = hist.detail.laps.map((l) => l.lap).filter((m) => m !== hist.lap && m !== hist.cmp);
  return css(LAP_COLOURS[others.indexOf(n) % LAP_COLOURS.length]);
}

// colour by sector ranking: one hue per sector, darker = faster among the shown laps
const SECTOR_HUES = ["--s-speed", "--s-brake", "--s-throttle"];
// "#rrggbb" a mixed with b: f = 0 gives a, 1 gives b
function mixHex(a, b, f) {
  const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return "#" + x.map((v, i) => Math.round(v + (y[i] - v) * f).toString(16).padStart(2, "0")).join("");
}
// lap -> [S1, S2, S3] colour (null without a time) and rank text, over the shown laps
function sectorShades() {
  const out = {}, laps = hist.detail.laps.filter((l) => hist.shown.has(l.lap));
  laps.forEach((l) => (out[l.lap] = { color: [null, null, null], rank: ["", "", ""] }));
  ["s1", "s2", "s3"].forEach((key, k) => {
    const timed = laps.filter((l) => l[key] > 0).sort((a, b) => a[key] - b[key]);
    const dark = mixHex(css(SECTOR_HUES[k]), "#000000", 0.35);
    timed.forEach((l, r) => {
      const f = timed.length > 1 ? r / (timed.length - 1) : 0;  // 0 fastest, 1 slowest
      out[l.lap].color[k] = mixHex(dark, "#ffffff", 0.78 * f);
      out[l.lap].rank[k] = `S${k + 1} ${fmtSec(l[key])} (P${r + 1}/${timed.length})`;
    });
  });
  return out;
}

function renderMapLaps() {
  const d = hist.detail, byLap = $("#map-color").value === "lap", bySector = $("#map-color").value === "sectors";
  const shades = bySector ? sectorShades() : null;
  const all = d.laps.every((l) => hist.shown.has(l.lap)), none = !d.laps.some((l) => hist.shown.has(l.lap));
  $("#map-laps").innerHTML = `<label class="all"><input type="checkbox" data-lap="all" ${all ? "checked" : ""}> All laps</label>`
    + d.laps.map((l) => `<label class="${l.lap === hist.lap ? "sel" : ""}" title="${l.lap === hist.lap ? "analysed lap" : l.lap === hist.cmp ? "compare lap" : ""}">
      <input type="checkbox" data-lap="${l.lap}" ${hist.shown.has(l.lap) ? "checked" : ""}>
      ${byLap ? `<span class="sw" style="background:${lapSwatch(l.lap)}"></span>` : ""}${shades?.[l.lap]
        ? shades[l.lap].color.map((c, k) => `<span class="sw sq" title="${shades[l.lap].rank[k]}" style="background:${c || "transparent"}"></span>`).join("") : ""}L${l.lap}
      <span class="t num ${l.lap === hist.bestLap ? "best" : l.valid ? "" : "invalid"}">${fmtLap(l.lap_time)}</span></label>`).join("");
  $("#map-laps input[data-lap=all]").indeterminate = !all && !none;
}
$("#map-laps").onchange = (e) => {
  const v = e.target.dataset.lap;
  if (v === "all") hist.shown = new Set(e.target.checked ? hist.detail.laps.map((l) => l.lap) : []);
  else if (e.target.checked) hist.shown.add(+v);
  else hist.shown.delete(+v);
  drawLapMap();
};

// surface classes sent by the lap API (surf_l / surf_r): worst surface under the left or right tyres
const SURFACES = ["track", "kerb", "off"];

// surface under the tyres: class and raw AMS2 name, "kerb (b1 rumbles)"; just "track" on plain road
function surfaceText(L, side, i) {
  const cls = SURFACES[L["surf_" + side][i]], raw = L.terrains?.[L["terr_" + side]?.[i]];
  return cls == null ? "?" : raw && raw !== "road" ? `${cls} (${raw})` : cls;
}

// colour of each raw surface: a hue per family, lighter for each further surface of the same family
const TERRAIN_FAMILIES = [
  [/rumble|drains|^paint concrete$/, "--warning"],
  [/wall|guardrail/, "--critical"],
  [/runoff|illegal/, "--s-lock"],
  [/grass|astroturf|verge/, "--s-throttle"],
  [/gravel|sand|dirt|clay|snow|ice/, "--surf-gravel"],
  [/marbles/, "--s-speed"],  // off-line rubber: own colour, it is still track but loses grip
  [/road|pavement|cobbles|tarmac|train/, "--muted"],
];
function terrainColours(names) {
  const used = {};
  return Object.fromEntries(names.map((name) => {
    const fam = TERRAIN_FAMILIES.find(([re]) => re.test(name))?.[1] || "--s-clutch";
    const j = (used[fam] = (used[fam] ?? -1) + 1);
    return [name, mixHex(css(fam), css("--surface"), Math.min(0.6, j * 0.28))];
  }));
}

// colour by raw surface: worst surface under either side, one trace per surface (legend entries),
// road first so everything else is drawn over it
function terrainTraces(laps) {
  const groups = new Map();
  for (const n of laps) {
    const L = hist.loaded[n];
    if (!L.terrains) continue;
    L.lap_dist.forEach((dd, i) => {
      const l = L.terr_l[i], r = L.terr_r[i];
      if (l == null && r == null) return;
      const left = r == null || (l != null && L.surf_l[i] >= L.surf_r[i]);
      const name = L.terrains[left ? l : r];
      if (!groups.has(name)) groups.set(name, { x: [], y: [], text: [], customdata: [], cls: left ? L.surf_l[i] : L.surf_r[i] });
      const g = groups.get(name), [X, Y] = mapXY(L.x[i], L.z[i]);
      g.x.push(X); g.y.push(-Y); g.customdata.push([n, i]);
      g.text.push(`lap ${n} · ${Math.round(dd)} m · left ${surfaceText(L, "l", i)} · right ${surfaceText(L, "r", i)}`);
    });
  }
  const order = (name) => (name === "road" ? -1 : groups.get(name).cls);
  const names = [...groups.keys()].sort((a, b) => order(a) - order(b) || a.localeCompare(b));
  const colours = terrainColours(names);
  return names.map((name) => {
    const g = groups.get(name);
    return { x: g.x, y: g.y, text: g.text, customdata: g.customdata, name, mode: "markers", type: "scattergl",
      marker: { size: g.cls ? 6 : 5, color: colours[name] }, hovertemplate: "%{text}<extra></extra>" };
  });
}

// one trace per lap and sector, slowest first so the fastest lap of each sector is on top;
// points carry [lap, index] for the hover line in the traces
function sectorTraces(laps) {
  const shades = sectorShades(), traces = [];
  for (let k = 0; k < 3; k++) {
    const key = `s${k + 1}`, time = (n) => hist.detail.laps.find((l) => l.lap === n)?.[key] || Infinity;
    for (const n of laps.filter((n) => shades[n]?.color[k]).sort((a, b) => time(b) - time(a))) {
      const L = hist.loaded[n], idx = L.lap_dist.map((_, i) => i).filter((i) => sectorOf(L, L.lap_dist[i]) === k + 1);
      const xy = idx.map((i) => mapXY(L.x[i], L.z[i]));
      traces.push({ x: xy.map((p) => p[0]), y: xy.map((p) => -p[1]), customdata: idx.map((i) => [n, i]),
        mode: "markers", type: "scattergl", marker: { size: 5, color: shades[n].color[k] },
        text: idx.map((i) => `lap ${n} · ${Math.round(L.lap_dist[i])} m · ${shades[n].rank[k]}`), hovertemplate: "%{text}<extra></extra>" });
    }
  }
  return traces;
}

function drawLapMap() {
  const A = hist.lapData;
  if (!A || !A.ts.length) return;
  renderMapLaps();
  const mode = $("#map-color").value;
  // other laps first, then the compare lap, the analysed lap on top
  const rank = (n) => (n === hist.lap ? 2 : n === hist.cmp ? 1 : 0);
  const laps = [...hist.shown].filter((n) => hist.loaded[n]?.ts.length).sort((a, b) => rank(a) - rank(b) || a - b);
  let cmin, cmax, scale, title;
  if (mode === "speed") {
    cmin = Math.min(...laps.map((n) => Math.min(...hist.loaded[n].speed)));
    cmax = Math.max(...laps.map((n) => Math.max(...hist.loaded[n].speed)));
    scale = [[0, css("--seq-lo")], [1, css("--seq-hi")]]; title = "km/h";
  } else if (mode === "pedals") {
    cmin = -1; cmax = 1;
    scale = [[0, css("--s-brake")], [0.5, css("--neutral")], [1, css("--s-throttle")]]; title = "brake ← → throttle";
  } else if (mode === "slip") {
    cmin = -0.25; cmax = 0.25;
    scale = [[0, css("--s-lock")], [0.5, css("--neutral")], [1, css("--s-spin")]]; title = "lock ← → spin";
  } else if (mode === "surface") {
    cmin = 0; cmax = 2;
    const [t, k, o] = [css("--muted"), css("--warning"), css("--critical")];
    scale = [[0, t], [1 / 3, t], [1 / 3, k], [2 / 3, k], [2 / 3, o], [1, o]]; title = "";
  }
  const traces = mode === "sectors" ? sectorTraces(laps) : mode === "terrain" ? terrainTraces(laps) : laps.map((n, k) => {
    const L = hist.loaded[n], xy = L.x.map((x, i) => mapXY(x, L.z[i]));
    let color, hover;
    if (mode === "speed") {
      color = L.speed;
      hover = L.speed.map((v) => `${Math.round(v)} km/h`);
    } else if (mode === "pedals") {
      color = L.throttle.map((t, i) => t - L.brake[i]);
      hover = L.throttle.map((t, i) => `throttle ${Math.round(t * 100)}% · brake ${Math.round(L.brake[i] * 100)}%`);
    } else if (mode === "slip") {
      color = worstSlip(L);
      hover = color.map((v) => `slip ${Math.round(v * 100)}%`);
    } else if (mode === "surface") {
      color = L.surf_l.map((l, i) => Math.max(l ?? 0, L.surf_r[i] ?? 0));
      hover = L.surf_l.map((l, i) => `left ${surfaceText(L, "l", i)} · right ${surfaceText(L, "r", i)}`);
    } else {
      color = lapSwatch(n);
      hover = L.speed.map((v) => `${Math.round(v)} km/h`);
    }
    const marker = mode === "lap"
      ? { size: n === hist.lap ? 3 : 6, color }  // analysed lap small on top: the laps under it stay visible
      : { size: 5, color, cmin, cmax, colorscale: scale, showscale: k === laps.length - 1,
          colorbar: { title: { text: title, side: "right" }, thickness: 10, outlinewidth: 0, tickfont: { color: css("--muted") },
            ...(mode === "surface" ? { tickvals: [1 / 3, 1, 5 / 3], ticktext: SURFACES } : {}) } };
    return { x: xy.map((p) => p[0]), y: xy.map((p) => -p[1]), mode: "markers", type: "scattergl", marker,
      text: L.lap_dist.map((dd, i) => `lap ${n} · ${Math.round(dd)} m · ${hover[i]} · gear ${L.gear[i]}`),
      hovertemplate: "%{text}<extra></extra>" };
  });
  // kerb and off-track points of every lap on top, else the laps drawn later hide them
  if (mode === "surface") {
    const o = { x: [], y: [], color: [], text: [], customdata: [] };
    traces.forEach((t, k) => t.marker.color.forEach((c, i) => {
      if (!c) return;
      o.x.push(t.x[i]); o.y.push(t.y[i]); o.color.push(c); o.text.push(t.text[i]); o.customdata.push([laps[k], i]);
    }));
    traces.push({ x: o.x, y: o.y, customdata: o.customdata, text: o.text, mode: "markers", type: "scattergl",
      marker: { size: 6, color: o.color, cmin, cmax, colorscale: scale }, hovertemplate: "%{text}<extra></extra>" });
  }
  // mapped track edges under everything (scattergl so the laps' scattergl markers stay on top)
  const edgeTraces = ["left", "right"].map((side) => {
    const x = [], y = [];
    for (const seg of hist.edges?.[side] || []) {
      for (const p of seg) { const [X, Y] = mapXY(p[0], p[1]); x.push(X); y.push(-Y); }
      x.push(null); y.push(null);
    }
    return { x, y, mode: "lines", type: "scattergl", hoverinfo: "skip", showlegend: false,
      line: { color: css("--text-2"), width: 1.5 } };
  }).filter((t) => t.x.length);
  traces.unshift(...edgeTraces);
  hist.mapOffset = edgeTraces.length;
  traces.push({ x: [], y: [], mode: "markers", type: "scatter", hoverinfo: "skip", showlegend: false,
    marker: { size: 14, color: css("--s-speed"), line: { color: css("--surface"), width: 2 } } });
  hist.mapMarker = traces.length - 1;
  hist.mapLaps = laps;
  // keep the zoom while laps are toggled or recoloured; a new session or orientation resets it
  const rev = `${hist.ref}:${mapMirror}:${mapRot}`;
  if (hist.mapRev && rev !== hist.mapRev && hist.zoomDist) { hist.zoomDist = null; drawTraces(); }
  const first = !hist.mapRev;
  hist.mapRev = rev;
  const marks = trackMarks(A, hist.trackKey);
  Plotly.react("lap-map", traces, plotLayout({
    showlegend: mode === "terrain", margin: { l: 8, r: 8, t: 8, b: 8 }, uirevision: rev,
    legend: { x: 0, y: 0, xanchor: "left", yanchor: "bottom", bgcolor: css("--surface"), font: { size: 10, color: css("--text-2") } },
    annotations: marks.labels.map((l) => ({ x: l.p[0], y: -l.p[1], text: esc(l.text), showarrow: true, arrowhead: 0, arrowwidth: 1,
      arrowcolor: css("--muted"), ax: 0, ay: -24, font: { size: 11, color: css("--text") }, bgcolor: css("--surface"), opacity: 0.9 }))
      .concat(marks.ticks.map((t) => ({ x: t.b[0], y: -t.b[1], text: t.text, showarrow: false, xanchor: "left", xshift: 3,
        font: { size: 10, color: css("--text-2") } }))),
    shapes: marks.ticks.map((t) => ({ type: "line", x0: t.a[0], y0: -t.a[1], x1: t.b[0], y1: -t.b[1], line: { color: css("--text-2"), width: 2 } })),
    xaxis: { visible: false }, yaxis: { visible: false, scaleanchor: "x", scaleratio: 1 },
  }), { displaylogo: false, responsive: true, scrollZoom: true });
  if (first) {
    const el = $("#lap-map");
    el.on("plotly_relayout", onMapZoom);
    el.on("plotly_hover", onMapHover);
    el.on("plotly_unhover", () => Plotly.relayout("lap-traces", { shapes: hist.sectorShapes || [] }));
  }
}

// red line in the lap traces at the lap distance of the hovered map point
function onMapHover(ev) {
  const p = ev.points[0];
  // the surface overlay carries [lap, index]; every other trace is one lap
  const [n, idx] = p.customdata ?? [hist.mapLaps[p.curveNumber - (hist.mapOffset || 0)], p.pointIndex];
  const L = n != null && hist.loaded[n];
  if (!L || !$("#lap-traces").data) return;
  const dd = L.lap_dist[idx];
  Plotly.relayout("lap-traces", { shapes: [...(hist.sectorShapes || []), { type: "line", xref: "x", yref: "paper", x0: dd, x1: dd, y0: 0, y1: 1,
    line: { color: css("--critical"), width: 1.5 } }] });
}

// lap distances of the analysed lap inside the visible map area, as one [from, to] range
function onMapZoom(ev) {
  if (!Object.keys(ev).some((k) => k.startsWith("xaxis") || k.startsWith("yaxis"))) return;
  const A = hist.lapData, fl = $("#lap-map")._fullLayout;
  if (!A || !A.ts.length || !fl) return;
  const [x0, x1] = fl.xaxis.range, [y0, y1] = fl.yaxis.range;
  const ds = [];
  A.x.forEach((x, i) => {
    const [X, Y] = mapXY(x, A.z[i]);
    if (X >= x0 && X <= x1 && -Y >= y0 && -Y <= y1) ds.push(A.lap_dist[i]);
  });
  let zoom = null;
  if (ev["xaxis.autorange"] == null && ds.length && ds.length < A.ts.length) {
    // the box may catch another bit of track too: keep the stretch with the most samples
    ds.sort((a, b) => a - b);
    let best = [0, 0], from = 0;
    for (let i = 1; i <= ds.length; i++) {
      if (i === ds.length || ds[i] - ds[i - 1] > 150) {
        if (i - from > best[1] - best[0]) best = [from, i];
        from = i;
      }
    }
    zoom = [ds[best[0]] - 30, ds[best[1] - 1] + 30];
  }
  hist.zoomDist = zoom;
  drawTraces();
}

// time of lap B at each distance of lap A, minus lap A's time
function deltaTime(A, B) {
  const bd = [], bt = [];
  let last = -1;
  for (let i = 0; i < B.lap_dist.length; i++) if (B.lap_dist[i] > last) { last = B.lap_dist[i]; bd.push(last); bt.push(B.lap_time[i]); }
  const out = [];
  let j = 0;
  for (let i = 0; i < A.lap_dist.length; i++) {
    const dd = A.lap_dist[i];
    while (j < bd.length - 2 && bd[j + 1] < dd) j++;
    if (dd < bd[0] || dd > bd[bd.length - 1]) { out.push(null); continue; }
    const f = (dd - bd[j]) / Math.max(bd[j + 1] - bd[j], 1e-6);
    out.push(A.lap_time[i] - (bt[j] + f * (bt[j + 1] - bt[j])));
  }
  return out;
}

function drawTraces() {
  const A = hist.lapData, B = hist.cmpData;
  if (!A || !A.ts.length) return;
  const rows = [
    { key: "speed", title: "Speed km/h", series: [["speed", "Speed", "--s-speed", 1]] },
    { key: "pedals", title: "Pedals %", series: [["throttle", "Throttle", "--s-throttle", 100], ["brake", "Brake", "--s-brake", 100]] },
    { key: "gear", title: "Gear", series: [["gear", "Gear", "--s-clutch", 1]] },
    { key: "steer", title: "Steering %", series: [["steer", "Steering", "--text-2", 100]] },
    { key: "slip", title: "Wheel slip %", series: [["spin", "Wheelspin", "--s-spin", 100], ["lock", "Lock-up", "--s-lock", 100]] },
    { key: "surface", title: "Track limits", series: [["surf_l", "Left tyres", "--warning", -1], ["surf_r", "Right tyres", "--critical", 1]] },
  ];
  const worst = (L, f) => L.ts.map((_, i) => {
    const w = [L.slip_fl[i], L.slip_fr[i], L.slip_rl[i], L.slip_rr[i]].filter((v) => v != null);
    return w.length ? f(...w, 0) : null;
  });
  for (const L of [A, B]) if (L && !L.spin) { L.spin = worst(L, Math.max); L.lock = worst(L, Math.min); }
  if (B) rows.unshift({ key: "delta", title: `Δ vs ${hist.cmpLabel} s`, series: [["delta", "Δ time", "--s-angle", 1]] });
  if (B) A.delta = deltaTime(A, B);

  const z = hist.zoomDist;
  $("#traces-zoom").innerHTML = z ? `${Math.max(0, Math.round(z[0]))}–${Math.round(z[1])} m<a id="traces-unzoom">whole lap</a>` : "";
  // fit these rows' y axis to what is inside the zoomed stretch
  const yFit = (row) => {
    let lo = Infinity, hi = -Infinity;
    for (const [col, , , mul] of row.series) {
      for (const L of row.key === "delta" ? [A] : [A, B]) {
        if (!L) continue;
        L[col].forEach((v, i) => {
          if (v == null || L.lap_dist[i] < z[0] || L.lap_dist[i] > z[1]) return;
          lo = Math.min(lo, v * mul); hi = Math.max(hi, v * mul);
        });
      }
    }
    if (lo > hi) return {};
    const pad = Math.max((hi - lo) * 0.08, row.key === "delta" ? 0.02 : 1);
    return { range: [lo - pad, hi + pad] };
  };

  const traces = [];
  const n = rows.length, gap = 0.025, hEach = (1 - gap * (n - 1)) / n;
  const layout = plotLayout({
    showlegend: true, legend: { orientation: "h", y: 1.0, yanchor: "bottom", x: 0, font: { color: css("--text-2") } },
    hovermode: "x unified", margin: { l: 52, r: 12, t: 64, b: 34 },
  });
  // sector starts as dashed lines through every row, corner names along the top
  hist.sectorShapes = (A.sectors || []).map((dd) => ({ type: "line", xref: "x", yref: "paper", x0: dd, x1: dd, y0: 0, y1: 1,
    line: { color: css("--muted"), width: 1, dash: "dash" } }));
  layout.shapes = hist.sectorShapes;
  const label = (x, text, color) => ({ xref: "x", yref: "paper", x, y: 1, yanchor: "top", text, showarrow: false,
    font: { size: 10, color }, bgcolor: css("--surface") });
  layout.annotations = (A.sectors || []).map((dd, n) => ({ ...label(dd, `S${n + 2}`, css("--text-2")), xanchor: "left" }))
    .concat(findCorners(A).map((c, k) => label(c.apex, esc(cornerName(hist.trackKey, c, k)), css("--muted"))));
  rows.forEach((row, k) => {
    const ax = k === 0 ? "" : String(k + 1);
    const top = 1 - k * (hEach + gap);
    layout["yaxis" + ax] = { ...axisStyle(), domain: [top - hEach, top], title: { text: row.title, font: { size: 10, color: css("--muted") } }, fixedrange: true,
      ...(row.key === "slip" ? { range: [-30, 30] } : {}),
      ...(row.key === "surface" ? { range: [-2.4, 2.4], tickvals: [-2, -1, 0, 1, 2], ticktext: ["L off", "L kerb", "", "R kerb", "R off"] } : {}),
      ...(z && ["speed", "steer", "delta"].includes(row.key) ? yFit(row) : {}) };
    layout["xaxis" + ax] = { ...axisStyle(), anchor: "y" + ax, matches: k ? "x" : undefined, showticklabels: k === n - 1,
      ...(k === 0 && z ? { range: z } : {}),
      title: k === n - 1 ? { text: "lap distance (m)", font: { size: 10, color: css("--muted") } } : undefined };
    for (const [col, name, c, mul] of row.series) {
      for (const [L, label, dash] of [[A, `lap ${hist.lap}`, "solid"], [row.key === "delta" ? null : B, hist.cmpLabel, "dot"]]) {
        if (!L) continue;
        traces.push({
          x: L.lap_dist, y: L[col].map((v) => (v == null || (row.key === "surface" && !v) ? null : v * mul)), xaxis: "x" + ax, yaxis: "y" + ax,
          type: "scattergl", mode: "lines", name: `${name} · ${label}`, legendgroup: label,
          line: { color: css(c), width: 2, dash, shape: ["gear", "surface"].includes(row.key) ? "hv" : "linear" },
          ...(row.key === "surface"
            ? { text: L[col].map((_, i) => surfaceText(L, col.slice(-1), i)), hovertemplate: "%{text}" }
            : { hovertemplate: `%{y:.${row.key === "delta" ? 3 : 0}f}` }),
        });
      }
    }
  });
  Plotly.react("lap-traces", traces, layout, { displaylogo: false, responsive: true });
  const el = $("#lap-traces");
  el.removeAllListeners?.("plotly_hover");
  el.on("plotly_hover", (ev) => {
    const dd = ev.points[0].x;
    let i = A.lap_dist.findIndex((v) => v >= dd);
    if (i < 0) i = A.lap_dist.length - 1;
    const [X, Y] = mapXY(A.x[i], A.z[i]);
    Plotly.restyle("lap-map", { x: [[X]], y: [[-Y]] }, [hist.mapMarker]);
  });
}

// ---------- corners ----------
// A corner is a speed dip of more than CORNER_DIP km/h on the analysed lap. Its segment runs from the
// speed peak before it to the peak after it (the first from the lap start, the last to the lap end),
// so the segments add up to the whole lap and each carries the straight that its exit leads onto.
const CORNER_DIP = 10, BRAKING = 0.2, FULL_THROTTLE = 0.95;
function findCorners(L) {
  const v = L.speed, peaks = [], apexes = [];
  let hi = 0, lo = 0, falling = false;
  for (let i = 1; i < v.length; i++) {
    if (!falling) {
      if (v[i] >= v[hi]) hi = i;
      else if (v[hi] - v[i] > CORNER_DIP) { peaks.push(hi); falling = true; lo = i; }
    } else if (v[i] <= v[lo]) lo = i;
    else if (v[i] - v[lo] > CORNER_DIP) { apexes.push(lo); falling = false; hi = i; }
  }
  if (!falling) peaks.push(hi);
  const d = L.lap_dist;
  return apexes.map((a, k) => ({ s: k ? d[peaks[k]] : -Infinity, apex: d[a], e: k < apexes.length - 1 ? d[peaks[k + 1]] : Infinity }));
}

// first sample at or past a lap distance
function sampleAt(L, dd) {
  const i = L.lap_dist.findIndex((v) => v >= dd);
  return i < 0 ? L.lap_dist.length - 1 : i;
}
// lap time at a lap distance, interpolated (0 before the first sample, the lap's last time after the last)
function timeAt(L, dd) {
  const d = L.lap_dist, t = L.lap_time;
  if (dd === -Infinity) return 0;
  const i = d.findIndex((v) => v >= dd);
  if (i < 0) return t[t.length - 1];
  if (i === 0) return Math.max(0, t[0]);
  const f = (dd - d[i - 1]) / Math.max(d[i] - d[i - 1], 1e-6);
  return t[i - 1] + f * (t[i] - t[i - 1]);
}

function cornerStats(L, c) {
  let minI = -1;
  L.lap_dist.forEach((dd, i) => {
    if (dd < c.s || dd > c.e) return;
    if (minI < 0 || L.speed[i] < L.speed[minI]) minI = i;
  });
  if (minI < 0) return null;
  // gear at the slowest point: the most common forward gear within 30 m of it. Mid-shift samples read
  // 0 (neutral) or a passing gear (1st at 140 km/h), so the lowest gear seen would be wrong.
  const near = {};
  for (let i = 0; i < L.lap_dist.length; i++) {
    if (Math.abs(L.lap_dist[i] - L.lap_dist[minI]) <= 30 && L.gear[i] > 0) near[L.gear[i]] = (near[L.gear[i]] || 0) + 1;
  }
  const gear = Object.keys(near).length ? +Object.entries(near).sort((x, y) => y[1] - x[1])[0][0] : Infinity;
  const apex = L.lap_dist[minI];
  // braking point: first press after the speed peak before the corner (at most 600 m before the apex).
  // BRAKING is well above the 6-10 % the brake can read with the foot resting on the pedal.
  let brake = null;
  for (let i = 0; i < minI; i++) {
    const dd = L.lap_dist[i];
    if (dd >= c.s && dd >= apex - 600 && L.brake[i] > BRAKING) { brake = dd; break; }
  }
  // braking and full-throttle distances are measured from one fixed spot, the corner's apex (as found on the
  // lap the corners come from), so two laps compare only where they braked or floored it, not where their
  // own slowest points fell
  const mark = c.apex ?? apex;
  let full = null;
  if (L.throttle) {
    for (let i = minI; i < L.lap_dist.length && L.lap_dist[i] <= c.e; i++) {
      if (L.throttle[i] >= FULL_THROTTLE) { full = L.lap_dist[i] - mark; break; }
    }
  }
  return {
    brake, gear: gear === Infinity ? null : gear, min: L.speed[minI],
    brakeToApex: brake != null ? mark - brake : null, full,
    entry: L.speed[sampleAt(L, brake ?? Math.max(c.s, 0))],
    exit: L.speed[sampleAt(L, Math.min(c.apex + 100, c.e))],
    time: timeAt(L, c.e) - timeAt(L, c.s),
  };
}

async function drawCorners() {
  const A = hist.lapData, lap = hist.lap;
  const tb = $("#corners-table tbody");
  if (!A || !A.ts.length) { tb.innerHTML = ""; return; }
  // reference: the compare lap, else this session's best lap
  let B = hist.cmpData, label = hist.cmpLabel;
  if (!B && hist.bestLap != null && hist.bestLap !== lap) { B = await getLap(hist.bestLap); label = `best lap ${hist.bestLap}`; }
  if (hist.lapData !== A || lap !== hist.lap) return;
  $("#corners-ref").textContent = B ? `lap ${lap} vs ${label}` : `lap ${lap} · pick a compare lap to see time gained / lost`;
  hist.corners = findCorners(A);
  const diff = (a, b, unit = "") => (a != null && b != null && B ? ` <span class="muted">${fmtDiff(a - b)}${unit}</span>` : "");
  let total = 0, totalB = 0;
  tb.innerHTML = hist.corners.map((c, k) => {
    const a = cornerStats(A, c), b = B && cornerStats(B, c);
    if (!a) return "";
    total += a.time;
    const dt = b ? a.time - b.time : null;
    if (b) totalB += b.time;
    // braking later is positive
    const brake = a.brake == null ? `<span class="muted">lift</span>` : `${Math.round(a.brake)} m${b?.brake != null ? ` <span class="muted">${Math.abs(a.brake - b.brake) < 3 ? "same" : `${Math.round(Math.abs(a.brake - b.brake))} m ${a.brake > b.brake ? "later" : "earlier"}`}</span>` : ""}`;
    return `<tr data-k="${k}">
      <td>${esc(cornerName(hist.trackKey, c, k))} <span class="muted">S${sectorOf(A, c.apex)}</span> <a class="rename" title="Name this corner">✎</a></td><td class="r">${Math.round(c.apex)} m</td><td class="r">${brake}</td>
      <td class="r">${Math.round(a.entry)}${diff(a.entry, b?.entry)}</td>
      <td class="r">${Math.round(a.min)}${diff(a.min, b?.min)}</td>
      <td class="r">${Math.round(a.exit)}${diff(a.exit, b?.exit)}</td>
      <td class="r">${a.gear ?? ""}</td><td class="r">${a.time.toFixed(2)}</td>
      <td class="r ${dt == null ? "" : dt > 0.005 ? "lost" : dt < -0.005 ? "gained" : ""}">${dt == null ? "" : fmtDiff(dt, 2)}</td></tr>`;
  }).join("") + (hist.corners.length ? `<tr class="total"><td colspan="7">Whole lap</td><td class="r">${total.toFixed(2)}</td>
      <td class="r ${B ? (total - totalB > 0 ? "lost" : "gained") : ""}">${B ? fmtDiff(total - totalB, 2) : ""}</td></tr>`
    : `<tr><td colspan="9" class="empty">No corner found on this lap.</td></tr>`);
}
// click a corner: zoom the map on it, which zooms the traces too
$("#corners-table tbody").onclick = (e) => {
  const tr = e.target.closest("tr[data-k]"), A = hist.lapData;
  if (!tr || !A) return;
  if (e.target.closest(".rename")) { renameCorner(hist.trackKey, hist.corners[+tr.dataset.k], +tr.dataset.k); return; }
  const c = hist.corners[+tr.dataset.k], from = Math.max(c.s, c.apex - 250), to = Math.min(c.e, c.apex + 150);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  A.lap_dist.forEach((dd, i) => {
    if (dd < from || dd > to) return;
    const [X, Y] = mapXY(A.x[i], A.z[i]);
    x0 = Math.min(x0, X); x1 = Math.max(x1, X); y0 = Math.min(y0, -Y); y1 = Math.max(y1, -Y);
  });
  if (x0 === Infinity) return;
  const pad = Math.max(x1 - x0, y1 - y0) * 0.15 + 10;
  document.querySelectorAll("#corners-table tr.sel").forEach((r) => r.classList.remove("sel"));
  tr.classList.add("sel");
  Plotly.relayout("lap-map", { "xaxis.range": [x0 - pad, x1 + pad], "yaxis.range": [y0 - pad, y1 + pad] });
  $("#lap-map").scrollIntoView({ behavior: "smooth", block: "nearest" });
};

// ---------- race replay ----------
const replay = { outline: null, cars: null, timer: null, pending: null, t0: 0, t1: 0, startTs: 0 };

async function initReplay(d) {
  clearInterval(replay.timer);
  replay.timer = null;
  $("#replay-play").textContent = "Play";
  replay.cars = null;
  if (!d.t0) { $("#replay-pane").hidden = true; return; }
  const path = await (await fetch(`/api/sessions/${hist.ref}/path`)).json();
  const out = [];
  for (let i = 0; i < path.x.length; i++) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(path.x[i] - q[0], path.z[i] - q[1]) > 3) out.push([path.x[i], path.z[i]]);
  }
  replay.outline = out;
  hist.shakers = null;
  fetch(`/api/sessions/${hist.ref}/shakers`).then((r) => r.json()).then((sd) => {
    if (sd.ts?.length && d.t0 === replay.t0) {
      // recorded pedal effects, sparse [[sample, strength %]], as {sample: {"brake:abs": strength}}
      sd.pedalAt = {};
      for (const [k, pts] of Object.entries(sd.pedals || {})) for (const [i, a] of pts) (sd.pedalAt[i] ??= {})[k] = a;
      const t = $("#sess-car title");
      if (t) t.textContent = sd.source === "felt" ? "What the shakers and pedals played at the replay time, as recorded by the haptics engine"
        : "What each shaker played at the replay time, recomputed with the monocoque settings of that day";
      hist.shakers = sd; paintSessionCar();
    }
  });
  replay.t0 = d.t0;
  replay.t1 = d.t1;
  const sl = $("#replay-slider");
  sl.min = 0;
  sl.max = Math.max(1, d.t1 - d.t0);
  sl.value = 0;
  $("#replay-pane").hidden = false;
  seekReplay(0);
}

async function seekReplay(offset) {
  replay.pending = offset;
  if (replay.busy) return;
  replay.busy = true;
  while (replay.pending != null) {
    const o = replay.pending;
    replay.pending = null;
    const r = await (await fetch(`/api/sessions/${hist.ref}/cars_at?ts=${replay.t0 + o}`)).json();
    replay.cars = r.cars.map((c) => ({ ...c, player: !!c.is_player, pit: c.pit > 0 }));
    $("#replay-time").textContent = `${fmtDur(o)} / ${fmtDur(replay.t1 - replay.t0)}`;
    replay.at = replay.t0 + o;
    paintSessionCar();
    drawReplay();
    if (hist.positions) Plotly.relayout("positions-plot", { shapes: positionCursor() });
  }
  replay.busy = false;
}
function paintSessionCar() {
  const sd = hist.shakers;
  if (!sd) { paintShakerCar("#sess-car .spot", {}, false); paintPedals("#sess-car .pedal-g", {}); return; }
  const t = replay.at ?? replay.t0;
  let lo = 0, hi = sd.ts.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (sd.ts[m] <= t) lo = m; else hi = m - 1; }
  const chan = {};
  for (const [ch, v] of Object.entries(sd.channels)) chan[ch] = { a: v.a[lo], fx: v.fx[lo] };
  paintShakerCar("#sess-car .spot", chan, !!replay.timer);
  paintPedals("#sess-car .pedal-g", sd.pedalAt?.[lo] || {});
}
function drawReplay() {
  drawMap($("#replay-map"), replay.outline, replay.cars || [], false,
    { ...trackMarks(hist.lapData, hist.trackKey), ...(hist.edges ? { edges: hist.edges, natural: mapNatural } : {}) });
}
$("#replay-slider").oninput = (e) => seekReplay(+e.target.value);

// ---------- folding the session page's cards (state kept per card title) ----------
const folded = new Set(pref.get("folded", []));
function foldKey(card) { return card.querySelector(":scope > h3").firstChild.textContent.trim(); }
for (const card of document.querySelectorAll("#session-detail .card")) {
  const h = card.querySelector(":scope > h3");
  if (!h) continue;
  card.classList.toggle("folded", folded.has(foldKey(card)));
  h.title = "Click to fold / unfold";
  h.addEventListener("click", (e) => {
    if (e.target.closest("select, input, button, a, label")) return;
    const k = foldKey(card), now = card.classList.toggle("folded");
    if (now) folded.add(k); else folded.delete(k);
    pref.set("folded", [...folded]);
    if (!now) {  // plots and canvases drawn while hidden have no size: redraw them
      for (const el of card.querySelectorAll(".js-plotly-plot")) Plotly.Plots.resize(el);
      if (card.id === "replay-card" && replay.outline) drawReplay();
    }
  });
}

// ---------- position over the session: one step line per car, the player's in blue ----------
async function loadPositions(d) {
  const ref = hist.ref;
  hist.positions = null;
  $("#positions-card").hidden = true;
  if (!d.t0) return;
  const r = await fetch(`/api/sessions/${ref}/positions`);
  const cars = r.ok ? await r.json() : [];
  if (hist.ref !== ref || cars.length < 2) return;
  hist.positions = cars;
  $("#positions-card").hidden = false;
  drawPositions();
}
function positionCursor() {
  if (replay.at == null) return [];
  const x = (replay.at - hist.detail.t0) / 60;
  return [{ type: "line", xref: "x", yref: "paper", x0: x, x1: x, y0: 0, y1: 1, line: { color: css("--text-2"), width: 1, dash: "dot" } }];
}
// you in blue; the car that finished just ahead of you orange, just behind aqua, the next ahead (or behind) yellow.
// Only these four hues stay apart for colour-blind readers; every other car is grey until hovered.
const RIVAL_COLOURS = ["--s-spin", "--s-throttle", "--s-angle"];
function positionColours(cars) {
  const fin = (c) => c.pos[c.pos.length - 1];
  const me = cars.find((c) => c.player), mine = me ? fin(me) : 0;
  const others = cars.filter((c) => c !== me);
  const at = (p) => others.find((c) => fin(c) === p);
  const picks = me ? [at(mine - 1), at(mine + 1), at(mine - 2) || at(mine + 2)] : others.sort((x, y) => fin(x) - fin(y)).slice(0, 3);
  const col = new Map(me ? [[me, css("--s-speed")]] : []);
  picks.filter(Boolean).forEach((c, i) => col.set(c, css(RIVAL_COLOURS[i])));
  return col;
}
// position of a car at time t, from its step series
function posAt(c, t) {
  let lo = 0, hi = c.ts.length - 1;
  if (t < c.ts[0]) return null;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (c.ts[m] <= t) lo = m; else hi = m - 1; }
  return c.pos[lo];
}
function drawPositions() {
  const cars = hist.positions;
  if (!cars) return;
  const t0 = hist.detail.t0, n = Math.max(...cars.flatMap((c) => c.pos));
  const colours = positionColours(cars), me = cars.find((c) => c.player);
  const order = [...cars].sort((a, b) => (colours.has(a) - colours.has(b)) || (a.player - b.player));  // coloured on top, you last
  const places = (d) => `${Math.abs(d)} place${Math.abs(d) > 1 ? "s" : ""}`;
  const traces = order.map((c) => {
    const start = c.pos[0];
    // hover text per point: the stint at that position, places won/lost since the start, where you were
    const text = c.ts.map((t, i) => {
      let a = i, b = i;
      while (a > 0 && c.pos[a - 1] === c.pos[i]) a--;
      while (b < c.ts.length - 1 && c.pos[b + 1] === c.pos[i]) b++;
      const end = b < c.ts.length - 1 ? c.ts[b + 1] : c.ts[b];
      const d = start - c.pos[i];
      const lines = [`<b>${esc(c.name)}</b>${c.player ? " (you)" : ""} · ${esc(c.car)}`,
        `<b>P${c.pos[i]}</b> at ${fmtDur(t - t0)} · lap ${c.lap[i] ?? "–"}`,
        `P${c.pos[i]} from ${fmtDur(c.ts[a] - t0)} to ${fmtDur(end - t0)} (${fmtDur(end - c.ts[a])})`,
        `started P${start}: ${d === 0 ? "same place" : d > 0 ? `${places(d)} gained` : `${places(d)} lost`}`];
      if (me && !c.player) {
        const mp = posAt(me, t);
        if (mp) lines.push(mp === c.pos[i] ? "" : `${places(mp - c.pos[i])} ${c.pos[i] < mp ? "ahead of" : "behind"} you (P${mp})`);
      }
      if (c.pits.length) lines.push(`pit stops: ${c.pits.map((p) => fmtDur(p - t0)).join(", ")}`);
      return lines.filter(Boolean).join("<br>");
    });
    const col = colours.get(c);
    return {
      type: "scatter", mode: "lines", name: c.name, x: c.ts.map((t) => (t - t0) / 60), y: c.pos, text,
      line: { shape: "hv", width: c.player ? 3 : col ? 2 : 1.2, color: col || css("--muted") },
      opacity: col ? 1 : 0.45, hovertemplate: "%{text}<extra></extra>",
      meta: { colour: col, player: c.player },
    };
  });
  // pit stops: a down triangle on the car's line, in its colour
  const pits = order.flatMap((c) => c.pits.map((p) => ({ c, p, pos: posAt(c, p) ?? c.pos[0] })));
  if (pits.length) traces.push({
    type: "scatter", mode: "markers", name: "pit stops", x: pits.map((q) => (q.p - t0) / 60), y: pits.map((q) => q.pos),
    marker: { symbol: "triangle-down", size: 9, color: pits.map((q) => colours.get(q.c) || css("--muted")), line: { color: css("--surface"), width: 1.5 } },
    text: pits.map((q) => `<b>${esc(q.c.name)}</b> pits at ${fmtDur(q.p - t0)}`), hovertemplate: "%{text}<extra></extra>",
  });
  hist.positionTraces = order.length;
  // names at the right end of each line; the coloured ones get a swatch, the text stays in text colours
  const labels = order.map((c) => {
    const col = colours.get(c), p = c.pos[c.pos.length - 1];
    return {
      x: (c.ts[c.ts.length - 1] - t0) / 60, y: p, xanchor: "left", xshift: 4, showarrow: false,
      text: `${col ? `<span style="color:${col}">━</span> ` : ""}P${p} ${c.player ? `<b>${esc(c.name)}</b>` : esc(c.name)}`,
      font: { size: col ? 11 : 10, color: col ? css("--text") : css("--muted") },
    };
  });
  Plotly.react("positions-plot", traces, plotLayout({
    showlegend: false, hovermode: "closest", hoverdistance: 12, margin: { l: 40, r: 160, t: 8, b: 36 },
    xaxis: { ...axisStyle(), title: { text: "minutes", font: { size: 11 } }, zeroline: false },
    yaxis: { ...axisStyle(), range: [n + 0.5, 0.5], dtick: n > 16 ? 2 : 1, tick0: 1, zeroline: false, title: { text: "position", font: { size: 11 } } },
    annotations: labels, shapes: positionCursor(),
  }), { displaylogo: false, responsive: true });
  const el = $("#positions-plot");
  if (!el.dataset.wired) {
    el.dataset.wired = "1";
    el.on("plotly_click", (ev) => {
      const sl = $("#replay-slider"), v = Math.min(+sl.max, Math.max(0, ev.points[0].x * 60));
      sl.value = v;
      seekReplay(v);
    });
    // hovering a line brings it forward: full opacity, thicker, grey cars in the text colour
    el.on("plotly_hover", (ev) => {
      const i = ev.points[0].curveNumber;
      if (i >= hist.positionTraces || el.dataset.hot == i) return;
      unhot(el);
      const m = el.data[i].meta;
      el.dataset.hot = i;
      Plotly.restyle(el, { opacity: 1, "line.width": m.player ? 3.5 : 2.5, "line.color": m.colour || css("--text") }, [i]);
    });
    el.on("plotly_unhover", () => unhot(el));
  }
}
function unhot(el) {
  const i = el.dataset.hot;
  if (i == null || i === "") return;
  el.dataset.hot = "";
  const m = el.data[+i]?.meta;
  if (m) Plotly.restyle(el, { opacity: m.colour ? 1 : 0.45, "line.width": m.player ? 3 : m.colour ? 2 : 1.2, "line.color": m.colour || css("--muted") }, [+i]);
}

$("#replay-play").onclick = () => {
  if (replay.timer) {
    clearInterval(replay.timer);
    replay.timer = null;
    $("#replay-play").textContent = "Play";
    return;
  }
  $("#replay-play").textContent = "Pause";
  replay.timer = setInterval(() => {
    const sl = $("#replay-slider");
    const v = Math.min(+sl.max, +sl.value + 0.25 * +$("#replay-speed").value);
    sl.value = v;
    seekReplay(v);
    if (v >= +sl.max) $("#replay-play").click();
  }, 250);
};

$("#d-delete").onclick = async () => {
  const s = hist.detail?.session;
  if (!s || !confirm(`Delete ${s.session_type} at ${s.track} (${new Date(s.started_at * 1000).toLocaleString()})? This cannot be undone.`)) return;
  const r = await fetch(`/api/sessions/${hist.ref}`, { method: "DELETE" });
  if (!r.ok) { alert((await r.json()).detail || "Delete failed"); return; }
  hist.ref = null;
  $("#session-detail").hidden = true;
  history.replaceState(null, "", location.pathname);
  loadSessions();
};

// ---------- shakers (monocoque Sound effects) ----------
const FX_COLOUR = { Engine: "--s-speed", Gear: "--s-angle", TyreSlip: "--s-spin", TyreLock: "--s-lock", ABS: "--s-brake", Suspension: "--s-throttle",
  Kerb: "--s-clutch", OffTrack: "--surf-gravel", Oversteer: "--critical", Impact: "--nat-wall",
  GForce: "--nat-runoff", RevLimiter: "--warning", Speed: "--nat-road" };
const FX_NAME = { Engine: "Engine", Gear: "Gear shift", TyreSlip: "Wheelspin", TyreLock: "Lock-up", ABS: "ABS", Suspension: "Suspension",
  Kerb: "Kerb", OffTrack: "Off track", Oversteer: "Oversteer", Impact: "Impact (obstacles)",
  GForce: "G-force (load)", RevLimiter: "Rev limiter", Speed: "Speed" };
// played by simdash itself from AMS2's telemetry, not by monocoque
const OWN_FX = new Set(["Kerb", "OffTrack", "Oversteer", "Suspension", "Impact", "GForce", "RevLimiter", "Speed"]);
const FX_DEFAULTS = {
  Engine: { modulation: "frequency", frequency: 15, frequencyMax: 30, amplitude: 80, noise: 0 },
  Gear: { frequency: 15, amplitude: 100, duration: 0.25 },
  TyreSlip: { wheels: ["FL", "FR", "RL", "RR"], threshold: 0.3, modulation: "amplify", frequency: 32, amplitude: 50, amplitudeMax: 95 },
  TyreLock: { wheels: ["FL", "FR", "RL", "RR"], threshold: 0.3, modulation: "amplify", frequency: 40, amplitude: 50, amplitudeMax: 95 },
  ABS: { wheels: ["FL", "FR", "RL", "RR"], threshold: 0.3, modulation: "none", frequency: 45, amplitude: 70 },
  Suspension: { wheels: ["FL", "FR", "RL", "RR"], threshold: 0.08, full: 0.4, modulation: "amplify", frequency: 35, amplitude: 30, amplitudeMax: 100, noise: 8 },
  Kerb: { wheels: ["FL", "FR", "RL", "RR"], modulation: "frequency", frequency: 30, frequencyMax: 60, amplitude: 70, noise: 6 },
  OffTrack: { wheels: ["FL", "FR", "RL", "RR"], modulation: "amplify", frequency: 22, amplitude: 40, amplitudeMax: 80, noise: 12 },
  Impact: { wheels: ["FL", "FR", "RL", "RR"], threshold: 3, full: 12, duration: 0.4, modulation: "amplify", frequency: 28, amplitude: 50, amplitudeMax: 100, noise: 10 },
  // GForce and Speed start silent (volume 0): they play much of the lap and can mask the slip, lock and kerb cues
  GForce: { volume: 0, wheels: ["FL", "FR", "RL", "RR"], threshold: 1.0, full: 2.0, modulation: "amplify", frequency: 24, amplitude: 20, amplitudeMax: 60, noise: 4 },
  RevLimiter: { wheels: [], threshold: 0.97, modulation: "amplify", frequency: 50, amplitude: 40, amplitudeMax: 90, noise: 0 },
  Speed: { volume: 0, wheels: [], threshold: 100, full: 250, modulation: "amplify", frequency: 18, amplitude: 10, amplitudeMax: 40, noise: 10 },
  // a pitch no other effect uses, weak at the first hint and strong when the rear is really going
  Oversteer: { wheels: ["RL", "RR"], threshold: 5, full: 10, modulation: "amplify", frequency: 55, amplitude: 35, amplitudeMax: 100, noise: 0 },
};
// AMS2 field audit (AMS2-TELEMETRY-FIELDS.md)
const FX_HINT = {
  Engine: "Pitch follows the RPM. The BST1 is weak below about 25 Hz.",
  Gear: "One kick per gear change.",
  TyreSlip: "AMS2: needs the car's tyre diameters, which simdash learns and gives monocoque.",
  TyreLock: "AMS2: needs the car's tyre diameters, which simdash learns and gives monocoque.",
  ABS: "AMS2: probably never fires (simapi reads the ABS flag as a number).",
  Suspension: "Bumps, kerbs and landings, from how fast these wheels' suspension moves (AMS2's suspension velocity, read by simdash; monocoque never got it). Cornering and braking move it slowly: on your laps 99 % of the time on track stays under 0.11 m/s, kerbs reach 0.2 to 0.4, landings and off-track 0.4 to 1. Starts at the first speed, full at the second; each hit fades over 60 ms. One effect per corner shaker, on its own wheel, places the bump. Played by simdash; with the haptics engine it applies at once.",
  Impact: "Walls, barriers, other cars: a sudden jump of the car's sideways or forward/backward acceleration away from what it was a moment before, in g (steady cornering or braking never counts, even 5-6 g in a formula car). On your laps driving moves it about 1 g; hits gave 6 to 20 g. Starts at the first value, full at the second. Each knock lasts the third value: held at full for its first 30 %, then fading out (0.4 s: about 11 vibrations at 28 Hz). The car is pushed away from what it hits, so the wheels pick the side: FL plays for an obstacle at the front left, both fronts for a frontal hit, all four for any hit (the seat shaker). Landings are left to Suspension. Played by simdash.",
  GForce: "Starts silent: raise its volume, and keep it soft (it plays a quarter of a GT3 lap and can mask slip, lock-up and kerbs). The weight of the car in the corners and under braking: the car's sustained acceleration (averaged over a quarter second, so bumps and knocks do not count), in g, starting at the first value and full at the second. The wheels pick where the weight goes: braking loads the fronts, accelerating the rears, a left corner the right-hand wheels; all four play in any direction. On your laps GT3 cars hold 1.6-1.7 g in most corners and up to 2 g under braking, road cars and the kart 1-1.5 g; formula cars 5-6 g, so raise Full at for them (or keep one setting per car type in a haptics preset). Played by simdash.",
  RevLimiter: "A shift cue: plays as the RPM passes the given fraction of the car's max, full at the max. On your laps the engine is above 97 % of max for 2-5 % of the driving. A pitch of its own (50 Hz) tells it apart from the Engine effect. Played by simdash.",
  Speed: "Starts silent: raise its volume, and keep it weak (it plays most of the lap). A low rumble growing with speed, from the first speed (km/h) to full at the second, like the road and wind at speed. Keep it weak: it plays most of the lap. Played by simdash.",
  Kerb: "Played by simdash (not monocoque) while one of these wheels is on a kerb, from AMS2's raw terrain. Pitch or strength rises with speed (full at 200 km/h). Applies a few seconds after saving, no monocoque restart.",
  OffTrack: "Played by simdash (not monocoque) while one of these wheels is on grass, gravel, sand or runoff, from AMS2's raw terrain. Pitch or strength rises with speed (full at 200 km/h). Applies a few seconds after saving.",
  Oversteer: "RL plays while the rear slides to the left, RR to the right: one Oversteer effect on each rear shaker tells you which way the car is going; both on one shaker plays either way. Played by simdash (not monocoque) as the rear steps out: from the rear tyres' slip angle (how far the rear axle slides sideways), starting at the first angle and full at the second. Grip is a few degrees; on your laps 5° comes 2 to 4 times a minute, about as often as you countersteer, so it warns just before. Lower it for an earlier hint, raise it if it plays in every corner. A shaker on the seat or seat back feels most like the rear going. Applies a few seconds after saving.",
};
const SPOT_XY = { seat: [120, 240], "seat-back": [120, 274], pedals: [120, 166], "front-left": [29, 95], "front-right": [211, 95], "rear-left": [29, 344], "rear-right": [211, 344] };
const SPOT_NAME = { none: "Not connected", seat: "Seat", "seat-back": "Seat back", pedals: "Pedals", "front-left": "Front left", "front-right": "Front right", "rear-left": "Rear left", "rear-right": "Rear right" };
const WHEEL_NAME = { FL: "front left", FR: "front right", RL: "rear left", RR: "rear right" };
// sh.active: index of the wheel effect whose wheels the car's tyres toggle
const sh = { loaded: null, effects: [], devid: "", layout: {}, sinks: [], opts: null, running: false, dirty: false, sel: null, playing: null, active: null };
// which effects are unfolded: "effect|shaker|n" (n-th such effect), kept per browser
sh.open = new Set(pref.get("shFxOpen", []));
function fxKey(i) {
  const e = sh.effects[i];
  const n = sh.effects.slice(0, i).filter((x) => x.effect === e.effect && x.pan === e.pan).length;
  return `${e.effect}|${e.pan}|${n}`;
}
function setFxOpen(i, on) {
  const k = fxKey(i);
  if (on) sh.open.add(k); else sh.open.delete(k);
  pref.set("shFxOpen", [...sh.open]);
}
function setGrpOpen(effect, on) {
  if (on) sh.open.add("grp|" + effect); else sh.open.delete("grp|" + effect);
  pref.set("shFxOpen", [...sh.open]);
}
function fxSummary(e) {
  const mod = e.modulation || "none";
  const hz = mod === "frequency" ? `${e.frequency}–${e.frequencyMax} Hz` : `${e.frequency} Hz`;
  const st = mod === "amplify" ? `${e.amplitude}–${e.amplitudeMax} %` : `${e.amplitude} %`;
  const w = sh.opts?.wheel_effects.includes(e.effect) && e.wheels?.length ? ` · ${e.wheels.join(" ")}` : "";
  return `vol ${e.volume ?? 100} % · ${hz} · strength ${st}${w}`;
}

async function loadShakers() {
  const r = await fetch("/api/shakers");
  const d = await r.json();
  if (!r.ok) { $("#sh-note").textContent = d.detail || "Cannot read monocoque.config"; return; }
  sh.loaded = d;
  sh.effects = structuredClone(d.effects);
  sh.devid = d.devid;
  sh.layout = d.layout;
  sh.sinks = d.sinks;
  sh.opts = d.options;
  sh.running = d.running;
  sh.dirty = false;
  sh.active = null;
  $("#sh-path").textContent = d.path;
  renderShakers();
  loadReplaySessions();
  scheduleReplayReload();
}

function chName(ch) {
  const l = sh.layout[ch];
  return `${ch} · ${sh.opts.channels[ch]}` + (l ? ` · ${l.label || SPOT_NAME[l.spot]}` : "");
}
const cardConnected = () => sh.sinks.some((s) => s.name === sh.devid);

function renderShakers() {
  renderSinks();
  renderCar();
  renderWheels();
  renderChannels();
  renderEffects();
  renderShakerState();
  renderShaping();  // the Output card lists the placed shakers
}

function renderShakerState() {
  $("#sh-save").disabled = !sh.dirty;
  $("#sh-revert").disabled = !sh.dirty;
  const ok = cardConnected();
  const st = $("#sh-card-state");
  st.textContent = !sh.devid ? "none chosen" : ok ? "connected" : "not connected";
  st.className = "pill " + (ok ? "ok" : "bad");
  $("#sh-note").textContent = sh.dirty ? "Unsaved changes" : sh.running ? "monocoque is running: after saving, Restart monocoque in System to apply" : "";
}

function renderSinks() {
  const opts = sh.sinks.map((s) => `<option value="${esc(s.name)}">${esc(s.description)}${s.channels < 8 ? ` (${s.channels} ch)` : ""}</option>`);
  if (sh.devid && !cardConnected()) opts.unshift(`<option value="${esc(sh.devid)}">${esc(sh.devid.replace(/^alsa_output\./, ""))} (not connected)</option>`);
  if (!sh.devid) opts.unshift(`<option value="">Choose the shaker sound card…</option>`);
  $("#sh-sink").innerHTML = opts.join("");
  $("#sh-sink").value = sh.devid;
}

function effectsOn(ch) { return sh.effects.map((e, i) => ({ e, i })).filter(({ e }) => e.pan === ch); }

function renderCar() {
  const used = Object.keys(sh.layout).map(Number).sort((a, b) => a - b);
  const bySpot = {};
  used.forEach((ch) => (bySpot[sh.layout[ch].spot] ??= []).push(ch));
  let html = "";
  for (const [spot, chs] of Object.entries(bySpot)) {
    const [x0, y] = SPOT_XY[spot] || [120, 220];
    chs.forEach((ch, k) => {
      const x = x0 + (k - (chs.length - 1) / 2) * 34;
      const fx = effectsOn(ch);
      const n = fx.length;
      const halos = fx.map(({ e }, j) => {
        // one arc per effect around the shaker
        const r = 19, a0 = (j / n) * 2 * Math.PI - Math.PI / 2, a1 = ((j + 1) / n) * 2 * Math.PI - Math.PI / 2 - (n > 1 ? 0.25 : 0);
        if (n === 1) return `<circle class="halo" r="${r}" style="stroke:var(${FX_COLOUR[e.effect]})"/>`;
        return `<path class="halo" d="M${r * Math.cos(a0)} ${r * Math.sin(a0)} A${r} ${r} 0 0 1 ${r * Math.cos(a1)} ${r * Math.sin(a1)}" style="stroke:var(${FX_COLOUR[e.effect]})"/>`;
      }).join("");
      const lbl = sh.layout[ch].label || SPOT_NAME[spot];
      html += `<g class="spot${sh.sel === ch ? " sel" : ""}${sh.playing === ch || (sh.playing?.fx && sh.effects.some((e) => e.effect === sh.playing.fx && e.pan === ch)) ? " playing" : ""}" data-ch="${ch}" transform="translate(${x} ${y})">
        <title>${esc(chName(ch))}: ${n ? fx.map(({ e }) => FX_NAME[e.effect]).join(", ") : "no effect"}. Click to identify.</title>
        ${halos}<circle class="base" r="14"/><text>${sh.opts.channels[ch]}</text>
        <text class="lbl" y="${spot.startsWith("front") || spot.startsWith("rear") ? 46 : 30}">${esc(lbl)}</text></g>`;
    });
  }
  if (!used.length) html = `<text x="120" y="230" text-anchor="middle" style="fill:var(--muted);font-size:12px">Place a shaker with the table below</text>`;
  $("#sh-spots").innerHTML = html + pedalGlyphs();
  $("#sh-spots").querySelectorAll(".pedal-g").forEach((g) => (g.onclick = () => {
    $("#hx-acc-pedals").open = true;
    document.querySelector(`.hp-pedal[data-pedal="${g.dataset.pedal}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }));
  paintPedals();
  $("#sh-spots").querySelectorAll(".spot").forEach((g) => (g.onclick = () => {
    selectChannel(+g.dataset.ch);
    shakerTest({ pan: +g.dataset.ch }, "identify");
  }));
  if (rp.d) renderMiniCar();
  if (shCar.layout) loadShakerCars();
  const kinds = [...new Set(sh.effects.map((e) => e.effect))];
  $("#sh-legend").innerHTML = kinds.map((k) => `<span style="--c:var(${FX_COLOUR[k]})">${FX_NAME[k]}</span>`).join("");
}

function selectChannel(ch) {
  sh.sel = sh.sel === ch ? null : ch;
  renderCar();
  renderChannels();
}

function renderChannels() {
  $("#sh-channels tbody").innerHTML = sh.opts.channels.map((short, ch) => {
    const l = sh.layout[ch] || { spot: "none", label: "" };
    const fx = effectsOn(ch).map(({ e }) => `<span title="${FX_NAME[e.effect]}"><span class="fx-dot" style="--c:var(${FX_COLOUR[e.effect]})"></span></span>`).join("");
    return `<tr data-ch="${ch}" class="${sh.sel === ch ? "sel" : ""}">
      <td class="num">${ch} · ${short}</td>
      <td><select data-k="spot">${sh.opts.spots.map((s) => `<option value="${s}"${s === l.spot ? " selected" : ""}>${SPOT_NAME[s]}</option>`).join("")}</select></td>
      <td><input data-k="label" value="${esc(l.label)}" placeholder="${l.spot === "none" ? "" : "e.g. BST1"}" maxlength="24"></td>
      <td class="fx">${fx || (l.spot !== "none" ? '<span class="muted">none</span>' : "")}</td>
      <td><button data-k="identify" title="Three 40 Hz pulses on this channel">Identify</button></td></tr>`;
  }).join("");
  $("#sh-channels tbody").querySelectorAll("tr").forEach((tr) => {
    const ch = +tr.dataset.ch;
    tr.querySelector('[data-k="identify"]').onclick = () => shakerTest({ pan: ch }, "identify");
    tr.querySelector('[data-k="spot"]').onchange = (ev) => updateLayout(ch, { spot: ev.target.value });
    tr.querySelector('[data-k="label"]').onchange = (ev) => updateLayout(ch, { label: ev.target.value.trim() });
  });
}

async function updateLayout(ch, patch) {
  const cur = sh.layout[ch] || { spot: "none", label: "" };
  const next = { ...cur, ...patch };
  if (next.spot === "none") delete sh.layout[ch];
  else sh.layout[ch] = next;
  const r = await fetch("/api/shakers/layout", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sh.layout) });
  if (r.ok) sh.layout = await r.json();
  renderCar();
  renderChannels();
  renderEffects();
}

const FIELD_DEFAULT = { noise: 0, amplitude: 50, volume: 100, threshold: 0 };  // monocoque's when a key is missing
function fxField(e, i, key, label, min, max, step, unit = "") {
  const v = e[key] ?? FIELD_DEFAULT[key] ?? "";
  return `<label>${label}${unit ? ` (${unit})` : ""}<span class="row">
    <input type="range" min="${min}" max="${max}" step="${step}" value="${v}" data-k="${key}" data-i="${i}">
    <input type="number" min="${min}" max="${max}" step="${step}" value="${v}" data-k="${key}" data-i="${i}"></span></label>`;
}

// two sines a few Hz apart on one shaker beat: their sum swells and fades at the difference, which feels like a
// pulse that is not in the game. Only fixed pitches are compared (a swept one passes another's only for a moment),
// and not the short hits (knocks, gear kicks, bumps) nor effects that cannot play together
const BEAT_HZ = 5;
const SHORT_FX = new Set(["Impact", "Gear", "Suspension"]);
const EXCLUSIVE_FX = [new Set(["TyreSlip", "TyreLock"]), new Set(["Kerb", "OffTrack"])];
const together = (a, b) => a !== b && !EXCLUSIVE_FX.some((g) => g.has(a) && g.has(b));
function beatNote(i) {
  const e = sh.effects[i], f = +e.frequency || 0;
  if (!f || e.modulation === "frequency" || SHORT_FX.has(e.effect)) return "";
  const close = sh.effects.filter((x, k) => k !== i && x.pan === e.pan && together(e.effect, x.effect)
    && x.modulation !== "frequency" && !SHORT_FX.has(x.effect) && Math.abs((+x.frequency || 0) - f) < BEAT_HZ)
    .map((x) => FX_NAME[x.effect] || x.effect);
  return close.length ? `<b class="warn">Within ${BEAT_HZ} Hz of ${esc([...new Set(close)].join(", "))} on this shaker: when both play they beat (a pulse at the difference). Move one at least ${BEAT_HZ} Hz away. </b>` : "";
}

function renderEffects() {
  const o = sh.opts;
  // the "Add effect" picker: every effect type
  $("#sh-add").innerHTML = `<option value="">Add effect…</option>` + o.effects.map((x) => `<option value="${x}">${FX_NAME[x]}</option>`).join("");
  if (!sh.effects.length) {
    $("#sh-effects").innerHTML = `<div class="empty">No effect yet. Add one, then save.</div>`;
    return;
  }
  const cards = sh.effects.map((e, i) => {
    const wheel = o.wheel_effects.includes(e.effect);
    const mod = e.modulation || "none";
    let f = "";
    if (wheel) f += `<label>Wheels<span class="wheel-chips">${o.wheels.map((w) => `<button type="button" class="chip${e.wheels.includes(w) ? " on" : ""}" data-wheel="${w}" data-i="${i}" title="${WHEEL_NAME[w]}">${w}</button>`).join("")}</span></label>`;
    if (e.effect !== "Gear") f += `<label>Modulation<select data-k="modulation" data-i="${i}">${o.modulations.map((m) => `<option value="${m}"${m === mod ? " selected" : ""}>${{ none: "None (constant)", frequency: "Pitch (frequency)", amplify: "Strength (amplitude)" }[m]}</option>`).join("")}</select></label>`;
    f += fxField(e, i, "volume", "Volume", 0, 100, 1, "%");
    f += fxField(e, i, "frequency", mod === "frequency" ? "Frequency min" : "Frequency", 5, 120, 1, "Hz");
    if (mod === "frequency") f += fxField(e, i, "frequencyMax", "Frequency max", 5, 120, 1, "Hz");
    f += fxField(e, i, "amplitude", mod === "amplify" ? "Strength min" : "Strength", 0, 100, 1, "%");
    if (mod === "amplify") f += fxField(e, i, "amplitudeMax", "Strength max", 0, 100, 1, "%");
    if (e.effect === "Gear") f += fxField(e, i, "duration", "Duration", 0.05, 1, 0.05, "s");
    if (wheel && !OWN_FX.has(e.effect)) f += fxField(e, i, "threshold", "Threshold", 0, 1, 0.05);
    if (e.effect === "Impact") {
      f += fxField(e, i, "threshold", "Starts at", 1, 20, 0.5, "g");
      f += fxField(e, i, "full", "Full at", 2, 40, 1, "g");
      f += fxField(e, i, "duration", "Lasts", 0.1, 1.5, 0.05, "s");
    }
    if (e.effect === "GForce") {
      f += fxField(e, i, "threshold", "Starts at", 0.1, 4, 0.1, "g");
      f += fxField(e, i, "full", "Full at", 0.2, 6, 0.1, "g");
    }
    if (e.effect === "RevLimiter") f += fxField(e, i, "threshold", "Starts at (of max RPM)", 0.5, 0.995, 0.005);
    if (e.effect === "Speed") {
      f += fxField(e, i, "threshold", "Starts at", 0, 350, 5, "km/h");
      f += fxField(e, i, "full", "Full at", 10, 400, 5, "km/h");
    }
    if (e.effect === "Suspension") {
      f += fxField(e, i, "threshold", "Starts at", 0.02, 1, 0.01, "m/s");
      f += fxField(e, i, "full", "Full at", 0.05, 2, 0.05, "m/s");
    }
    if (e.effect === "Oversteer") {
      const ws = e.wheels || ["RL", "RR"];
      f += `<label>Rear sliding to<span class="wheel-chips">${[["RL", "the left"], ["RR", "the right"]].map(([w, t]) => `<button type="button" class="chip${ws.includes(w) ? " on" : ""}" data-wheel="${w}" data-i="${i}" title="plays while the rear slides to ${t}">${w}</button>`).join("")}</span></label>`;
      f += fxField(e, i, "threshold", "Starts at rear slip", 1, 20, 0.5, "°");
      f += fxField(e, i, "full", "Full at rear slip", 2, 30, 0.5, "°");
    }
    f += fxField(e, i, "noise", "Roughness", 0, 20, 1, "Hz");
    const chOpts = o.channels.map((_, ch) => `<option value="${ch}"${ch === e.pan ? " selected" : ""}>${esc(chName(ch))}</option>`).join("");
    const open = sh.open.has(fxKey(i));
    return `<div class="fx${sh.active === i ? " active" : ""}${open ? " open" : ""}" data-i="${i}" style="--c:var(${FX_COLOUR[e.effect] || "--muted"})">
      <div class="fx-head">
        <button class="fold" data-act="fold" data-i="${i}" aria-expanded="${open}" title="${open ? "Fold" : "Show"} the settings">▸</button>
        <select data-k="pan" data-i="${i}" class="fx-ch" title="Shaker (sound card channel)">${chOpts}</select>
        <span class="grow fx-sum muted" data-act="fold" data-i="${i}" title="${esc(fxSummary(e))}">${esc(fxSummary(e))}</span>
        <button class="test" data-act="test" data-i="${i}">Test</button>
        <button class="del" data-act="del" data-i="${i}" title="Remove this channel from the effect">Remove</button>
      </div>
      <div class="fx-body"><div class="fx-fields">${f}</div>
      <div class="fx-hint">${beatNote(i)}${wheel && !OWN_FX.has(e.effect) ? wheelNote(e) : !e.wheels?.length && wheel ? '<b class="warn">Pick at least one wheel. </b>' : ""}${FX_HINT[e.effect] || ""}</div></div></div>`;
  });
  // parents: one per effect type, in the order they first appear; children: the channels playing it
  const groups = [];
  sh.effects.forEach((e, i) => {
    let g = groups.find((x) => x.effect === e.effect);
    if (!g) groups.push((g = { effect: e.effect, idx: [] }));
    g.idx.push(i);
  });
  $("#sh-effects").innerHTML = groups.map((g) => {
    const open = sh.open.has("grp|" + g.effect), n = g.idx.length;
    const free = o.channels.some((_, ch) => !g.idx.some((i) => sh.effects[i].pan === ch));
    const chips = g.idx.map((i) => `<span class="pill">${esc(chName(sh.effects[i].pan))}</span>`).join("");
    return `<div class="fx-grp${open ? " open" : ""}" data-grp="${g.effect}" style="--c:var(${FX_COLOUR[g.effect] || "--muted"})">
      <div class="fx-grp-head">
        <button class="fold" data-act="gfold" aria-expanded="${open}" title="${open ? "Fold" : "Show"} its channels">▸</button>
        <b class="fx-grp-name" data-act="gfold">${esc(FX_NAME[g.effect] || g.effect)}</b>
        <span class="muted" data-act="gfold">${n} channel${n === 1 ? "" : "s"}</span>
        <span class="grow fx-grp-ch" data-act="gfold">${chips}</span>
        <button class="test" data-act="gtest" title="Play ${esc(FX_NAME[g.effect] || g.effect)} on all its channels at once (unsaved values included)">Test</button>
        <button data-act="addch" ${free ? "" : "disabled"} title="${free ? "Play this effect on one more shaker too (same settings to start with)" : "Already on every channel"}">Add channel</button>
      </div>
      <div class="fx-grp-body">${g.idx.map((i) => cards[i]).join("")}</div></div>`;
  }).join("");

  const box = $("#sh-effects");
  box.querySelectorAll("[data-k]").forEach((el) => {
    el.oninput = el.onchange = (ev) => onEffectInput(ev);
  });
  box.querySelectorAll("[data-act=test]").forEach((b) => (b.onclick = () => shakerTest(sh.effects[+b.dataset.i])));
  box.querySelectorAll("[data-act=fold]").forEach((b) => (b.onclick = () => {
    const card = b.closest(".fx"), on = !card.classList.contains("open");
    card.classList.toggle("open", on);
    card.querySelector(".fold").setAttribute("aria-expanded", on);
    setFxOpen(+b.dataset.i, on);
  }));
  box.querySelectorAll("[data-act=gfold]").forEach((b) => (b.onclick = () => {
    const grp = b.closest(".fx-grp"), on = !grp.classList.contains("open");
    grp.classList.toggle("open", on);
    grp.querySelector(".fx-grp-head .fold").setAttribute("aria-expanded", on);
    setGrpOpen(grp.dataset.grp, on);
  }));
  box.querySelectorAll("[data-act=gtest]").forEach((b) => (b.onclick = () => shakerTestGroup(b.closest(".fx-grp").dataset.grp)));
  box.querySelectorAll("[data-act=addch]").forEach((b) => (b.onclick = () => {
    const fx = b.closest(".fx-grp").dataset.grp;
    const mine = sh.effects.filter((e) => e.effect === fx);
    const used = new Set(mine.map((e) => e.pan));
    const pan = sh.sel != null && !used.has(sh.sel) ? sh.sel : sh.opts.channels.findIndex((_, ch) => !used.has(ch));
    if (pan < 0) return;
    const copy = structuredClone(mine[mine.length - 1]);
    copy.pan = pan;
    sh.effects.splice(sh.effects.lastIndexOf(mine[mine.length - 1]) + 1, 0, copy);
    setFxOpen(sh.effects.indexOf(copy), true);
    markShakersDirty(true);
  }));
  box.querySelectorAll("[data-act=del]").forEach((b) => (b.onclick = () => {
    const i = +b.dataset.i;
    sh.effects.splice(i, 1);
    if (sh.active === i) sh.active = null;
    else if (sh.active > i) sh.active--;
    markShakersDirty(true);
  }));
  box.querySelectorAll(".chip").forEach((b) => (b.onclick = () => toggleWheel(+b.dataset.i, b.dataset.wheel)));
  box.querySelectorAll(".fx").forEach((card) => {
    const i = +card.dataset.i;
    card.onmouseenter = () => renderWheels(sh.effects[i]);
    card.onmouseleave = () => renderWheels();
    // a click on a wheel effect hands the car's tyres to it
    card.onclick = (ev) => {
      if (ev.target.closest("button, select, input") && !ev.target.closest(".chip")) return;
      setActiveEffect(i);
    };
  });
}

// monocoque names one wheel, an axle or all four; other sets are saved as one effect per part
function wheelParts(wheels) {
  const w = ["FL", "FR", "RL", "RR"].filter((x) => wheels.includes(x));
  if (w.length === 4) return [w];
  const parts = [];
  for (const pair of [["FL", "FR"], ["RL", "RR"]]) {
    const got = pair.filter((x) => w.includes(x));
    if (got.length === 2) parts.push(got);
    else got.forEach((x) => parts.push([x]));
  }
  return parts;
}
function wheelNote(e) {
  const parts = wheelParts(e.wheels);
  if (!parts.length) return `<b class="warn">Pick at least one wheel. </b>`;
  if (parts.length === 1) return "";
  const off = sh.opts.group_offset;
  return `Saved as ${parts.length} monocoque effects (${parts.map((p) => p.join("+")).join(", ")}), ` +
    `each ${off} Hz above the previous so they add up on the shaker instead of cancelling. `;
}

function setActiveEffect(i) {
  const e = sh.effects[i];
  const next = e && sh.opts.wheel_effects.includes(e.effect) ? i : null;
  if (next === sh.active) return;
  sh.active = next;
  document.querySelectorAll("#sh-effects .fx").forEach((c) => c.classList.toggle("active", +c.dataset.i === sh.active));
  renderWheels();
}

function toggleWheel(i, w) {
  const e = sh.effects[i];
  if (e.effect === "Oversteer") {  // rear wheels only, and at least one: it says which way the rear slides
    if (w !== "RL" && w !== "RR") return;
    const ws = e.wheels || ["RL", "RR"];
    const next = ws.includes(w) ? ws.filter((x) => x !== w) : [...ws, w];
    if (next.length) { e.wheels = next; markShakersDirty(true); }
    return;
  }
  e.wheels = e.wheels.includes(w) ? e.wheels.filter((x) => x !== w) : [...e.wheels, w];
  sh.active = i;
  markShakersDirty(true);
}

function onEffectInput(ev) {
  const el = ev.target, i = +el.dataset.i, k = el.dataset.k, e = sh.effects[i];
  if (k === "effect") {
    // keep the shaker, volume and fold state, take the new effect's starting values
    const wasOpen = sh.open.has(fxKey(i));
    setFxOpen(i, false);
    sh.effects[i] = { device: "Sound", effect: el.value, pan: e.pan, volume: e.volume ?? 100, fps: e.fps ?? 60, ...structuredClone(FX_DEFAULTS[el.value]) };
    if (wasOpen) setFxOpen(i, true);
    sh.active = sh.opts.wheel_effects.includes(el.value) ? i : null;
    markShakersDirty(true);
    return;
  }
  if (k === "modulation") {
    e[k] = el.value;
    if (k === "modulation" && el.value === "frequency" && !(e.frequencyMax >= e.frequency)) e.frequencyMax = e.frequency * 2;
    if (k === "modulation" && el.value === "amplify" && e.amplitudeMax == null) e.amplitudeMax = Math.min(100, e.amplitude + 40);
    markShakersDirty(true);
    return;
  }
  if (k === "pan") {
    const wasOpen = sh.open.has(fxKey(i));
    setFxOpen(i, false);
    e.pan = +el.value;
    if (wasOpen) setFxOpen(i, true);
    markShakersDirty(false);
    renderEffects();  // the parent lists its channels
    renderCar();
    renderChannels();
    return;
  }
  if (el.value === "") return;
  e[k] = +el.value;
  // keep the slider and the number box of this field in step
  el.closest(".row").querySelectorAll("input").forEach((x) => { if (x !== el) x.value = el.value; });
  if (k === "frequency" && e.modulation === "frequency" && e.frequencyMax < e.frequency) e.frequencyMax = e.frequency;
  const sum = el.closest(".fx")?.querySelector(".fx-sum");
  if (sum) sum.textContent = sum.title = fxSummary(e);
  markShakersDirty(false);
}

function markShakersDirty(rerender) {
  sh.dirty = true;
  scheduleReplayReload();
  if (rerender) {
    if (sh.active != null && !sh.opts.wheel_effects.includes(sh.effects[sh.active]?.effect)) sh.active = null;
    renderEffects();
    renderCar();
    renderChannels();
    renderWheels();
  }
  renderShakerState();
  if (!document.activeElement?.closest?.("#so-card")) renderShaping();  // the Continuous column follows the effects
}

// tyres on the car: the hovered effect's wheels, else the active effect's (clickable)
function renderWheels(preview = null) {
  const act = sh.active != null ? sh.effects[sh.active] : null;
  const e = preview && sh.opts.wheel_effects.includes(preview.effect) ? preview : act;
  const on = e && sh.opts.wheel_effects.includes(e.effect) ? e.wheels : [];
  document.querySelectorAll("#sh-car .tyre-r").forEach((t) => {
    t.classList.toggle("hl", on.includes(t.dataset.wheel));
    t.classList.toggle("pick", !!act);
    t.style.setProperty("--hl", e ? `var(${FX_COLOUR[e.effect]})` : "");
    t.innerHTML = act ? `<title>${WHEEL_NAME[t.dataset.wheel]}: click to ${act.wheels.includes(t.dataset.wheel) ? "remove from" : "add to"} ${FX_NAME[act.effect]}</title>` : "";
  });
  $("#sh-car-hint").textContent = act
    ? `click the wheels for ${FX_NAME[act.effect]} on ${sh.opts.channels[act.pan]}`
    : "click a shaker to test it, a wheel effect to pick its wheels";
}
document.querySelectorAll("#sh-car .tyre-r").forEach((t) => (t.onclick = () => {
  if (sh.active != null) toggleWheel(sh.active, t.dataset.wheel);
}));

let shPlayTimer = null;
// one effect on all its channels at once (a group's Test): its shakers light while it plays
async function shakerTestGroup(fx) {
  const effects = sh.effects.filter((e) => e.effect === fx);
  if (!effects.length) return;
  $("#sh-note").textContent = `Preparing ${FX_NAME[fx] || fx} on ${effects.length} channel${effects.length === 1 ? "" : "s"}…`;
  const r = await fetch("/api/shakers/test_all", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ devid: sh.devid, effects }),
  });
  const d = await r.json();
  if (!r.ok) {
    $("#sh-note").textContent = d.detail === "the shaker sound card is not connected"
      ? "Test not played: the shaker sound card is not connected (plug it in, then pick it in Sound card)" : d.detail || "Test failed";
    return;
  }
  const red = Object.entries(d.reduced || {});
  $("#sh-note").textContent = `Testing ${FX_NAME[fx] || fx} on ${effects.map((e) => chName(e.pan)).join(", ")} (${d.seconds.toFixed(1)} s)`
    + (red.length ? `; the limiter takes off up to ${red.map(([ch, p]) => `${p} % on ${chName(+ch)}`).join(", ")} where they add up, as in the car` : "") + ".";
  sh.playing = { fx };
  renderCar();
  clearTimeout(shPlayTimer);
  shPlayTimer = setTimeout(() => { sh.playing = null; renderCar(); }, d.seconds * 1000);
}
async function shakerTest(effect, mode = "effect") {
  const r = await fetch("/api/shakers/test", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ devid: sh.devid, effect, mode }),
  });
  const d = await r.json();
  if (!r.ok) {
    $("#sh-note").textContent = d.detail === "the shaker sound card is not connected"
      ? "Test not played: the shaker sound card is not connected (plug it in, then pick it in Sound card)" : d.detail || "Test failed";
    return;
  }
  sh.playing = effect.pan;
  renderCar();
  clearTimeout(shPlayTimer);
  shPlayTimer = setTimeout(() => { sh.playing = null; renderCar(); }, d.seconds * 1000);
}

// pick up a card plugged in since the tab was opened
$("#sh-sink").onfocus = async () => {
  const r = await fetch("/api/shakers");
  if (!r.ok) return;
  sh.sinks = (await r.json()).sinks;
  renderSinks();
  renderShakerState();
};
$("#sh-sink").onchange = (ev) => {
  sh.devid = ev.target.value;
  markShakersDirty(false);
  renderSinks();
};
$("#sh-stop").onclick = async () => {
  await fetch("/api/shakers/stop", { method: "POST" });
  clearTimeout(shPlayTimer);
  sh.playing = null;
  renderCar();
};
$("#sh-revert").onclick = () => loadShakers();
$("#sh-add").onchange = (ev) => {
  const fx = ev.target.value;
  ev.target.value = "";
  if (!fx) return;
  // on the selected shaker, else the first one this effect isn't on yet
  const used = new Set(sh.effects.filter((e) => e.effect === fx).map((e) => e.pan));
  let pan = sh.sel ?? +(Object.keys(sh.layout)[0] ?? 0);
  if (used.has(pan)) pan = Math.max(0, sh.opts.channels.findIndex((_, ch) => !used.has(ch)));
  const last = sh.effects.map((e) => e.effect).lastIndexOf(fx);
  const e = { device: "Sound", effect: fx, pan, volume: 100, fps: 60, ...structuredClone(FX_DEFAULTS[fx]) };
  sh.effects.splice(last < 0 ? sh.effects.length : last + 1, 0, e);
  setGrpOpen(fx, true);  // a new effect opens to be set up
  setFxOpen(sh.effects.indexOf(e), true);
  markShakersDirty(true);
};
function foldAllEffects(on) {
  sh.effects.forEach((e, i) => { setFxOpen(i, on); setGrpOpen(e.effect, on); });
  renderEffects();
}
$("#sh-open-all").onclick = () => foldAllEffects(true);
$("#sh-close-all").onclick = () => foldAllEffects(false);
$("#sh-save").onclick = async () => {
  const r = await fetch("/api/shakers", {
    method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ devid: sh.devid, effects: sh.effects }),
  });
  const d = await r.json();
  if (!r.ok) { $("#sh-note").textContent = d.detail || "Save failed"; return; }
  await loadShakers();
  $("#sh-note").textContent = d.running ? "Saved. monocoque is running: Restart monocoque in System to apply it now." : "Saved.";
};
addEventListener("beforeunload", (ev) => { if (sh.dirty) ev.preventDefault(); });

// ---------- output shaping (haptics engine): master, per-shaker volume, limiter, ducking ----------
const so = { s: null, timer: null };
const SO_FIELDS = [["master", "Master", 0, 150, 1, "%"], ["ceiling", "Ceiling", 50, 100, 1, "%"],
  ["release_ms", "Release", 20, 1000, 10, "ms"], ["duck", "Ducking", 0, 100, 5, "%"]];
async function loadShaping() {
  try { so.s = await (await fetch("/api/shakers/shaping")).json(); } catch { return; }
  renderShaping();
}
function renderShaping() {
  const s = so.s;
  if (!s) return;
  const field = ([k, label, min, max, step, unit]) => `<label>${label} (${unit})<span class="row">
    <input type="range" min="${min}" max="${max}" step="${step}" value="${s[k]}" data-so="${k}">
    <input type="number" min="${min}" max="${max}" step="${step}" value="${s[k]}" data-so="${k}"></span></label>`;
  $("#so-fields").innerHTML = `<label>Limiter<span class="row"><input type="checkbox" data-so="limiter" ${s.limiter ? "checked" : ""}> on</span></label>`
    + SO_FIELDS.map(field).join("");
  const layout = shCar.layout || sh.layout || {};
  const chs = Object.keys(layout).map(Number).sort((a, b) => a - b);
  $("#so-channels tbody").innerHTML = chs.map((ch) => {
    const l = layout[ch], g = s.gains[ch] ?? 100;
    const cont = continuousPeak(ch);
    return `<tr data-ch="${ch}"><td>${ch} · ${esc(l.label || SPOT_NAME[l.spot] || "")}</td>
      <td><span class="row"><input type="range" min="0" max="150" step="1" value="${g}" data-gain="${ch}">
        <input type="number" min="0" max="150" step="1" value="${g}" data-gain="${ch}" style="width:64px"> %</span></td>
      <td class="num" title="Engine, slip, surfaces, G-force... at their strongest together (knocks and gear kicks not counted)" style="color:${cont > 50 ? "var(--critical)" : "inherit"}">${cont} %</td>
      <td class="so-red num muted">–</td></tr>`;
  }).join("") || `<tr><td colspan="4" class="muted">Place the shakers above first</td></tr>`;
}
// the continuous effects of a shaker at their strongest together, in % of full scale (as the engine plays them:
// strength x the cube of the volume). The short hits (knocks, gear kicks, bumps) are left out, they need the room on
// top; of effects that cannot play together (wheelspin / lock-up, kerb / off track) only the louder counts
function continuousPeak(ch) {
  const by = {};
  for (const e of sh.effects || []) {
    if (e.pan !== ch || SHORT_FX.has(e.effect)) continue;
    const a = e.modulation === "amplify" ? (+e.amplitudeMax || +e.amplitude || 0) : (+e.amplitude || 0);
    by[e.effect] = Math.max(by[e.effect] || 0, a / 100 * Math.pow((e.volume ?? 100) / 100, 3));
  }
  let sum = 0;
  const done = new Set();
  for (const g of EXCLUSIVE_FX) {
    const m = [...g].filter((x) => x in by).map((x) => by[x]);
    if (m.length) sum += Math.max(...m);
    g.forEach((x) => done.add(x));
  }
  for (const [k, v] of Object.entries(by)) if (!done.has(k)) sum += v;
  return Math.round(sum * 100);
}
function shapingPatch() {
  const p = { gains: { ...so.s.gains } };
  document.querySelectorAll("#so-fields [data-so]").forEach((el) => { p[el.dataset.so] = el.type === "checkbox" ? el.checked : +el.value; });
  document.querySelectorAll("#so-channels input[type=number][data-gain]").forEach((el) => { p.gains[el.dataset.gain] = +el.value; });
  return p;
}
$("#so-card").addEventListener("input", (e) => {
  const k = e.target.dataset.so, ch = e.target.dataset.gain;
  const sel = k ? `[data-so="${k}"]` : ch != null ? `[data-gain="${ch}"]` : null;
  if (sel) document.querySelectorAll(`#so-card ${sel}`).forEach((el) => { if (el !== e.target && el.type !== "checkbox") el.value = e.target.value; });
  clearTimeout(so.timer);
  so.timer = setTimeout(async () => {
    const r = await fetch("/api/shakers/shaping", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(shapingPatch()) });
    if (r.ok) so.s = await r.json();
  }, 300);
});
function paintLimiter(lim) {
  document.querySelectorAll("#so-channels tr[data-ch]").forEach((tr) => {
    const r = (lim || {})[tr.dataset.ch];
    const td = tr.querySelector(".so-red");
    td.textContent = r ? `−${r} %` : "–";
    td.classList.toggle("muted", !r);
    td.style.color = r ? (r > 30 ? "var(--critical)" : "var(--warning, var(--text))") : "";
  });
}

// ---------- shaker replay: a recorded session felt on the shakers ----------
// The server runs the clock and the sound; the page polls it and extrapolates between polls.
const rp = { d: null, outline: null, st: null, stAt: 0, lastDraw: -1, reloadTimer: null, poll: null };

async function loadReplaySessions() {
  let list;
  try { list = await (await fetch("/api/sessions")).json(); } catch { return; }
  const cur = $("#rp-session").value || rp.d?.ref || "";
  $("#rp-session").innerHTML = `<option value="">Choose a recorded session…</option>` + list.filter((x) => x.driving_s > 0).map((x) => {
    const t = new Date(x.started_at * 1000);
    return `<option value="${x.ref}">${x.day} ${t.toTimeString().slice(0, 5)} · ${esc(x.session_type)} · ${esc(x.track)} · ${esc(x.car)} · ${x.laps ?? 0} lap${x.laps === 1 ? "" : "s"}</option>`;
  }).join("");
  $("#rp-session").value = cur;
  if (!rp.d) {
    // a replay the server still has (page reloaded, or opened on another device)
    const st = await (await fetch("/api/shakers/replay")).json().catch(() => ({}));
    if (st.ref && !rp.d) { $("#rp-session").value = st.ref; loadReplay(st.ref); }
  }
}

async function loadReplay(ref) {
  if (!ref) return;
  $("#rp-note").textContent = "loading…";
  const r = await fetch("/api/shakers/replay", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ref, devid: sh.devid, effects: sh.effects }),
  });
  const d = await r.json();
  if (!r.ok) { $("#rp-note").textContent = d.detail || "Cannot load this session"; return; }
  const fresh = rp.d?.ref !== ref;
  rp.d = d;
  if (fresh) {
    const out = [];
    for (let i = 0; i < d.x.length; i++) {
      const q = out[out.length - 1];
      if (!q || Math.hypot(d.x[i] - q[0], d.z[i] - q[1]) > 3) out.push([d.x[i], d.z[i]]);
    }
    rp.outline = out;
    const laps = [...new Set(d.lap)].filter((n) => n > 0);
    $("#rp-lap").innerHTML = `<option value="">Lap…</option>` + laps.map((n) => `<option value="${n}">Lap ${n}</option>`).join("");
    const sl = $("#rp-slider");
    sl.min = 0; sl.max = Math.max(1, d.t1 - d.t0);
  }
  setReplayState(d.state);
  ["#rp-lap", "#rp-play", "#rp-slider"].forEach((q) => ($(q).disabled = false));
  $("#rp-body").hidden = false;
  const notes = [];
  const wheelFx = sh.effects.some((e) => ["TyreSlip", "TyreLock", "ABS"].includes(e.effect));
  if (wheelFx && d.diameters === "simdash") notes.push("this car's tyre sizes are not in monocoque's file yet (simdash adds them at its next start), so in the car wheelspin and lock-up stay silent; the replay uses simdash's");
  if (wheelFx && !d.diameters) notes.push("no tyre sizes known for this car: wheelspin and lock-up stay silent");
  if (!cardConnected()) notes.push("shaker card not connected: showing only");
  $("#rp-note").textContent = notes.join(" · ");
  renderReplayFx();
  renderMiniCar();
  rp.lastDraw = -1;
}

// small top view of the car with its shakers (replay, live and session maps): same body and
// shaker spots as the big one on the Shakers tab, no labels
function buildShakerCar(svg, layout, channels) {
  const body = $("#sh-car .car-body").outerHTML.replace(/<title>.*?<\/title>/g, "");
  const bySpot = {};
  Object.keys(layout).map(Number).sort((a, b) => a - b).forEach((ch) => (bySpot[layout[ch].spot] ??= []).push(ch));
  let spots = "";
  for (const [spot, chs] of Object.entries(bySpot)) {
    const [x0, y] = SPOT_XY[spot] || [120, 220];
    chs.forEach((ch, k) => {
      const x = x0 + (k - (chs.length - 1) / 2) * 44;
      const name = `${ch} · ${channels[ch]}${layout[ch].label ? ` · ${layout[ch].label}` : ` · ${SPOT_NAME[spot]}`}`;
      spots += `<g class="spot" data-ch="${ch}" transform="translate(${x} ${y})"><title>${esc(name)}</title>
        <circle r="25"/><text>${channels[ch]}</text></g>`;
    });
  }
  const pedals = svg === "#rp-car" || svg === "#live-car" || svg === "#sess-car" || svg === "#mo-car";
  $(svg).innerHTML = body + spots + (pedals ? pedalGlyphs() : "");
  if (svg === "#rp-car") paintPedals();
  if (svg === "#live-car") paintPedals("#live-car .pedal-g", live.data?.pedals || {});
  if (svg === "#sess-car") paintPedals("#sess-car .pedal-g", {});
  if (svg === "#mo-car") paintPedals("#mo-car .pedal-g", {});
}

// the three pedals in the footwell of the car top views (Haptics tab), lit while their haptics play
const PEDAL_X = { clutch: 100, brake: 120, throttle: 140 };
function pedalGlyphs() {
  return Object.entries(PEDAL_X).map(([p, x]) =>
    `<g class="pedal-g" data-pedal="${p}" transform="translate(${x} 112)"><title>${p[0].toUpperCase() + p.slice(1)} pedal haptics</title>
      <rect x="-6" y="-13" width="12" height="26" rx="3"/><text y="24">${p[0].toUpperCase()}</text></g>`).join("");
}
// sel/strength: the Live car paints from the live feed ({"brake:abs": strength %}), the Haptics tab from its own poll
function paintPedals(sel = "#sh-spots .pedal-g, #rp-car .pedal-g", strength = null) {
  const playing = strength ? Object.keys(strength) : hp.playing || [], fitted = hp.setup?.settings?.fitted || {};
  document.querySelectorAll(sel).forEach((g) => {
    const p = g.dataset.pedal, fx = playing.filter((x) => x.startsWith(p + ":")).map((x) => (hp.setup?.names[x.split(":")[1]] || x.split(":")[1]) + (strength ? ` ${strength[x]}%` : ""));
    g.classList.toggle("on", fx.length > 0);
    g.classList.toggle("unfitted", fitted[p] === false);
    const t = g.querySelector("title");
    if (t) t.textContent = `${p[0].toUpperCase() + p.slice(1)} pedal haptics${fitted[p] === false ? " (no motor)" : ""}${fx.length ? ": " + fx.join(", ") : ""}`;
  });
}
function renderMiniCar() { buildShakerCar("#rp-car", sh.layout, sh.opts.channels); }

// light each shaker with its strongest effect: chan = { channel: { a: strength %, fx: effect } }
function paintShakerCar(sel, chan, buzz) {
  document.querySelectorAll(sel).forEach((g) => {
    const c = chan[g.dataset.ch];
    const on = !!c && c.a > 0;
    g.style.setProperty("--lvl", on ? 0.25 + 0.75 * c.a / 100 : 0);
    if (on) g.style.setProperty("--glow", `var(${FX_COLOUR[c.fx]})`);
    g.classList.toggle("felt", on && buzz);
    const t = g.querySelector("title");
    if (t) t.textContent = t.textContent.replace(/: .*$/, "") + (on ? `: ${FX_NAME[c.fx]} ${c.a}%` : "");
  });
}

// the live and session cars need the shaker layout even before the Shakers tab is opened
const shCar = { layout: null, channels: null };
async function loadShakerCars() {
  if (sh.loaded) Object.assign(shCar, { layout: sh.layout, channels: sh.opts.channels });
  else {
    try {
      const d = await (await fetch("/api/shakers")).json();
      Object.assign(shCar, { layout: d.layout, channels: d.options.channels });
    } catch { return; }
    // pedal effect names and fitted motors for the Live car's pedals
    if (!hp.setup) fetch("/api/haptics").then((r) => r.ok && r.json()).then((h) => { if (h && !hp.setup) hp.setup = h; }).catch(() => {});
  }
  for (const svg of ["#live-car", "#sess-car"]) buildShakerCar(svg, shCar.layout, shCar.channels);
  if (hist.shakers) paintSessionCar();
}

function setReplayState(st) {
  rp.st = st;
  rp.stAt = performance.now();
  $("#rp-play").textContent = st.playing ? "Pause" : "Play";
  if (st.error) $("#rp-note").textContent = st.error;
  else if (st.playing && st.via) $("#rp-note").textContent = st.via === "engine" ? "playing through the haptics engine" : "playing on its own stream";
}
const replayTs = () => {
  const st = rp.st;
  if (!st) return 0;
  return st.playing ? Math.min(st.t1 ?? Infinity, st.ts + (performance.now() - rp.stAt) / 1000 * st.speed) : st.ts;
};

async function replayControl(body) {
  const r = await fetch("/api/shakers/replay/control", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ devid: sh.devid, speed: +$("#rp-speed").value, pedals: $("#rp-pedals").checked, ...body }),
  });
  const d = await r.json();
  if (!r.ok) { $("#rp-note").textContent = d.detail || "Replay failed"; return; }
  setReplayState(d);
  clearInterval(rp.poll);
  if (d.playing) rp.poll = setInterval(pollReplay, 250);
}
async function pollReplay() {
  try {
    const st = await (await fetch("/api/shakers/replay")).json();
    if (st.ref !== rp.d?.ref) return;
    setReplayState(st);
    if (!st.playing) clearInterval(rp.poll);
  } catch { /* simdash restarting */ }
}

// effects in the replay: one row per effect card
function renderReplayFx() {
  const d = rp.d;
  $("#rp-fx").innerHTML = sh.effects.map((e, i) => {
    const wheels = sh.opts.wheel_effects.includes(e.effect) ? ` ${e.wheels.join("+")}` : "";
    return `<div class="rp-fx" style="--c:var(${FX_COLOUR[e.effect]})"><span class="n">${FX_NAME[e.effect]}${wheels} → ${esc(chName(e.pan))}</span>
      <span class="v" data-i="${i}"></span><div class="bar"><i data-i="${i}"></i></div></div>`;
  }).join("") || '<span class="muted">No effect configured.</span>';
  if (d && d.level.length !== sh.effects.length) scheduleReplayReload();
}

function replayIndex(t) {
  const ts = rp.d.ts;
  let lo = 0, hi = ts.length - 1;
  if (t <= ts[0]) return 0;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (ts[m] <= t) lo = m; else hi = m - 1; }
  return lo;
}

function drawReplayFrame() {
  const d = rp.d;
  if (!d || currentTab !== "shakers") return;
  const t = replayTs();
  if (Math.abs(t - rp.lastDraw) < 0.01 && !rp.st?.playing) return;
  rp.lastDraw = t;
  const i = replayIndex(t), j = Math.min(i + 1, d.ts.length - 1);
  const u = j > i && d.ts[j] - d.ts[i] < 2 ? clamp((t - d.ts[i]) / (d.ts[j] - d.ts[i]), 0, 1) : 0;
  const x = d.x[i] + (d.x[j] - d.x[i]) * u, z = d.z[i] + (d.z[j] - d.z[i]) * u;
  drawMap($("#rp-map"), rp.outline, [{ x, z, player: true, pos: d.gear[i] > 0 ? d.gear[i] : d.gear[i] < 0 ? "R" : "N" }], true);

  if (document.activeElement !== $("#rp-slider")) $("#rp-slider").value = t - d.t0;
  $("#rp-time").textContent = `${fmtDur(t - d.t0)} / ${fmtDur(d.t1 - d.t0)}`;
  $("#rp-speed-v").textContent = d.speed[i];
  $("#rp-gear").textContent = d.gear[i] > 0 ? d.gear[i] : d.gear[i] < 0 ? "R" : "N";
  const rpm = d.rpm[i] + (d.rpm[j] - d.rpm[i]) * u, mx = d.maxrpm[i] || 0;
  $("#rp-rpm").textContent = `${Math.round(rpm)}${mx ? ` / ${mx}` : ""}`;
  const fill = $("#rp-rpmfill");
  fill.style.width = mx ? `${clamp(rpm / mx, 0, 1) * 100}%` : "0";
  fill.classList.toggle("red", mx > 0 && rpm >= 0.95 * mx);
  drawReplaySurface(i);
  $("#rp-lapv").textContent = d.lap[i] || "–";
  $("#rp-thr").style.width = `${d.throttle[i] * 100}%`;
  $("#rp-brk").style.width = `${d.brake[i] * 100}%`;

  // effect levels, and each shaker on the car lit by its strongest effect
  const chan = {};
  d.level.forEach((lv, k) => {
    const a = lv[i], e = sh.effects[k];
    const v = $(`#rp-fx .v[data-i="${k}"]`), bar = $(`#rp-fx i[data-i="${k}"]`);
    if (v) v.textContent = a ? `${d.freq[k][i]} Hz ${a}%` : "–";
    if (bar) bar.style.width = `${a}%`;
    if (e && a > (chan[e.pan]?.a ?? 0)) chan[e.pan] = { a, fx: e.effect };
  });
  paintShakerCar("#sh-spots .spot, #rp-car .spot", chan, !!rp.st?.playing);
}

// where the car is (worst surface under any tyre, from AMS2's raw terrain) and each wheel's
// terrain and monocoque slip, highlighted past the threshold of an effect on that wheel
const SURF_NAME = ["On track", "Kerb", "Off track"];
function slipThreshold(kind, w) {
  const th = sh.effects.filter((e) => e.effect === kind && e.wheels?.includes(w)).map((e) => e.threshold ?? 0);
  return th.length ? Math.min(...th) : null;
}
function drawReplaySurface(i) {
  const d = rp.d;
  const codes = d.terrain.map((col) => col[i]);
  const cls = codes.map((c) => (c == null ? null : d.surface[c] ?? null));
  const worst = Math.max(-1, ...cls.filter((c) => c != null));
  const where = $("#rp-where");
  where.textContent = worst < 0 ? "–" : SURF_NAME[worst];
  where.className = "pill" + (worst < 0 ? "" : ` s${worst}`);
  $("#rp-wheels").innerHTML = ["FL", "FR", "RL", "RR"].map((w, k) => {
    const name = codes[k] == null ? "–" : d.terrains[codes[k]] ?? `terrain ${codes[k]}`;
    const sl = d.slip[k][i];
    const lockTh = slipThreshold("TyreLock", w), spinTh = slipThreshold("TyreSlip", w);
    const over = sl > 0 ? lockTh != null && sl > lockTh : spinTh != null && -sl > spinTh;
    const colour = sl > 0 ? FX_COLOUR.TyreLock : FX_COLOUR.TyreSlip;
    const slip = Math.abs(sl) < 0.005 ? "" : ` · <span class="${over ? "over" : ""}" style="--c:var(${colour})">${sl > 0 ? "lock" : "spin"} ${Math.abs(sl).toFixed(2)}</span>`;
    return `<span><b>${w}</b> <span class="s${cls[k]}">${esc(name)}</span>${slip}</span>`;
  }).join("");
  document.querySelectorAll("#rp-car .tyre-r").forEach((t) => {
    const k = ["FL", "FR", "RL", "RR"].indexOf(t.dataset.wheel);
    t.setAttribute("class", `tyre-r s${cls[k] ?? 0}`);
  });
}

function scheduleReplayReload() {
  if (!rp.d) return;
  clearTimeout(rp.reloadTimer);
  rp.reloadTimer = setTimeout(() => loadReplay(rp.d.ref), 400);
}

$("#rp-session").onfocus = loadReplaySessions;
$("#rp-session").onchange = async (ev) => {
  if (rp.st?.playing) await replayControl({ action: "pause" });
  loadReplay(ev.target.value);
};
// the Haptics tab's three accordions: open or closed remembered; the replay map sized once visible
for (const [id, key, onOpen] of [
  ["#hx-acc-replay", "hxAccReplay", () => { rp.lastDraw = -1; if (rp.d) drawReplayFrame(); }],
  ["#hx-acc-shakers", "hxAccShakers", () => {}],
  ["#hx-acc-pedals", "hxAccPedals", () => {}],
]) {
  const el = $(id);
  el.open = pref.get(key, true);
  el.ontoggle = () => { pref.set(key, el.open); if (el.open) onOpen(); };
}
$("#rp-pedals").onchange = () => {
  paintPedalFx();
  if (rp.st?.playing) replayControl({ action: "play", ts: replayTs() });
};
$("#rp-play").onclick = () => replayControl(rp.st?.playing ? { action: "pause" } : { action: "play", ts: replayTs() >= rp.d.t1 - 0.1 ? rp.d.t0 : replayTs() });
$("#rp-speed").onchange = () => { if (rp.st?.playing) replayControl({ action: "play", ts: replayTs() }); };
$("#rp-slider").oninput = (ev) => replayControl({ action: rp.st?.playing ? "play" : "seek", ts: rp.d.t0 + +ev.target.value });
$("#rp-lap").onchange = (ev) => {
  const n = +ev.target.value;
  const k = rp.d.lap.findIndex((l) => l === n);
  ev.target.value = "";
  if (k >= 0) replayControl({ action: rp.st?.playing ? "play" : "seek", ts: rp.d.ts[k] });
};
(function replayLoop() { drawReplayFrame(); requestAnimationFrame(replayLoop); })();

// ---------- Corner Genie: corner recap popup ----------
// As each corner is left, the live lap is compared with the reference lap (focus.ref: best lap on this
// track with this car) over that corner, up to the trigger point just after its apex.
// used until the server's settings arrive (or if this simdash is older than the settings API)
const PILOT_DEFAULTS = { enabled: true, duration: 4, position: "top", size: "screen", only: "all", min_delta: 0.05,
  fields: { time: true, brake: true, throttle: true, entry: true, min: true, exit: true, gear: true, wear: true, tip: true } };
const pf = { s: PILOT_DEFAULTS, saveT: null, replay: null, saved: true };
const pilot = { lap: null, rows: [], next: null, corners: null };
const pilotTrigger = (c) => Math.min(c.e, c.apex + 120);

async function loadPilotSettings() {
  try {
    const r = await fetch("/api/genie");
    pf.saved = r.ok;
    if (r.ok) pf.s = await r.json();
  } catch { /* keep the last ones */ }
}
loadPilotSettings();
setInterval(() => { if (currentTab !== "genie") loadPilotSettings(); }, 15000);

// the card waits for full throttle after the apex: at least 120 m past it, at most 250 m (or the corner's end)
const PILOT_MIN_AFTER = 120, PILOT_MAX_AFTER = 250;
function pilotTriggerFor(L, c) {
  const late = Math.min(c.e, c.apex + PILOT_MAX_AFTER);
  for (let i = sampleAt(L, c.apex); i < L.lap_dist.length && L.lap_dist[i] <= late; i++) {
    if (L.throttle[i] >= FULL_THROTTLE) return Math.min(late, Math.max(L.lap_dist[i], c.apex + PILOT_MIN_AFTER));
  }
  return late;
}
function pilotRecap(L, ref, c, k, tk, trig = pilotTriggerFor(L, c)) {
  const a = cornerStats(L, { ...c, e: trig });
  const b = cornerStats(ref, { ...c, e: Math.min(c.e, c.apex + PILOT_MAX_AFTER) });
  if (!a || !b) return null;
  const dt = (timeAt(L, trig) - timeAt(L, c.s)) - (timeAt(ref, trig) - timeAt(ref, c.s));
  return { name: cornerName(tk, c, k), dt, a, b, c, trig };
}
function pilotWanted(rec, s = pf.s) {
  if (!s) return false;
  if (s.only === "lost") return rec.dt >= s.min_delta;
  if (s.only === "gained") return rec.dt <= -s.min_delta;
  return true;
}
// line icons (24 × 24, drawn with the text colour); the corner ones share one bend so they read as a set
const PILOT_ICON_PATHS = {
  time: '<circle cx="12" cy="13" r="8"/><path d="M12 13V9M9 2h6M12 2v3"/>',
  brake: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.5"/><path d="M5 5.5A9.5 9.5 0 0 1 12 2.5" stroke-width="4"/>',
  entry: '<path d="M3 5h8q8 0 8 8v8" opacity=".3"/><path d="M3 5h8"/><path d="M8 2l3 3-3 3"/>',
  min: '<path d="M3 5h8q8 0 8 8v8" opacity=".3"/><circle cx="16.7" cy="7.3" r="2.6" fill="currentColor"/>',
  exit: '<path d="M3 5h8q8 0 8 8v8" opacity=".3"/><path d="M19 13v8"/><path d="M16 18l3 3 3-3"/>',
  gear: '<path d="M6 4v16M12 4v16M18 4v8M6 12h12"/><circle cx="6" cy="4" r="1.5" fill="currentColor"/><circle cx="12" cy="20" r="1.5" fill="currentColor"/>',
  throttle: '<path d="M8 3h8l1.5 13h-11z"/><path d="M9.5 7h5M9 10.5h6"/><path d="M12 16v5M8 21h8"/>',
  wear: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/>',
  tip: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"/>',
};
const PILOT_ICON_NAMES = { time: "Time gained or lost in the corner", brake: "Braking point: metres before the apex",
  throttle: "Full throttle: metres after the apex", entry: "Entry speed",
  min: "Slowest speed", exit: "Exit speed", gear: "Gear at the slowest point",
  wear: "Tyre wear: the most worn tyre", tip: "Tip for the next lap" };
// tyre wear (AMS2: 0 new … 1 worn, FL FR RL RR): the most worn tyre, or null when wear is off (it stays ~0)
const WHEEL_NAMES = ["FL", "FR", "RL", "RR"];
function worstWear(w) {
  if (!w?.length || w.some((v) => v == null)) return null;
  const k = w.indexOf(Math.max(...w));
  return w[k] < 0.0005 ? null : { k, v: w[k], name: WHEEL_NAMES[k] };
}
const fmtWear = (v) => `${(v * 100).toFixed(1)} %`;
const wearTitle = (w) => (w?.length && w.every((v) => v != null) ? `Wear: ${w.map((v, k) => `${WHEEL_NAMES[k]} ${fmtWear(v)}`).join(" · ")}` : "");
const pilotIcon = (k) => `<svg class="pp-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="${PILOT_ICON_NAMES[k]}"><title>${PILOT_ICON_NAMES[k]}</title>${PILOT_ICON_PATHS[k]}</svg>`;

// a one-line coaching tip from the corner's numbers (rules, no model): every difference with the best lap is
// scored in rough "tenths" (10 m of braking or throttle, 3 km/h of speed) and the biggest one is put in words.
// Lost time: what to change. Gained time: what to keep. Close: nothing to say unless one value stands out.
const PILOT_TIP_MIN = 1;  // score under which a difference is noise
function pilotTip(rec) {
  const { a, b, dt } = rec, out = [];
  const add = (score, lost, gained) => out.push({ score, lost, gained });
  const kmh = (v) => `${Math.round(Math.abs(v))} km/h`, m = (v) => `${Math.round(Math.abs(v))} m`;
  if (a.brakeToApex != null && b.brakeToApex != null) {
    const d = a.brakeToApex - b.brakeToApex;  // > 0: braked earlier than the best lap
    const slowApex = a.min - b.min <= -3;
    if (d >= 0) add(d / 10, `Brake ${m(d)} later`, null);
    // braked later but the apex got slower: overbraking, or turning in too hot
    else add(-d / 10 * (slowApex ? 1.2 : 1), slowApex ? `Overbraked ${m(d)} late: brake earlier, roll more speed` : null, `Braked ${m(d)} later: keep it`);
  } else if (a.brakeToApex == null && b.brakeToApex != null && a.min - b.min <= -3) {
    add(1.5, "No braking but slower apex: a short brake beats a long lift", null);
  } else if (a.brakeToApex != null && b.brakeToApex == null) {
    add(1.5, "Your best took it flat: try a lift, no brake", null);
  }
  const dm = a.min - b.min;  // > 0: more speed at the apex
  add(Math.abs(dm) / 3, dm < 0 ? `Carry ${kmh(dm)} more to the apex: release the brake sooner` : null, dm > 0 ? `${kmh(dm)} more at the apex: keep that` : null);
  if (a.full == null && b.full != null) add(2, "Not back to full throttle: commit on exit", null);
  else if (a.full != null && b.full != null) {
    const d = a.full - b.full;  // > 0: full throttle later
    add(Math.abs(d) / 10, d > 0 ? `Full throttle ${m(d)} sooner` : null, d < 0 ? `Full throttle ${m(d)} sooner: keep it` : null);
  }
  const de = a.exit - b.exit;
  // a slow exit with a good apex: the line or the throttle pick-up, not the braking
  add(Math.abs(de) / 3 * (dm >= -2 ? 1 : 0.5), de < 0 ? `Exit ${kmh(de)} slower: straighten the exit, open the wheel` : null, de > 0 ? `Exit ${kmh(de)} faster: keep that line` : null);
  const den = a.entry - b.entry;
  if (den < 0) add(-den / 3 * 0.7, `Entry ${kmh(den)} slower: more speed on the way in`, null);
  if (a.gear != null && b.gear != null && a.gear !== b.gear) add(1.1, `Try gear ${b.gear} like your best`, null);

  const side = dt > 0.02 ? "lost" : dt < -0.02 ? "gained" : null;
  const pick = out.filter((t) => side && t[side] && t.score >= PILOT_TIP_MIN).sort((x, y) => y.score - x.score)[0];
  if (pick) return { text: pick[side], cls: side === "lost" ? "pp-bad" : "pp-good" };
  if (side === "lost") return { text: "Same inputs as your best: tidy the line", cls: "pp-same" };
  if (side === "gained") return { text: "Nice one: same again", cls: "pp-good" };
  return { text: "As fast as your best", cls: "pp-same" };
}

// the most worn tyre now, and the reference's when known (more wear: red, a hint that grip is going)
function pilotWear(rec) {
  const w = worstWear(rec.wear);
  if (!w) return "";
  const r = worstWear(rec.refWear), d = r ? w.v - r.v : 0;
  const cls = !r || Math.abs(d) < 0.002 ? "pp-same" : d > 0 ? "pp-bad" : "pp-good";
  return `<span class="pp-item" title="${esc(wearTitle(rec.wear))}">${pilotIcon("wear")}<b>${fmtWear(w.v)}</b><span class="${cls}">${w.name}${r ? ` · best ${fmtWear(r.v)}` : ""}</span></span>`;
}
function pilotHtml(rec, s) {
  const f = s.fields, { a, b } = rec;
  const item = (k, body) => `<span class="pp-item">${pilotIcon(k)}${body}</span>`;
  const sp = (k, va, vb) => {
    const d = Math.round(va) - Math.round(vb);
    return item(k, `<b>${Math.round(va)}</b><span class="${d > 0 ? "pp-good" : d < 0 ? "pp-bad" : "pp-same"}">${fmtDiff(d)}</span>`);
  };
  // distances: green when better than the best lap (braking later, full throttle sooner), red when worse
  const dist = (k, va, vb) => {
    if (va == null) return item(k, `<b class="pp-strike" title="${k === "brake" ? "no braking" : "not back to full throttle"}">—</b>`);
    const d = Math.round(va) - Math.round(vb ?? va);
    const cls = vb == null || Math.abs(d) < 3 ? "pp-same" : d < 0 ? "pp-good" : "pp-bad";
    return item(k, `<b>${Math.round(va)} m</b>${vb == null ? "" : `<span class="${cls}">${Math.abs(d) < 3 ? "✓" : fmtDiff(d)}</span>`}`);
  };
  // a grid: columns in driving order (entry | apex | exit), one row per kind of value (distances, speeds, gear)
  const rows = [
    [f.brake && (a.brakeToApex != null || b.brakeToApex != null) ? dist("brake", a.brakeToApex, b.brakeToApex) : "", "",
      f.throttle ? dist("throttle", a.full, b.full) : ""],
    [f.entry ? sp("entry", a.entry, b.entry) : "", f.min ? sp("min", a.min, b.min) : "", f.exit ? sp("exit", a.exit, b.exit) : ""],
    ["", f.gear && a.gear != null ? item("gear", `<b>${a.gear}</b>${b.gear != null && b.gear !== a.gear ? `<span class="pp-same">best ${b.gear}</span>` : ""}`) : "",
      f.wear !== false ? pilotWear(rec) : ""],
  ].filter((r) => r.some(Boolean));
  const dtCls = rec.dt < -0.02 ? "pp-good" : rec.dt > 0.02 ? "pp-bad" : "";
  const dt = f.time ? `<span class="pp-dt ${dtCls}">${pilotIcon("time")}${rec.dt > 0 ? "+" : rec.dt < 0 ? "−" : "±"}${Math.abs(rec.dt).toFixed(2)} s</span>` : "";
  const cls = ["pp-in", "pp-apex", "pp-out"];
  return `<div class="pp-head"><span class="pp-name">${esc(rec.name)}</span>${dt}</div>`
    + (rows.length ? `<div class="pp-grid">${rows.map((r) => r.map((c, i) => `<div class="pp-cell ${cls[i]}">${c}</div>`).join("")).join("")}</div>` : "")
    + (f.tip !== false ? (({ text, cls: c }) => `<div class="pp-tip ${c}">${pilotIcon("tip")}<span>${esc(text)}</span></div>`)(pilotTip(rec)) : "");
}
function showPilot(el, rec, s = pf.s, stay = false) {
  if (!s) return;
  el.className = `pilot-pop pp-${s.size} pp-${s.position} ${rec.dt < -0.02 ? "pp-gain" : rec.dt > 0.02 ? "pp-loss" : ""}`;
  el.innerHTML = pilotHtml(rec, s);
  el.hidden = false;
  clearTimeout(el._fade);
  clearTimeout(el._hide);
  if (stay) return;  // the preview box keeps its card
  el._fade = setTimeout(() => el.classList.add("fade"), s.duration * 1000);
  el._hide = setTimeout(() => { el.hidden = true; }, s.duration * 1000 + 400);
}
// every live trace row; backlog rows (fresh = false) only fill the lap buffer
function pilotRow(r, fresh) {
  if (r.length <= LT.gear) return;
  if (r[LT.lap] !== pilot.lap) { pilot.lap = r[LT.lap]; pilot.rows = []; pilot.next = null; }
  pilot.rows.push(r);
  const corners = focus.corners;
  if (!corners.length || !focus.ref) return;
  if (pilot.corners !== corners) { pilot.corners = corners; pilot.next = null; }  // new reference lap
  const d = r[LT.dist];
  if (pilot.next == null) {  // joined mid-lap: skip the corners already left
    pilot.next = corners.findIndex((c) => pilotTrigger(c) > d);
    if (pilot.next < 0) pilot.next = corners.length;
  }
  const ready = (c) => d >= Math.min(c.e, c.apex + PILOT_MAX_AFTER)
    || (d >= c.apex + PILOT_MIN_AFTER && r[2] >= FULL_THROTTLE);
  while (pilot.next < corners.length && ready(corners[pilot.next])) {
    const k = pilot.next++, c = corners[k];
    if (!fresh || !pf.s?.enabled) continue;
    if (pilot.rows[0][LT.dist] > Math.max(c.s, 0) + 100) continue;  // not seen from the corner's start
    const rec = pilotRecap(rowsAsLap(pilot.rows), focus.ref, c, k, focus.trackKey, Math.min(d, c.e));
    if (rec) rec.wear = live.data?.car?.wear;
    // no corner recap on the Track edges page or while mapping edges (the lap is not a real lap)
    if (rec && pilotWanted(rec) && currentTab !== "edges" && !live.data?.mapping) showPilot($("#pilot-pop"), rec);
  }
}

// ---- the Corner Genie tab ----
async function loadPilotTab() {
  loadCornerPassesTab();
  await loadPilotSettings();
  renderPilotForm();
  pilotPreview();
  if (!$("#pf-session").options.length) loadPilotSessions();
}
function renderPilotForm() {
  const s = pf.s;
  if (!s) return;
  $("#pf-enabled").checked = s.enabled;
  $("#pf-duration").value = $("#pf-duration-n").value = s.duration;
  $("#pf-position").value = s.position;
  $("#pf-size").value = s.size;
  $("#pf-only").value = s.only;
  $("#pf-min").value = s.min_delta;
  $("#pf-min").disabled = s.only === "all";
  document.querySelectorAll(".pf-fields input[data-f]").forEach((i) => (i.checked = s.fields[i.dataset.f] ?? PILOT_DEFAULTS.fields[i.dataset.f]));
}
function pilotFormValues() {
  const fields = {};
  document.querySelectorAll(".pf-fields input[data-f]").forEach((i) => (fields[i.dataset.f] = i.checked));
  return { enabled: $("#pf-enabled").checked, duration: +$("#pf-duration-n").value, position: $("#pf-position").value,
    size: $("#pf-size").value, only: $("#pf-only").value, min_delta: +$("#pf-min").value, fields };
}
function schedulePilotSave() {
  pf.s = { ...pf.s, ...pilotFormValues() };  // the preview follows at once
  $("#pf-min").disabled = pf.s.only === "all";
  pilotPreview();
  clearTimeout(pf.saveT);
  pf.saveT = setTimeout(async () => {
    const r = await fetch("/api/genie", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(pilotFormValues()) });
    if (r.ok) pf.s = await r.json();
    else if (r.status === 404) $("#pf-save-note").textContent = "Not saved: restart simdash once (it predates these settings). The popup uses them until you reload the page.";
    else alert((await r.json()).detail || "Save failed");
  }, 300);
}
$("#pf-duration").oninput = (e) => { $("#pf-duration-n").value = e.target.value; schedulePilotSave(); };
$("#pf-duration-n").oninput = (e) => { $("#pf-duration").value = e.target.value; schedulePilotSave(); };
for (const id of ["#pf-enabled", "#pf-position", "#pf-size", "#pf-only", "#pf-min"]) $(id).onchange = schedulePilotSave;
$(".pf-fields").onchange = schedulePilotSave;
document.querySelectorAll(".pf-fields input[data-f]").forEach((i) => i.insertAdjacentHTML("afterend", pilotIcon(i.dataset.f)));

const PILOT_SAMPLE = { name: "C6 Hawthorn", dt: 0.12,
  a: { brake: 2290, brakeToApex: 97, full: 52, entry: 149, min: 93, exit: 127, gear: 3 },
  b: { brake: 2302, brakeToApex: 85, full: 38, entry: 153, min: 91, exit: 130, gear: 3 },
  wear: [0.021, 0.034, 0.017, 0.026], refWear: [0.008, 0.012, 0.006, 0.009] };
// tests show the card twice: in the preview box, and as the real popup over the page
const pilotTest = (rec) => { pilotPreview(rec); showPilot($("#pilot-pop"), rec); };
// the preview box always shows a card: the latest test or replay one, else the sample
function pilotPreview(rec = pf.last || PILOT_SAMPLE) { pf.last = rec; showPilot($("#pf-pop"), rec, pf.s, true); }
$("#pf-sample").onclick = () => pilotTest(PILOT_SAMPLE);

async function loadPilotSessions() {
  const all = (await (await fetch("/api/sessions")).json()).filter((s) => s.best_lap).slice(0, 60);
  $("#pf-session").innerHTML = all.map((s) => `<option value="${s.ref}" data-track="${esc(s.track)}" data-variation="${esc(s.variation)}">`
    + `${new Date(s.started_at * 1000).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`
    + ` · ${esc(s.session_type)} · ${esc(s.track)} · ${esc(s.car)}</option>`).join("");
  if (all.length) loadPilotLaps();
}
// replay map: the replayed lap's line, corner names from the reference, the car and the corner just reported
const pfMap = { L: null, R: null, tk: "", rec: null, raf: null };
function drawPilotMap(t = 0) {
  const L = pfMap.L, canvas = $("#pf-map");
  if (!L?.x?.length) { drawMap(canvas, [], [], false); return; }
  const outline = [];
  for (let i = 0; i < L.x.length; i += 3) outline.push([L.x[i], L.z[i]]);
  let i = 0;
  while (i < L.lap_time.length - 1 && L.lap_time[i + 1] <= t) i++;
  const marks = trackMarks(pfMap.R || L, pfMap.tk);
  const rec = pfMap.rec, R = pfMap.R;
  if (rec && R) {
    const j = sampleAt(R, rec.c.apex);
    marks.marks = [{ p: mapXY(R.x[j], R.z[j]), color: css(rec.dt < -0.02 ? "--good" : rec.dt > 0.02 ? "--critical" : "--muted") }];
  }
  drawMap(canvas, outline, [{ x: L.x[i], z: L.z[i], player: true, pos: "" }], true, marks);
}
async function previewPilotLap() {
  const opt = $("#pf-session").selectedOptions[0], lapNo = +$("#pf-lap").value;
  if (!opt || !lapNo) return;
  pfMap.L = await fetchLap(lapNo, opt.value);
  pfMap.R = null;
  pfMap.rec = null;
  pfMap.tk = `${opt.dataset.track}|${opt.dataset.variation}`;
  await loadCornerNames(opt.dataset.track, opt.dataset.variation);
  drawPilotMap(0);
}
$("#pf-lap").onchange = previewPilotLap;

async function loadPilotLaps() {
  const ref = $("#pf-session").value;
  const d = await (await fetch(`/api/sessions/${ref}`)).json();
  const timed = d.laps.filter((l) => l.lap_time);
  $("#pf-lap").innerHTML = timed.map((l) => `<option value="${l.lap}">Lap ${l.lap} · ${fmtLap(l.lap_time)}${l.valid ? "" : " (invalid)"}</option>`).join("");
  if (timed.length) $("#pf-lap").value = timed[timed.length - 1].lap;
  previewPilotLap();
}
$("#pf-session").onchange = loadPilotLaps;

function stopPilotReplay(msg = "") {
  const r = pf.replay;
  if (r) { r.timers.forEach(clearTimeout); clearInterval(r.tick); cancelAnimationFrame(pfMap.raf); }
  pf.replay = null;
  $("#pf-play").textContent = "Play";
  $("#pf-replay-state").textContent = msg;
}
$("#pf-play").onclick = async () => {
  if (pf.replay) { stopPilotReplay("Stopped."); return; }
  const opt = $("#pf-session").selectedOptions[0], ref = $("#pf-session").value, lapNo = +$("#pf-lap").value;
  if (!opt || !lapNo) return;
  $("#pf-replay-state").textContent = "Loading…";
  // reference: the fastest valid lap on this track with this car, this session included
  const [others, detail] = await Promise.all([(await fetch(`/api/sessions/${ref}/references`)).json(), (await fetch(`/api/sessions/${ref}`)).json()]);
  const own = detail.laps.filter((l) => l.valid && l.lap_time).sort((x, y) => x.lap_time - y.lap_time)[0];
  const best = [...others.map((o) => ({ ref: o.ref, lap: o.lap, t: o.lap_time })), ...(own ? [{ ref, lap: own.lap, t: own.lap_time }] : [])]
    .sort((x, y) => x.t - y.t)[0];
  if (!best) { $("#pf-replay-state").textContent = "No valid lap on this track with this car to compare with."; return; }
  const tk = `${opt.dataset.track}|${opt.dataset.variation}`;
  const [L, R] = await Promise.all([fetchLap(lapNo, ref), fetchLap(best.lap, best.ref), loadCornerNames(opt.dataset.track, opt.dataset.variation)]);
  const corners = findCorners(R), speed = +$("#pf-speed").value, total = L.lap_time[L.lap_time.length - 1];
  Object.assign(pfMap, { L, R, tk, rec: null });
  const r = pf.replay = { timers: [], t0: performance.now() };
  $("#pf-play").textContent = "Stop";
  corners.forEach((c, k) => {
    const rec = pilotRecap(L, R, c, k, tk);
    if (!rec || !pilotWanted(rec)) return;
    r.timers.push(setTimeout(() => { pfMap.rec = rec; pilotTest(rec); }, timeAt(L, rec.trig) / speed * 1000));
  });
  r.timers.push(setTimeout(() => stopPilotReplay(`Lap ${lapNo} done, against ${fmtLap(best.t)}${best.ref === ref && best.lap === lapNo ? " (this very lap: everything matches)" : ""}.`), total / speed * 1000 + 500));
  const vs = `against ${fmtLap(best.t)}${best.ref === ref ? ` (lap ${best.lap} of this session)` : ""}`;
  const anim = () => {
    if (pf.replay !== r) return;
    drawPilotMap((performance.now() - r.t0) / 1000 * speed);
    pfMap.raf = requestAnimationFrame(anim);
  };
  pfMap.raf = requestAnimationFrame(anim);
  r.tick = setInterval(() => {
    const t = Math.min(total, (performance.now() - r.t0) / 1000 * speed);
    $("#pf-replay-state").textContent = `Lap ${lapNo}: ${fmtDur(t)} / ${fmtDur(total)} · ${vs}`;
  }, 250);
};

// ---- the Corner Genie tab: every recorded pass through one corner ----
// Corners come from the fastest lap on the track layout (any car); each pass is that corner's stretch of a
// recorded lap, with any car, measured like the popup does (cornerStats) and compared with the fastest pass.
const gc = { tracks: [], tk: null, R: null, corners: [], k: null, passes: null, sel: null, cars: null, edges: null,
  sort: pref.get("gcSort", { key: "time", dir: 1 }), req: 0 };
const GC_MARGIN = 60;
const GC_TYRES = ["tyre_fl", "tyre_fr", "tyre_rl", "tyre_rr"];
const GC_HEIGHTS = ["height_fl", "height_fr", "height_rl", "height_rr"];
// tyre height (AMS2 mTyreY: the tyre's height in the car's frame, m) shown in mm
const fmtHeight = (v) => `${Math.round(v * 1000)} mm`;
const heightTitle = (h) => (h?.length && h.every((v) => v != null) ? `Tyre height at the apex: ${h.map((v, k) => `${WHEEL_NAMES[k]} ${fmtHeight(v)}`).join(" · ")}` : "");
const gcTyreTitle = (t) => (t?.length ? `FL ${Math.round(t[0])}° · FR ${Math.round(t[1])}° · RL ${Math.round(t[2])}° · RR ${Math.round(t[3])}°` : "");  // m fetched past each end of the corner, so times interpolate at its exact edges
// [key, header, value of a pass's stats, better: -1 lower is better, 1 higher, 0 no best, format]
const GC_COLS = [
  ["time", "Corner", (p) => p.st.time, -1, (v) => `${v.toFixed(2)} s`],
  ["delta", "Δ", (p) => p.dt, 0, (v) => (v < 0.005 ? "–" : `+${v.toFixed(2)}`)],
  ["brake", "Brake", (p) => p.st.brakeToApex, -1, (v) => `${Math.round(v)} m`],
  ["entry", "Entry", (p) => p.st.entry, 1, (v) => Math.round(v)],
  ["min", "Min", (p) => p.st.min, 1, (v) => Math.round(v)],
  ["exit", "Exit", (p) => p.st.exit, 1, (v) => Math.round(v)],
  ["full", "Full thr.", (p) => p.st.full, -1, (v) => `${Math.round(v)} m`],
  ["gear", "Gear", (p) => p.st.gear, 0, (v) => v],
  ["tyres", "Tyres", (p) => p.tyreAvg, 0, (v) => `${Math.round(v)}°`],
  ["wear", "Wear", (p) => p.wearMax?.v ?? null, 0, (v) => fmtWear(v)],
  ["height", "Height", (p) => p.heightAvg, 0, (v) => fmtHeight(v)],
  ["car", "Car", (p) => p.car, 0, (v) => esc(v)],
  ["when", "When", (p) => p.started_at, 0, (v) => new Date(v * 1000).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })],
  ["lap", "Lap", (p) => p.lap_time, 0, (v) => fmtLap(v)],
];
const GC_TITLES = { time: "Time from the corner's start to its end", delta: "Slower than the fastest pass shown",
  brake: "Braking point: metres before the apex", entry: "Entry speed (km/h)", min: "Slowest speed (km/h)",
  exit: "Exit speed (km/h)", full: "Full throttle: metres after the apex", gear: "Gear at the slowest point",
  tyres: "Tyre temperature as the corner starts: average of the four (°C), hover for each tyre",
  wear: "Tyre wear as the corner starts: the most worn tyre, hover for each tyre (— : tyre wear off)",
  height: "Tyre height in the car's frame at the apex (AMS2 mTyreY): average of the four (mm), hover for each tyre" };

async function loadCornerPassesTab() {
  if (gc.tracks.length) { drawGcMap(); drawGcHeat(); return; }
  const all = await (await fetch("/api/sessions")).json();
  const by = new Map();
  for (const x of all) {
    const k = `${x.track}|${x.variation}`;
    const t = by.get(k) || { key: k, track: x.track, variation: x.variation, last: 0, sessions: [] };
    t.last = Math.max(t.last, x.started_at);
    t.sessions.push(x);
    by.set(k, t);
  }
  gc.tracks = [...by.values()].sort((a, b) => b.last - a.last);
  if (!gc.tracks.length) { $("#gc-state").textContent = "No session recorded yet."; return; }
  // the live track first, else the last one picked, else the latest driven
  const want = [focus.trackKey, pref.get("gcTrack", null)].find((k) => k && by.has(k)) || gc.tracks[0].key;
  // the country filter: kept from last time unless the wanted track is elsewhere
  const cc = pref.get("gcCountry", "");
  gc.country = inCountry(by.get(want), cc) ? countrySelect($("#gc-country"), gc.tracks, cc, "track") : countrySelect($("#gc-country"), gc.tracks, "", "track");
  renderGcTrackOptions(want);
  selectGcTrack(want);
}
// tracks of the chosen country, latest driven first; with all countries, grouped by country
function renderGcTrackOptions(want = gc.tk) {
  const shown = gc.tracks.filter((t) => inCountry(t, gc.country));
  $("#gc-track").innerHTML = countryOptions(shown, gc.country,
    (t) => `<option value="${esc(t.key)}">${trackLabel(t)} (${t.sessions.length} session${t.sessions.length > 1 ? "s" : ""})</option>`);
  $("#gc-track").value = shown.some((t) => t.key === want) ? want : shown[0]?.key ?? "";
  return $("#gc-track").value;
}

// reference for the corners: the fastest lap on the layout, with any car, that was recorded in full detail
async function selectGcTrack(tk) {
  const t = gc.tracks.find((x) => x.key === tk);
  if (!t) return;
  const req = ++gc.req;
  Object.assign(gc, { tk, R: null, corners: [], k: null, passes: null, sel: null, edges: null });
  pref.set("gcTrack", tk);
  $("#gc-state").textContent = "Loading…";
  $("#gc-corner").innerHTML = "";
  renderGcTable();
  await loadCornerNames(t.track, t.variation);
  // mapped track edges, drawn under the heatmap when there are some
  fetch(`/api/edges/track?track=${encodeURIComponent(t.track)}&variation=${encodeURIComponent(t.variation)}`)
    .then((r) => (r.ok ? r.json() : null)).then((d) => { if (gc.tk === tk) { gc.edges = d?.edges || null; drawGcHeat(); } }).catch(() => {});
  const cands = t.sessions.filter((x) => x.best_lap > 0).sort((a, b) => a.best_lap - b.best_lap).slice(0, 6);
  for (const x of cands) {
    const d = await (await fetch(`/api/sessions/${x.ref}`)).json();
    const best = d.laps.filter((l) => l.lap_time > 0).sort((a, b) => (b.valid - a.valid) || a.lap_time - b.lap_time)[0];
    if (!best) continue;
    const L = await fetchLap(best.lap, x.ref);
    if (req !== gc.req) return;
    // slimmed old days keep about one sample every 20 m: too coarse to find the corners
    if (L.lap_dist.length < (x.track_length || 3000) / 4) continue;
    gc.R = L;
    gc.refLabel = `${fmtLap(best.lap_time)} · ${x.car}`;
    break;
  }
  if (req !== gc.req) return;
  if (!gc.R) { $("#gc-state").textContent = "No detailed lap on this track to find the corners from."; drawGcMap(); return; }
  gc.corners = findCorners(gc.R);
  const len = gc.R.lap_dist[gc.R.lap_dist.length - 1];
  gc.corners.forEach((c) => { c.s = Math.max(c.s, 0); c.e = Math.min(c.e, len); });
  $("#gc-corner").innerHTML = gc.corners.map((c, k) => `<option value="${k}">${esc(cornerName(tk, c, k))} · apex ${Math.round(c.apex)} m</option>`).join("");
  const keep = pref.get("gcCorner", {})[tk];
  selectGcCorner(keep != null && keep < gc.corners.length ? keep : 0);
}

async function selectGcCorner(k) {
  const c = gc.corners[k];
  if (!c) return;
  const req = ++gc.req, [track, variation] = gc.tk.split("|");
  Object.assign(gc, { k, passes: null, sel: null });
  pref.set("gcCorner", { ...pref.get("gcCorner", {}), [gc.tk]: k });
  $("#gc-corner").value = k;
  $("#gc-state").textContent = "Loading the passes…";
  drawGcMap();
  renderGcTable();
  const q = new URLSearchParams({ track, variation, start: c.s - GC_MARGIN, end: c.e + GC_MARGIN });
  const r = await fetch(`/api/corner_passes?${q}`);
  if (req !== gc.req) return;
  if (!r.ok) {
    const msg = r.status === 404 ? "This simdash was started before corner passes existed: restart it once (stop it, then start-race or ~/.local/bin/simdash)."
      : "Could not load the passes.";
    $("#gc-state").textContent = "";
    $("#gc-table tbody").innerHTML = `<tr><td colspan="${GC_COLS.length + 1}" class="empty">${esc(msg)}</td></tr>`;
    return;
  }
  const list = await r.json();
  gc.passes = list.map((p) => {
    const L = p.samples, st = L.lap_dist.length > 2 ? cornerStats(L, c) : null;
    if (!st) return null;
    // a pass is coarse when its samples are far apart (slimmed old days): its values are approximate
    const span = L.lap_dist[L.lap_dist.length - 1] - L.lap_dist[0];
    // tyre temperatures (°C, FL FR RL RR) as the corner starts, for context
    const i0 = sampleAt(L, c.s), tyres = L.tyre_fl ? GC_TYRES.map((w) => L[w][i0]) : [];
    const tyreAvg = tyres.length && tyres.every((v) => v != null) ? tyres.reduce((a, v) => a + v, 0) / 4 : null;
    const wear = L.wear_fl ? ["wear_fl", "wear_fr", "wear_rl", "wear_rr"].map((w) => L[w][i0]) : [];
    // tyre heights (m, FL FR RL RR) at the reference apex, where the suspension works hardest
    const iA = sampleAt(L, c.apex), heights = L.height_fl ? GC_HEIGHTS.map((w) => L[w][iA]) : [];
    const heightAvg = heights.length && heights.every((v) => v != null) ? heights.reduce((a, v) => a + v, 0) / 4 : null;
    return { ...p, st, tyres, tyreAvg, wear, wearMax: worstWear(wear), heights, heightAvg, coarse: span / L.lap_dist.length > 6, id: `${p.ref}/${p.lap}` };
  }).filter(Boolean);
  renderGcCars();
  // the latest pass is the one shown first
  gc.sel = [...gc.passes].sort((a, b) => b.started_at - a.started_at || b.lap - a.lap)[0]?.id ?? null;
  renderGcTable();
}

function gcShown() {
  const valid = $("#gc-valid").checked;
  const shown = (gc.passes || []).filter((p) => (!gc.cars || gc.cars.has(p.car)) && (!valid || p.valid));
  const fastest = shown.reduce((a, p) => (!a || p.st.time < a.st.time ? p : a), null);
  shown.forEach((p) => (p.dt = p.st.time - fastest.st.time));
  return { shown, fastest };
}

function renderGcTable() {
  const head = $("#gc-table thead"), body = $("#gc-table tbody");
  head.innerHTML = `<tr><th class="r">#</th>${GC_COLS.map(([k, h]) => `<th data-k="${k}" class="${["car", "when"].includes(k) ? "" : "r"}${gc.sort.key === k ? " sorted" : ""}"`
    + `${GC_TITLES[k] ? ` title="${GC_TITLES[k]}"` : ""}>${h}${gc.sort.key === k ? (gc.sort.dir > 0 ? " ▴" : " ▾") : ""}</th>`).join("")}</tr>`;
  if (!gc.passes) { body.innerHTML = ""; showGcCard(null); drawGcHeat(); return; }
  const { shown, fastest } = gcShown();
  if (!shown.length) {
    body.innerHTML = `<tr><td colspan="${GC_COLS.length + 1}" class="empty">No pass${$("#gc-valid").checked ? " on a valid lap" : ""} for this choice.</td></tr>`;
    $("#gc-state").textContent = "";
    showGcCard(null);
    drawGcHeat();
    return;
  }
  // best value of each column, among the detailed passes (coarse ones are only approximate)
  const best = {};
  for (const [k, , get, dir] of GC_COLS) {
    if (!dir) continue;
    const vals = shown.filter((p) => !p.coarse && get(p) != null).map(get);
    if (vals.length > 1) best[k] = dir < 0 ? Math.min(...vals) : Math.max(...vals);
  }
  const col = GC_COLS.find((x) => x[0] === gc.sort.key) || GC_COLS[0], get = col[2];
  const rank = new Map([...shown].sort((a, b) => a.st.time - b.st.time).map((p, i) => [p.id, i + 1]));
  const rows = [...shown].sort((a, b) => {
    const va = get(a), vb = get(b);
    if (va == null || vb == null) return (va == null) - (vb == null);
    return (typeof va === "string" ? va.localeCompare(vb) : va - vb) * gc.sort.dir;
  });
  body.innerHTML = rows.map((p) => `<tr data-id="${esc(p.id)}" class="${p.id === gc.sel ? "sel" : ""}${p.coarse ? " coarse" : ""}"`
    + `${p.coarse ? ' title="Recorded on a slimmed day: few samples, values are approximate"' : ""}>`
    + `<td class="r">${rank.get(p.id)}</td>`
    + GC_COLS.map(([k, , g, , fmt]) => {
      const v = g(p), cls = [!["car", "when"].includes(k) && "r", k === "car" && "gc-car", v != null && best[k] === v && !p.coarse && "best",
        k === "lap" && !p.valid && "invalid"].filter(Boolean).join(" ");
      const tip = k === "car" ? p.car : k === "tyres" ? gcTyreTitle(p.tyres) : k === "wear" ? wearTitle(p.wear) : k === "height" ? heightTitle(p.heights) : "";
      return `<td class="${cls}"${tip ? ` title="${esc(tip)}"` : ""}>${v == null ? "—" : fmt(v)}</td>`;
    }).join("") + "</tr>").join("");
  const coarse = shown.filter((p) => p.coarse).length;
  $("#gc-state").textContent = `${shown.length} pass${shown.length > 1 ? "es" : ""}${coarse ? ` (${coarse} in italics: low detail)` : ""}`;
  gcTableHeight();
  if (!shown.some((p) => p.id === gc.sel)) gc.sel = shown[0].id;
  showGcCard(shown.find((p) => p.id === gc.sel), fastest);
  drawGcHeat();
}

// the popup's card for one pass, against the fastest one shown
function showGcCard(p, fastest) {
  const el = $("#gc-pop");
  if (!p) { el.hidden = true; $("#gc-vs").textContent = ""; return; }
  const c = gc.corners[gc.k];
  showPilot(el, { name: cornerName(gc.tk, c, gc.k), dt: p.st.time - fastest.st.time, a: p.st, b: fastest.st, c,
    wear: p.wear, refWear: p === fastest ? null : fastest.wear }, pf.s, true);
  const ty = (q) => (q.tyreAvg == null && !q.wearMax ? ""
    : ` (tyres ${[q.tyreAvg != null && `${Math.round(q.tyreAvg)}°`, q.wearMax && `${fmtWear(q.wearMax.v)} worn`].filter(Boolean).join(", ")})`);
  $("#gc-vs").textContent = (p === fastest ? `This is the fastest pass shown${ty(p)}.`
    : `Against the fastest pass: ${fastest.car}, ${new Date(fastest.started_at * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" })}, lap ${fastest.lap}${ty(fastest)}.`
      + (p.tyreAvg != null ? ` This pass started the corner on tyres at ${Math.round(p.tyreAvg)}°${fastest.tyreAvg != null
        ? ` (${p.tyreAvg - fastest.tyreAvg >= 0 ? "+" : "−"}${Math.abs(Math.round(p.tyreAvg - fastest.tyreAvg))}°)` : ""}.` : "")
      + (p.wearMax ? ` Most worn tyre: ${p.wearMax.name} at ${fmtWear(p.wearMax.v)}${fastest.wearMax
        ? ` (fastest: ${fmtWear(fastest.wearMax.v)})` : ""}.` : "")
      + (p.heightAvg != null && fastest.heightAvg != null ? ` Tyre height at the apex: ${fmtHeight(p.heightAvg)} on average`
        + ` (fastest: ${fmtHeight(fastest.heightAvg)}).` : ""));
}

function drawGcMap() {
  const R = gc.R, canvas = $("#gc-map");
  if (!R?.x?.length) { drawMap(canvas, [], [], false); return; }
  const outline = [];
  for (let i = 0; i < R.x.length; i += 3) outline.push([R.x[i], R.z[i]]);
  const marks = trackMarks(R, gc.tk), c = gc.corners[gc.k];
  if (c) marks.marks = [{ p: mapXY(R.x[sampleAt(R, c.apex)], R.z[sampleAt(R, c.apex)]), color: css("--s-speed") }];
  drawMap(canvas, outline, [], true, marks);
}

$("#gc-track").onchange = (e) => selectGcTrack(e.target.value);
$("#gc-country").onchange = (e) => {
  gc.country = e.target.value;
  pref.set("gcCountry", gc.country);
  const tk = renderGcTrackOptions();
  if (tk && tk !== gc.tk) selectGcTrack(tk);
};
$("#gc-corner").onchange = (e) => selectGcCorner(+e.target.value);
$("#gc-valid").onchange = () => renderGcTable();

// ---- cars: a dropdown of checkboxes (gc.cars null = every car) ----
function renderGcCars() {
  const count = {};
  for (const p of gc.passes || []) count[p.car] = (count[p.car] || 0) + 1;
  const cars = Object.keys(count).sort();
  // keep the cars picked before that drive here too; none of them here: every car
  if (gc.cars) { gc.cars = new Set(cars.filter((c) => gc.cars.has(c))); if (!gc.cars.size) gc.cars = null; }
  $("#gc-cars .ms-list").innerHTML = cars.map((c) => `<label><input type="checkbox" value="${esc(c)}"${!gc.cars || gc.cars.has(c) ? " checked" : ""}>`
    + `<span>${esc(c)}</span><span class="n">${count[c]}</span></label>`).join("");
  const n = gc.cars ? gc.cars.size : cars.length;
  $("#gc-cars .ms-btn").textContent = !gc.cars ? `All cars (${cars.length})` : n === 1 ? [...gc.cars][0] : n ? `${n} of ${cars.length} cars` : "No car";
}
$("#gc-cars .ms-btn").onclick = () => {
  const pop = $("#gc-cars .ms-pop");
  pop.hidden = !pop.hidden;
  $("#gc-cars .ms-btn").setAttribute("aria-expanded", String(!pop.hidden));
};
document.addEventListener("click", (e) => {
  if (!e.target.closest("#gc-cars")) { $("#gc-cars .ms-pop").hidden = true; $("#gc-cars .ms-btn").setAttribute("aria-expanded", "false"); }
});
function gcCarsChanged() {
  const boxes = [...document.querySelectorAll("#gc-cars .ms-list input")];
  const on = boxes.filter((b) => b.checked).map((b) => b.value);
  gc.cars = on.length === boxes.length ? null : new Set(on);
  renderGcCars();
  renderGcTable();
}
$("#gc-cars .ms-list").onchange = gcCarsChanged;
$("#gc-cars .ms-quick").onclick = (e) => {
  const all = e.target.dataset.all;
  if (all == null) return;
  document.querySelectorAll("#gc-cars .ms-list input").forEach((b) => (b.checked = all === "1"));
  gcCarsChanged();
};

// ---- heatmap of the lines taken: the corner in a grid of small cells, in a Plotly chart (zoom, pan, reset).
// A cell's opacity grows with the number of passes through it (the line most taken stands out), its colour
// is their average speed there. The heat is an image laid on the track coordinates, so it scales with the zoom;
// the selected pass is a line on top, the fastest one dashed. Low-detail passes are left out.
const GC_CELL = 0.4, GC_RIBBON = 2, GC_HOVER = 4;  // m per cell; cells each side of a path (2 m band); cells per hover spot
// the stretch drawn: the braking zone, the apex and the exit, not the straights around them
const gcWindow = (c) => [Math.max(c.s, c.apex - 220), Math.min(c.e, c.apex + 160)];
function gcHeatData() {
  const c = gc.corners[gc.k];
  if (!c || !gc.passes) return null;
  const { shown, fastest } = gcShown();
  const used = shown.filter((p) => !p.coarse && p.samples.x?.length);
  const [w0, w1] = gcWindow(c);
  const paths = new Map();  // pass id -> [[X, Y, speed, lap distance]] in map coordinates, over the corner window
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of shown) {
    const L = p.samples, pts = [];
    if (!L.x?.length) continue;
    for (let i = 0; i < L.lap_dist.length; i++) {
      if (L.lap_dist[i] < w0 || L.lap_dist[i] > w1) continue;
      const [X, Y] = mapXY(L.x[i], L.z[i]);
      pts.push([X, Y, L.speed[i], L.lap_dist[i]]);
      if (!p.coarse) { x0 = Math.min(x0, X); x1 = Math.max(x1, X); y0 = Math.min(y0, Y); y1 = Math.max(y1, Y); }
    }
    paths.set(p.id, pts);
  }
  if (!used.length || x0 === Infinity) return { c, shown, fastest, paths, used, grid: null };
  const pad = 15;
  x0 -= pad; x1 += pad; y0 -= pad; y1 += pad;
  const GW = Math.ceil((x1 - x0) / GC_CELL), GH = Math.ceil((y1 - y0) / GC_CELL);
  const count = new Uint16Array(GW * GH), speed = new Float32Array(GW * GH), stamp = new Int32Array(GW * GH).fill(-1);
  // each spot keeps the corner time of the fastest pass through it: the best line comes out in the strong colour
  const best = new Float32Array(GW * GH).fill(Infinity);
  const r2 = GC_RIBBON * GC_RIBBON + 1;
  used.forEach((p, n) => {
    const pts = paths.get(p.id), time = p.st.time;
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay, av] = pts[i - 1], [bx, by, bv] = pts[i];
      const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / (GC_CELL / 2)));
      for (let k = 0; k <= steps; k++) {
        const f = k / steps, gx = Math.floor((ax + (bx - ax) * f - x0) / GC_CELL), gy = Math.floor((ay + (by - ay) * f - y0) / GC_CELL);
        const v = av + (bv - av) * f;
        for (let dy = -GC_RIBBON; dy <= GC_RIBBON; dy++) for (let dx = -GC_RIBBON; dx <= GC_RIBBON; dx++) {
          const X = gx + dx, Y = gy + dy;
          if (dx * dx + dy * dy > r2 || X < 0 || Y < 0 || X >= GW || Y >= GH) continue;
          const j = Y * GW + X;
          if (stamp[j] === n) continue;  // each pass counts once per cell
          stamp[j] = n;
          count[j]++;
          speed[j] += v;
          if (time < best[j]) best[j] = time;
        }
      }
    }
  });
  let maxN = 0;
  for (let j = 0; j < count.length; j++) {
    if (!count[j]) continue;
    speed[j] /= count[j];
    maxN = Math.max(maxN, count[j]);
  }
  // colour scale: the fastest pass drawn .. the 75th percentile of the corner times, kept between 0.3 and 1 s
  // wide, so spins and slow laps do not squeeze every real pass into the same colour
  const times = used.map((p) => p.st.time).sort((a, b) => a - b);
  const lo = times[0], hi = Math.min(lo + 1, Math.max(times[Math.floor((times.length - 1) * 0.75)], lo + 0.3));
  return { c, shown, fastest, paths, used, grid: { x0, x1, y0, y1, GW, GH, count, speed, best, maxN, lo, hi } };
}

// fast and slow colours of the lines: fast is the end of the blue ramp that stands out most from the
// background (dark in the light theme, light in the dark one), slow the one that fades into it
function gcTimeRamp() {
  const lum = (c) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const a = css("--seq-lo"), b = css("--seq-hi"), bg = css("--surface-2");
  if (!/^#[0-9a-f]{6}$/i.test(bg)) return [a, b];
  return Math.abs(lum(a) - lum(bg)) >= Math.abs(lum(b) - lum(bg)) ? [a, b] : [b, a];
}
// the heat as a PNG, track surface underneath: one pixel per cell
function gcHeatImage(G, c) {
  const off = document.createElement("canvas");
  off.width = G.GW; off.height = G.GH;
  const ctx = off.getContext("2d"), R = gc.R, [w0, w1] = gcWindow(c);
  if (R?.x) {  // the reference lap's line widened to a track's width, a little past the stretch drawn
    ctx.lineJoin = ctx.lineCap = "round";
    ctx.strokeStyle = css("--neutral");
    ctx.lineWidth = 12 / GC_CELL;
    ctx.beginPath();
    let first = true;
    for (let i = 0; i < R.lap_dist.length; i++) {
      if (R.lap_dist[i] < w0 - 60 || R.lap_dist[i] > w1 + 60) continue;
      const [X, Y] = mapXY(R.x[i], R.z[i]), a = (X - G.x0) / GC_CELL, b = (Y - G.y0) / GC_CELL;
      first ? ctx.moveTo(a, b) : ctx.lineTo(a, b);
      first = false;
    }
    ctx.stroke();
  }
  const heat = document.createElement("canvas");
  heat.width = G.GW; heat.height = G.GH;
  const img = heat.getContext("2d").createImageData(G.GW, G.GH);
  const hex = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
  const [fast, slow] = gcTimeRamp().map(hex), span = Math.max(G.hi - G.lo, 0.01);
  for (let j = 0; j < G.count.length; j++) {
    const n = G.count[j];
    if (!n) continue;
    const f = Math.min(1, Math.max(0, (G.best[j] - G.lo) / span));  // 0: fastest pass, 1: slow
    img.data[j * 4] = fast[0] + (slow[0] - fast[0]) * f;
    img.data[j * 4 + 1] = fast[1] + (slow[1] - fast[1]) * f;
    img.data[j * 4 + 2] = fast[2] + (slow[2] - fast[2]) * f;
    // solid where many passes go, and where fast ones go even if few did: the quick line never fades out
    img.data[j * 4 + 3] = 255 * (0.15 + 0.85 * Math.max(Math.sqrt(n / G.maxN), (1 - f) ** 2));
  }
  heat.getContext("2d").putImageData(img, 0, 0);
  ctx.drawImage(heat, 0, 0);
  return off.toDataURL("image/png");
}

function drawGcHeat() {
  const el = $("#gc-heat");
  if (typeof Plotly === "undefined" || currentTab !== "genie") return;
  // the heat only changes with the corner, the passes shown, the orientation or the theme: kept between row clicks
  const key = [gc.tk, gc.k, gc.passes?.length, [...(gc.cars || [])].join(","), $("#gc-valid").checked, mapMirror, mapRot,
    css("--seq-lo"), !!gc.edges].join("|");
  if (gc.heatKey !== key) {
    gc.heatKey = key;
    gc.heat = gcHeatData();
    gc.heatImg = gc.heat?.grid ? gcHeatImage(gc.heat.grid, gc.heat.c) : null;
  }
  const d = gc.heat, G = d?.grid;
  if (!G) {
    Plotly.react(el, [], plotLayout({ margin: { l: 0, r: 0, t: 0, b: 0 }, xaxis: { visible: false }, yaxis: { visible: false },
      annotations: [{ text: d?.shown?.length ? "Only low-detail passes here: no line to draw" : gc.passes ? "No pass to draw" : "Loading…",
        showarrow: false, xref: "paper", yref: "paper", x: 0.5, y: 0.5, font: { size: 13, color: css("--muted") } }] }),
      { displaylogo: false, responsive: true });
    $("#gc-legend").innerHTML = "";
    return;
  }
  const traces = [];
  // track edges, when mapped (y is flipped: map Y grows downwards, the chart's upwards)
  if (gc.edges) for (const side of ["left", "right"]) for (const seg of gc.edges[side] || []) {
    // outside the drawn stretch: null, so the line breaks there instead of cutting across
    const xy = seg.map((p) => mapXY(p[0], p[1])).map(([X, Y]) => (X >= G.x0 && X <= G.x1 && Y >= G.y0 && Y <= G.y1 ? [X, Y] : [null, null]));
    if (xy.filter((q) => q[0] != null).length > 1) traces.push({ x: xy.map((q) => q[0]), y: xy.map((q) => (q[1] == null ? null : -q[1])), type: "scatter", mode: "lines",
      line: { color: css("--text-2"), width: 1.5 }, hoverinfo: "skip", showlegend: false });
  }
  // invisible hover layer: passes and average speed over spots of GC_HOVER × GC_HOVER cells
  const HW = Math.ceil(G.GW / GC_HOVER), HH = Math.ceil(G.GH / GC_HOVER), z = [], txt = [], bst = [];
  for (let hy = 0; hy < HH; hy++) {
    const zr = [], tr = [], br = [];
    for (let hx = 0; hx < HW; hx++) {
      let n = 0, v = 0, b = Infinity;
      for (let y = hy * GC_HOVER; y < Math.min(G.GH, (hy + 1) * GC_HOVER); y++) for (let x = hx * GC_HOVER; x < Math.min(G.GW, (hx + 1) * GC_HOVER); x++) {
        const j = y * G.GW + x;
        if (G.count[j] > n) { n = G.count[j]; v = G.speed[j]; }
        if (G.count[j] && G.best[j] < b) b = G.best[j];
      }
      zr.push(n || null);
      tr.push(n ? Math.round(v) : "");
      br.push(n ? `${b.toFixed(2)} s${b - G.lo >= 0.005 ? ` (+${(b - G.lo).toFixed(2)})` : " (fastest)"}` : "");
    }
    z.push(zr);
    txt.push(tr);
    bst.push(br);
  }
  const hc = GC_HOVER * GC_CELL;
  traces.push({ type: "heatmap", z, text: txt, customdata: bst, x0: G.x0 + hc / 2, dx: hc, y0: -(G.y0 + hc / 2), dy: -hc, opacity: 0, showscale: false,
    hoverongaps: false, hovertemplate: "%{z} pass(es) · fastest through here %{customdata} · %{text} km/h average<extra></extra>" });
  // the fastest pass dashed, the selected one solid, each over a thin surface ring so it reads over the heat
  const line = (p, label, color, dash) => {
    const pts = p && d.paths.get(p.id);
    if (!pts?.length) return;
    const x = pts.map((q) => q[0]), y = pts.map((q) => -q[1]);
    traces.push({ x, y, type: "scatter", mode: "lines", line: { color: css("--surface"), width: 5 }, hoverinfo: "skip", showlegend: false });
    traces.push({ x, y, type: "scatter", mode: "lines", line: { color, width: 2, dash: dash ? "dash" : "solid" }, showlegend: false,
      customdata: pts.map((q) => [Math.round(q[2]), Math.round(q[3])]),
      hovertemplate: `${esc(label)} · %{customdata[0]} km/h · %{customdata[1]} m<extra></extra>` });
  };
  const sel = d.shown.find((p) => p.id === gc.sel);
  if (d.fastest && d.fastest !== sel) line(d.fastest, "fastest pass", css("--text-2"), true);
  line(sel, "selected pass", css("--text"), false);
  // the two cars of the replay: the selected pass filled, the fastest one a ring
  gcPlayPrepare(sel, d.fastest, d.c);
  traces.push({ x: [null], y: [null], type: "scatter", mode: "markers", hoverinfo: "skip", showlegend: false,
    marker: { size: 13, color: css("--text-2"), symbol: "circle-open", line: { width: 3 } } });
  traces.push({ x: [null], y: [null], type: "scatter", mode: "markers", hoverinfo: "skip", showlegend: false,
    marker: { size: 12, color: css("--text"), line: { color: css("--surface"), width: 2 } } });
  gc.playIdx = [traces.length - 2, traces.length - 1];
  const R = gc.R, ann = [];
  if (R?.x) {
    const i = sampleAt(R, d.c.apex), [X, Y] = mapXY(R.x[i], R.z[i]);
    ann.push({ x: X, y: -Y, text: esc(cornerName(gc.tk, d.c, gc.k)), showarrow: true, arrowhead: 0, arrowwidth: 1, arrowcolor: css("--muted"),
      ax: 0, ay: -28, font: { size: 12, color: css("--text") }, bgcolor: css("--surface"), opacity: 0.9 });
  }
  Plotly.react(el, traces, plotLayout({
    paper_bgcolor: css("--surface-2"), plot_bgcolor: css("--surface-2"),
    margin: { l: 4, r: 4, t: 4, b: 4 }, showlegend: false, dragmode: "pan", hovermode: "closest",
    // zoom kept while the selected pass, cars or valid filter change; a new corner or orientation resets it
    uirevision: `${gc.tk}|${gc.k}|${mapMirror}|${mapRot}`,
    images: [{ source: gc.heatImg, xref: "x", yref: "y", x: G.x0, y: -G.y0, sizex: G.x1 - G.x0, sizey: G.y1 - G.y0,
      xanchor: "left", yanchor: "top", sizing: "stretch", layer: "below" }],
    annotations: ann,
    xaxis: { visible: false, range: [G.x0, G.x1] },
    yaxis: { visible: false, range: [-G.y1, -G.y0], scaleanchor: "x", scaleratio: 1 },
  }), { displaylogo: false, responsive: true, scrollZoom: true, modeBarButtonsToRemove: ["select2d", "lasso2d", "autoScale2d"] });
  $("#gc-legend").innerHTML = `<span class="ramp" title="Each spot takes the colour of the fastest pass through it (time in the corner)">fastest ${G.lo.toFixed(2)} s<span class="bar" style="background:linear-gradient(90deg, ${gcTimeRamp().join(", ")})"></span>≥ ${G.hi.toFixed(2)} s</span>`
    + `<span>more solid = more passes (${d.used.length}${d.used.length < d.shown.length ? `, ${d.shown.length - d.used.length} low-detail left out` : ""})</span>`
    + (sel ? `<span><span class="ln"></span>selected pass</span>` : "")
    + (d.fastest && d.fastest !== sel ? `<span><span class="ln dash"></span>fastest pass</span>` : "")
    + `<span class="muted">scroll to zoom, drag to move, double-click to reset</span>`;
  gcPlayShow();
}

// ---- replay: the selected pass and the fastest one through the corner, side by side in time ----
// Both start together where the drawn stretch starts; the side panel shows each one's speed, gear and pedals,
// and the gap: how much later (or sooner) the selected pass reached the spot it is at than the fastest one.
const gp = { sel: null, fast: null, t: 0, T: 0, playing: false, raf: null, last: 0, key: null };
function gcPlayTrack(p, c) {
  if (!p?.samples?.x?.length) return null;
  const L = p.samples, [w0, w1] = gcWindow(c), t0 = timeAt(L, w0), out = { t: [], X: [], Y: [], v: [], thr: [], brk: [], gear: [], d: [], st: [], ty: [[], [], [], []], th: [[], [], [], []] };
  for (let i = 0; i < L.lap_dist.length; i++) {
    if (L.lap_dist[i] < w0 || L.lap_dist[i] > w1) continue;
    const [X, Y] = mapXY(L.x[i], L.z[i]);
    out.t.push(L.lap_time[i] - t0); out.X.push(X); out.Y.push(-Y); out.v.push(L.speed[i]);
    out.thr.push(L.throttle[i]); out.brk.push(L.brake[i]); out.gear.push(L.gear[i]); out.d.push(L.lap_dist[i]);
    out.st.push(L.steer?.[i] ?? null);
    GC_TYRES.forEach((w, k) => out.ty[k].push(L[w]?.[i] ?? null));
    GC_HEIGHTS.forEach((w, k) => out.th[k].push(L[w]?.[i] ?? null));
  }
  return out.t.length > 1 ? { ...out, p } : null;
}
// a track's values at time t (interpolated), and the time it reached lap distance dd
function gcAt(tr, t) {
  const n = tr.t.length;
  if (t <= tr.t[0]) return { i: 0, f: 0 };
  if (t >= tr.t[n - 1]) return { i: n - 2, f: 1 };
  let i = 0;
  while (i < n - 2 && tr.t[i + 1] < t) i++;
  return { i, f: (t - tr.t[i]) / Math.max(tr.t[i + 1] - tr.t[i], 1e-6) };
}
const gcLerp = (a, { i, f }) => a[i] + (a[i + 1] - a[i]) * f;
function gcTimeAtDist(tr, dd) {
  const k = tr.d.findIndex((v) => v >= dd);
  if (k <= 0) return k === 0 ? tr.t[0] : tr.t[tr.t.length - 1];
  const f = (dd - tr.d[k - 1]) / Math.max(tr.d[k] - tr.d[k - 1], 1e-6);
  return tr.t[k - 1] + f * (tr.t[k] - tr.t[k - 1]);
}
function gcPlayPrepare(sel, fast, c) {
  const key = `${sel?.id}|${fast?.id}|${gc.tk}|${gc.k}|${mapMirror}|${mapRot}`;
  if (key === gp.key) return;
  gcPlayStop();
  gp.key = key;
  gp.sel = gcPlayTrack(sel, c);
  gp.fast = fast && fast !== sel ? gcPlayTrack(fast, c) : null;
  gp.T = Math.max(gp.sel ? gp.sel.t[gp.sel.t.length - 1] : 0, gp.fast ? gp.fast.t[gp.fast.t.length - 1] : 0);
  gp.t = 0;
  $("#gc-play").disabled = !gp.sel;
  $("#gc-side").classList.toggle("muted", !gp.sel);
  drawGcTraces(c);
}

// ---- inputs through the corner: speed, throttle, brake and steering of both passes, one row each,
// on one lap-distance axis; a vertical cursor follows the replay ----
const GC_ROWS = [["v", "Speed", "km/h", (v) => v], ["thr", "Throttle", "%", (v) => v * 100], ["brk", "Brake", "%", (v) => v * 100],
  ["st", "Steering", "%", (v) => (v == null ? null : v * 100)]];
function drawGcTraces(c) {
  const el = $("#gc-traces");
  if (typeof Plotly === "undefined") return;
  if (!gp.sel) { Plotly.purge(el); el.innerHTML = `<div class="empty">Click a pass in the table to compare its inputs.</div>`; return; }
  if (!el.data) el.innerHTML = "";
  const n = GC_ROWS.length, gap = 0.04, h = (1 - gap * (n - 1)) / n, traces = [], layout = {};
  GC_ROWS.forEach(([k, name, unit, f], r) => {
    const ya = r ? `y${r + 1}` : "y";
    for (const [tr, label, color, dash] of [[gp.fast, "fastest", css("--text-2"), "dash"], [gp.sel, "selected", css("--text"), "solid"]]) {
      if (!tr) continue;
      traces.push({ x: tr.d, y: tr[k].map(f), yaxis: ya, type: "scatter", mode: "lines", name: label, showlegend: false,
        line: { color, width: label === "selected" ? 2 : 1.5, dash },
        hovertemplate: `${label} · %{y:.0f} ${unit}<extra></extra>` });
    }
    const top = 1 - r * (h + gap);
    layout[r ? `yaxis${r + 1}` : "yaxis"] = { ...axisStyle(), domain: [top - h, top], title: { text: `${name} (${unit})`, font: { size: 11 } },
      zeroline: k === "st", fixedrange: true, ...(k === "thr" || k === "brk" ? { range: [-3, 103] } : {}) };
  });
  const apex = c.apex, [w0, w1] = gcWindow(c);
  Plotly.react(el, traces, plotLayout({
    margin: { l: 64, r: 12, t: 20, b: 34 }, hovermode: "x unified", showlegend: false,
    uirevision: `${gc.tk}|${gc.k}`,
    xaxis: { ...axisStyle(), range: [w0, w1], title: { text: "lap distance (m)", font: { size: 11 } }, anchor: GC_ROWS.length > 1 ? `y${GC_ROWS.length}` : "y" },
    ...layout,
    shapes: [
      { type: "line", xref: "x", yref: "paper", x0: w0, x1: w0, y0: 0, y1: 1, visible: false, line: { color: css("--s-speed"), width: 1.5 } },
      { type: "line", xref: "x", yref: "paper", x0: apex, x1: apex, y0: 0, y1: 1, line: { color: css("--muted"), width: 1, dash: "dot" } },
    ],
    annotations: [{ x: apex, y: 1, xref: "x", yref: "paper", text: `${esc(cornerName(gc.tk, c, gc.k))} apex`, showarrow: false,
      yanchor: "bottom", font: { size: 10, color: css("--muted") } }],
  }), { displaylogo: false, responsive: true, modeBarButtonsToRemove: ["select2d", "lasso2d", "autoScale2d"] });
  gp.cursorAt = null;
}
// the cursor at the selected pass's distance, at most every 50 ms
function gcTracesCursor() {
  const el = $("#gc-traces"), now = performance.now();
  if (!el.data || !gp.sel || (gp.playing && now - (gp.cursorT || 0) < 50)) return;
  gp.cursorT = now;
  const dd = gp.t > 0 ? gcLerp(gp.sel.d, gcAt(gp.sel, gp.t)) : null;
  if (dd === gp.cursorAt) return;
  gp.cursorAt = dd;
  Plotly.relayout(el, dd == null ? { "shapes[0].visible": false } : { "shapes[0].visible": true, "shapes[0].x0": dd, "shapes[0].x1": dd });
}
function gcPlayShow() {
  const el = $("#gc-heat");
  const pos = (tr) => { if (!tr) return [null, null]; const a = gcAt(tr, gp.t); return [gcLerp(tr.X, a), gcLerp(tr.Y, a)]; };
  const [fx, fy] = pos(gp.fast), [sx, sy] = pos(gp.sel);
  if (el.data && gc.playIdx) Plotly.restyle(el, { x: [[fx], [sx]], y: [[fy], [sy]] }, gc.playIdx);
  const side = (who, tr) => {
    const box = document.querySelector(`#gc-side .gc-runner[data-who="${who}"]`), f = (k) => box.querySelector(`[data-f="${k}"]`);
    box.hidden = !tr;
    if (!tr) return;
    const a = gcAt(tr, gp.t);
    f("v").textContent = Math.round(gcLerp(tr.v, a));
    f("g").textContent = `gear ${tr.gear[a.f < 0.5 ? a.i : a.i + 1]}`;
    f("t").style.width = `${Math.round(100 * Math.min(1, gcLerp(tr.thr, a)))}%`;
    f("b").style.width = `${Math.round(100 * Math.min(1, gcLerp(tr.brk, a)))}%`;
    tr.ty.forEach((arr, k) => {
      const v = arr[a.i] == null || arr[a.i + 1] == null ? null : gcLerp(arr, a);
      f(`ty${k}`).textContent = v == null ? "–" : `${Math.round(v)}°`;
    });
    tr.th.forEach((arr, k) => {
      const v = arr[a.i] == null || arr[a.i + 1] == null ? null : gcLerp(arr, a);
      f(`th${k}`).textContent = v == null ? "–" : fmtHeight(v);
    });
  };
  side("sel", gp.sel);
  side("fast", gp.fast);
  const gap = $("#gc-gap");
  if (gp.sel && gp.fast) {
    const ds = gcLerp(gp.sel.d, gcAt(gp.sel, gp.t)), df = gcLerp(gp.fast.d, gcAt(gp.fast, gp.t));
    const dt = gcTimeAtDist(gp.sel, ds) - gcTimeAtDist(gp.fast, ds);  // both read the same way: 0 at the start
    gap.textContent = `${dt > 0 ? "+" : dt < 0 ? "−" : "±"}${Math.abs(dt).toFixed(2)} s`;
    gap.className = dt > 0.02 ? "bad" : dt < -0.02 ? "good" : "";
    const m = Math.round(df - ds);
    $("#gc-gap-m").textContent = m > 0 ? `${m} m behind` : m < 0 ? `${-m} m ahead` : "side by side";
  } else {
    gap.textContent = "–";
    gap.className = "";
    $("#gc-gap-m").textContent = gp.sel ? "this is the fastest pass" : "";
  }
  $("#gc-scrub").value = gp.T ? Math.round((gp.t / gp.T) * 1000) : 0;
  $("#gc-clock").textContent = gp.T ? `${gp.t.toFixed(1)} / ${gp.T.toFixed(1)} s` : "";
  gcTracesCursor();
}
function gcPlayStop() {
  gp.playing = false;
  cancelAnimationFrame(gp.raf);
  $("#gc-play").textContent = "▶ Play";
}
function gcPlayFrame(now) {
  if (!gp.playing) return;
  gp.t = Math.min(gp.T, gp.t + ((now - gp.last) / 1000) * +$("#gc-rate").value);
  gp.last = now;
  gcPlayShow();
  if (gp.t >= gp.T) { gcPlayStop(); return; }
  gp.raf = requestAnimationFrame(gcPlayFrame);
}
$("#gc-play").onclick = () => {
  if (gp.playing) { gcPlayStop(); return; }
  if (!gp.sel) return;
  if (gp.t >= gp.T) gp.t = 0;
  gp.playing = true;
  gp.last = performance.now();
  $("#gc-play").textContent = "❚❚ Pause";
  gp.raf = requestAnimationFrame(gcPlayFrame);
};
$("#gc-scrub").oninput = (e) => { gcPlayStop(); gp.t = (+e.target.value / 1000) * gp.T; gcPlayShow(); };
$("#gc-table thead").onclick = (e) => {
  const k = e.target.closest("th[data-k]")?.dataset.k;
  if (!k) return;
  const col = GC_COLS.find((x) => x[0] === k);
  // first click: best first (fastest, latest braking, highest speed); again: the other way
  gc.sort = gc.sort.key === k ? { key: k, dir: -gc.sort.dir } : { key: k, dir: col[3] > 0 || k === "when" ? -1 : 1 };
  pref.set("gcSort", gc.sort);
  renderGcTable();
};
$("#gc-table tbody").onclick = (e) => {
  const id = e.target.closest("tr[data-id]")?.dataset.id;
  if (!id) return;
  gc.sel = id;
  renderGcTable();
};
// a click on the map picks the nearest corner
$("#gc-map").onclick = (e) => {
  const R = gc.R, S = $("#gc-map").mapS;
  if (!R || !S || !gc.corners.length) return;
  const box = e.target.getBoundingClientRect(), x = e.clientX - box.left, y = e.clientY - box.top;
  let bestK = -1, bestD = 40;
  gc.corners.forEach((c, k) => {
    const i = sampleAt(R, c.apex), [X, Y] = S(mapXY(R.x[i], R.z[i])), d = Math.hypot(X - x, Y - y);
    if (d < bestD) { bestD = d; bestK = k; }
  });
  if (bestK >= 0 && bestK !== gc.k) selectGcCorner(bestK);
};
// the settings accordion: remembered open or closed; its replay map is drawn once it has a size
// the table shows 10 passes, more scroll (header kept on top)
function gcTableHeight() {
  const wrap = $(".gc-table-wrap"), row = $("#gc-table tbody tr"), head = $("#gc-table thead");
  if (!row || !row.offsetHeight) return;  // closed accordion: measured again when it opens
  wrap.style.maxHeight = `${head.offsetHeight + row.offsetHeight * 10 + 2}px`;
}
// the two Corner passes accordions: open or closed remembered; their maps and charts sized once visible
for (const [id, key, onOpen] of [
  ["#gc-acc-passes", "gcAccPasses", () => { drawGcMap(); gcTableHeight(); }],
  ["#gc-acc-lines", "gcAccLines", () => { for (const el of [$("#gc-heat"), $("#gc-traces")]) if (el.data) Plotly.Plots.resize(el); }],
]) {
  const el = $(id);
  el.open = pref.get(key, true);
  el.ontoggle = () => { pref.set(key, el.open); if (el.open) onOpen(); };
}
$("#pf-settings").open = pref.get("genieSettingsOpen", false);
$("#pf-settings").ontoggle = () => { pref.set("genieSettingsOpen", $("#pf-settings").open); if ($("#pf-settings").open) drawPilotMap(0); };

// ---------- progress: one track layout + car over every session ----------
const pg = { combos: [], data: null, key: null, laps: {} };
const comboKey = (s) => `${s.track}|${s.variation}|${s.car}`;
const median = (a) => { const b = [...a].sort((x, y) => x - y), m = b.length >> 1; return b.length ? (b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2) : null; };
const fmtDelta = (v) => (v == null ? "–" : `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(3)}`);

async function loadProgress() {
  const all = await (await fetch("/api/sessions")).json();
  const by = new Map();
  for (const s of all) {
    const k = comboKey(s);
    const c = by.get(k) || { key: k, track: s.track, variation: s.variation, car: s.car, n: 0, last: 0, best: null };
    c.n++;
    c.last = Math.max(c.last, s.started_at);
    if (s.best_lap && (c.best == null || s.best_lap < c.best)) c.best = s.best_lap;
    by.set(k, c);
  }
  pg.combos = [...by.values()].sort((a, b) => b.last - a.last);
  const linked = location.hash.startsWith("#progress=") ? decodeURIComponent(location.hash.slice(10)) : null;
  const keep = linked && by.has(linked) ? linked : pg.key && by.has(pg.key) ? pg.key : pref.get("progressCombo", null);
  pg.key = keep && by.has(keep) ? keep : pg.combos[0]?.key;
  // the country filter is kept, unless the track and car to show (a link, the last one) are elsewhere
  const cc = pg.country ?? pref.get("progressCountry", "");
  pg.country = countrySelect($("#pg-country"), pg.combos, pg.key && !inCountry(by.get(pg.key), cc) ? "" : cc, "");
  renderProgressCombos();
  if (!pg.key) { $("#pg-tiles").innerHTML = `<div class="empty">No session recorded yet.</div>`; return; }
  await showProgress();
}
// track and car pairs of the chosen country, flagged; with all countries, grouped by country
function renderProgressCombos() {
  const shown = pg.combos.filter((c) => inCountry(c, pg.country));
  $("#pg-combo").innerHTML = countryOptions(shown, pg.country,
    (c) => `<option value="${esc(c.key)}">${trackLabel(c)} · ${esc(c.car)} (${c.n} session${c.n > 1 ? "s" : ""})</option>`);
  if (!shown.some((c) => c.key === pg.key)) pg.key = shown[0]?.key;
  $("#pg-combo").value = pg.key ?? "";
}
$("#pg-country").onchange = (e) => {
  pg.country = e.target.value;
  pref.set("progressCountry", pg.country);
  const before = pg.key;
  renderProgressCombos();
  if (pg.key && pg.key !== before) $("#pg-combo").onchange({ target: $("#pg-combo") });
};
$("#pg-combo").onchange = (e) => {
  pg.key = e.target.value;
  pref.set("progressCombo", pg.key);
  history.replaceState(null, "", `#progress=${encodeURIComponent(pg.key)}`);
  showProgress();
};

// per-session figures from its laps
function sessionStats(s) {
  const valid = s.laps.filter((l) => l.valid && l.lap_time > 0);
  const best = valid.reduce((a, l) => (!a || l.lap_time < a.lap_time ? l : a), null);
  const clean = best ? valid.filter((l) => l.lap_time <= best.lap_time * 1.05).map((l) => l.lap_time) : [];
  const mean = clean.reduce((a, v) => a + v, 0) / (clean.length || 1);
  const spread = clean.length > 1 ? Math.sqrt(clean.reduce((a, v) => a + (v - mean) ** 2, 0) / (clean.length - 1)) : null;
  const sec = (k) => { const v = valid.map((l) => l[k]).filter((x) => x > 0); return v.length ? Math.min(...v) : null; };
  const [s1, s2, s3] = [sec("s1"), sec("s2"), sec("s3")];
  return { valid, best, median: median(clean), spread, s1, s2, s3, theo: s1 && s2 && s3 ? s1 + s2 + s3 : null };
}

async function showProgress() {
  const c = pg.combos.find((x) => x.key === pg.key);
  if (!c) return;
  const key = pg.key;
  const q = new URLSearchParams({ track: c.track, variation: c.variation, car: c.car });
  const data = await (await fetch(`/api/progress?${q}`)).json();
  if (pg.key !== key) return;
  data.forEach((s) => (s.st = sessionStats(s)));
  pg.data = data;
  const timed = data.filter((s) => s.st.best);
  const pb = timed.reduce((a, s) => (!a || s.st.best.lap_time < a.st.best.lap_time ? s : a), null);
  const bestSec = (k) => { const v = timed.map((s) => s.st[k]).filter(Boolean); return v.length ? Math.min(...v) : null; };
  const theo = ["s1", "s2", "s3"].map(bestSec);
  const theoAll = theo.every(Boolean) ? theo[0] + theo[1] + theo[2] : null;
  const day = (t) => new Date(t * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  const last = timed[timed.length - 1];
  const tile = (label, value, sub = "") => `<div class="tile"><div class="label">${label}</div><div class="value">${value}</div><div class="sub">${sub}</div></div>`;
  $("#pg-tiles").innerHTML = [
    tile("Best lap ever", pb ? fmtLap(pb.st.best.lap_time) : "–", pb ? `${day(pb.started_at)}, ${esc(pb.session_type)}` : ""),
    tile("Best sectors", theoAll ? fmtLap(theoAll) : "–", theoAll && pb ? `${(pb.st.best.lap_time - theoAll).toFixed(3)} s to find` : "your best S1 + S2 + S3"),
    tile("Last session", last ? fmtLap(last.st.best.lap_time) : "–", last && pb ? (last === pb ? "your best ever" : `${fmtDelta(last.st.best.lap_time - pb.st.best.lap_time)} s vs best`) : ""),
    tile("Sessions", data.length, ((n) => `${n} race${n === 1 ? "" : "s"}`)(data.filter((s) => s.session_type === "Race").length)),
    tile("Valid laps", data.reduce((a, s) => a + s.st.valid.length, 0), `of ${data.reduce((a, s) => a + s.laps.length, 0)}`),
    tile("Driving", fmtDur(data.reduce((a, s) => a + (s.driving_s || 0), 0))),
  ].join("");
  drawProgressChart(data, pb);
  renderProgressTable(data, pb);
  drawProgressCorners(c, data, pb);
}

function drawProgressChart(data, pb) {
  const ss = data.filter((s) => s.st.best);
  if (!ss.length) {
    Plotly.purge("pg-chart");
    $("#pg-chart").innerHTML = `<div class="empty">No valid lap yet.</div>`;
    $("#pg-chart-note").textContent = "";
    delete $("#pg-chart").dataset.wired;  // purge dropped the click handler
    return;
  }
  if (!$("#pg-chart").data) $("#pg-chart").innerHTML = "";  // clearing a live plot would leave Plotly drawing into nothing
  $("#pg-chart-note").textContent = ss.length < 2 ? "Only one session with a valid lap on this track with this car so far: the trend shows from the second one." : "";
  const label = (s) => `${new Date(s.started_at * 1000).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}<br>${s.session_type}`;
  const x = ss.map(label);
  let run = Infinity;
  const pbSoFar = ss.map((s) => (run = Math.min(run, s.st.best.lap_time)));
  const line = (name, y, colour, extra = {}) => ({
    type: "scatter", mode: "lines+markers", name, x, y, customdata: y.map((v) => (v == null ? "" : fmtLap(v))),
    line: { color: css(colour), width: 2, ...extra.line }, marker: { size: 8, color: css(colour), line: { color: css("--surface"), width: 2 } },
    hovertemplate: `${name}: %{customdata}<extra></extra>`, connectgaps: true, ...extra.trace,
  });
  const traces = [
    line("Best so far", pbSoFar, "--muted", { line: { shape: "hv", dash: "dot", width: 1.5 }, trace: { mode: "lines" } }),
    line("Median lap", ss.map((s) => s.st.median), "--s-spin"),
    line("Best sectors", ss.map((s) => s.st.theo), "--s-throttle", { line: { dash: "dash" } }),
    line("Best lap", ss.map((s) => s.st.best.lap_time), "--s-speed", { line: { width: 2.5 } }),
  ];
  const ys = traces.flatMap((t) => t.y).filter((v) => v != null);
  const lo = Math.min(...ys), hi = Math.max(...ys), step = hi - lo > 6 ? 2 : hi - lo > 2.5 ? 1 : 0.5;
  const tickvals = [];
  for (let v = Math.floor(lo / step) * step; v <= hi + step; v += step) tickvals.push(+v.toFixed(3));
  Plotly.react("pg-chart", traces, plotLayout({
    hovermode: "x unified", margin: { l: 70, r: 12, t: 8, b: 56 },
    legend: { orientation: "h", x: 0, y: 1.12, font: { size: 11, color: css("--text-2") } },
    xaxis: { ...axisStyle(), type: "category", tickfont: { size: 10, color: css("--muted") } },
    yaxis: { ...axisStyle(), tickvals, ticktext: tickvals.map((v) => fmtLap(v)), zeroline: false },
  }), { displaylogo: false, responsive: true });
  const el = $("#pg-chart");
  if (!el.dataset.wired) {
    el.dataset.wired = "1";
    el.on("plotly_click", (ev) => { const s = pg.data.filter((q) => q.st.best)[ev.points[0].pointIndex]; if (s) openFromProgress(s.ref); });
  }
}

function renderProgressTable(data, pb) {
  const pbt = pb?.st.best.lap_time;
  let run = Infinity;
  const rows = data.map((s) => {
    const t = s.st.best?.lap_time, isPb = t != null && t < run;
    if (t != null) run = Math.min(run, t);
    return `<tr data-ref="${s.ref}" class="${s === pb ? "player" : ""}">
      <td>${new Date(s.started_at * 1000).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</td>
      <td><span class="pill ${s.session_type.toLowerCase().replace(/ /g, "-")}">${esc(s.session_type)}</span></td>
      <td class="r">${s.st.valid.length} / ${s.laps.length}</td>
      <td class="r ${s === pb ? "best" : ""}">${t != null ? fmtLap(t) : "–"}${isPb && s !== data[0] ? " <span class='muted' title='new best at the time'>PB</span>" : ""}</td>
      <td class="r num">${t != null && pbt != null ? (s === pb ? "best" : fmtDelta(t - pbt)) : "–"}</td>
      <td class="r">${s.st.theo ? fmtLap(s.st.theo) : "–"}</td>
      <td class="r">${s.st.median ? fmtLap(s.st.median) : "–"}</td>
      <td class="r">${s.st.spread != null ? `±${s.st.spread.toFixed(2)} s` : "–"}</td>
      <td class="r">${s.final_pos ? `P${s.final_pos}` : ""}${s.start_pos && s.session_type === "Race" ? ` <span class="muted">from P${s.start_pos}</span>` : ""}</td></tr>`;
  });
  $("#pg-sessions tbody").innerHTML = rows.reverse().join("") || `<tr><td colspan="9" class="empty">No session.</td></tr>`;
}
$("#pg-sessions tbody").onclick = (e) => { const tr = e.target.closest("tr[data-ref]"); if (tr) openFromProgress(tr.dataset.ref); };
function openFromProgress(ref) { showTab("history"); openSession(ref); }

async function drawProgressCorners(c, data, pb) {
  const key = pg.key, tk = `${c.track}|${c.variation}`;
  const body = $("#pg-corners tbody"), head = $("#pg-corners thead");
  if (!pb) { head.innerHTML = ""; body.innerHTML = `<tr><td class="empty">No valid lap yet.</td></tr>`; return; }
  body.innerHTML = `<tr><td class="empty">Loading laps…</td></tr>`;
  // the latest 10 sessions with a valid lap, plus the one holding the best lap ever
  const ss = data.filter((s) => s.st.best);
  const cols = [...new Set([...ss.slice(-10), pb])].sort((a, b) => a.started_at - b.started_at);
  const get = (s) => (pg.laps[`${s.ref}/${s.st.best.lap}`] ??= fetchLap(s.st.best.lap, s.ref));
  const [ref, laps] = await Promise.all([get(pb), Promise.all(cols.map(get)), loadCornerNames(c.track, c.variation)]);
  if (pg.key !== key) return;
  const corners = findCorners(ref);
  const refStats = corners.map((k) => cornerStats(ref, k));
  $("#pg-corners-ref").textContent = `best lap ${fmtLap(pb.st.best.lap_time)}, ${new Date(pb.started_at * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" })}`;
  head.innerHTML = `<tr><th>Corner</th><th class="r">Best ever</th>${cols.map((s) => `<th class="r" title="${esc(s.session_type)}">${new Date(s.started_at * 1000).toLocaleString(undefined, { day: "numeric", month: "short" })}<br><span class="muted">${new Date(s.started_at * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</span></th>`).join("")}</tr>`;
  const cell = (st, r, s) => {
    if (!st || !r) return `<td class="r muted">–</td>`;
    if (s === pb) return `<td class="r muted">best</td>`;
    const d = st.time - r.time, f = Math.min(1, Math.abs(d) / 0.3);
    const col = d < 0 ? "--s-speed" : "--s-spin";
    const tip = `braking ${st.brake != null ? `at ${Math.round(st.brake)} m` : "–"}${st.brake != null && r.brake != null ? ` (${fmtDiff(st.brake - r.brake)} m)` : ""}`
      + ` · entry ${Math.round(st.entry)} · slowest ${Math.round(st.min)} · exit ${Math.round(st.exit)} km/h`
      + ` (best lap: ${Math.round(r.entry)} / ${Math.round(r.min)} / ${Math.round(r.exit)})`;
    return `<td class="r num" title="${tip}" style="background:color-mix(in srgb, var(${col}) ${Math.round(f * 45)}%, transparent)">${fmtDelta(d)}</td>`;
  };
  body.innerHTML = corners.map((k, i) => {
    const nm = namedCorner(tk, k);
    return `<tr><td>${esc(nm ? nm.name : `C${i + 1}`)} <span class="muted">${Math.round(k.apex)} m</span></td>
      <td class="r">${refStats[i] ? `${refStats[i].time.toFixed(2)} s` : "–"}</td>
      ${cols.map((s, j) => cell(cornerStats(laps[j], k), refStats[i], s)).join("")}</tr>`;
  }).join("") || `<tr><td class="empty">No corner found on the best lap.</td></tr>`;
}

// ---------- wheel LEDs (Moza shift light) ----------
const led = { setup: null, timer: null, saveTimer: null, axesKey: "", test: null };
const LED_COLOUR = (i) => (i < 3 ? "--good" : i < 7 ? "--warning" : "--critical");
const fmtRpm = (v) => (v == null ? "–" : Math.round(v).toLocaleString());

async function loadLeds() {
  const r = await fetch("/api/leds");
  if (!r.ok) return;
  led.setup = await r.json();
  renderLeds();
  clearInterval(led.timer);
  led.timer = setInterval(pollLeds, 100);
}
function stopLeds() {
  clearInterval(led.timer);
  led.timer = null;
  if (led.test) ledTest("stop");
}
function renderLeds() {
  const d = led.setup, s = d.settings;
  if (!$("#led-strip").children.length)
    $("#led-strip").innerHTML = Array.from({ length: d.n_leds }, (_, i) => `<span style="--c:var(${LED_COLOUR(i)})"></span>`).join("");
  $("#led-port").textContent = d.port ? "Moza base found on USB" : "no Moza base on USB";
  document.querySelectorAll("#led-driver button").forEach((b) => b.classList.toggle("on", b.dataset.d === s.driver));
  const stale = d.monocoque_running && ((s.driver === "monocoque") !== d.monocoque_entry || s.driver === "simdash");
  $("#led-driver-hint").innerHTML = {
    simdash: "simdash lights the LEDs from the live RPM, with the shift light below. monocoque's Moza device is taken out of its config, so only one program writes to the port.",
    monocoque: "monocoque lights the LEDs in its fixed steps: 10 % to 92 % of max RPM, flashing from 94 %. The shift light settings below don't apply.",
    off: "Nothing lights the LEDs during races; the rim shows its idle animation. The tests below still work.",
  }[s.driver] + (stale ? ` <span class="warn">monocoque is running with its previous config: restart it (System tab) or start a new session.</span>` : "");
  for (const [id, v] of [["shift", Math.round(s.shift * 100)], ["start", Math.round(s.start * 100)], ["blink", s.blink_hz]]) {
    if (document.activeElement !== $(`#led-${id}`)) $(`#led-${id}`).value = v;
    if (document.activeElement !== $(`#led-${id}-n`)) $(`#led-${id}-n`).value = v;
  }
  $("#led-topgear").checked = !!s.top_gear_blink;
  $("#led-invert").checked = !!s.axis_inverts[s.axis];
  led.axesKey = "";  // names or reversal may have changed: rebuild the pedal rows
  const cars = Object.entries(s.cars).sort(([a], [b]) => a.localeCompare(b));
  $("#led-cars").innerHTML = cars.map(([c, v]) => `<tr><td>${esc(c)}</td><td class="r num">${fmtRpm(v.shift_rpm)}</td>
    <td class="r"><button data-del="${esc(c)}" title="Back to the percentage">Remove</button></td></tr>`).join("")
    || `<tr><td colspan="3" class="empty">No car of its own: every car shifts at ${Math.round(s.shift * 100)} % of its max RPM.</td></tr>`;
  shiftHint();
}
function shiftHint(max = led.liveMax) {
  const s = led.setup?.settings;
  if (!s) return;
  const ex = max || 8000, top = s.shift * ex;
  $("#led-shift-hint").textContent = `${max ? "For the car on track" : "With 8,000 max RPM"}: first LED at ${fmtRpm(s.start * top)} rpm, `
    + `all ${led.setup.n_leds} lit just before ${fmtRpm(top)} rpm, then they flash until you change gear`
    + (s.top_gear_blink ? "." : " (not in top gear).");
}
async function saveLeds(patch) {
  const r = await fetch("/api/leds", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
  if (!r.ok) { alert((await r.json()).detail || "Save failed"); return; }
  led.setup.settings = await r.json();
  renderLeds();
}
function scheduleLedSave() {
  clearTimeout(led.saveTimer);
  led.saveTimer = setTimeout(() => saveLeds({
    shift: +$("#led-shift-n").value / 100, start: +$("#led-start-n").value / 100,
    blink_hz: +$("#led-blink-n").value, top_gear_blink: $("#led-topgear").checked,
  }), 300);
}
for (const id of ["shift", "start", "blink"]) {
  $(`#led-${id}`).oninput = (e) => { $(`#led-${id}-n`).value = e.target.value; scheduleLedSave(); };
  $(`#led-${id}-n`).oninput = (e) => { $(`#led-${id}`).value = e.target.value; scheduleLedSave(); };
}
$("#led-topgear").onchange = scheduleLedSave;
$("#led-invert").onchange = (e) => {
  const s = led.setup.settings;
  saveLeds({ axis_inverts: { ...s.axis_inverts, [s.axis]: e.target.checked } });
};
$("#led-driver").onclick = async (e) => {
  const b = e.target.closest("button[data-d]");
  if (!b || b.dataset.d === led.setup?.settings.driver) return;
  const r = await fetch("/api/leds/driver", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ driver: b.dataset.d }) });
  if (!r.ok) { alert((await r.json()).detail || "Failed"); return; }
  led.setup = await r.json();
  renderLeds();
};
async function ledTest(mode) {
  await fetch("/api/leds/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode }) });
}
$("#led-test-pedal").onclick = () => ledTest("pedal");
$("#led-test-sweep").onclick = () => ledTest("sweep");
$("#led-test-stop").onclick = () => ledTest("stop");
$("#led-axes").onchange = (e) => { if (e.target.name === "led-axis") saveLeds({ axis: +e.target.value }); };
$("#led-car-save").onclick = () => {
  const name = $("#led-car-name").value.trim(), rpm = Math.round(+$("#led-car-rpm").value);
  if (!name || !(rpm >= 1000)) { alert("Give a car name and a shift RPM (1000 or more)."); return; }
  saveLeds({ cars: { ...led.setup.settings.cars, [name]: { shift_rpm: rpm } } });
  $("#led-car-rpm").value = "";
};
$("#led-cars").onclick = (e) => {
  const c = e.target.closest("button[data-del]")?.dataset.del;
  if (!c) return;
  const cars = { ...led.setup.settings.cars };
  delete cars[c];
  saveLeds({ cars });
};
async function pollLeds() {
  let st;
  try { st = await (await fetch("/api/leds/state")).json(); } catch { return; }
  if (currentTab !== "leds") return;
  led.test = st.test;
  [...$("#led-strip").children].forEach((el, i) => el.classList.toggle("on", !!(st.mask >> i & 1)));
  const now = $("#led-now");
  now.classList.toggle("shift", st.phase === "shift");
  const pct = (f) => `${Math.round(f * 100)} %`;
  now.textContent = st.error ? st.error
    : st.source === "game" ? `${fmtRpm(st.rpm)} rpm · shift at ${fmtRpm(st.shift_rpm)} · ${st.car}${st.phase === "shift" ? " · SHIFT" : ""}`
    : st.source === "pedal" ? `pedal ${pct(st.fraction)}${st.phase === "shift" ? " · SHIFT" : ""}`
    : st.source === "sweep" ? `sweep ${pct(st.fraction)}${st.phase === "shift" ? " · SHIFT" : ""}`
    : led.setup?.settings.driver === "simdash" ? "waiting for the car on track" : "idle";
  $("#led-test-pedal").classList.toggle("on", st.test === "pedal");
  $("#led-test-sweep").classList.toggle("on", st.test === "sweep");
  $("#led-test-hint").textContent = st.test ? `Testing: the LEDs follow the ${st.test === "pedal" ? "pedal" : "sweep"}. It stops by itself after 2 minutes or when you leave this tab.` : "";
  // pedal axes: rows built once, bars updated
  const axes = st.axes || [], key = axes.map((a) => a.code).join(",");
  if (key !== led.axesKey) {
    led.axesKey = key;
    const lab = led.setup?.settings.axis_labels || {}, inv = led.setup?.settings.axis_inverts || {};
    $("#led-axes").innerHTML = axes.length ? axes.map((a) => `<input type="radio" name="led-axis" value="${a.code}" id="led-ax-${a.code}">
      <label for="led-ax-${a.code}">${lab[a.code] ? `<b>${esc(lab[a.code])}</b> <span class='muted'>(${esc(a.name)}${inv[a.code] ? ", reversed" : ""})</span>`
        : `<span class='muted'>${esc(a.name)}${a.code === 0 ? " (steering)" : ""}</span>`}</label>
      <div class="track"><div id="led-axv-${a.code}"></div></div><span class="v" id="led-axn-${a.code}"></span>`).join("")
      : `<span class="muted" style="grid-column:1/-1">No Moza input device found.</span>`;
  }
  for (const a of axes) {
    const v = led.setup?.settings.axis_inverts?.[a.code] ? 1 - a.value : a.value;
    $(`#led-axv-${a.code}`).style.width = `${(v * 100).toFixed(1)}%`;
    $(`#led-axn-${a.code}`).textContent = pct(v);
    const r = $(`#led-ax-${a.code}`);
    if (r) r.checked = led.setup?.settings.axis === a.code;
  }
  // per-car shift point: offer the car on track
  if (st.live_car) {
    if (!$("#led-car-name").value && document.activeElement !== $("#led-car-name")) $("#led-car-name").value = st.live_car;
    const names = [st.live_car, ...Object.keys(led.setup?.settings.cars || {})];
    const html = [...new Set(names)].map((n) => `<option value="${esc(n)}">`).join("");
    if ($("#led-car-list").innerHTML !== html) $("#led-car-list").innerHTML = html;
  }
  if (st.live_max_rpm !== led.liveMax) { led.liveMax = st.live_max_rpm || null; shiftHint(); }
}

// ---------- storage: old days slimmed and compressed ----------
const fmtMB = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : `${(b / 1e6).toFixed(b < 1e7 ? 1 : 0)} MB`);
const ST_STATE = { full: "full detail", slim: "slimmed", compressed: "slimmed + compressed" };
async function loadStorage() {
  let d;
  try { d = await (await fetch("/api/storage")).json(); } catch { return; }
  renderStorage(d);
}
function renderStorage(d) {
  const total = d.days.reduce((a, x) => a + x.bytes, 0);
  $("#st-total").textContent = `${fmtMB(total)} in ${d.days.length} days`;
  const st = d.stats;
  if (st) {
    const tile = (label, value, sub = "") => `<div class="tile"><div class="label">${label}</div><div class="value">${value}</div><div class="sub">${sub}</div></div>`;
    const km = (v) => Math.round(v).toLocaleString();
    const compressed = d.days.filter((x) => x.state === "compressed").length;
    $("#st-tiles").innerHTML = [
      tile("Days", st.days, compressed ? `${compressed} compressed` : ""),
      tile("Size", fmtMB(total), d.cache_bytes ? `+ ${fmtMB(d.cache_bytes)} cache` : ""),
      tile("Sessions", st.sessions),
      tile("Laps", st.laps.toLocaleString(), "completed"),
      tile("Distance", `${km(st.km)} km`, "completed laps"),
      tile("Driving", fmtDur(st.driving_s)),
      tile("Cars", Object.keys(st.cars).length),
      tile("Tracks", Object.keys(st.tracks).length),
    ].join("");
    const rows = (o, cls) => Object.entries(o).sort((a, b) => b[1].km - a[1].km).map(([n, v]) => `<tr><td>${esc(n)}${cls && v.class ? ` <span class="muted">${esc(v.class)}</span>` : ""}</td>
      <td class="r">${v.sessions}</td><td class="r">${v.laps}</td><td class="r num">${km(v.km)}</td></tr>`).join("");
    $("#st-cars tbody").innerHTML = rows(st.cars, true);
    $("#st-tracks tbody").innerHTML = rows(st.tracks, false);
  }
  $("#st-rule").textContent = `Days older than ${d.older_than} days are slimmed and compressed automatically (checked every hour, never during a session). `
    + `Good laps keep every detail: each session's best lap, laps within ${Math.round((d.good_ratio - 1) * 100)} % of it, and every lap that was your best ever on its track with its car. `
    + `Other laps keep 2 samples per second (speed, pedals, gear, line) without the per-wheel data; other cars keep their results and 1 position per second. `
    + `A compressed day unpacks by itself when you open one of its sessions.`;
  $("#st-days tbody").innerHTML = d.days.map((x) => `<tr><td>${x.day}</td>
    <td>${ST_STATE[x.state] || x.state}${x.state === "full" && x.eligible ? ' <span class="muted">(due)</span>' : ""}</td>
    <td class="r num">${fmtMB(x.bytes)}</td></tr>`).join("");
  $("#st-run").disabled = d.busy || d.recording || !d.days.some((x) => x.eligible && x.state !== "compressed");
  $("#st-msg").textContent = d.busy ? "Working…" : d.recording ? "Waiting: a session is being recorded." : "";
}
$("#st-run").onclick = async () => {
  $("#st-run").disabled = true;
  $("#st-msg").textContent = "Working… (a few seconds per day)";
  const r = await fetch("/api/storage/run", { method: "POST" });
  const d = await r.json();
  if (!r.ok) { $("#st-msg").textContent = d.detail || "Failed"; loadStorage(); return; }
  renderStorage(d);
  const saved = d.done.reduce((a, x) => a + x.before - x.after, 0);
  $("#st-msg").textContent = d.done.length ? `${d.done.length} day${d.done.length > 1 ? "s" : ""} done, ${fmtMB(saved)} freed.` : "Nothing to do.";
};

// ---------- system: telemetry chain status and restarts ----------
const sys = { data: null, busy: null, timer: null };
const fmtAge = (since, now) => {
  if (!since) return "–";
  const s = Math.max(0, Math.round(now - since));
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
};

// [state, short text, hint when broken] for each link, from the server's raw status
function chainStates(d) {
  const on = d.ams2.running;
  // the file outlives AMS2, with the last state in it
  const shmLive = on && ["recording", "mapping", "paused", "idle"].includes(d.shm.status);
  const st = {};
  st.ams2 = on ? ["ok", d.busy.ams2 || "running"] : [d.busy.ams2 ? "warn" : "off", d.busy.ams2 || "not running"];
  st.bridge = !on ? ["off", "–"] : d.bridge.running ? ["ok", "running"]
    : ["bad", "not running", "The bridge is not running: Restart AMS2 (simd starts it when AMS2 launches)."];
  st.shm = shmLive ? ["ok", { recording: "on track", paused: "paused", idle: "in menus" }[d.shm.status]]
    : !on ? ["off", d.shm.exists ? "left over" : "none"]
    : ["bad", "no data", "No AMS2 data: AMS2 Options > System > Shared Memory must be Project CARS 2, then Restart AMS2."];
  st.simd = d.simd.state !== "active" ? ["bad", d.simd.state, "simd is not running: Restart simd."]
    : d.simd.check === "live" ? ["ok", "live"]
    : on && shmLive ? ["bad", "sees no game", "simd does not see AMS2 (it stops finding it after a few restarts): Restart AMS2, or Restart simd."]
    : ["ok", "waiting for a game"];
  const want = d.launch || { crewchief: true, monocoque: true };
  const es = d.engine && d.engine.status;
  st.engine = es ? (es.state === "no card" ? ["bad", "no card", "The haptics engine cannot find the shaker card: plug it in."] : ["ok", es.state])
    : d.engine && d.engine.running ? ["warn", "starting"]
    : on && want.monocoque && want.simdash_shakers ? ["warn", "not running", "The haptics engine is not running, so no vibration: Restart engine."]
    : ["off", want.simdash_shakers ? "not running" : "not used (monocoque plays)"];
  st.monocoque = want.simdash_shakers && !d.monocoque.running ? ["off", "not used (simdash plays)"]
    : d.monocoque.stale ? ["bad", "reads an old simd", "monocoque was started before simd was restarted and reads data that no longer changes (no vibration from it): Restart monocoque."]
    : d.monocoque.running ? ["ok", "running"]
    : on && want.monocoque ? ["warn", "not running", "monocoque is not running, so no vibration: Restart monocoque."]
    : ["off", want.monocoque ? "not running" : "not started (unticked)"];
  st.card = d.card.connected ? ["ok", "connected"] : ["bad", "not connected", "The shaker sound card is unplugged: plug the USB 7.1 card in."];
  st.crewchief = d.crewchief.running ? (d.crewchief.listening ? ["ok", "listening"] : ["warn", "starting"])
    : on && want.crewchief ? ["warn", "not running"] : ["off", want.crewchief ? "not running" : "not started (unticked)"];
  return st;
}

// the haptics engine's timing over a run (engine.py summary): what can't be watched while driving
function engineRun(sm, title) {
  if (!sm) return "";
  const lat = sm.latency_ms == null ? "–" : `${sm.latency_ms} ms (${sm.latency_min_ms}–${sm.latency_max_ms})`;
  return `<h3 class="sub-h">${esc(title)}</h3><dl>` + dl([
    ["Playing", fmtSecs(sm.playing_s)],
    ["Telemetry", `${sm.telemetry_hz} Hz, lowest ${sm.telemetry_hz_min} Hz`],
    ["Latency", lat],
    ["Synthesis", `${sm.synth_ms} ms per block, max ${sm.synth_max_ms} ms`],
    ["Dropouts", sm.xruns ? `<span class="bad">${sm.xruns}</span> (PipeWire xruns)` : sm.xruns === 0 ? "none (PipeWire xruns)" : "–"],
    ["Late writes", sm.late_blocks ? `${sm.late_blocks}` : "none"],
    sm.gap_max_ms != null && ["Longest wait", `${sm.gap_max_ms} ms between writes`],
    sm.priority && ["Priority", esc(sm.priority)],
  ]) + "</dl>";
}
const fmtSecs = (s) => s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;

function dl(rows) {
  return rows.filter(Boolean).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join("");
}
const stDot = ([s]) => `<span class="dot st-${s}"></span>`;

// System actions, also offered outside the System tab (Start AMS2 in the header, mapping start on Track edges)
const SYS_BUTTONS = "#tab-system [data-act], .sys-act";
function renderSystem() {
  const d = sys.data;
  if (!d) return;
  const st = chainStates(d);
  const byEngine = (d.launch || {}).simdash_shakers;
  const chain = byEngine ? [["ams2", "AMS2"], ["bridge", "Bridge"], ["shm", "$pcars2$"], ["engine", "Haptics engine"], ["card", "Shaker card"]]
    : [["ams2", "AMS2"], ["bridge", "Bridge"], ["shm", "$pcars2$"], ["simd", "simd"], ["monocoque", "monocoque"], ["card", "Shaker card"]];
  $("#sys-chain").innerHTML = chain.map(([k, n], i) =>
    `${i ? '<span class="arrow">→</span>' : ""}<div class="node st-${st[k][0]}"><div class="n">${stDot(st[k])}${n}</div><div class="s">${esc(st[k][1])}</div></div>`).join("");
  const hints = chain.map(([k]) => st[k][2]).filter(Boolean);
  $("#sys-hint").innerHTML = hints.length ? `<span class="bad">${esc(hints[0])}</span>` : d.ams2.running ? "All links up." : "AMS2 is not running. Start session launches everything.";
  const worst = Object.values(st).some((x) => x[0] === "bad") ? "bad" : Object.values(st).some((x) => x[0] === "warn") ? "warn" : "";
  $("#sys-dot").className = "nav-dot " + worst;
  $("#sys-updated").textContent = "updated " + new Date(d.now * 1000).toLocaleTimeString();

  const card = (c, s) => document.querySelector(`.sys-card[data-c="${c}"] h3`).className = "st-" + s[0];
  card("ams2", st.ams2);
  card("simd", st.simd);
  card("monocoque", st.monocoque);
  card("engine", st.engine);
  $("#sys-eng-state").textContent = st.engine[1];
  const en = d.engine || {}, es = en.status;
  $("#sys-eng").innerHTML = "<dl>" + dl([
    ["Process", en.pid ? `pid ${en.pid}, up ${fmtAge(en.since, d.now)}` : "–"],
    es && ["Telemetry", `${es.telemetry_hz} Hz read (blocks of ${es.block_ms} ms, ${es.blocks_hz}/s)`],
    es && ["Synthesis", es.synth_ms == null ? "idle" : `${es.synth_ms} ms per block, max ${es.synth_max_ms} ms`],
    es && ["Latency", es.latency_ms == null ? "card closed (silent)" : `${es.latency_ms} ms to the card (buffer ${es.buffer_ms ?? 20} ms)`],
    es && es.quantum && ["PipeWire", `quantum ${es.quantum} on the card`],
    es && ["Dropouts", es.xruns ? `<span class="bad">${es.xruns} in the last second</span>` : "none"],
    es && ["Late writes", es.late_blocks ? `${es.late_blocks} in the last second` : "none"],
    es && ["Effects", `${es.effects}`],
    !es && ["Last log", `<span class="muted">${esc((en.log || []).slice(-1)[0] || "–")}</span>`],
  ]) + "</dl>" + engineRun(es ? es.run : en.last && en.last.summary, es ? "This run, while playing" :
    en.last ? `Last run, ended ${new Date(en.last.ended * 1000).toLocaleTimeString()}` : "");
  $("#sys-ams2-state").textContent = st.ams2[1];
  $("#sys-simd-state").textContent = st.simd[1];
  $("#sys-mono-state").textContent = st.monocoque[1];

  $("#sys-ams2").innerHTML = dl([
    ["Process", d.ams2.pid ? `pid ${d.ams2.pid}, up ${fmtAge(d.ams2.since, d.now)}` : "–"],
    ["Bridge", `${stDot(st.bridge)} ${st.bridge[1]}`],
    ["Shared memory", `${stDot(st.shm)} ${esc(st.shm[1])}`],
    d.shm.track && ["Session", `${esc(d.shm.track)} · ${esc(d.shm.car || "")}`],
  ]);
  const sa = d.simd.simapi || {};
  $("#sys-simd").innerHTML = dl([
    ["Service", `${esc(d.simd.state)}${d.simd.pid ? `, pid ${d.simd.pid}, up ${fmtAge(d.simd.since, d.now)}` : ""}`],
    ["Telemetry", `${stDot(st.simd)} ${esc(d.simd.check)}${sa["data age"] && sa["data age"] !== "-1 ms" ? ` (data age ${esc(sa["data age"])})` : ""}`],
    sa.car && ["Car", esc(sa.car)],
    sa.track && ["Track", esc(sa.track)],
  ]);
  $("#sys-mono").innerHTML = dl([
    ["Process", d.monocoque.pid ? `pid ${d.monocoque.pid}, up ${fmtAge(d.monocoque.since, d.now)}` : "–"],
    ["Last log", `<span class="muted">${esc((d.monocoque.log || []).slice(-1)[0] || "–")}</span>`],
  ]);
  renderSystemMotion(d.motion);
  $("#sys-others").innerHTML = dl([
    ["CrewChief", `${stDot(st.crewchief)} ${st.crewchief[1]}${d.crewchief.running ? (d.crewchief.listening ? " (UDP 5606)" : "") : ""}`],
    ["Shaker card", `${stDot(st.card)} ${esc(d.card.description || d.card.devid || "none chosen")}`],
    ["start-race", d.session ? '<span class="dot st-ok"></span> session running' : '<span class="dot st-off"></span> no session'],
  ]);
  $("#sys-actions").innerHTML = (d.actions || []).map((a) =>
    `<li><span class="t">${new Date(a.t * 1000).toLocaleTimeString()}</span>${esc(a.text)}</li>`).join("") || '<li class="muted">None yet</li>';

  document.querySelectorAll("[data-launch]").forEach((c) => {
    if (!sys.launchSaving) c.checked = !!(d.launch || {})[c.dataset.launch];
  });
  if (!hx.busy && d.haptic_preset) hx.active = d.haptic_preset;
  renderPresets();

  // buttons that make no sense in the current state
  const can = {
    "ams2/start": !d.ams2.running && !d.session && !d.busy.ams2,
    "ams2/restart": !d.busy.ams2,
    "ams2/quit": d.ams2.running && !d.busy.ams2,
    "simd/restart": true,
    "monocoque/restart": true,
    "monocoque/stop": d.monocoque.running,
    "engine/restart": true,
    "engine/stop": !!(d.engine && d.engine.running),
    "motion/letgo": !!(d.motion && d.motion.armed),
    "motion/firmware": !!(d.motion && d.motion.enabled && d.motion.port),
    "motion/disable": !!(d.motion && d.motion.enabled),
    "motion/enable": !!(d.motion && !d.motion.enabled),
  };
  document.querySelectorAll(SYS_BUTTONS).forEach((b) => {
    if (b.id === "hdr-start") $("#hdr-start-grp").hidden = !can[b.dataset.act] && sys.busy !== b.dataset.act;
    b.disabled = sys.busy === b.dataset.act || !can[b.dataset.act];
    b.classList.toggle("busy", sys.busy === b.dataset.act || (b.dataset.act.startsWith("ams2/") && !!d.busy.ams2));
  });
}

// the firmware on the board (from its state report, else its hello) against simdash's copy
function fwRow(m) {
  const on = String(m.board?.ver ?? (m.firmware || "").split(" ")[1] ?? "") || null;   // the report parses it as a number
  const here = String(m.firmware_here);
  if (!on) return `unknown on the board (simdash has version ${esc(here)}: <b>Install firmware</b> puts it there)`;
  return on === here ? `version ${esc(on)}, the same as simdash's`
    : `<span class="bad">version ${esc(on)}</span> on the board, simdash has ${esc(here)}: <b>Install firmware</b> updates it`;
}

// the Desk 6DOF card; off also hides the 6DOF tab (and leaves it if open)
function renderSystemMotion(m) {
  if (!m) return;
  const b = m.board;
  const frozen = b && b.tick_hz === 0 && b.loop_hz > 0;
  const st = !m.enabled ? ["off", "turned off"]
    : m.error ? ["bad", "error"]
    : frozen ? ["bad", "board frozen"]
    : m.port && b && !b.answered ? ["warn", "board not answering"]
    : m.playing ? ["ok", "playing a course"]
    : m.armed ? ["ok", "armed, holding"]
    : m.port ? ["ok", "board found, servos limp"]
    : ["off", "no board plugged in"];
  document.querySelector('.sys-card[data-c="motion"] h3').className = "st-" + st[0];
  $("#sys-motion-state").textContent = st[1];
  const c = m.course;
  $("#sys-motion").innerHTML = dl([
    ["In use", m.enabled ? "yes" : "no: tab hidden, board left alone"],
    ["Board", m.port ? `${esc(m.port)}${m.firmware ? ` · ${esc(m.firmware)}` : ""}` : "not found (MicroPython USB f055)"],
    m.enabled && m.port && ["Firmware", fwRow(m)],
    m.enabled && ["Servos", m.armed ? `armed, ${m.connected ? "connected" : '<span class="bad">reconnecting</span>'}` : "limp (not armed)"],
    m.armed && m.last && ["Pulses", `<span class="num">${m.last.join(" ")}</span> µs`],
    c && ["Course", `${esc(c.track)} · ${esc(c.car)} — ${m.playing ? "playing" : "paused"} at ${fmtSecs(Math.round(c.t))} of ${fmtSecs(Math.round(c.length))}`],
    m.error && ["Error", `<span class="bad">${esc(m.error)}</span>`],
  ]);
  $("#sys-motion-board").innerHTML = (!b ? "" : !b.answered
    ? `<h3 class="sub-h">On the board</h3><div class="sys-note">No state report: firmware 4 or later answers it (in the REPL, or busy, it can't).</div>`
    : `<h3 class="sub-h">On the board</h3><dl>` + dl([
      ["Mode", esc({ pc: "driven by the PC", demo: "playing its demo", park: "demo: holding park", wait: "just started, waiting for the PC" }[b.mode] || b.mode)],
      ["Servos", esc({ limp: "limp", drive: "driving", glide: "gliding to park", hold: "holding park" }[b.board] || b.board)
        + (b.latched ? ' · <span class="bad">stopped with USR</span> (Arm clears it)' : "")
        + (b.error ? ' · <span class="bad">demo file error</span>' : "")
        + (b.pca ? "" : ' · <span class="bad">no PCA9685</span>')],
      ["Loop", b.tick_hz == null ? "measuring…" : frozen
        ? `<span class="bad">${b.loop_hz}/s, timed part stopped</span> (the watchdog should reset it within 2 s; else press RST)`
        : `${b.loop_hz}/s, outputs ${b.tick_hz}/s${b.clock_ok ? "" : ' · <span class="bad">clock off</span>'}`],
      b.ms != null && ["Up", fmtSecs(Math.round(b.ms / 1000))],
      b.reset && ["Last reset", b.reset === "watchdog" ? '<span class="bad">watchdog</span> (it had frozen and reset itself)'
        : esc({ power: "power-up", button: "RST button", soft: "soft (a copy or Ctrl-D)", sleep: "deep sleep" }[b.reset] || b.reset)],
      b.wdt && ["Watchdog", `${b.wdt / 1000} s`],
      b.host != null && ["Plugged into", b.host ? "a PC: no demo on its own, only simdash moves it" : "no PC (a charger): plays its demo"],
      b.sd != null && ["SD card", b.sd ? "in, mounted at /sd (a demo there plays first)" : "none"],
      b.demo != null && ["Demo file", b.demo ? `on the board${b.played ? `, played ${b.played}×` : ""}` : "none"],
    ]) + "</dl>");
  const btn = (a) => document.querySelector(`#tab-system [data-act="${a}"]`);
  btn("motion/enable").hidden = m.enabled;
  btn("motion/disable").hidden = !m.enabled;
  btn("motion/letgo").hidden = !m.enabled;
  btn("motion/firmware").hidden = !m.enabled;
  $("#sys-motion-open").hidden = !m.enabled;
  document.querySelector('nav button[data-tab="motion"]').hidden = !m.enabled;
  if (!m.enabled && currentTab === "motion") showTab("system");
}
$("#sys-motion-open").onclick = () => { showTab("motion"); history.replaceState(null, "", "#motion"); };

async function loadSystem() {
  loadStorage();
  try {
    const r = await fetch("/api/system");
    if (r.ok) sys.data = await r.json();
  } catch { /* simdash restarting */ }
  renderSystem();
}

async function loadSystemLog() {
  const r = await fetch(`/api/system/log/${$("#sys-log").value}`);
  if (!r.ok) return;
  const box = $("#sys-logbox");
  const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 4;
  box.textContent = (await r.json()).lines.join("\n") || "(empty)";
  if (atEnd) box.scrollTop = box.scrollHeight;
}

document.querySelectorAll(SYS_BUTTONS).forEach((b) => (b.onclick = async () => {
  if (b.dataset.confirm && sys.data?.ams2.running && !confirm(b.dataset.confirm)) return;
  if (b.dataset.confirmMotion && !confirm(b.dataset.confirmMotion)) return;
  sys.busy = b.dataset.act;
  renderSystem();
  try {
    const r = await fetch(`/api/system/${b.dataset.act}`, { method: "POST" });
    const d = await r.json();
    if (r.ok) sys.data = d;
    else alert(d.detail || "Failed");
  } finally {
    sys.busy = null;
    renderSystem();
    loadSystemLog();
  }
}));
$("#sys-log").onchange = loadSystemLog;
// the ▾ next to Start AMS2: what starts with it (same settings as the System tab's AMS2 card)
const startMenu = (open) => {
  $("#hdr-start-menu").hidden = !open;
  $("#hdr-start-more").setAttribute("aria-expanded", String(open));
};
$("#hdr-start-more").onclick = (e) => { e.stopPropagation(); startMenu($("#hdr-start-menu").hidden); };
document.addEventListener("click", (e) => { if (!$("#hdr-start-grp").contains(e.target)) startMenu(false); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") startMenu(false); });
document.querySelectorAll("[data-launch]").forEach((c) => (c.onchange = async () => {
  sys.launchSaving = true;
  try {
    const r = await fetch("/api/system/launch", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [c.dataset.launch]: c.checked }),
    });
    if (r.ok) sys.data = await r.json();
    else alert("Could not save");
  } finally {
    sys.launchSaving = false;
    renderSystem();
  }
}));

// haptics mode (presets.py): Performance / Quiet, in the ▾ menu and on the Haptics tab
const hx = { active: null, busy: false, labels: { performance: "Performance", quiet: "Quiet" } };
function renderPresets() {
  document.querySelectorAll("[data-preset]").forEach((b) => {
    b.classList.toggle("on", b.dataset.preset === hx.active);
    b.disabled = hx.busy;
  });
  $("#hdr-mode").textContent = hx.labels[hx.active] ? `· ${hx.labels[hx.active]}` : "";
}
async function pickPreset(name) {
  if (name === hx.active || hx.busy) return;
  if (currentTab === "shakers" && sh.dirty && !confirm("Your unsaved shaker changes will be lost. Switch the haptics mode?")) return;
  hx.busy = true;
  renderPresets();
  try {
    if (hp.saveTimer) {  // a pending pedal change belongs to the mode being left
      clearTimeout(hp.saveTimer);
      hp.saveTimer = null;
      await fetch("/api/haptics", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(hapticsPatch()) });
    }
    const r = await fetch(`/api/haptics/presets/${name}`, { method: "POST" });
    const d = await r.json();
    if (!r.ok) { alert(d.detail || "Could not switch the haptics mode"); return; }
    hx.active = d.active;
    sh.dirty = false;
    if (currentTab === "shakers") { loadShakers(); loadHaptics(); }
  } catch {
    alert("Could not switch the haptics mode");
  } finally {
    hx.busy = false;
    renderPresets();
  }
}
document.querySelectorAll("[data-preset]").forEach((b) => (b.onclick = (e) => { e.stopPropagation(); pickPreset(b.dataset.preset); }));
fetch("/api/haptics/presets").then((r) => r.json()).then((d) => { if (!hx.busy) { hx.active = d.active; renderPresets(); } }).catch(() => {});

// refresh every 2 s on the System tab, every 15 s elsewhere for the tab's warning dot
setInterval(() => {
  if (currentTab === "system") {
    loadSystem();
    loadSystemLog();
  }
}, 2000);
setInterval(() => { if (currentTab !== "system") loadSystem(); }, 15000);
loadSystem();

// ---------- track edges ----------
const ed = { data: null, sel: null, track: null, bounds: null, drag: null, updated: null, natural: mapNatural };

function edKey(t) { return t ? `${t.track}|${t.variation}` : ""; }

async function loadEdges(first = false) {
  try {
    ed.data = await (await fetch("/api/edges")).json();
  } catch { return; }
  const d = ed.data, m = d.mapping;
  if (first && !ed.sel) ed.sel = d.live || (m.track ? { track: m.track, variation: m.variation } : d.tracks[0]) || null;
  if (m.armed && m.track && edKey(ed.sel) !== `${m.track}|${m.variation}`) ed.sel = { track: m.track, variation: m.variation };
  renderEdgesState();
  const row = d.tracks.find((t) => edKey(t) === edKey(ed.sel));
  if (ed.sel && (first || edKey(ed.track) !== edKey(ed.sel) || (row && row.updated !== ed.updated))) loadEdgeTrack();
}

function renderEdgesState() {
  const d = ed.data, m = d.mapping;
  const arm = $("#ed-arm");
  arm.textContent = m.armed ? "Stop mapping" : "Start mapping";
  arm.classList.toggle("on", m.armed);
  $("#ed-live").textContent = d.live ? `AMS2: ${d.live.track} ${d.live.variation}` : "AMS2 not on track";
  const w = m.wheels || "";
  document.querySelectorAll("#ed-wheels span").forEach((el, i) => (el.className = w[i] != null && m.armed ? "s" + w[i] : ""));
  $("#ed-count").textContent = m.armed ? `${m.samples} samples · ${m.crossings} edge crossings` + (m.track ? "" : " · waiting for AMS2") : "";
  const tb = $("#ed-tracks tbody");
  tb.innerHTML = d.tracks.map((t) => {
    const cov = (side) => (t.coverage ? Math.round(t.coverage[side] * 100) + " %" : "–");
    return `<tr class="${edKey(t) === edKey(ed.sel) ? "sel" : ""}" data-k="${esc(edKey(t))}"><td>${esc(t.track)} <span class="muted">${esc(t.variation === t.track ? "" : t.variation)}</span></td>`
      + `<td class="r num">${t.length ? (t.length / 1000).toFixed(2) + " km" : "–"}</td><td class="r num">${cov("left")}</td><td class="r num">${cov("right")}</td><td class="r num">${t.samples || ""}</td></tr>`;
  }).join("") || `<tr><td colspan="5" class="muted">No track yet: tracks appear after a full lap</td></tr>`;
  tb.querySelectorAll("tr[data-k]").forEach((tr) => (tr.onclick = () => {
    const t = d.tracks.find((x) => edKey(x) === tr.dataset.k);
    ed.sel = { track: t.track, variation: t.variation };
    ed.bounds = null;
    renderEdgesState();
    loadEdgeTrack();
  }));
}

async function loadEdgeTrack() {
  const sel = ed.sel;
  const r = await fetch(`/api/edges/track?track=${encodeURIComponent(sel.track)}&variation=${encodeURIComponent(sel.variation)}`);
  if (!r.ok || edKey(sel) !== edKey(ed.sel)) return;
  const t = await r.json();
  if (edKey(ed.track) !== edKey(sel)) ed.bounds = null;
  const keepProfile = edKey(ed.track) === edKey(sel) ? ed.track.profile : undefined;
  ed.track = { ...sel, ...t, profile: keepProfile, dist: outlineDist(t.outline || [], t.length) };
  ed.updated = t.edges?.updated ?? null;
  renderEdgeTrack();
  if (keepProfile === undefined) loadAltitude(sel);
}

function renderEdgeTrack() {
  const t = ed.track;
  if (!t) return;
  $("#ed-title").textContent = `Edges · ${t.track}${t.variation !== t.track ? " " + t.variation : ""}`;
  const e = t.edges;
  $("#ed-cov").innerHTML = ["left", "right"].map((side) => {
    const v = e ? e.coverage[side] : 0;
    return `<div class="row"><span>${side === "left" ? "Left" : "Right"}</span><div class="bar"><div style="width:${v * 100}%;--c:var(${side === "left" ? "--s-spin" : "--s-speed"})"></div></div><span class="num r">${Math.round(v * 100)} %</span></div>`;
  }).join("");
  const gapText = (side) => {
    const g = e ? e.gaps[side] : [[0, Math.round(t.length || 0)]];
    if (!g.length) return `<div><b>${side === "left" ? "Left" : "Right"}:</b> complete</div>`;
    const total = g.reduce((a, [f, to]) => a + to - f, 0);
    const list = g.slice(0, 8).map(([f, to]) => `${f}–${to} m`).join(", ") + (g.length > 8 ? `, and ${g.length - 8} more` : "");
    return `<div><b>${side === "left" ? "Left" : "Right"}</b> <span class="muted">(${(total / 1000).toFixed(2)} km)</span>: <span class="num">${list}</span></div>`;
  };
  $("#ed-gaps").innerHTML = gapText("left") + gapText("right") + `<div class="muted">Distances from the start line, as on the lap distance.</div>`;
  if (e) {
    const sessions = e.sources.filter((s) => s !== "mapping").length;
    $("#ed-src").innerHTML = `${e.samples} samples kept · ${e.kept} edge points`
      + (e.dropped ? ` (${e.dropped} dropped: too far from the racing line or on the wrong side)` : "")
      + (e.altitude ? `<br>Altitude ${e.altitude[0]} to ${e.altitude[1]} m (${(e.altitude[1] - e.altitude[0]).toFixed(1)} m of climb), kept for a 3D view` : "<br>No altitude yet: press Add from recorded sessions, or map again")
      + `<br>From ${e.sources.includes("mapping") ? "mapping runs" : ""}${e.sources.includes("mapping") && sessions ? " and " : ""}${sessions ? sessions + " recorded session" + (sessions > 1 ? "s" : "") : ""}`;
  } else $("#ed-src").textContent = "Nothing mapped yet.";
  drawEdgeMap();
  if (ed.track.profile !== undefined) drawAltitude();
}

// ---- altitude profile, linked to the map ----
async function loadAltitude(sel) {
  let p = null;
  try { p = await (await fetch(`/api/edges/profile?track=${encodeURIComponent(sel.track)}&variation=${encodeURIComponent(sel.variation)}`)).json(); } catch { /* none */ }
  if (edKey(ed.track) !== edKey(sel)) return;
  ed.track.profile = p?.d ? p : null;
  drawAltitude();
  if (!ed.track.profile) return;
  // corners (detected on that lap, with your names) and sector starts, for the 3D view
  try {
    const tk = `${sel.track}|${sel.variation}`;
    const [L] = await Promise.all([fetchLap(p.lap, p.ref), loadCornerNames(sel.track, sel.variation)]);
    if (edKey(ed.track) !== edKey(sel) || !L?.lap_dist?.length) return;
    ed.track.marks = {
      corners: findCorners(L).map((c, k) => ({ d: c.apex, name: cornerName(tk, c, k) })),
      sectors: [0, ...(L.sectors || [])].map((dd, n) => ({ d: dd, name: `S${n + 1}` })),
    };
    drawTrack3D();
  } catch { /* the 3D view stays without names */ }
}

function drawAltitude() {
  const p = ed.track?.profile, el = $("#ed-alt");
  drawTrack3D();
  $("#ed-alt-src").textContent = p ? `from your ${p.valid ? "fastest" : "fastest (invalid)"} lap, ${fmtLap(p.lap_time)} in the ${p.car} · car height, about 0.4 m above the ground` : "";
  if (!p) {
    Plotly.purge(el);
    el.innerHTML = '<div class="muted" style="padding:20px">No recorded lap on this track yet: drive one normal lap (not while mapping) to get the altitude.</div>';
    return;
  }
  if (!el.data) el.innerHTML = "";
  const lo = Math.min(...p.y), hi = Math.max(...p.y);
  Plotly.react(el, [
    { x: p.d, y: p.y, mode: "lines", type: "scatter", line: { color: css("--s-throttle"), width: 2 },
      hovertemplate: "%{x:.0f} m · %{y:.1f} m<extra></extra>" },
    { x: [], y: [], mode: "markers", type: "scatter", hoverinfo: "skip",
      marker: { size: 11, color: css("--s-speed"), line: { color: css("--surface"), width: 2 } } },
  ], plotLayout({
    showlegend: false, hovermode: "x",
    xaxis: { ...axisStyle(), title: { text: "lap distance (m)" }, range: [0, ed.track.length || p.d[p.d.length - 1]] },
    yaxis: { ...axisStyle(), title: { text: "altitude (m)" }, range: [lo - (hi - lo) * 0.08 - 1, hi + (hi - lo) * 0.08 + 1] },
    margin: { l: 52, r: 12, t: 8, b: 40 },
  }), { displaylogo: false, responsive: true, displayModeBar: false });
  if (!el.edHooked) {
    el.edHooked = true;
    el.on("plotly_hover", (ev) => setEdgeHover(ev.points[0].x, false));
    el.on("plotly_unhover", () => setEdgeHover(null, false));
  }
}

function altitudeAt(dd) {
  const p = ed.track?.profile;
  if (!p) return null;
  let best = 0;
  for (let i = 1; i < p.d.length; i++) if (Math.abs(p.d[i] - dd) < Math.abs(p.d[best] - dd)) best = i;
  return Math.abs(p.d[best] - dd) <= 15 ? p.y[best] : null;
}

// one hovered spot shared by the map (dot on the track) and the profile (marker)
function setEdgeHover(dd) {
  ed.hoverD = dd;
  const el = $("#ed-alt");
  if (el.data) {
    const y = dd == null ? null : altitudeAt(dd);
    Plotly.restyle(el, { x: [y == null ? [] : [dd]], y: [y == null ? [] : [y]] }, [1]);
  }
  paint3DHover();
  drawEdgeMap();
}

$("#ed-map").addEventListener("mousemove", (ev) => {
  const t = ed.track, S = ev.currentTarget.mapS;
  if (ed.drag || !t?.outline?.length || !S) return;
  const rect = ev.currentTarget.getBoundingClientRect(), mx = ev.clientX - rect.left, my = ev.clientY - rect.top;
  let best = -1, bd = 14 * 14;  // within 14 px of the middle line
  t.outline.forEach((q, i) => {
    const [a, b] = S(mapXY(q[0], q[1])), dd = (a - mx) ** 2 + (b - my) ** 2;
    if (dd < bd) { bd = dd; best = i; }
  });
  const dd = best < 0 ? null : t.dist[best];
  if (dd !== ed.hoverD) setEdgeHover(dd);
});
$("#ed-map").addEventListener("mouseleave", () => { if (ed.hoverD != null) setEdgeHover(null); });

// ---- 3D track (Plotly): road between the edges, edges, middle line coloured by altitude ----
const ed3 = { exag: pref.get("ed3dExag", 3) };
function altIndex(p) {
  const m = new Map();
  p.d.forEach((dd, i) => m.set(Math.floor(dd / BIN_M), p.y[i]));
  return (dd) => {
    const b = Math.floor(dd / BIN_M);
    for (const k of [b, b - 1, b + 1, b - 2, b + 2]) if (m.has(k)) return m.get(k);
    return null;
  };
}

function drawTrack3D() {
  const t = ed.track, el = $("#ed-3d");
  if (!t) return;
  const p = t.profile, alt = p ? altIndex(p) : () => null;
  const ex = ed3.exag;
  // edge point altitude: its own (car height while over the edge: keeps banking) or the fastest lap's at that distance
  const yOf = (q) => (q[3] != null ? q[3] : alt(q[2]));
  const P = (x, z) => { const [X, Y] = mapXY(x, z); return [X, -Y]; };
  const traces = [];
  // road surface: quads between left and right where both edges are mapped
  const byD = { left: new Map(), right: new Map() };
  for (const side of ["left", "right"]) for (const seg of t.edges?.[side] || []) for (const q of seg) byD[side].set(q[2], q);
  const vx = [], vy = [], vz = [], I = [], J = [], K = [], idx = new Map();
  const vert = (side, q) => {
    const key = side + q[2];
    if (!idx.has(key)) { const [X, Y] = P(q[0], q[1]); idx.set(key, vx.length); vx.push(X); vy.push(Y); vz.push(yOf(q) * ex); }
    return idx.get(key);
  };
  for (const [dd, l] of byD.left) {
    const r = byD.right.get(dd), l2 = byD.left.get(dd + BIN_M), r2 = byD.right.get(dd + BIN_M);
    if (!r || !l2 || !r2 || [l, r, l2, r2].some((q) => yOf(q) == null)) continue;
    // skip impossible pieces (start line wrap, pit lane): wider than 30 m, or an edge jumping more than 12 m
    const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    if (dist(l, r) > 30 || dist(l2, r2) > 30 || dist(l, l2) > 12 || dist(r, r2) > 12) continue;
    const a = vert("l", l), b = vert("r", r), c = vert("l", l2), d = vert("r", r2);
    I.push(a, b); J.push(b, d); K.push(c, c);
  }
  if (I.length) traces.push({ type: "mesh3d", x: vx, y: vy, z: vz, i: I, j: J, k: K, color: css("--nat-road"),
    flatshading: true, lighting: { ambient: 0.8, diffuse: 0.5 }, hoverinfo: "skip", name: "Track" });
  // the two edges
  for (const side of ["left", "right"]) {
    const x = [], y = [], z = [];
    for (const seg of t.edges?.[side] || []) {
      for (const q of seg) { const h = yOf(q); if (h == null) continue; const [X, Y] = P(q[0], q[1]); x.push(X); y.push(Y); z.push(h * ex); }
      x.push(null); y.push(null); z.push(null);
    }
    if (x.length) traces.push({ type: "scatter3d", mode: "lines", x, y, z, hoverinfo: "skip", name: side === "left" ? "Left edge" : "Right edge",
      line: { color: css(side === "left" ? "--s-spin" : "--s-speed"), width: 3 } });
  }
  // middle line (fastest lap outline), coloured by altitude
  const mx = [], my = [], mz = [], mc = [], mt = [];
  (t.outline || []).forEach((q, i) => {
    const h = alt(t.dist[i]);
    if (h == null) return;
    const [X, Y] = P(q[0], q[1]);
    mx.push(X); my.push(Y); mz.push(h * ex + 0.3); mc.push(h); mt.push(`${Math.round(t.dist[i])} m · ${h.toFixed(1)} m`);
  });
  if (!mx.length && !I.length) {
    Plotly.purge(el);
    el.innerHTML = '<div class="muted" style="padding:20px">No altitude for this track yet: drive one normal lap (not while mapping).</div>';
    return;
  }
  if (!el.data) el.innerHTML = "";
  traces.push({ type: "scatter3d", mode: "lines", x: mx, y: my, z: mz, text: mt, hovertemplate: "%{text}<extra></extra>", name: "Middle line",
    line: { color: mc, colorscale: [[0, css("--seq-lo")], [1, css("--seq-hi")]], width: 5,
      colorbar: { title: { text: "m", side: "right" }, thickness: 10, len: 0.6, outlinewidth: 0, tickfont: { color: css("--muted") } } } });
  // sector starts (posts with S1, S2, S3) and corner names, at their lap distance on the middle line
  const at = (dd) => {
    let i = -1;
    t.dist.forEach((v, j) => { if (i < 0 || Math.abs(v - dd) < Math.abs(t.dist[i] - dd)) i = j; });
    const h = i < 0 ? null : alt(t.dist[i]);
    if (h == null || !t.outline[i]) return null;
    const [X, Y] = P(t.outline[i][0], t.outline[i][1]);
    return [X, Y, h * ex];
  };
  const zSpan = Math.max(...mz) - Math.min(...mz) || 10, post = Math.max(zSpan * 0.25, 12);
  const sx = [], sy = [], sz = [], tx = [], ty = [], tz = [], tt = [];
  for (const sct of t.marks?.sectors || []) {
    const q = at(sct.d);
    if (!q) continue;
    sx.push(q[0], q[0], null); sy.push(q[1], q[1], null); sz.push(q[2], q[2] + post, null);
    tx.push(q[0]); ty.push(q[1]); tz.push(q[2] + post * 1.1); tt.push(sct.name);
  }
  if (sx.length) {
    traces.push({ type: "scatter3d", mode: "lines", x: sx, y: sy, z: sz, hoverinfo: "skip", name: "Sectors",
      line: { color: css("--text"), width: 4 } });
    traces.push({ type: "scatter3d", mode: "text", x: tx, y: ty, z: tz, text: tt, hoverinfo: "skip", name: "Sector names",
      textfont: { size: 13, color: css("--text") } });
  }
  const cx = [], cy = [], cz = [], ct = [];
  for (const c of t.marks?.corners || []) {
    const q = at(c.d);
    if (!q) continue;
    cx.push(q[0]); cy.push(q[1]); cz.push(q[2] + post * 0.35); ct.push(c.name);
  }
  if (cx.length) traces.push({ type: "scatter3d", mode: "markers+text", x: cx, y: cy, z: cz, text: ct, textposition: "top center",
    hovertemplate: "%{text}<extra></extra>", name: "Corners",
    marker: { size: 3, color: css("--text-2") }, textfont: { size: 11, color: css("--text-2") } });
  // hovered spot (map / altitude graph), drawn last
  traces.push({ type: "scatter3d", mode: "markers", x: [], y: [], z: [], hoverinfo: "skip", name: "Here",
    marker: { size: 7, color: css("--s-speed"), line: { color: css("--surface"), width: 2 } } });
  ed3.marker = traces.length - 1;
  const xs = vx.concat(mx), ys = vy.concat(my);
  const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) || 1;
  const zs = vz.concat(mz), zr = (Math.max(...zs) - Math.min(...zs)) || 1;
  const ax = { visible: false, showspikes: false };
  Plotly.react(el, traces, plotLayout({
    showlegend: false, margin: { l: 0, r: 0, t: 0, b: 0 }, uirevision: edKey(t),
    scene: { xaxis: ax, yaxis: ax, zaxis: ax, bgcolor: css("--surface"), aspectmode: "manual",
      aspectratio: { x: (Math.max(...xs) - Math.min(...xs)) / span, y: (Math.max(...ys) - Math.min(...ys)) / span, z: Math.max(zr / span, 0.02) },
      camera: { eye: { x: 0.45, y: -0.6, z: 0.42 }, center: { x: 0, y: 0, z: -0.08 } } },
  }), { displaylogo: false, responsive: true });
  ed3.zs = { ex };
  paint3DHover();
}

function paint3DHover() {
  const el = $("#ed-3d"), t = ed.track;
  if (!el.data || ed3.marker == null || !t) return;
  let x = [], y = [], z = [];
  if (ed.hoverD != null && t.profile) {
    let i = 0;
    t.dist.forEach((dd, j) => { if (Math.abs(dd - ed.hoverD) < Math.abs(t.dist[i] - ed.hoverD)) i = j; });
    const h = altIndex(t.profile)(t.dist[i]);
    if (h != null && t.outline[i]) { const [X, Y] = mapXY(t.outline[i][0], t.outline[i][1]); x = [X]; y = [-Y]; z = [h * ed3.exag + 1]; }
  }
  Plotly.restyle(el, { x: [x], y: [y], z: [z] }, [ed3.marker]);
}

document.querySelectorAll("#ed-3d-exag button").forEach((b) => (b.onclick = () => {
  ed3.exag = +b.dataset.x;
  pref.set("ed3dExag", ed3.exag);
  render3DExag();
  drawTrack3D();
}));
function render3DExag() { document.querySelectorAll("#ed-3d-exag button").forEach((b) => b.classList.toggle("on", +b.dataset.x === ed3.exag)); }
render3DExag();

function edMapInfo(canvas) {
  const pts = (ed.track?.outline || []).map((p) => mapXY(p[0], p[1]));
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [X, Y] of pts) { x0 = Math.min(x0, X); x1 = Math.max(x1, X); y0 = Math.min(y0, Y); y1 = Math.max(y1, Y); }
  if (x0 === Infinity) return null;
  const b = ed.bounds || [x0 - 15, x1 + 15, y0 - 15, y1 + 15];
  const w = canvas.clientWidth, h = canvas.clientHeight, pad = 22;
  const sc = Math.min((w - 2 * pad) / Math.max(b[1] - b[0], 1), (h - 2 * pad) / Math.max(b[3] - b[2], 1));
  const ox = (w - (b[1] - b[0]) * sc) / 2, oy = (h - (b[3] - b[2]) * sc) / 2;
  // the bounds actually shown (the canvas is wider or taller than the box)
  return { b: [b[0] - ox / sc, b[0] + (w - ox) / sc, b[2] - oy / sc, b[2] + (h - oy) / sc], w, h };
}

function drawEdgeMap() {
  const canvas = $("#ed-map"), t = ed.track;
  if (!t) return;
  const info = edMapInfo(canvas);
  const d = live.data, cars = [];
  if (d?.car && d.session && edKey(d.session) === edKey(t)) cars.push({ x: d.car.x, z: d.car.z, player: true, pos: "" });
  drawMap(canvas, t.outline, cars, true, {
    ...(info ? { bounds: ed.bounds ? info.b : null } : {}),
    edges: t.edges ? { left: t.edges.left, right: t.edges.right, colours: true } : null,
    natural: ed.natural && !!t.edges,
    missing: edgeGaps(t.edges), length: t.length,
    marks: ed.hoverD == null ? [] : (() => {
      let i = 0;
      t.dist.forEach((dd, j) => { if (Math.abs(dd - ed.hoverD) < Math.abs(t.dist[i] - ed.hoverD)) i = j; });
      return t.outline[i] ? [{ p: mapXY(t.outline[i][0], t.outline[i][1]), color: css("--s-speed") }] : [];
    })(),
  });
}

$("#ed-arm").onclick = async () => {
  const on = !ed.data?.mapping.armed;
  const r = await fetch("/api/edges/mapping", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ on }) });
  if (r.ok) ed.data.mapping = await r.json();
  renderEdgesState();
  loadEdges();
};
$("#ed-harvest").onclick = async (ev) => {
  if (!ed.sel) return;
  const b = ev.currentTarget;
  b.classList.add("busy");
  b.disabled = true;
  try {
    const r = await (await fetch("/api/edges/harvest", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(ed.sel) })).json();
    b.title = r.added ? `${r.added} new session(s) added` : "No new session on this layout";
  } finally {
    b.classList.remove("busy");
    b.disabled = false;
  }
  ed.updated = -1;
  loadEdges();
};
async function clearEdges(source, question) {
  if (!ed.sel || !confirm(question)) return;
  const q = `track=${encodeURIComponent(ed.sel.track)}&variation=${encodeURIComponent(ed.sel.variation)}` + (source ? `&source=${source}` : "");
  await fetch(`/api/edges?${q}`, { method: "DELETE" });
  ed.updated = -1;
  loadEdges();
}
$("#ed-clear-map").onclick = () => clearEdges("mapping", "Forget the edges from mapping runs on this track? Edges from recorded sessions stay.");
$("#ed-clear-all").onclick = () => clearEdges(null, "Forget all edges of this track?");
document.querySelectorAll("#ed-look button").forEach((b) => (b.onclick = () => {
  setMapNatural(b.dataset.look === "natural");
}));
function renderEdgeLook() {
  document.querySelectorAll("#ed-look button").forEach((b) => b.classList.toggle("on", (b.dataset.look === "natural") === ed.natural));
  $("#ed-legend-lines").hidden = ed.natural;
  $("#ed-legend-nat").hidden = !ed.natural;
}
renderEdgeLook();
$("#ed-zoom-reset").onclick = () => { ed.bounds = null; drawEdgeMap(); };

// zoom with the wheel around the cursor, pan by dragging
$("#ed-map").addEventListener("wheel", (ev) => {
  const info = edMapInfo(ev.currentTarget);
  if (!info) return;
  ev.preventDefault();
  const [x0, x1, y0, y1] = info.b, f = ev.deltaY > 0 ? 1.25 : 0.8;
  const rect = ev.currentTarget.getBoundingClientRect();
  const X = x0 + (ev.clientX - rect.left) / info.w * (x1 - x0), Y = y0 + (ev.clientY - rect.top) / info.h * (y1 - y0);
  ed.bounds = [X - (X - x0) * f, X + (x1 - X) * f, Y - (Y - y0) * f, Y + (y1 - Y) * f];
  drawEdgeMap();
}, { passive: false });
$("#ed-map").addEventListener("pointerdown", (ev) => {
  const info = edMapInfo(ev.currentTarget);
  if (!info) return;
  ed.drag = { x: ev.clientX, y: ev.clientY, b: info.b, w: info.w, h: info.h };
  ev.currentTarget.setPointerCapture(ev.pointerId);
});
$("#ed-map").addEventListener("pointermove", (ev) => {
  const g = ed.drag;
  if (!g) return;
  const [x0, x1, y0, y1] = g.b, dx = (ev.clientX - g.x) / g.w * (x1 - x0), dy = (ev.clientY - g.y) / g.h * (y1 - y0);
  ed.bounds = [x0 - dx, x1 - dx, y0 - dy, y1 - dy];
  drawEdgeMap();
});
$("#ed-map").addEventListener("pointerup", () => (ed.drag = null));

setInterval(() => {
  if (currentTab !== "edges") return;
  loadEdges();
  drawEdgeMap();
}, 1000);

// ---------- start ----------
loadShakerCars();
connect();
requestAnimationFrame(frame);

// ---------- Pedal haptics (Moza Pedal Haptic Feedback module) ----------

const hp = { setup: null, timer: null, saveTimer: null, playing: [] };
const HP_HINT = {
  engine: "follows the RPM", gear: "each gear change", tc: "when traction control cuts in",
  abs: "when ABS works", spin: "a driven wheel spins (over 15 % slip)", lock: "a wheel locks under braking",
  brake_point: "brake pressed past the trigger", bite: "clutch near the bite point", road: "bumps through the suspension",
};
async function loadHaptics() {
  const r = await fetch("/api/haptics");
  if (!r.ok) return;
  hp.setup = await r.json();
  renderHaptics();
  if (!hp.timer) hp.timer = setInterval(pollHaptics, 150);
}
function renderHaptics() {
  const d = hp.setup, s = d.settings;
  $("#hp-port").textContent = !d.port ? "no haptic module (USB or behind the wheelbase)"
    : d.routed ? "module found behind the wheelbase" : "module found on its own USB port";
  $("#hp-enabled").checked = s.enabled;
  $("#hp-eng-from").value = Math.round(s.engine_from * 100);
  $("#hp-eng-to").value = Math.round(s.engine_to * 100);
  document.querySelectorAll("[data-fitted]").forEach((cb) => { cb.checked = s.fitted?.[cb.dataset.fitted] !== false; });
  hapticsFitted();
  renderPedalFx();
  document.querySelectorAll(".hp-fx").forEach((box) => {
    const pedal = box.dataset.pedal, fxs = s.pedals[pedal] || {};
    box.innerHTML = Object.entries(fxs).map(([name, e]) => `
      <div class="hp-row${e.on ? "" : " off"}" data-fx="${name}">
        <div class="top"><label><input type="checkbox" data-k="on"${e.on ? " checked" : ""}> ${esc(d.names[name] || name)}</label>
          <button data-test>Test</button></div>
        <div class="muted" style="font-size:12px">${esc(HP_HINT[name] || "")}</div>
        <div class="vals">
          <span>Strength %</span><input type="range" min="0" max="100" step="1" data-k="strength" value="${e.strength}"><input type="number" min="0" max="100" data-k="strength" value="${e.strength}">
          ${name === "road" ? "" : `<span>Frequency Hz</span><input type="range" min="10" max="100" step="1" data-k="hz" value="${e.hz}"><input type="number" min="10" max="100" data-k="hz" value="${e.hz}">`}
          ${"trigger" in e ? `<span>Trigger % travel</span><input type="range" min="5" max="100" step="1" data-k="trigger" value="${Math.round(e.trigger * 100)}"><input type="number" min="5" max="100" data-k="trigger" value="${Math.round(e.trigger * 100)}">` : ""}
        </div>
      </div>`).join("");
  });
}
// the replay's pedal list: each effect that can play (on, pedal fitted), lit with its value and why
const PEDAL_COLOUR = { throttle: "--s-throttle", brake: "--s-brake", clutch: "--s-clutch" };
function renderPedalFx() {
  const s = hp.setup?.settings;
  if (!s) return;
  const rows = [];
  for (const [pedal, fxs] of Object.entries(s.pedals)) {
    if (s.fitted?.[pedal] === false) continue;
    for (const [name, e] of Object.entries(fxs)) {
      if (!e.on || !e.strength) continue;
      rows.push(`<div class="rp-fx" data-k="${pedal}:${name}" style="--c:var(${PEDAL_COLOUR[pedal]})">
        <span class="n">${pedal[0].toUpperCase() + pedal.slice(1)} · ${esc(hp.setup.names[name] || name)}</span><span class="v">–</span>
        <div class="bar"><i></i></div><span class="why"></span></div>`);
    }
  }
  $("#rp-pfx").innerHTML = rows.join("") || '<span class="muted">No pedal effect switched on.</span>';
  paintPedalFx();
}
function paintPedalFx() {
  const det = hp.detail || {};
  document.querySelectorAll("#rp-pfx .rp-fx").forEach((row) => {
    const x = det[row.dataset.k];
    row.classList.toggle("on", !!x);
    row.querySelector(".v").textContent = x ? `${x.hz != null ? x.hz + " Hz " : ""}${x.strength}%` : "–";
    row.querySelector(".bar i").style.width = x ? `${x.strength}%` : "0";
    row.querySelector(".why").textContent = x ? x.why : "";
  });
  $("#rp-pfx-state").textContent = !$("#rp-pedals").checked ? "· off for this replay (tick Pedals)"
    : hp.setup && !hp.setup.port ? "· no haptic module found" : "";
}

function hapticsFitted() {
  document.querySelectorAll(".hp-pedal").forEach((card) => {
    card.classList.toggle("unfitted", !card.querySelector("[data-fitted]").checked);
    if (hp.setup) (hp.setup.settings.fitted ??= {})[card.dataset.pedal] = card.querySelector("[data-fitted]").checked;
  });
  paintPedals();
}
function hapticsPatch() {
  const pedals = {}, fitted = {};
  document.querySelectorAll("[data-fitted]").forEach((cb) => { fitted[cb.dataset.fitted] = cb.checked; });
  hapticsFitted();
  document.querySelectorAll(".hp-fx").forEach((box) => {
    pedals[box.dataset.pedal] = {};
    box.querySelectorAll(".hp-row").forEach((row) => {
      const e = { on: row.querySelector('[data-k="on"]').checked };
      for (const k of ["strength", "hz", "trigger"]) {
        const el = row.querySelector(`input[type=number][data-k="${k}"]`);
        if (el) e[k] = k === "trigger" ? +el.value / 100 : +el.value;
      }
      pedals[box.dataset.pedal][row.dataset.fx] = e;
      row.classList.toggle("off", !e.on);
    });
  });
  return { enabled: $("#hp-enabled").checked, engine_from: +$("#hp-eng-from").value / 100,
    engine_to: +$("#hp-eng-to").value / 100, fitted, pedals };
}
function scheduleHapticsSave() {
  clearTimeout(hp.saveTimer);
  hp.saveTimer = setTimeout(async () => {
    const r = await fetch("/api/haptics", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(hapticsPatch()) });
    if (r.ok) { hp.setup.settings = await r.json(); renderPedalFx(); }
  }, 300);
}
$("#hp-section").addEventListener("input", (e) => {
  const k = e.target.dataset.k, row = e.target.closest(".hp-row");
  if (row && k && k !== "on") row.querySelectorAll(`[data-k="${k}"]`).forEach((el) => { if (el !== e.target) el.value = e.target.value; });
  scheduleHapticsSave();
});
$("#hp-section").addEventListener("click", async (e) => {
  if (!e.target.matches("[data-test]")) return;
  const row = e.target.closest(".hp-row"), pedal = e.target.closest(".hp-fx").dataset.pedal;
  clearTimeout(hp.saveTimer);
  await fetch("/api/haptics", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(hapticsPatch()) });
  await fetch("/api/haptics/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pedal, effect: row.dataset.fx }) });
});
async function pollHaptics() {
  if (currentTab !== "shakers") return;
  let st;
  try { st = await (await fetch("/api/haptics/state")).json(); } catch { return; }
  const playing = new Set(st.playing);
  hp.playing = st.playing;
  hp.detail = st.detail;
  paintLimiter(st.limiter);
  paintPedals();
  paintPedalFx();
  document.querySelectorAll(".hp-fx").forEach((box) => box.querySelectorAll(".hp-row").forEach((row) =>
    row.classList.toggle("playing", playing.has(`${box.dataset.pedal}:${row.dataset.fx}`))));
  const what = st.playing.map((p) => { const [pedal, fx] = p.split(":"); return `${pedal} ${(hp.setup?.names[fx] || fx).toLowerCase()}`; });
  $("#hp-now").innerHTML = st.error ? `<span style="color:var(--critical)">${esc(st.error)}</span>`
    : st.source === "test" ? `Testing: <b>${esc(what.join(", "))}</b> (3 s)`
    : st.source === "game" ? (what.length ? `Playing: <b>${esc(what.join(", "))}</b>` : "Driving: nothing playing right now")
    : st.source === "replay" ? (what.length ? `Replay: <b>${esc(what.join(", "))}</b>` : "Replay: nothing on the pedals right now")
    : "Waiting for AMS2 on track";
  $("#rp-hp").innerHTML = st.source === "replay" ? `Pedals: ${what.length ? `<b>${esc(what.join(", "))}</b>` : "nothing right now"}`
    : rp.st?.playing && !rp.st?.pedals ? "Pedals: off for this replay" : "";
  if (!!st.found !== !!hp.setup?.port) loadHaptics();
}

if (location.hash.startsWith("#session=")) showTab("history");
else if (location.hash.startsWith("#progress")) showTab("progress");
else if (location.hash === "#haptics") showTab("shakers");  // the old Pedal haptics tab, now part of Haptics
else if (["#genie", "#edges", "#shakers", "#system", "#leds", "#motion"].includes(location.hash)) showTab(location.hash.slice(1));
// in-page links such as "Progress on this track"
window.addEventListener("hashchange", () => { if (location.hash.startsWith("#progress")) showTab("progress"); });

// ---------- desk 6DOF (/#motion) ----------
const MO_AXES = [
  { k: "x", name: "Surge (forward +)", unit: "mm", max: 40, step: 0.5 },
  { k: "y", name: "Sway (left +)", unit: "mm", max: 40, step: 0.5 },
  { k: "z", name: "Heave (up +)", unit: "mm", max: 20, step: 0.5 },
  { k: "roll", name: "Roll (leans right +)", unit: "°", max: 25, step: 0.5 },
  { k: "pitch", name: "Pitch (nose up +)", unit: "°", max: 25, step: 0.5 },
  { k: "yaw", name: "Yaw (nose left +)", unit: "°", max: 45, step: 0.5 },
];
const MO_GEO = [
  ["base_r", "Base radius (centre to servo shafts)", 20, 200, 0.1], ["base_angle", "Base: angle between the shafts of a pair", 1, 119, 0.1],
  ["shaft_angle", "Each shaft's own axis, from perpendicular to the centre→shaft line (0°) to that line (90°, the classic radial shaft); under 90° tips the horn in over the base, over 90° tips it out past the edge", 0, 180, 1],
  ["plat_r", "Platform radius (centre to ball joints)", 20, 200, 0.1], ["plat_angle", "Platform: angle between the joints of a pair", 0, 119, 0.1],
  ["rod", "Rod length (ball to ball)", 30, 250, 0.1], ["horn", "Horn length (shaft to ball)", 5, 50, 0.1],
  ["first_pair", "First pair at (0 = nose)", -180, 180, 1], ["home_angle", "Horn angle at home (° from horizontal, + = up)", -60, 60, 0.5],
  ["stroke", "Servo stroke ± from home (°)", 5, 90, 0.5],
  ["transmission_min_deg", "Horn–rod angle kept ≥ (and ≤ 180 −)", 0, 60, 1], ["joint_max_deg", "Ball joint swivel max (stud: any way; rod end: tilt off its bolt)", 5, 90, 1],
  ["ring_brightness", "Ring brightness (0 = off, 1 = full)", 0, 1, 0.05],
  ["ring_offset", "Ring: the pixel under the nose (0 = the first)", 0, 23, 1],
  ["ring_reverse", "Ring: pixels count clockwise seen from above (1) or anticlockwise (0)", 0, 1, 1],
];
// the 6DOF tab's folds: open or closed remembered (Move it open by default)
for (const [id, key, dflt] of [["#mo-acc-cue", "moAccCue", false], ["#mo-acc-move", "moAccMove", true], ["#mo-acc-geo", "moAccGeo", false],
  ["#mo-acc-cal", "moAccCal", false], ["#mo-acc-wiring", "moAccWiring", false]]) {
  const el = $(id);
  el.open = pref.get(key, dflt);
  el.ontoggle = () => pref.set(key, el.open);
}
// var: showTab() runs on page load, before this part of the script, and must see it as not set up yet
var mo = { s: null, d: null, pose: { x: 0, y: 0, z: 0, roll: 0, pitch: 0, yaw: 0 }, last: null, link: null,
  mode: pref.get("moMode", "pose"), off: [0, 0, 0, 0, 0, 0],
  busy: false, again: false, az: pref.get("moAz", -35), el: pref.get("moEl", 28), demo: null, saveT: null, wiring: false };

async function loadMotion() {
  const r = await fetch("/api/motion");
  if (!r.ok) { $("#mo-state").textContent = "simdash needs a restart for this tab"; return; }
  const d = await r.json();
  mo.s = d.settings; mo.d = d.design; mo.link = d.link; mo.cue = d.cueing; mo.cueDef = d.cueing_defaults;
  buildMotionForms();
  buildCueForm();
  loadCourseSessions(d.replay);
  pollCourse();
  renderMotionDesign();
  if (!mo.wiring) {
    const w = await fetch("/static/6dof-wiring.svg");
    if (w.ok) { $("#mo-wiring").innerHTML = await w.text(); mo.wiring = true; }
  }
  sendPose();
}

function moField(id, label, min, max, step, val) {
  return `<label>${esc(label)}<div class="row"><input type="range" data-k="${id}" min="${min}" max="${max}" step="${step}" value="${val}">`
    + `<input type="number" data-k="${id}" min="${min}" max="${max}" step="${step}" value="${val}"></div></label>`;
}
// "Move it": the six pose axes, or (servos directly) one horn angle per servo, from home within the stroke
function buildMoveFields() {
  document.querySelectorAll("#mo-mode button").forEach((b) => b.classList.toggle("on", b.dataset.m === mo.mode));
  if (mo.mode === "servos") {
    const st = mo.s.geometry.stroke, h = mo.s.geometry.home_angle ?? 0;
    $("#mo-axes").innerHTML = mo.off.map((v, i) => moField(`s${i}`, `Servo ${i}, ° from home (${h}°)`, -st, st, 0.5, v)).join("")
      + `<div class="fx-hint">Each horn goes where you put it; the platform follows (drawn in the view). Nothing is sent `
      + `while the platform can't sit there or a joint is past its limit: the line above the view says why.</div>`;
  } else {
    $("#mo-axes").innerHTML = MO_AXES.map((a) => moField(a.k, `${a.name}, ${a.unit}`, -a.max, a.max, a.step, mo.pose[a.k])).join("");
  }
}
$("#mo-mode").onclick = (e) => {
  const m = e.target.dataset.m;
  if (!m || m === mo.mode) return;
  stopMotionDemo();
  // carry the platform over: pose -> the servos' angles now; servos -> the pose they make (when there is one)
  const h = mo.s.geometry.home_angle ?? 0;
  if (m === "servos" && mo.last?.alpha.every((a) => a != null)) mo.off = mo.last.alpha.map((a) => +(a - h).toFixed(1));
  if (m === "pose" && mo.last?.ok) for (const a of MO_AXES) mo.pose[a.k] = +(+mo.last.pose[a.k]).toFixed(1);
  mo.mode = m;
  pref.set("moMode", m);
  buildMoveFields();
  sendPose();
};
function buildMotionForms() {
  buildMoveFields();
  const g = mo.s.geometry, sv = mo.s.servos, car = mo.s.car;
  $("#mo-geo").innerHTML = `<label>Horns point<select data-k="horns">`
    + `<option value="out"${g.horns === "in" ? "" : " selected"}>Away from each other (ball joints far apart)</option>`
    + `<option value="in"${g.horns === "in" ? " selected" : ""}>At each other (ball joints close together)</option></select></label>`
    + `<label>Servo bodies<select data-k="mount">`
    + `<option value="lying"${g.mount === "upright" ? "" : " selected"}>Lying (length along the horn's swing)</option>`
    + `<option value="upright"${g.mount === "upright" ? " selected" : ""}>Standing upright, shaft near the top (compact, taller)</option></select></label>`
    + `<label>Rod ends<select data-k="joints">`
    + `<option value="stud"${g.joints === "rod_end" ? "" : " selected"}>Ball studs (ball links): swivel limited every way</option>`
    + `<option value="rod_end"${g.joints === "rod_end" ? " selected" : ""}>Rod ends on bolts: free about the bolt, tilt limited</option></select></label>`
    + `<label>Status ring<select data-k="ring_palette">`
    + `<option value="color"${g.ring_palette === "red" ? "" : " selected"}>Colour (green to red by g)</option>`
    + `<option value="red"${g.ring_palette === "red" ? " selected" : ""}>Red only, behind a red diffuser</option></select></label>`
    + `<label>Ring during a course<select data-k="ring_view">`
    + `<option value="g"${g.ring_view === "position" ? "" : " selected"}>G-meter: where you're thrown, colour = how hard</option>`
    + `<option value="position"${g.ring_view === "position" ? " selected" : ""}>Where the platform is (colour = height)</option></select></label>`
    + MO_GEO.map(([k, n, lo, hi, st]) => moField(k, n, lo, hi, st, g[k])).join("");
  lockGeometry();
  $("#mo-cal").innerHTML = moField("min_us", "Shortest pulse µs", 500, 1500, 10, sv.min_us) + moField("max_us", "Longest pulse µs", 1500, 2500, 10, sv.max_us);
  // three points per servo; each with a button that puts the servo there (armed), the others level
  const pt = (k, i, v) => `<td class="r"><span class="mo-pt"><input type="number" data-pt="${k}" data-i="${i}" min="500" max="2500" step="5" value="${v}">`
    + `<button data-go="${k}" data-i="${i}" title="Put servo ${i} at this pulse (servos armed; the others level)">Go</button></span></td>`;
  $("#mo-trim").innerHTML = sv.center_us.map((c, i) => `<tr><td>${i}</td>${pt("center_us", i, c)}${pt("plus45_us", i, sv.plus45_us[i])}${pt("minus45_us", i, sv.minus45_us[i])}`
    + `<td class="r mo-slope">${moSlope(sv, i)}</td><td><button data-flip="${i}" title="Mirror +45° and −45° around the level pulse">Reverse</button></td></tr>`).join("");
  renderMotionWarnings();
  $("#mo-car").innerHTML = moField("length", "Length mm", 40, 300, 1, car.length) + moField("width", "Width mm", 20, 150, 1, car.width)
    + moField("height", "Height mm", 10, 120, 1, car.height);
  renderMotionLink();
}
// the geometry is locked (inputs disabled) unless "Unlock to edit" is ticked; it locks again on every visit
function lockGeometry() {
  const open = $("#mo-geo-unlock").checked;
  $("#mo-geo").classList.toggle("locked", !open);
  $("#mo-geo").querySelectorAll("input, select").forEach((el) => (el.disabled = !open));
}
$("#mo-geo-unlock").onchange = lockGeometry;
// a range and its number box move together
function moSync(box, e) {
  const k = e.target.dataset.k;
  if (k) box.querySelectorAll(`[data-k="${k}"]`).forEach((el) => { if (el !== e.target) el.value = e.target.value; });
  return k;
}
$("#mo-axes").addEventListener("input", (e) => {
  const k = moSync($("#mo-axes"), e);
  if (!k || e.target.value === "") return;
  if (k[0] === "s") mo.off[+k.slice(1)] = +e.target.value;
  else mo.pose[k] = +e.target.value;
  if (!mo.cs?.playing) sendPose();
});
for (const [box, part] of [["#mo-geo", "geometry"], ["#mo-cal", "servos"], ["#mo-car", "car"]]) {
  $(box).addEventListener("input", (e) => {
    if (["horns", "mount", "joints", "ring_palette", "ring_view"].includes(e.target.dataset.k)) {  // a different set of fields / drawing
      mo.s.geometry[e.target.dataset.k] = e.target.value;
      buildMotionForms();
      scheduleMotionSave();
      return;
    }
    const k = moSync($(box), e);
    if (!k || e.target.value === "") return;
    mo.s[part][k] = +e.target.value;
    scheduleMotionSave();
  });
}
function moSlope(sv, i) {
  const up = (sv.plus45_us[i] - sv.center_us[i]) / 45, down = (sv.center_us[i] - sv.minus45_us[i]) / 45;
  return Math.abs(up - down) < 0.05 ? `${up.toFixed(1)}` : `${up.toFixed(1)} / ${down.toFixed(1)}`;
}
// the pulses ± horn travel needs, against the shortest / longest allowed (the board clamps there too)
function renderMotionWarnings() {
  const sv = mo.s.servos, g = mo.s.geometry, h = g.home_angle ?? 0, st = g.stroke, out = [];
  const pulse = (i, a) => { const c = sv.center_us[i]; return a >= 0 ? c + a * (sv.plus45_us[i] - c) / 45 : c - a * (c - sv.minus45_us[i]) / 45; };
  for (let i = 0; i < 6; i++) {
    const [lo, hi] = [pulse(i, h - st), pulse(i, h + st)].sort((a, b) => a - b);
    if (lo < sv.min_us || hi > sv.max_us) out.push(`servo ${i}: ${h - st}° to ${h + st}° needs ${Math.round(lo)}–${Math.round(hi)} µs, outside ${sv.min_us}–${sv.max_us}: the horn stops short`);
  }
  $("#mo-cal-warn").innerHTML = out.map((w) => `<div class="warn">${esc(w)}</div>`).join("");
}
$("#mo-trim").addEventListener("input", (e) => {
  const k = e.target.dataset.pt;
  if (!k || e.target.value === "") return;
  const i = +e.target.dataset.i;
  mo.s.servos[k][i] = +e.target.value;
  e.target.closest("tr").querySelector(".mo-slope").textContent = moSlope(mo.s.servos, i);
  renderMotionWarnings();
  scheduleMotionSave();
});
$("#mo-trim").addEventListener("click", async (e) => {
  const sv = mo.s.servos;
  if (e.target.dataset.flip != null) {
    const i = +e.target.dataset.flip, c = sv.center_us[i];
    [sv.plus45_us[i], sv.minus45_us[i]] = [2 * c - sv.plus45_us[i], 2 * c - sv.minus45_us[i]];
    buildMotionForms();
    scheduleMotionSave();
  } else if (e.target.dataset.go) {
    const i = +e.target.dataset.i;
    const r = await fetch("/api/motion/raw", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ servo: i, us: sv[e.target.dataset.go][i] }) });
    const d = await r.json();
    $("#mo-cal-note").textContent = !r.ok ? d.detail : !d.link.armed ? "Switch “Drive the servos” on first (Move it)."
      : `Servo ${i} at ${d.pulse[i]} µs, the others level.`;
  }
});
function scheduleMotionSave() {
  sendPose();  // preview with the unsaved settings at once
  clearTimeout(mo.saveT);
  mo.saveT = setTimeout(async () => {
    const r = await fetch("/api/motion", { method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ geometry: mo.s.geometry, servos: mo.s.servos, car: mo.s.car }) });
    const d = await r.json();
    $("#mo-geo-err").innerHTML = r.ok ? "" : `<span class="warn">${esc(d.detail)} (not saved)</span>`;
    $("#mo-cal-note").textContent = r.ok ? "" : `${d.detail} (not saved)`;
    if (r.ok) { mo.d = d.design; renderMotionDesign(); drawMotion(); }
  }, 400);
}

async function sendPose() {
  if (!mo.s) return;
  if (mo.busy) { mo.again = true; return; }
  mo.busy = true;
  try {
    const settings = { geometry: mo.s.geometry, servos: mo.s.servos };
    // a demo playing (Centre, Demo, the tours): which, where it is and how fast, for the board's OLED
    const demo = mo.demo ? { kind: mo.demoKind, label: mo.demoLabel || "", speed: mo.demoSpeed, servos: mo.mode === "servos" } : null;
    const r = mo.mode === "servos"
      ? await fetch("/api/motion/servos", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ offsets: mo.off, guess: mo.last?.fk !== false ? mo.last?.pose : null, settings, demo }) })
      : await fetch("/api/motion/pose", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pose: mo.pose, settings, demo }) });
    const d = await r.json();
    if (r.ok) { mo.last = d; mo.link = d.link; drawMotion(); renderMotionServos(); renderMotionLink(); }
    else { $("#mo-state").className = "bad"; $("#mo-state").textContent = d.detail; }
  } catch { /* simdash restarting */ }
  mo.busy = false;
  if (mo.again) { mo.again = false; sendPose(); }
}

function renderMotionDesign() {
  const d = mo.d;
  if (!d || d.error) { $("#mo-design").innerHTML = `<dt>Problem</dt><dd class="warn">${esc(d?.error)}</dd>`; $("#mo-reach").innerHTML = ""; return; }
  const tight = d.shaft_spacing < 2 * 6 + 8;   // rough clearance: check the 1:1 drawing at this shaft_angle
  $("#mo-design").innerHTML = `<dt>Home height</dt><dd>${d.home_height} mm from the shafts to the platform joints</dd>`
    + `<dt>Rod lean at home</dt><dd>${d.rod_lean}° from vertical${d.rod_lean > 30 ? ' <span class="warn">(steep: ball joints may bind)</span>' : ""};`
    + (d.joints === "rod_end"
      ? `; rod ends: horn bolt along the servo shaft, the rod ${d.bolt_tilt_home}° off square to it at home; `
        + `platform bolt square to the rod, ${d.plat_bolt_slope}° from horizontal (blue on the 1:1 drawings)</dd>`
      : ` print the ball studs along it (blue on the 1:1 drawings)</dd>`)
    + `<dt>Horn–rod angle at home</dt><dd>${d.transmission_home}° (90° is ideal)</dd>`
    + `<dt>Shafts in a pair</dt><dd${tight ? ' class="warn"' : ""}>${d.shaft_spacing} mm apart (centre to centre)`
    + ` — check the 1:1 base drawing for body clearance at shaft_angle ${d.shaft_angle}°</dd>`
    + `<dt>Shaft height</dt><dd>${d.shaft_height} mm from the base plate to the shaft axis (servos ${d.mount === "upright" ? "upright" : "lying"}, horn swung fully down included)</dd>`
    + `<dt>Servos</dt><dd>horns at ${d.home_angle}° from horizontal at home, turning ±${d.stroke}°: `
    + `from ${d.horn_range[0]}° to ${d.horn_range[1]}° (+ = up). The pulses come from the calibration (level, ±45°)</dd>`
    + `<dt>Balls on the horns</dt><dd${d.ball_gap_min < 10 ? ' class="warn"' : ""}>`
    + (d.ball_gap > 0 ? `${d.ball_gap} mm apart in a pair at home, ${d.ball_gap_min} mm at the closest over the stroke (centre to centre)`
      : "the two horns of a pair meet somewhere in the stroke: shorter horns or a wider base angle")
    + (d.ball_gap > 0 && d.ball_gap_min < 10 ? " — check your ball links fit side by side" : "")
    + (d.horns === "in" ? "; horns point at each other: re-check +45° (up) per servo in Calibration" : "") + `</dd>`
    + `<dt>Joints in a pair</dt><dd>${d.joint_spacing} mm apart on the platform</dd>`
    + (d.envelope?.volume_cm3 == null ? "" : `<dt>Envelope volume</dt><dd>≈ ${d.envelope.volume_cm3} cm³ `
      + `the platform's centre can move in, kept level (as much as a ball ${d.envelope.volume_radius} mm in radius)</dd>`);
  drawLegSide(d);
  $("#mo-reach").innerHTML = MO_AXES.map((a) => `<tr><td>${esc(a.name.replace(/ \(.*/, ""))}</td>`
    + `<td class="r">−${d.reach[a.k][0]} ${a.unit}</td><td class="r">+${d.reach[a.k][1]} ${a.unit}</td></tr>`).join("");
}

// servo 0 seen along its shaft: home and both ends of pure heave. The red wedges are where the rod may not
// go (within the horn–rod limit of the horn's own line, straight on or folded back); the angle marked at
// each horn ball is the horn–rod angle (0 = rod continuing the horn, 90 = ideal, 180 = folded back)
function drawLegSide(d) {
  const svg = $("#mo-leg"), legs = d.leg_side || [], g = mo.s.geometry;
  if (!svg || !legs.length) return;
  const W = svg.clientWidth || 520, Hh = svg.clientHeight || 380, a = g.horn, hm = g.home_angle ?? 0, st = g.stroke;
  const tmin = g.transmission_min_deg ?? 0, rad = Math.PI / 180;
  const COL = { low: "var(--s-throttle)", home: "var(--text-2)", high: "var(--s-brake)" };
  const all = [[0, 0], [-a, 0], [a, 0], [0, a]].concat(...legs.map((l) => [l.A, l.P]));
  const xs = all.map((p) => p[0]), ys = all.map((p) => p[1]);
  const x0 = Math.min(...xs) - 30, x1 = Math.max(...xs) + 120, y0 = Math.min(...ys) - 30, y1 = Math.max(...ys) + 10;
  const k = Math.min(W / (x1 - x0), Hh / (y1 - y0));
  const ox = (W - k * (x1 - x0)) / 2 - k * x0, oy = (Hh + k * (y1 - y0)) / 2 + k * y0;
  const X = (p) => (ox + k * p[0]).toFixed(1), Y = (p) => (oy - k * p[1]).toFixed(1);
  const ln = (p, q, cls, col) => `<line class="${cls}" x1="${X(p)}" y1="${Y(p)}" x2="${X(q)}" y2="${Y(q)}"${col ? ` stroke="${col}"` : ""}/>`;
  const at = (c, r, deg) => [c[0] + r * Math.cos(deg * rad), c[1] + r * Math.sin(deg * rad)];
  // arc from direction d1 to d2 (degrees, counter-clockwise, the short way)
  const arc = (c, r, d1, d2) => {
    let s = ((d2 - d1) % 360 + 540) % 360 - 180;
    const p1 = at(c, r, d1), p2 = at(c, r, d1 + s);
    return `M${X(p1)},${Y(p1)} A${(k * r).toFixed(1)},${(k * r).toFixed(1)} 0 0 ${s > 0 ? 0 : 1} ${X(p2)},${Y(p2)}`;
  };
  const sector = (c, r, d1, d2) => { const p = arc(c, r, d1, d2); return `<path class="no-go" d="M${X(c)},${Y(c)} L${p.slice(1)} Z"/>`; };
  const out = [ln([x0, 0], [x1, 0], "grid")];
  // the horn's travel: home ± stroke
  const s1 = at([0, 0], a, hm - st), s2 = at([0, 0], a, hm + st);
  out.push(`<path class="stroke-arc" d="M${X(s1)},${Y(s1)} A${(k * a).toFixed(1)},${(k * a).toFixed(1)} 0 0 0 ${X(s2)},${Y(s2)}"/>`);
  // the horn at each end of its stroke (ghost), labelled with its angle: where it would be if only the stroke stopped it
  [hm - st, hm + st].forEach((dg) => {
    const e = at([0, 0], a, dg), t = at([0, 0], a + 7, dg);
    out.push(ln([0, 0], e, "stroke-end"), `<text class="stroke-lbl" x="${X(t)}" y="${Y(t)}" text-anchor="middle" dominant-baseline="middle">${Math.round(dg)}°</text>`);
  });
  const order = ["home", "low", "high"], labels = [];
  legs.slice().sort((p, q) => order.indexOf(p.name) - order.indexOf(q.name)).forEach((l) => {
    const c = COL[l.name], A = l.A, P = l.P, hd = l.alpha, rd = Math.atan2(P[1] - A[1], P[0] - A[0]) / rad;
    const grp = [];
    // the wedge this end runs towards: straight on when the angle closes (< 90), folded back when it opens
    if (tmin > 0 && l.name !== "home")
      grp.push(l.trans < 90 ? sector(A, 22, hd - tmin, hd + tmin) : sector(A, 22, hd + 180 - tmin, hd + 180 + tmin));
    grp.push(ln(A, at(A, 16, hd), "ext", c), `<path class="ang" stroke="${c}" d="${arc(A, 10, hd, rd)}"/>`);
    grp.push(ln([P[0] - 10, P[1]], [P[0] + 10, P[1]], "lvl", c), ln(A, P, "rod", c), ln([0, 0], A, "horn", c));
    grp.push(`<circle cx="${X(A)}" cy="${Y(A)}" r="3" fill="${c}"/><circle cx="${X(P)}" cy="${Y(P)}" r="3" fill="${c}"/>`);
    const mid = at(A, 15, (hd + rd) / 2 + (Math.abs(rd - hd) > 180 ? 180 : 0));
    grp.push(`<text x="${X(mid)}" y="${Y(mid)}" fill="${c}" text-anchor="middle" dominant-baseline="middle">${Math.round(l.trans)}°</text>`);
    labels.push({ y: +Y(P), x: +X([P[0] + 10, 0]) + 5, c, html: `${l.name === "home" ? `home, horn ${Math.round(l.alpha)}°` : `${l.z > 0 ? "+" : "−"}${Math.abs(l.z)} mm, horn ${Math.round(l.alpha)}° — `
      + (!l.why ? "" : /stroke/.test(l.why) ? "stroke end" : /in line/.test(l.why) ? "horn–rod limit" : /swivels|tilts/.test(l.why) ? "ball joint" : "out of reach")}` });
    out.push(`<g${l.name === "home" ? ' class="home"' : ""}>${grp.join("")}</g>`);
  });
  // pose labels at their joint heights, pushed apart when two heights are close
  labels.sort((p, q) => p.y - q.y).forEach((l, i, arr) => { if (i) l.y = Math.max(l.y, arr[i - 1].y + 14); });
  labels.forEach((l) => out.push(`<text x="${l.x.toFixed(1)}" y="${l.y.toFixed(1)}" fill="${l.c}" dominant-baseline="middle">${l.html}</text>`));
  // dimension: shaft centre to the platform joint at home (true length; the drawing keeps it)
  const hl = legs.find((l) => l.name === "home"), f1 = (v) => (+v).toFixed(1);
  if (hl?.shaft_joint != null) {
    const P = hl.P, ang = Math.atan2(P[1], P[0]) / rad, off = 9;
    // on the side away from the horn ball, clear of the rods
    const nrm = ang + (P[0] * hl.A[1] - P[1] * hl.A[0] > 0 ? -90 : 90);
    const p0 = at([0, 0], off, nrm), p1 = at(P, off, nrm), m = at([P[0] * 0.35, P[1] * 0.35], off + 6, nrm);
    let rot = -ang; if (rot < -90) rot += 180; if (rot > 90) rot -= 180;
    out.push(ln([0, 0], p0, "dim-ext"), ln(P, p1, "dim-ext"),
      `<line class="dim" x1="${X(p0)}" y1="${Y(p0)}" x2="${X(p1)}" y2="${Y(p1)}" marker-start="url(#mo-dim-a)" marker-end="url(#mo-dim-a)"/>`,
      `<text class="dim-lbl" x="${X(m)}" y="${Y(m)}" text-anchor="middle" dominant-baseline="middle" transform="rotate(${rot.toFixed(1)} ${X(m)} ${Y(m)})">${f1(hl.shaft_joint)} mm</text>`);
    // horizontal: from the shaft to the joint, below the shaft (above it the other poses' joints sit in the way)
    const hy = -14, q0 = [0, hy], q1 = [P[0], hy];
    out.push(ln([0, 0], [0, hy - 3], "dim-ext"), ln(P, [P[0], hy - 3], "dim-ext"),
      `<line class="dim" x1="${X(q0)}" y1="${Y(q0)}" x2="${X(q1)}" y2="${Y(q1)}" marker-start="url(#mo-dim-a)" marker-end="url(#mo-dim-a)"/>`,
      `<text class="dim-lbl" x="${X([P[0] / 2, 0])}" y="${(+Y(q0) + 13).toFixed(1)}" text-anchor="middle">${f1(hl.horiz)} mm</text>`);
    // vertical: from the shaft's height to the joint, on the joint's outer side
    const sx = P[0] >= 0 ? 1 : -1, vx = P[0] + sx * 12, v0 = [vx, 0], v1 = [vx, P[1]], vm = [vx + sx * 4, P[1] / 2];
    out.push(ln([0, 0], [vx + sx * 3, 0], "dim-ext"), ln(P, [vx + sx * 3, P[1]], "dim-ext"),
      `<line class="dim" x1="${X(v0)}" y1="${Y(v0)}" x2="${X(v1)}" y2="${Y(v1)}" marker-start="url(#mo-dim-a)" marker-end="url(#mo-dim-a)"/>`,
      `<text class="dim-lbl" x="${X(vm)}" y="${Y(vm)}" text-anchor="middle" transform="rotate(-90 ${X(vm)} ${Y(vm)})">${f1(hl.rise)} mm</text>`);
  }
  out.push(`<circle class="shaft" cx="${X([0, 0])}" cy="${Y([0, 0])}" r="4"/>`);
  out.unshift(`<defs><marker id="mo-dim-a" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">`
    + `<path d="M0,1 L9,5 L0,9" fill="none" stroke="var(--text-2)" stroke-width="1.5"/></marker></defs>`);
  svg.setAttribute("viewBox", `0 0 ${W} ${Hh}`);
  svg.innerHTML = out.join("");
  const say = (l) => `<b style="color:${COL[l.name]}">${l.name === "low" ? "Lowest" : "Highest"} (${l.z > 0 ? "+" : "−"}${Math.abs(l.z)} mm)</b>: `
    + `horn at ${l.alpha}°, horn–rod ${l.trans}°. Limit: ${esc(l.why ? l.why.replace(/^servo \d+:? ?/, "") : "—")}`;
  $("#mo-leg-txt").innerHTML = legs.filter((l) => l.name !== "home").map(say).join("<br>")
    + `<br>Seen along servo 0's shaft (all legs do the same in heave). Dotted arc and faint horns: the stroke ends (home ± stroke); a pose that stops before them was stopped by another limit. The angle at each horn ball is `
    + `the horn–rod angle, from the horn's line (dotted) to the rod: 0° = straight on, 90° = ideal, 180° = folded back. `
    + (tmin > 0 ? `Red wedge at each end: where the rod may not go, within ${tmin}° of straight on or of folded back, whichever that end heads for. ` : `Horn–rod limit is 0: no wedge, only the stroke stops it. `)
    + `The rod also leans sideways out of this plane; it is drawn turned into it so its length and angle read true.`
    + (hl?.shaft_joint != null ? `<br>Shaft centre to platform joint at home: <b>${f1(hl.shaft_joint)} mm</b> (true 3D distance; `
      + `vertical ${f1(hl.rise)} mm, horizontal ${f1(hl.horiz)} mm). In the real platform that horizontal ${f1(hl.horiz)} mm runs `
      + `${hl.along_shaft >= hl.horiz - 0.1 ? "entirely" : `${f1(hl.along_shaft)} mm`} along the shaft axis; this view turns it into the drawing.` : "");
}

function renderMotionServos() {
  // the bar: the stroke, home in the middle; the angle is from horizontal, then from home
  const d = mo.last, h = mo.s.geometry.home_angle ?? 0, st = mo.s.geometry.stroke;
  $("#mo-servos").innerHTML = d.alpha.map((a, i) => {
    const bad = a == null || Math.abs(a - h) > st, f = a == null ? 0 : clamp((a - h) / st, -1, 1);
    const l = 50 + Math.min(0, f) * 50, w = Math.abs(f) * 50;
    const txt = a == null ? "out of reach" : `${a.toFixed(1)}°` + (h ? ` <span class="muted">(${a - h >= 0 ? "+" : "−"}${Math.abs(a - h).toFixed(1)})</span>` : "");
    return `<tr><td>${i}</td><td class="r">${txt}</td>`
      + `<td style="width:40%"><div class="mo-bar${bad ? " bad" : ""}"><i style="left:${l}%;width:${w}%"></i></div></td>`
      + `<td class="r">${d.pulse[i]} µs</td></tr>`;
  }).join("");
  $("#mo-state").className = d.ok ? "ok" : "bad";
  $("#mo-state").textContent = d.ok ? "pose reachable" : `held: ${d.why || "out of reach"}`;
}

function renderMotionLink() {
  const l = mo.link || {};
  document.querySelectorAll("#mo-arm button").forEach((b) => b.classList.toggle("on", (b.dataset.on === "1") === !!l.armed));
  $("#mo-link").innerHTML = l.error ? `<span style="color:var(--critical)">${esc(l.error)}</span>`
    : l.connected ? `${esc(l.port)} · ${esc(l.firmware || "no answer from the firmware")}`
    : l.port ? `pyboard on ${esc(l.port)}` : "pyboard not plugged in";
}
$("#mo-arm").onclick = async (e) => {
  if (!e.target.dataset.on) return;
  const r = await fetch("/api/motion/arm", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ on: e.target.dataset.on === "1" }) });
  const d = await r.json();
  // refused: no valid hello from the firmware (board in the REPL, main.py crashed, another board)
  mo.link = r.ok ? d : { ...(mo.link || {}), armed: false, error: `Not armed: ${d.detail}` };
  renderMotionLink();
  if (mo.link.armed) sendPose();
};

// back home (every axis, or every servo offset, to 0): an eased glide, MO_CENTRE_MS at 1×, the demo speed
// slider scaling it like the demos
const MO_CENTRE_MS = 1000;
$("#mo-center").onclick = () => {
  stopMotionDemo();
  const pose0 = { ...mo.pose }, off0 = [...mo.off], clock = moDemoClock();
  mo.demoKind = "centre";
  mo.demo = setInterval(() => {
    const f = Math.min(1, clock() / MO_CENTRE_MS), k = 1 - (1 - Math.cos(Math.PI * f)) / 2;
    mo.demoLabel = f >= 1 ? "home" : `to home ${Math.round(100 * f)} %`;
    for (const a of MO_AXES) mo.pose[a.k] = +(pose0[a.k] * k).toFixed(2);
    mo.off = off0.map((v) => +(v * k).toFixed(2));
    document.querySelectorAll("#mo-axes input").forEach((el) => (el.value = mo.mode === "servos" ? mo.off[+el.dataset.k.slice(1)] : mo.pose[el.dataset.k]));
    sendPose();
    if (f >= 1) stopMotionDemo();
  }, 33);
};
// the demos' speed (the slider above their buttons, kept in the browser) and their own clock: real time scaled
// by it, accumulated, so a change while one plays carries on from where it is instead of jumping
mo.demoSpeed = +pref.get("moDemoSpeed", 1) || 1;
$("#mo-demo-speed").value = mo.demoSpeed;
const moSpeedLabel = () => ($("#mo-demo-speed-v").textContent = `${mo.demoSpeed.toFixed(2).replace(/\.?0+$/, "")}×`);
moSpeedLabel();
$("#mo-demo-speed").addEventListener("input", (e) => { mo.demoSpeed = +e.target.value; moSpeedLabel(); });
$("#mo-demo-speed").addEventListener("change", () => pref.set("moDemoSpeed", mo.demoSpeed));
function moDemoClock() {
  let last = performance.now(), t = 0;
  return () => { const now = performance.now(); t += (now - last) * mo.demoSpeed; last = now; return t; };
}
// each axis in turn, a smooth swing to 70 % of its reach and back
$("#mo-demo").onclick = () => {
  const was = mo.demo && mo.demoKind;
  stopMotionDemo();
  if (was === "axes") return;
  mo.demoKind = "axes";
  const clock = moDemoClock(), per = 3000;
  $("#mo-demo").textContent = "Stop";
  mo.demo = setInterval(() => {
    const t = clock();
    if (mo.mode === "servos") {   // each servo in turn, a swing to half its stroke and back
      const i = Math.floor(t / per) % 6, s = Math.sin(2 * Math.PI * (t % per) / per);
      mo.demoLabel = `servo ${i}`;
      mo.off = mo.off.map((_, k) => (k === i ? +(0.5 * s * mo.s.geometry.stroke).toFixed(2) : 0));
      document.querySelectorAll("#mo-axes input").forEach((el) => (el.value = mo.off[+el.dataset.k.slice(1)]));
      sendPose();
      return;
    }
    const i = Math.floor(t / per) % MO_AXES.length, a = MO_AXES[i];
    mo.demoLabel = a.name.split(" ")[0].toLowerCase();   // surge, sway, heave, roll, pitch, yaw
    const reach = mo.d?.reach?.[a.k] || [a.max / 2, a.max / 2];
    const s = Math.sin(2 * Math.PI * (t % per) / per);
    for (const b of MO_AXES) mo.pose[b.k] = 0;
    mo.pose[a.k] = +(0.7 * s * (s < 0 ? reach[0] : reach[1])).toFixed(2);
    document.querySelectorAll("#mo-axes input").forEach((el) => (el.value = mo.pose[el.dataset.k]));
    sendPose();
  }, 33);
};
function stopMotionDemo() {
  if (!mo.demo) return;
  clearInterval(mo.demo); mo.demo = null; mo.envTarget = null;
  $("#mo-demo").textContent = "Demo";
  for (const [k, sel] of Object.entries(MO_TOURS)) $(sel).textContent = MO_TOUR_NAMES[k];
}
// the envelope's radius (motion.envelope) in any direction, read between its sampled points (bilinear)
function moEnvR(env, el, az) {
  const { lat, lon, r } = env;
  const fi = (el + 90) / 180 * (lat - 1), i = Math.min(Math.floor(fi), lat - 2), ti = fi - i;
  const fj = (((az % 360) + 360) % 360) / 360 * lon, j = Math.floor(fj) % lon, tj = fj - Math.floor(fj), j2 = (j + 1) % lon;
  const lo = r[i][j] * (1 - tj) + r[i][j2] * tj, hi = r[i + 1][j] * (1 - tj) + r[i + 1][j2] * tj;
  return lo * (1 - ti) + hi * ti;
}
// a spiral over the envelope, bottom to top: one turn per ring of samples, 93 % of the way out (read between
// the samples, the edge can sit a little inside them). [x, y, z] from home, with the distance along it (mm)
function moEnvSpiral(env) {
  const turns = env.lat - 1, N = turns * 72, rad = Math.PI / 180, pts = [];
  let len = 0;
  for (let k = 0; k <= N; k++) {
    const el = -90 + 180 * k / N, az = 360 * turns * k / N, r = 0.93 * moEnvR(env, el, az);
    const p = [r * Math.cos(el * rad) * Math.cos(az * rad), r * Math.cos(el * rad) * Math.sin(az * rad), r * Math.sin(el * rad)];
    if (pts.length) len += Math.hypot(...p.map((v, j) => v - pts[pts.length - 1].p[j]));
    pts.push({ p, len });
  }
  return pts;
}
// two demos over the envelope, each a timeline of segments that loops (from where the platform is, an eased
// move to where the loop starts). "env": a spiral up the envelope's surface and back down at a steady speed,
// kept level. "rot": motion.tilt_tour, worked out by simdash for the saved geometry: the platform glides
// through the stations (home, halfway to each axis' reach) without stopping while it rolls, pitches and yaws
// all at once, as far as it can at every moment. Where it is (its translation) is marked on the 3D view
const MO_TOURS = { env: "#mo-env-tour", rot: "#mo-rot-tour" };
const MO_TOUR_NAMES = { env: "Envelope tour", rot: "Tilt tour" };
async function moTour(kind) {
  const was = mo.demo && mo.demoKind;
  stopMotionDemo();
  if (was === kind || !mo.d?.envelope) return;
  const btn = $(MO_TOURS[kind]);
  let tour = null;
  if (kind === "rot") {
    btn.textContent = "Working it out…";
    const r = await fetch("/api/motion/tilt-tour"), d = await r.json();
    btn.textContent = MO_TOUR_NAMES.rot;
    if (!r.ok) { $("#mo-state").className = "bad"; $("#mo-state").textContent = d.detail; return; }
    if (mo.demo) return;   // something else started meanwhile
    tour = d;
  }
  if (mo.mode !== "pose") $('#mo-mode button[data-m="pose"]').click();
  mo.demoKind = kind;
  const SPEED = 25, MOVE = 1200;   // mm/s along the spiral; ms for the move in
  const ease = (f) => (1 - Math.cos(Math.PI * f)) / 2;
  const pose = (p, rot = {}) => ({ x: p[0], y: p[1], z: p[2], roll: 0, pitch: 0, yaw: 0, ...rot });
  const now = { ...mo.pose };
  const intro = (to, label) => ({ ms: MOVE, label, at: (f) => {   // every axis, so it also levels a tilt
    const w = ease(f);
    return Object.fromEntries(MO_AXES.map((a) => [a.k, now[a.k] + (to[a.k] - now[a.k]) * w]));
  } });
  const segs = [];
  if (kind === "env") {
    const path = moEnvSpiral(mo.d.envelope), total = path[path.length - 1].len;
    let k = 0;
    const along = (dist) => {   // the point that far along the spiral
      while (k > 0 && path[k].len > dist) k--;
      while (k < path.length - 2 && path[k + 1].len < dist) k++;
      const a = path[k], b = path[k + 1], f = (dist - a.len) / ((b.len - a.len) || 1);
      return a.p.map((v, j) => v + (b.p[j] - v) * f);
    };
    segs.push(intro(pose(path[0].p), "to the bottom"));
    segs.push({ ms: total / SPEED * 1000, label: (f) => `↑ ${Math.round(100 * f)} %`, at: (f) => pose(along(f * total)) });
    segs.push({ ms: total / SPEED * 1000, label: (f) => `↓ ${Math.round(100 * (1 - f))} %`, at: (f) => pose(along((1 - f) * total)) });
  } else {
    const P = tour.poses, n = P.length, marks = tour.marks;
    const sample = (x) => {   // between two samples, the loop's end running into its start
      const i = Math.floor(x) % n, j = (i + 1) % n, u = x - Math.floor(x);
      return Object.fromEntries(MO_AXES.map((a, c) => [a.k, P[i][c] + (P[j][c] - P[i][c]) * u]));
    };
    segs.push(intro(sample(0), `to ${marks[0][1]}`));
    segs.push({ ms: n / tour.hz * 1000, at: (f) => sample(f * n), label: (f) => {
      const x = f * n, m = marks.findLastIndex(([k]) => k <= x);
      return `${marks[m][1]} → ${marks[(m + 1) % marks.length][1]}`;
    } });
  }
  const loopMs = segs.slice(1).reduce((s, g) => s + g.ms, 0), introMs = segs[0].ms;
  const clock = moDemoClock();
  mo.demo = setInterval(() => {
    let t = clock(), i = 0;
    if (t >= introMs) { t = (t - introMs) % loopMs; i = 1; }
    while (i < segs.length - 1 && t >= segs[i].ms) t -= segs[i++].ms;
    const g = segs[i], f = Math.min(1, t / g.ms), p = g.at(f);
    mo.envTarget = [p.x, p.y, p.z];
    for (const a of MO_AXES) mo.pose[a.k] = +p[a.k].toFixed(2);
    document.querySelectorAll("#mo-axes input").forEach((el) => (el.value = mo.pose[el.dataset.k]));
    mo.demoLabel = typeof g.label === "function" ? g.label(f) : g.label;
    btn.textContent = `Stop (${mo.demoLabel})`;
    sendPose();
  }, 33);
}
$("#mo-env-tour").onclick = () => moTour("env");
$("#mo-rot-tour").onclick = () => moTour("rot");

// rotation like motion.rotation(): roll + leans right, pitch + nose up, yaw + nose left
function moRot(p) {
  const r = p.roll * Math.PI / 180, q = -p.pitch * Math.PI / 180, y = p.yaw * Math.PI / 180;
  const [cr, sr, cp, sp, cy, sy] = [Math.cos(r), Math.sin(r), Math.cos(q), Math.sin(q), Math.cos(y), Math.sin(y)];
  return [[cy * cp, cy * sp * sr - sy * cr, cy * sp * cr + sy * sr], [sy * cp, sy * sp * sr + cy * cr, sy * sp * cr - cy * sr], [-sp, cp * sr, cp * cr]];
}
// The car on the platform, a low-poly model in its own frame (x to the nose, y to the left, z up from the
// platform at z0), sized by the car settings: one of MO_CARS (the pick is only a look,
// kept in the browser). Each face: p (points), cls, c (the centre of its part, to tell outward from inward),
// lift (drawn a hair nearer than its depth), side (wheels: +1 left, -1 right), ref (a detail lying on a face:
// the points of that face, so the detail sorts with it and is drawn just after it)
const MO_CARS = { coupe: "Coupé", gt3: "GT3", f1: "F1", kart: "Kart", truck: "Trophy truck", mini: "MINI", box: "Box" };
const MO_CAR_COLOUR = { coupe: null, gt3: "var(--s-spin)", f1: "var(--s-brake)", kart: "var(--s-throttle)",
  truck: "#d9a21b", mini: "#1f5c3d", box: null };
function moCarFaces(car, z0, model = "coupe") {
  const L = car.length * (model === "mini" ? 0.82 : 1), Wd = car.width, H = car.height;   // a MINI is stubby
  const faces = [];
  const quad = (p, cls, c, lift, side = 0, ref = null) => faces.push({ p, cls, c, lift, side, ref });
  const centre = (pts) => pts.reduce((s, q) => s.map((v, j) => v + q[j] / pts.length), [0, 0, 0]);
  // a box from x0..x1, y0..y1, za..zb
  const box = (x0, x1, y0, y1, za, zb, cls) => {
    const c = [(x0 + x1) / 2, (y0 + y1) / 2, (za + zb) / 2];
    quad([[x0, y0, za], [x1, y0, za], [x1, y1, za], [x0, y1, za]], cls, c);
    quad([[x0, y0, zb], [x0, y1, zb], [x1, y1, zb], [x1, y0, zb]], cls, c);
    quad([[x0, y0, za], [x0, y0, zb], [x1, y0, zb], [x1, y0, za]], cls, c);
    quad([[x0, y1, za], [x1, y1, za], [x1, y1, zb], [x0, y1, zb]], cls, c);
    quad([[x0, y0, za], [x0, y1, za], [x0, y1, zb], [x0, y0, zb]], cls, c);
    quad([[x1, y0, za], [x1, y0, zb], [x1, y1, zb], [x1, y1, za]], cls, c);
  };
  // a body lofted through cross-sections [x, half width, bottom, top] (x as a fraction of the length), nose first
  const loft = (sections, cls = "car") => {
    const S = sections.map(([fx, hw, zb, zt]) => ({ x: fx * L, hw, zb, zt }));
    const c = centre(S.map((s) => [s.x, 0, (s.zb + s.zt) / 2]));
    for (let i = 0; i < S.length - 1; i++) {
      const a = S[i], b = S[i + 1];
      quad([[a.x, a.hw, a.zt], [a.x, -a.hw, a.zt], [b.x, -b.hw, b.zt], [b.x, b.hw, b.zt]], cls, c);
      quad([[a.x, a.hw, a.zb], [b.x, b.hw, b.zb], [b.x, -b.hw, b.zb], [a.x, -a.hw, a.zb]], cls, c);
      quad([[a.x, a.hw, a.zb], [a.x, a.hw, a.zt], [b.x, b.hw, b.zt], [b.x, b.hw, b.zb]], cls, c);
      quad([[a.x, -a.hw, a.zb], [b.x, -b.hw, b.zb], [b.x, -b.hw, b.zt], [a.x, -a.hw, a.zt]], cls, c);
    }
    for (const s of [S[0], S[S.length - 1]]) quad([[s.x, s.hw, s.zb], [s.x, -s.hw, s.zb], [s.x, -s.hw, s.zt], [s.x, s.hw, s.zt]], cls, c);
    return { S, c };
  };
  // head and tail lights on the end caps of a lofted body
  const capOf = (s) => [[s.x, s.hw, s.zb], [s.x, -s.hw, s.zb], [s.x, -s.hw, s.zt], [s.x, s.hw, s.zt]];
  const lamps = ({ S, c }, tail = true) => {
    const lamp = (s, side, cls) => {
      const y0 = side * s.hw * 0.45, y1 = side * s.hw * 0.85, za = s.zb + (s.zt - s.zb) * 0.45, zb = s.zb + (s.zt - s.zb) * 0.8;
      quad([[s.x, y0, za], [s.x, y1, za], [s.x, y1, zb], [s.x, y0, zb]], cls, c, 0.01, 0, capOf(s));
    };
    for (const side of [1, -1]) { lamp(S[0], side, "car-head"); if (tail) lamp(S[S.length - 1], side, "car-tail"); }
  };
  // a cabin standing on the body's top line: windscreen, roof, rear window, side windows
  const cabin = ({ S }, fx, rf, rb, rx, bw, tw, zr, roof = "car") => {
    const ztAt = (x) => { for (let i = 0; i < S.length - 1; i++) { const a = S[i], b = S[i + 1];
      if (x <= a.x && x >= b.x) return a.zt + (b.zt - a.zt) * (a.x - x) / (a.x - b.x); } return S[1].zt; };
    [fx, rx, rf, rb] = [fx * L, rx * L, rf * L, rb * L];
    const zf = ztAt(fx), zb = ztAt(rx), c = [(fx + rx) / 2, 0, (zf + zr) / 2];
    quad([[fx, bw, zf], [fx, -bw, zf], [rf, -tw, zr], [rf, tw, zr]], "car-glass", c);
    quad([[rf, tw, zr], [rf, -tw, zr], [rb, -tw, zr], [rb, tw, zr]], roof, c);
    quad([[rb, tw, zr], [rb, -tw, zr], [rx, -bw, zb], [rx, bw, zb]], "car-glass", c);
    quad([[fx, bw, zf], [rf, tw, zr], [rb, tw, zr], [rx, bw, zb]], "car-glass", c);
    quad([[fx, -bw, zf], [rx, -bw, zb], [rb, -tw, zr], [rf, -tw, zr]], "car-glass", c);
  };
  // a wheel: a ten-sided drum standing on the platform, a hub on the outside
  const wheel = (wx, yc, r, th) => {
    const N = 10, side = Math.sign(yc), c = [wx, yc, z0 + r];
    const ring = (y, rr) => Array.from({ length: N }, (_, k) => [wx + rr * Math.cos(2 * Math.PI * k / N), y, c[2] + rr * Math.sin(2 * Math.PI * k / N)]);
    const out = ring(yc + side * th / 2, r), inn = ring(yc - side * th / 2, r);
    quad(out, "car-wheel", c, 0, side);
    quad(ring(yc + side * th / 2, r * 0.45), "car-hub", c, 0.5, side);
    quad(inn, "car-wheel", c, 0, side);
    for (let k = 0; k < N; k++) quad([out[k], out[(k + 1) % N], inn[(k + 1) % N], inn[k]], "car-wheel", c, 0, side);
  };
  const four = (xf, xr, y, rf, rr, thf, thr) => { for (const s of [1, -1]) { wheel(xf, s * y, rf, thf); wheel(xr, s * y, rr, thr); } };

  if (model === "gt3") {                     // low and wide: splitter, flat cabin set back, big rear wing
    const r = Math.min(0.26 * H, 0.12 * L);
    const body = loft([[0.5, 0.42 * Wd, z0 + 0.35 * r, z0 + 0.24 * H], [0.36, 0.49 * Wd, z0 + 0.3 * r, z0 + 0.44 * H],
                       [-0.38, 0.5 * Wd, z0 + 0.3 * r, z0 + 0.5 * H], [-0.5, 0.47 * Wd, z0 + 0.35 * r, z0 + 0.48 * H]]);
    lamps(body);
    cabin(body, 0.12, -0.04, -0.2, -0.34, 0.40 * Wd, 0.30 * Wd, z0 + 0.8 * H);
    box(0.5 * L, 0.55 * L, -0.45 * Wd, 0.45 * Wd, z0 + 0.25 * r, z0 + 0.25 * r + 1.2, "car-dark");     // splitter
    for (const s of [1, -1]) box(-0.53 * L, -0.40 * L, s * 0.41 * Wd, s * 0.43 * Wd, z0 + 0.46 * H, z0 + H, "car-dark");
    box(-0.53 * L, -0.43 * L, -0.43 * Wd, 0.43 * Wd, z0 + 0.92 * H, z0 + 0.92 * H + 2, "car-dark"); // wing
    four(0.31 * L, -0.31 * L, 0.45 * Wd, r, r, 0.2 * Wd, 0.2 * Wd);
  } else if (model === "f1") {               // open wheels: needle nose, side pods, airbox, two wings, a helmet
    const r = Math.min(0.3 * H, 0.1 * L);
    loft([[0.5, 0.05 * Wd, z0 + 0.5 * r, z0 + 0.62 * r], [0.3, 0.1 * Wd, z0 + 0.45 * r, z0 + r],
          [0.08, 0.16 * Wd, z0 + 0.4 * r, z0 + 1.25 * r], [-0.25, 0.14 * Wd, z0 + 0.4 * r, z0 + 1.2 * r],
          [-0.45, 0.07 * Wd, z0 + 0.5 * r, z0 + 0.95 * r]]);
    loft([[0.06, 0.34 * Wd, z0 + 0.4 * r, z0 + r], [-0.12, 0.34 * Wd, z0 + 0.4 * r, z0 + 0.95 * r],
          [-0.32, 0.16 * Wd, z0 + 0.45 * r, z0 + 0.8 * r]]);
    loft([[-0.12, 0.07 * Wd, z0 + 1.2 * r, z0 + 1.75 * r], [-0.42, 0.03 * Wd, z0 + 0.95 * r, z0 + 1.1 * r]]);  // airbox
    box(-0.12 * L, -0.05 * L, -0.05 * Wd, 0.05 * Wd, z0 + 1.2 * r, z0 + 1.6 * r, "car-helmet");
    box(0.43 * L, 0.53 * L, -0.48 * Wd, 0.48 * Wd, z0 + 0.15 * r, z0 + 0.27 * r, "car-dark");         // front wing
    for (const s of [1, -1]) box(0.43 * L, 0.53 * L, s * 0.47 * Wd, s * 0.49 * Wd, z0 + 0.15 * r, z0 + 0.6 * r, "car-dark");
    box(-0.54 * L, -0.46 * L, -0.36 * Wd, 0.36 * Wd, z0 + 1.9 * r, z0 + 2.05 * r, "car-dark");        // rear wing
    for (const s of [1, -1]) box(-0.55 * L, -0.45 * L, s * 0.35 * Wd, s * 0.37 * Wd, z0 + 0.9 * r, z0 + 2.1 * r, "car-dark");
    wheel(0.30 * L, 0.40 * Wd, r, 0.14 * Wd); wheel(0.30 * L, -0.40 * Wd, r, 0.14 * Wd);
    wheel(-0.33 * L, 0.40 * Wd, 1.05 * r, 0.18 * Wd); wheel(-0.33 * L, -0.40 * Wd, 1.05 * r, 0.18 * Wd);
  } else if (model === "kart") {             // a frame on four small wheels, side pods, seat, driver, engine
    const r = Math.min(0.18 * H, 0.07 * L), fz = z0 + 0.5 * r;
    box(-0.42 * L, 0.40 * L, -0.30 * Wd, 0.30 * Wd, fz, fz + 2, "car-dark");                            // frame
    loft([[0.5, 0.30 * Wd, z0 + 0.45 * r, z0 + 0.75 * r], [0.38, 0.32 * Wd, z0 + 0.5 * r, z0 + 1.2 * r]]);    // nose
    box(0.20 * L, 0.24 * L, -0.12 * Wd, 0.12 * Wd, z0 + 0.6 * r, z0 + 2.2 * r, "car");                  // front panel
    for (const s of [1, -1]) box(-0.22 * L, 0.10 * L, s * 0.30 * Wd, s * 0.46 * Wd, fz, z0 + 1.1 * r, "car");   // side pods
    box(-0.44 * L, -0.48 * L, -0.42 * Wd, 0.42 * Wd, z0 + 0.6 * r, z0 + r, "car");                      // rear bumper
    box(-0.34 * L, -0.20 * L, -0.40 * Wd, -0.18 * Wd, z0 + 0.8 * r, z0 + 2.4 * r, "car-dark");         // engine
    box(-0.20 * L, -0.16 * L, -0.12 * Wd, 0.12 * Wd, fz, z0 + 3 * r, "car-dark");                      // seat back
    box(0.04 * L, 0.06 * L, -0.07 * Wd, 0.07 * Wd, z0 + 2.4 * r, z0 + 2.9 * r, "car-dark");           // steering wheel
    box(-0.16 * L, -0.04 * L, -0.11 * Wd, 0.11 * Wd, z0 + 1.4 * r, z0 + 3.6 * r, "car-suit");          // driver
    box(-0.13 * L, -0.03 * L, -0.07 * Wd, 0.07 * Wd, z0 + 3.6 * r, z0 + 4.7 * r, "car-helmet");
    four(0.32 * L, -0.32 * L, 0.43 * Wd, 0.9 * r, r, 0.12 * Wd, 0.2 * Wd);
  } else if (model === "truck") {            // trophy truck: huge wheels, body high above them, cab, open bed
    const r = Math.min(0.3 * H, 0.13 * L), zb = z0 + 1.05 * r, zt = z0 + 0.64 * H;
    const body = loft([[0.5, 0.36 * Wd, z0 + 1.25 * r, z0 + 0.5 * H], [0.36, 0.46 * Wd, zb, z0 + 0.62 * H],
                       [0.05, 0.46 * Wd, zb, zt], [-0.16, 0.46 * Wd, zb, zt]]);
    lamps(body, false);                                                                                // headlights (the bed has the tail lights)
    cabin(body, 0.04, -0.01, -0.12, -0.16, 0.44 * Wd, 0.40 * Wd, z0 + H);
    box(-0.5 * L, -0.16 * L, -0.46 * Wd, 0.46 * Wd, zb, zb + 2, "car");                                // bed floor
    for (const s of [1, -1]) box(-0.5 * L, -0.16 * L, s * 0.43 * Wd, s * 0.46 * Wd, zb, zt, "car");      // bed sides
    box(-0.5 * L, -0.48 * L, -0.43 * Wd, 0.43 * Wd, zb, zt, "car");                                    // tailgate
    const gate = [[-0.5 * L, -0.43 * Wd, zb], [-0.5 * L, 0.43 * Wd, zb], [-0.5 * L, 0.43 * Wd, zt], [-0.5 * L, -0.43 * Wd, zt]];
    for (const s of [-0.3, 0.3]) quad([[-0.5 * L - 0.1, s * Wd - 4, zt - 7], [-0.5 * L - 0.1, s * Wd + 4, zt - 7],
      [-0.5 * L - 0.1, s * Wd + 4, zt - 3], [-0.5 * L - 0.1, s * Wd - 4, zt - 3]], "car-tail", [-0.33 * L, 0, zb], 0.01, 0, gate);
    for (const s of [1, -1]) box(-0.2 * L, -0.17 * L, s * 0.36 * Wd, s * 0.40 * Wd, zt, z0 + 0.96 * H, "car-dark");  // roll hoop
    box(-0.2 * L, -0.17 * L, -0.40 * Wd, 0.40 * Wd, z0 + 0.93 * H, z0 + 0.96 * H, "car-dark");
    for (const s of [1, -1]) box(-0.46 * L, -0.2 * L, s * 0.37 * Wd, s * 0.39 * Wd, z0 + 0.94 * H - 2, z0 + 0.94 * H, "car-dark");
    box(-0.09 * L, -0.05 * L, -0.36 * Wd, 0.36 * Wd, z0 + H, z0 + H + 2.5, "car-head");                  // light bar
    box(0.47 * L, 0.53 * L, -0.34 * Wd, 0.34 * Wd, z0 + 0.95 * r, z0 + 1.3 * r, "car-dark");            // skid plate
    four(0.34 * L, -0.31 * L, 0.42 * Wd, r, r, 0.2 * Wd, 0.2 * Wd);
  } else if (model === "mini") {             // MINI: short bonnet, upright glasshouse, white roof and stripes
    const r = Math.min(0.24 * H, 0.11 * L);
    const body = loft([[0.5, 0.44 * Wd, z0 + 0.7 * r, z0 + 0.42 * H], [0.38, 0.48 * Wd, z0 + 0.55 * r, z0 + 0.54 * H],
                       [-0.44, 0.48 * Wd, z0 + 0.55 * r, z0 + 0.56 * H], [-0.5, 0.46 * Wd, z0 + 0.65 * r, z0 + 0.55 * H]]);
    lamps(body);
    cabin(body, 0.24, 0.12, -0.42, -0.47, 0.46 * Wd, 0.42 * Wd, z0 + H, "car-roof");
    const [a, b] = body.S;
    for (const s of [1, -1]) {                                                                        // bonnet stripes
      const y0 = s * 0.06 * Wd, y1 = s * 0.15 * Wd;
      quad([[a.x, y0, a.zt], [a.x, y1, a.zt], [b.x, y1, b.zt], [b.x, y0, b.zt]], "car-roof", body.c, 0.01, 0,
        [[a.x, a.hw, a.zt], [a.x, -a.hw, a.zt], [b.x, -b.hw, b.zt], [b.x, b.hw, b.zt]]);
    }
    four(0.36 * L, -0.36 * L, 0.44 * Wd, r, r, 0.17 * Wd, 0.17 * Wd);
  } else if (model === "box") {              // the plain box of the car settings, see-through, an arrow to the nose
    box(-L / 2, L / 2, -Wd / 2, Wd / 2, z0, z0 + H, "car-box");
    const top = [[L / 2, Wd / 2, z0 + H], [L / 2, -Wd / 2, z0 + H], [-L / 2, -Wd / 2, z0 + H], [-L / 2, Wd / 2, z0 + H]];
    quad([[L / 2 - 4, 0, z0 + H], [L / 2 - 22, 9, z0 + H], [L / 2 - 22, -9, z0 + H]], "car-tail", [0, 0, z0 + H / 2], 0.01, 0, top);
  } else {                                   // coupe: bonnet lower than the boot, a glass cabin
    const r = Math.min(0.24 * H, 0.11 * L);
    const body = loft([[0.5, 0.40 * Wd, z0 + 0.75 * r, z0 + 0.36 * H], [0.40, 0.48 * Wd, z0 + 0.55 * r, z0 + 0.50 * H],
                       [-0.40, 0.48 * Wd, z0 + 0.55 * r, z0 + 0.56 * H], [-0.5, 0.44 * Wd, z0 + 0.75 * r, z0 + 0.52 * H]]);
    lamps(body);
    cabin(body, 0.2, 0.02, -0.22, -0.36, 0.44 * Wd, 0.34 * Wd, z0 + H);
    four(0.31 * L, -0.31 * L, 0.44 * Wd, r, r, 0.16 * Wd, 0.16 * Wd);
  }
  return faces;
}

function drawMotion() {
  const d = mo.last, svg = $("#mo-view");
  if (!d || !svg.clientWidth) return;
  const W = svg.clientWidth, H = svg.clientHeight, az = mo.az * Math.PI / 180, el = mo.el * Math.PI / 180;
  // the turn slider follows the camera however it moved (drag, preset, slider), in -180..180
  const azn = Math.round(((mo.az % 360) + 540) % 360 - 180);
  if (document.activeElement !== $("#mo-az")) $("#mo-az").value = azn;
  $("#mo-az-v").textContent = `${azn}°`;
  const g = mo.s.geometry, car = mo.s.car, H0 = d.home_height;
  const raw = ([x, y, z]) => {
    const xr = x * Math.cos(az) - y * Math.sin(az), yr = x * Math.sin(az) + y * Math.cos(az);
    return [xr, -(z * Math.cos(el) + yr * Math.sin(el))];
  };
  // fit the scene at home (base + car with room to move), so the scale doesn't change with the pose
  const fit = [];
  for (let i = 0; i < 16; i++) fit.push([(g.base_r + 12) * Math.cos(i * Math.PI / 8), (g.base_r + 12) * Math.sin(i * Math.PI / 8), 0]);
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const z of [H0 - 15, H0 + car.height + 25])
    fit.push([sx * (car.length / 2 + 15), sy * (car.width / 2 + 15), z]);
  const pr = fit.map(raw), xs = pr.map((p) => p[0]), ys = pr.map((p) => p[1]);
  const bx0 = Math.min(...xs), bx1 = Math.max(...xs), by0 = Math.min(...ys), by1 = Math.max(...ys);
  const k = Math.min(W / (bx1 - bx0), H / (by1 - by0)) * 0.94;
  const cx = W / 2 - k * (bx0 + bx1) / 2, cy = H / 2 - k * (by0 + by1) / 2;
  const P = (v) => { const [a, b] = raw(v); return [cx + k * a, cy + k * b]; };
  const pts = (arr) => arr.map((p) => P(p).map((v) => v.toFixed(1)).join(",")).join(" ");
  const line = (a, b, cls) => { const [x1, y1] = P(a), [x2, y2] = P(b); return `<line class="${cls}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`; };
  const out = [];
  const circ = Array.from({ length: 48 }, (_, i) => [(g.base_r + 8) * Math.cos(i * Math.PI / 24), (g.base_r + 8) * Math.sin(i * Math.PI / 24), -4]);
  out.push(`<polygon class="base" points="${pts(circ)}"/>`);
  // axes on the base: x red (nose), y, z
  out.push(line([0, 0, 0], [25, 0, 0], "ax") .replace('class="ax"', 'class="ax" stroke="var(--s-brake)"'));
  out.push(line([0, 0, 0], [0, 25, 0], "ax").replace('class="ax"', 'class="ax" stroke="var(--s-throttle)"'));
  out.push(line([0, 0, 0], [0, 0, 25], "ax").replace('class="ax"', 'class="ax" stroke="var(--s-speed)"'));
  const hm = g.home_angle ?? 0, st = g.stroke;
  d.legs.forEach((L, i) => {
    const bad = d.alpha[i] == null || Math.abs(d.alpha[i] - hm) > st ? " bad" : "";
    out.push(line(L.B, L.A, "horn" + bad), line(L.A, L.P, "rod" + bad));
    const [bx, by] = P(L.B);
    out.push(`<circle class="shaft" cx="${bx}" cy="${by}" r="3"/><text class="lbl" x="${bx + 5}" y="${by + 13}">${i}</text>`);
  });
  // platform outline in angular order around its centre
  const c = d.legs.reduce((s, L) => s.map((v, j) => v + L.P[j] / 6), [0, 0, 0]);
  const ring = d.legs.map((L) => L.P).sort((a, b) => Math.atan2(a[1] - c[1], a[0] - c[0]) - Math.atan2(b[1] - c[1], b[0] - c[0]));
  out.push(`<polygon class="plat" points="${pts(ring)}"/>`);
  // the car: a box on the platform, nose marked
  const R = moRot(d.pose), t = [d.pose.x, d.pose.y, d.home_height + d.pose.z];
  // rod ends: each bolt the rod end turns on, a short bar through the joint along its axis. The horn's
  // bolt stays along the servo shaft; the platform's turns with the platform
  const bolts = mo.d?.joints === "rod_end" && mo.d.bolts;
  if (bolts) d.legs.forEach((L, i) => {
    const bar = (c, v) => line(c.map((x, j) => x - 6 * v[j]), c.map((x, j) => x + 6 * v[j]), "bolt");
    const vp = R.map((row) => row[0] * bolts.plat[i][0] + row[1] * bolts.plat[i][1] + row[2] * bolts.plat[i][2]);
    out.push(bar(L.A, bolts.horn[i]), bar(L.P, vp));
  });
  const W2 = (v) => R.map((row, i) => t[i] + row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
  // the car: a low-poly model sized by the car settings, faces turned away from the camera left out,
  // the rest painted far to near and shaded by the way they face
  const far = [Math.sin(az) * Math.cos(el), Math.cos(az) * Math.cos(el), -Math.sin(el)];   // into the screen
  const depth = (f) => f.reduce((s, q) => s + q[0] * far[0] + q[1] * far[1] + q[2] * far[2], 0) / f.length;
  const sub = (a, b) => a.map((v, j) => v - b[j]);
  const light = [0.35, 0.45, 0.82];
  const drawn = [];
  // painter's order by part, then depth: the wheels on the far side, the body, the wheels on the near side
  // (by depth alone the bonnet, one big face, would cover a near wheel or show through a far one)
  const leftAway = R[0][1] * far[0] + R[1][1] * far[1] + R[2][1] * far[2] > 0;
  const layer = (side) => side === 0 ? 1 : (side > 0) === leftAway ? 0 : 2;
  const model = mo.carModel in MO_CARS ? mo.carModel : "coupe", colour = MO_CAR_COLOUR[model];
  moCarFaces(car, 3, model).forEach((f, i) => {
    const w = f.p.map(W2), c = W2(f.c);
    const u = sub(w[1], w[0]), v = sub(w[2], w[0]);
    let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const m = Math.hypot(...n) || 1;
    n = n.map((x) => x / m);
    const fc = w.reduce((s, q) => s.map((x, j) => x + q[j] / w.length), [0, 0, 0]);
    if (n.reduce((s, x, j) => s + x * (fc[j] - c[j]), 0) < 0) n = n.map((x) => -x);   // outward
    if (f.cls !== "car-box" && n[0] * far[0] + n[1] * far[1] + n[2] * far[2] > 0.02) return;   // its back is to us (the see-through box shows all)
    const lit = Math.max(0, n[0] * light[0] + n[1] * light[1] + n[2] * light[2]);
    drawn.push({ w, i, d: depth(f.ref ? f.ref.map(W2) : w) - (f.lift || 0), cls: f.cls, lit, l: layer(f.side) });
  });
  drawn.sort((a, b) => a.l - b.l || b.d - a.d || a.i - b.i).forEach((f) => {
    const tone = f.cls !== "car" ? "" : colour
      ? `style="fill:color-mix(in srgb, ${colour} ${Math.round(55 + 45 * f.lit)}%, #000)"`
      : `style="fill:color-mix(in srgb, var(--text) ${Math.round(14 + 30 * f.lit)}%, var(--surface))"`;
    out.push(`<polygon class="${f.cls}" ${tone} points="${pts(f.w)}"/>`);
  });
  // the envelope (motion.envelope): every place the platform's centre can reach from home, the platform kept
  // level. A see-through blob fixed around the home point: its far side faint, its near side shaded over it
  const env = mo.showEnv && mo.d?.envelope;
  // two balls centred on home to read the blob's range by (orthographic: a ball is a circle on screen, its
  // equator an ellipse): the smallest one around the blob behind it, the largest one inside it in front
  const [hcx, hcy] = P([0, 0, d.home_height]);
  const ball = (r, cls) => {
    const eq = Array.from({ length: 48 }, (_, i) => [r * Math.cos(i * Math.PI / 24), r * Math.sin(i * Math.PI / 24), d.home_height]);
    return `<circle class="${cls}" cx="${hcx.toFixed(1)}" cy="${hcy.toFixed(1)}" r="${(k * r).toFixed(1)}"/>`
      + `<polygon class="${cls}-eq" points="${pts(eq)}"/>`;
  };
  if (env?.outer_r) out.push(ball(env.outer_r, "env-outer"));
  if (env) {
    const { lat, lon, r } = env, rad = Math.PI / 180;
    const V = r.map((row, i) => {
      const e = (-90 + 180 * i / (lat - 1)) * rad;
      return row.map((rr, j) => { const a = 360 * j / lon * rad;
        return [rr * Math.cos(e) * Math.cos(a), rr * Math.cos(e) * Math.sin(a), d.home_height + rr * Math.sin(e)]; });
    });
    const faces = [];
    for (let i = 0; i < lat - 1; i++) for (let j = 0; j < lon; j++) {
      const j2 = (j + 1) % lon, q = [V[i][j], V[i][j2], V[i + 1][j2], V[i + 1][j]];
      const u = sub(q[2], q[0]), v = sub(q[3], q[1]);   // the diagonals: still a normal where a pole closes the quad
      let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const fc = q.reduce((s, p) => s.map((x, k) => x + p[k] / 4), [0, 0, 0]);
      if (n[0] * fc[0] + n[1] * fc[1] + n[2] * (fc[2] - d.home_height) < 0) n = n.map((x) => -x);   // outward
      const m = Math.hypot(...n) || 1;
      n = n.map((x) => x / m);
      const front = n[0] * far[0] + n[1] * far[1] + n[2] * far[2] < 0;
      faces.push({ q, front, d: depth(q), lit: Math.max(0, n[0] * light[0] + n[1] * light[1] + n[2] * light[2]) });
    }
    faces.sort((a, b) => a.front - b.front || b.d - a.d).forEach((f) => out.push(f.front
      ? `<polygon class="env" style="fill:color-mix(in srgb, var(--s-angle) ${Math.round(6 + 16 * f.lit)}%, transparent)" points="${pts(f.q)}"/>`
      : `<polygon class="env-back" points="${pts(f.q)}"/>`));
    if (env.inner_r) out.push(ball(env.inner_r, "env-inner"));
    // the numbers, bottom left
    const rows = [[null, `Envelope ≈ ${env.volume_cm3} cm³ (the blob: where the centre can go, kept level)`]];
    if (env.inner_r) rows.push(["env-inner-key", `largest ball inside: r ${env.inner_r} mm, ${env.inner_cm3} cm³ (reached in every direction)`],
      ["env-outer-key", `smallest ball around: r ${env.outer_r} mm, ${env.outer_cm3} cm³ (reached nowhere further)`]);
    rows.forEach(([cls, txt], i) => {
      const y = H - 10 - 18 * (rows.length - 1 - i);
      out.push((cls ? `<circle class="${cls}" cx="14" cy="${y - 4}" r="5"/>` : "")
        + `<text class="ref-txt env-txt" x="${cls ? 24 : 8}" y="${y}">${esc(txt)}</text>`);
    });
  }
  // the envelope tour's current target: a ring on the blob's surface
  if (mo.envTarget) {
    const [ex, ey] = P([mo.envTarget[0], mo.envTarget[1], d.home_height + mo.envTarget[2]]);
    out.push(`<circle class="env-target" cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="6"/>`);
  }
  // reference point: the platform's centre against where it sits at home. The path home -> centre is drawn
  // leg by leg (x red, then y green, then z blue) plus straight; the platform's own axes turn with it, the
  // home axes stay put (dotted), so roll / pitch / yaw show as the angle between the two
  const AXC = ["var(--s-brake)", "var(--s-throttle)", "var(--s-speed)"];
  const home = [0, 0, d.home_height], p = d.pose, tri = 22;
  const leg1 = [p.x, 0, d.home_height], leg2 = [p.x, p.y, d.home_height];
  [[home, leg1], [leg1, leg2], [leg2, t]].forEach(([a, b], i) => out.push(line(a, b, "ref-path").replace('class="ref-path"', `class="ref-path" stroke="${AXC[i]}"`)));
  out.push(line(home, t, "ref-line"));
  for (let i = 0; i < 3; i++) {
    const e = [0, 0, 0]; e[i] = tri;
    out.push(line(home, home.map((v, j) => v + e[j]), "ref-ghost").replace('class="ref-ghost"', `class="ref-ghost" stroke="${AXC[i]}"`));
    out.push(line(t, W2(e), "ref-tri").replace('class="ref-tri"', `class="ref-tri" stroke="${AXC[i]}"`));
  }
  const [hx, hy] = P(home), [tx, ty] = P(t);
  out.push(`<circle class="ref-home" cx="${hx.toFixed(1)}" cy="${hy.toFixed(1)}" r="5"/>`,
    `<circle class="ref-dot" cx="${tx.toFixed(1)}" cy="${ty.toFixed(1)}" r="3.5"/>`);
  const f = (v, u) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(1)}${u}`;
  const rng = (ax, u) => { const r = mo.d?.reach?.[ax]; return r ? ` <tspan class="ref-rng">(−${r[0]}…+${r[1]}${u})</tspan>` : ""; };
  const dist = Math.hypot(p.x, p.y, p.z);
  const cols = [
    [["Δx", p.x, " mm", 0, "x"], ["Δy", p.y, " mm", 1, "y"], ["Δz", p.z, " mm", 2, "z"]],
    [["roll", p.roll, "°", 0, "roll"], ["pitch", p.pitch, "°", 1, "pitch"], ["yaw", p.yaw, "°", 2, "yaw"]],
  ];
  const colX = [8, 250], rowH = 20;
  cols.forEach((col, ci) => col.forEach(([n, v, u, i, ax], ri) => out.push(`<text class="ref-txt" x="${colX[ci]}" y="${18 + rowH * ri}">`
    + `<tspan fill="${AXC[i]}">${n}</tspan>\u2009${f(v, u)}${rng(ax, u)}` + `</text>`)));
  out.push(`<text class="ref-txt" x="8" y="${18 + rowH * 3 + 6}">${dist.toFixed(1)} mm from home</text>`);
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.innerHTML = out.join("");
}
// view presets (az, el): az 0 looks at the car's right side (nose to the right), -90 at the nose, el 90 from above
const MO_VIEWS = { iso: [-35, 28], "iso-rear": [145, 28], front: [-90, 0], back: [90, 0], left: [180, 0], right: [0, 0], top: [0, 90] };
function moViewName() {
  const n = Object.keys(MO_VIEWS).find((k) => {
    const [az, el] = MO_VIEWS[k];
    return Math.abs(((mo.az - az) % 360 + 540) % 360 - 180) < 0.5 && Math.abs(mo.el - el) < 0.5;
  });
  return n || "custom";
}
$("#mo-view-pick").value = moViewName();
$("#mo-az").addEventListener("input", (e) => {
  cancelAnimationFrame(mo.viewAnim);
  mo.az = +e.target.value;
  $("#mo-view-pick").value = moViewName();
  drawMotion();
});
$("#mo-az").addEventListener("change", () => pref.set("moAz", mo.az));
// the car's look on the platform (only a picture: kept in the browser)
mo.carModel = pref.get("moCarModel", "coupe");
$("#mo-car-pick").innerHTML = Object.entries(MO_CARS).map(([k, n]) => `<option value="${k}">${n}</option>`).join("");
$("#mo-car-pick").value = mo.carModel in MO_CARS ? mo.carModel : "coupe";
$("#mo-car-pick").onchange = (e) => { mo.carModel = e.target.value; pref.set("moCarModel", mo.carModel); drawMotion(); };
// the envelope blob on the 3D view: on or off, kept in the browser
mo.showEnv = pref.get("moEnv", true);
$("#mo-env").checked = mo.showEnv;
$("#mo-env").onchange = (e) => { mo.showEnv = e.target.checked; pref.set("moEnv", mo.showEnv); drawMotion(); };
$("#mo-view-pick").onchange = (e) => {
  const to = MO_VIEWS[e.target.value];
  if (!to) return;
  // turn the short way round, eased over 400 ms
  const az0 = mo.az, el0 = mo.el, daz = ((to[0] - az0) % 360 + 540) % 360 - 180, t0 = performance.now();
  cancelAnimationFrame(mo.viewAnim);
  const step = (now) => {
    const f = Math.min(1, (now - t0) / 400), w = (1 - Math.cos(Math.PI * f)) / 2;
    mo.az = az0 + daz * w; mo.el = el0 + (to[1] - el0) * w;
    drawMotion();
    if (f < 1) mo.viewAnim = requestAnimationFrame(step);
    else { mo.az = to[0]; mo.el = to[1]; pref.set("moAz", mo.az); pref.set("moEl", mo.el); }
  };
  mo.viewAnim = requestAnimationFrame(step);
};
{
  let drag = null;
  const v = $("#mo-view");
  v.addEventListener("pointerdown", (e) => {
    cancelAnimationFrame(mo.viewAnim);   // grabbing the view stops a preset turning it
    drag = { x: e.clientX, y: e.clientY, az: mo.az, el: mo.el };
    v.setPointerCapture(e.pointerId);
  });
  v.addEventListener("pointermove", (e) => {
    if (!drag) return;
    mo.az = drag.az + (e.clientX - drag.x) * 0.4;
    mo.el = clamp(drag.el + (e.clientY - drag.y) * 0.3, -10, 90);
    $("#mo-view-pick").value = moViewName();
    drawMotion();
  });
  v.addEventListener("pointerup", () => { drag = null; pref.set("moAz", mo.az); pref.set("moEl", mo.el); });
  window.addEventListener("resize", () => { if (currentTab === "motion") drawMotion(); });
}

// ---- play a course: a recorded session through the cueing ----
// [key, label, min, max, step, unit, modes it applies to]
const MO_CUE = [
  ["pitch_per_g", "Pitch per g (braking/accel.)", 0, 30, 0.5, "°", "washout body"], ["roll_per_g", "Roll per g (cornering)", 0, 30, 0.5, "°", "washout body"],
  ["tilt_ms", "Tilt smoothing", 0, 600, 10, "ms", "washout"], ["surge_per_g", "Surge shift per g", 0, 40, 0.5, "mm", "washout"],
  ["sway_per_g", "Sway shift per g", 0, 40, 0.5, "mm", "washout"], ["heave_per_g", "Heave per g (bumps)", 0, 40, 0.5, "mm", "washout"],
  ["yaw_per_rad", "Yaw per rad/s", 0, 40, 0.5, "°", "washout"], ["washout_ms", "Back to centre", 100, 3000, 50, "ms", "washout"],
  ["body_pitch_per_cm", "Pitch per cm of suspension (front−rear)", 0, 20, 0.5, "°", "body"],
  ["body_roll_per_cm", "Roll per cm of suspension (left−right)", 0, 20, 0.5, "°", "body"],
  ["body_heave_per_cm", "Heave per cm of suspension", 0, 20, 0.5, "mm", "body"], ["kerb_per_g", "Kerb hits per g", 0, 30, 0.5, "mm", "body"],
  ["body_hz", "No suspension data: spring", 0.5, 4, 0.1, "Hz", "body"], ["body_zeta", "… damping", 0.1, 1.5, 0.05, "ζ", "body"],
  ["slip_yaw", "Yaw per degree of slip angle", 0, 3, 0.1, "×", "body"], ["slope_gain", "Track slope and banking", 0, 1, 0.05, "×", "body"],
  ["smooth_ms", "Final smoothing", 0, 200, 5, "ms", "washout body"], ["budget", "Each axis up to (share of its reach)", 0.2, 1, 0.05, "×", "washout body"],
  ["master", "Overall", 0, 2, 0.05, "×", "washout body"],
];
function buildCueForm() {
  const mode = mo.cue.mode || "washout";
  $("#mo-cue").innerHTML = `<label>Mode<select data-k="mode">`
    + `<option value="washout"${mode === "washout" ? " selected" : ""}>Washout (fools an inner ear)</option>`
    + `<option value="body"${mode === "body" ? " selected" : ""}>Body (a car on its springs, seen from outside)</option></select></label>`
    + MO_CUE.filter((f) => f[6].split(" ").includes(mode)).map(([k, n, lo, hi, st, u]) => moField(k, `${n}, ${u}`, lo, hi, st, mo.cue[k])).join("");
}
$("#mo-cue").addEventListener("input", (e) => {
  if (e.target.dataset.k === "mode") {
    mo.cue.mode = e.target.value;
    buildCueForm();
    fetch("/api/motion", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cueing: mo.cue }) });
    return;
  }
  const k = moSync($("#mo-cue"), e);
  if (!k || e.target.value === "") return;
  mo.cue[k] = +e.target.value;
  clearTimeout(mo.cueT);
  mo.cueT = setTimeout(() => fetch("/api/motion", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cueing: mo.cue }) }), 300);
});
$("#mo-cue-reset").onclick = async () => {
  mo.cue = { ...mo.cueDef };
  buildCueForm();
  await fetch("/api/motion", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cueing: mo.cue }) });
};

async function loadCourseSessions(loaded) {
  let list;
  try { list = await (await fetch("/api/sessions")).json(); } catch { return; }
  const cur = $("#mo-session").value || loaded?.ref || "";
  $("#mo-session").innerHTML = `<option value="">Choose a recorded session…</option>` + list.filter((x) => x.driving_s > 0).map((x) => {
    const t = new Date(x.started_at * 1000);
    return `<option value="${x.ref}">${x.day} ${t.toTimeString().slice(0, 5)} · ${esc(x.session_type)} · ${esc(x.track)} · ${esc(x.car)} · ${x.laps ?? 0} lap${x.laps === 1 ? "" : "s"}</option>`;
  }).join("");
  $("#mo-session").value = cur;
  if (loaded?.ref) showCourse(loaded);
}
function showCourse(info) {
  mo.course = info;
  $("#mo-demo-lap").innerHTML = info.laps.map((l) => `<option value="${l.lap}">Lap ${l.lap}</option>`).join("");
  $("#mo-demo-to").value = Math.round(info.t1 - info.t0);
  $("#mo-demo-build").disabled = false;
  mo.fx = null;
  $("#mo-where").hidden = false;
  $("#mo-main").classList.remove("solo");
  requestAnimationFrame(drawMotion);  // the 3D view got narrower
  moCar();
  // what the shakers and pedals played: recorded by the haptics engine, or recomputed (as on the Sessions page)
  fetch(`/api/sessions/${info.ref}/shakers`).then((r) => r.json()).then((sd) => {
    if (mo.course?.ref !== info.ref || !sd.ts?.length) return;
    sd.pedalAt = {};
    for (const [k, pts] of Object.entries(sd.pedals || {})) for (const [i, a] of pts) (sd.pedalAt[i] ??= {})[k] = a;
    mo.fx = sd;
    paintCourseWhere();
  }).catch(() => {});
  $("#mo-lap").innerHTML = info.laps.map((l) => `<option value="${l.ts}">Lap ${l.lap}</option>`).join("");
  $("#mo-lap").disabled = $("#mo-play").disabled = $("#mo-slider").disabled = false;
  $("#mo-slider").min = info.t0; $("#mo-slider").max = info.t1;
  $("#mo-play-note").textContent = `${info.track} ${info.variation} · ${info.car}`
    + (info.has_susp ? "" : " · no suspension recorded (body mode uses a spring–damper)");
}
$("#mo-session").onchange = async (e) => {
  if (!e.target.value) return;
  $("#mo-play-note").textContent = "loading…";
  const r = await fetch("/api/motion/replay", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "load", ref: e.target.value }) });
  const d = await r.json();
  if (!r.ok) { $("#mo-play-note").textContent = d.detail || "Cannot load this session"; return; }
  showCourse(d);
  pollCourse();
};
async function courseCmd(body) {
  const r = await fetch("/api/motion/replay", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json();
  if (!r.ok) { $("#mo-play-note").textContent = d.detail; return; }
  paintCourse(d, body.action === "seek");
  pollCourse();
}
$("#mo-play").onclick = () => { stopMotionDemo(); courseCmd(mo.cs?.playing ? { action: "pause" } : { action: "play", speed: +$("#mo-speed").value }); };
$("#mo-speed").onchange = () => { if (mo.cs?.playing) courseCmd({ action: "play", speed: +$("#mo-speed").value }); };
$("#mo-slider").oninput = (e) => courseCmd({ action: "seek", ts: +e.target.value });
$("#mo-lap").onchange = (e) => courseCmd({ action: "seek", ts: +e.target.value });

// while a course plays the page follows the server (20 Hz); otherwise one look now and then
async function pollCourse() {
  clearTimeout(mo.pollT);
  if (currentTab !== "motion") return;
  try {
    const r = await fetch("/api/motion/replay");
    if (r.ok) paintCourse(await r.json());
  } catch { /* restarting */ }
  mo.pollT = setTimeout(pollCourse, mo.cs?.playing || mo.cs?.moving ? 50 : 1000);
}
async function moCar() {
  if (!shCar.layout) await loadShakerCars();
  if (shCar.layout && !$("#mo-car .car-body, #mo-car .spot")) buildShakerCar("#mo-car", shCar.layout, shCar.channels);
}
// the map (where the car is) and the car seen from above (which shakers and pedals fired), at the course time
function paintCourseWhere() {
  const c = mo.course, st = mo.cs;
  if (!c) return;
  const pos = st?.pos;
  drawMap($("#mo-map"), c.path, pos ? [{ x: pos[0], z: pos[1], player: true }] : [], true);
  const sd = mo.fx, tags = [];
  if (sd && st) {
    let lo = 0, hi = sd.ts.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (sd.ts[m] <= st.t) lo = m; else hi = m - 1; }
    const chan = {};
    for (const [ch, v] of Object.entries(sd.channels)) {
      chan[ch] = { a: v.a[lo], fx: v.fx[lo] };
      if (v.a[lo] > 0 && v.fx[lo]) tags.push({ fx: v.fx[lo], txt: `${FX_NAME[v.fx[lo]] || v.fx[lo]} · ${shCar.channels?.[ch] ?? ch} ${v.a[lo]} %` });
    }
    paintShakerCar("#mo-car .spot", chan, !!st.playing);
    const ped = sd.pedalAt?.[lo] || {};
    paintPedals("#mo-car .pedal-g", ped);
    for (const [k, a] of Object.entries(ped)) {
      const [pedal, fx] = k.split(":");
      tags.push({ pedal, txt: `${pedal} ${(hp.setup?.names?.[fx] || fx).toLowerCase()} ${a} %` });
    }
  }
  $("#mo-fired").innerHTML = !sd ? `<span class="muted">No haptics data for this session</span>`
    : tags.length ? `<span class="muted">Fired:</span>` + tags.map((g) => `<span class="fx-tag" style="--c:var(${g.pedal ? `--s-${g.pedal}` : FX_COLOUR[g.fx] || "--muted"})">${esc(g.txt)}</span>`).join("")
    : `<span class="muted">Nothing fired at this moment${sd.source === "felt" ? "" : " (recomputed with that day's settings)"}</span>`;
}
function paintCourse(st, force = false) {
  const was = mo.cs?.playing;
  mo.cs = st;
  $("#mo-play").textContent = st.playing ? "Pause" : "Play";
  if (!st.loaded || !mo.course) { $("#mo-readout").textContent = ""; return; }
  const c = mo.course;
  if (document.activeElement !== $("#mo-slider")) $("#mo-slider").value = st.t;
  const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  $("#mo-time").textContent = `${fmt(st.t - c.t0)} / ${fmt(c.t1 - c.t0)}`;
  const g = st.g || {};
  $("#mo-readout").innerHTML = `<span>Lap <b>${st.lap ?? "–"}</b></span><span><b>${st.kmh ?? "–"}</b> km/h</span>`
    + `<span>Long. <b>${g.fwd?.toFixed(2) ?? "–"}</b> g</span><span>Lat. <b>${g.left?.toFixed(2) ?? "–"}</b> g (left +)</span>`
    + `<span>Vert. <b>${g.up?.toFixed(2) ?? "–"}</b> g</span>`
    + (st.scale < 1 ? `<span style="color:var(--warning)">scaled to ${Math.round(st.scale * 100)} % to fit</span>` : "");
  if (st.solve && (st.playing || st.moving || was || force)) {
    // the platform shows the course's pose; the sliders follow
    mo.last = st.solve; mo.link = st.link;
    for (const a of MO_AXES) mo.pose[a.k] = st.solve.pose[a.k];
    const h = mo.s.geometry.home_angle ?? 0;
    if (st.solve.alpha.every((x) => x != null)) mo.off = st.solve.alpha.map((x) => +(x - h).toFixed(1));
    document.querySelectorAll("#mo-axes input").forEach((el) => (el.value = el.dataset.k[0] === "s"
      ? mo.off[+el.dataset.k.slice(1)] : (+mo.pose[el.dataset.k]).toFixed(1)));
    drawMotion(); renderMotionServos(); renderMotionLink();
  }
  paintCourseWhere();
}

// ---- the standalone board demo
$("#mo-demo-what").onchange = (e) => {
  $("#mo-demo-lap").hidden = e.target.value !== "lap";
  $("#mo-demo-range").hidden = e.target.value !== "time";
};
$("#mo-demo-build").onclick = async () => {
  if (!mo.course) return;
  const what = $("#mo-demo-what").value;
  $("#mo-demo-info").textContent = "Building…";
  const r = await fetch("/api/motion/demo", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ref: mo.course.ref, what, lap: +$("#mo-demo-lap").value, from_s: +$("#mo-demo-from").value, to_s: +$("#mo-demo-to").value }) });
  const d = await r.json();
  if (!r.ok) { $("#mo-demo-info").innerHTML = `<span class="warn">${esc(d.detail)}</span>`; return; }
  const m = Math.floor(d.seconds / 60), s = Math.round(d.seconds % 60);
  $("#mo-demo-info").innerHTML = `demo.bin: ${(d.bytes / 1024).toFixed(1)} kB, ${m ? m + " min " : ""}${s} s (${d.frames} frames at 25 Hz), `
    + `${esc(d.track)} · ${esc(d.car)}, ${d.from_s}–${d.to_s} s of the session`
    + (d.clipped ? ` · <span class="warn">${d.clipped} frames reach past ±508 µs from level and were clipped: lower the cueing or the travel</span>` : " · nothing clipped")
    + (d.bytes > 75 * 1024 ? ` · <span class="warn">probably too big for the board's flash without an SD card</span>` : "");
  $("#mo-demo-write").disabled = false;
  $("#mo-demo-dl").hidden = false;
};
$("#mo-demo-write").onclick = async () => {
  $("#mo-demo-info").textContent = "Writing to the board (it lets go of the servos and restarts)…";
  $("#mo-demo-write").disabled = true;
  const r = await fetch("/api/motion/demo/write", { method: "POST" });
  const d = await r.json();
  $("#mo-demo-write").disabled = false;
  $("#mo-demo-info").innerHTML = r.ok
    ? `Written to ${esc(d.dest)} (${(d.bytes / 1024).toFixed(1)} kB, with ${esc(d.with)}). Unplug the USB and power the board: it plays after 3 s.`
    : `<span class="warn">${esc(d.detail)}</span> (Download demo.bin and copy it to the board's drive instead.)`;
  if (r.ok && mo.link) { mo.link.armed = false; renderMotionLink(); }
};
