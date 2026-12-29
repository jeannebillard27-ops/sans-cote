// Sans côte : moteur de calcul (aucun affichage ici).
// Trajets : Valhalla (FOSSGIS). Panneaux et feux : OpenStreetMap via Overpass. Altitudes : IGN.

const VALHALLA = 'https://valhalla1.openstreetmap.de/route';
const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass-api.de/api/interpreter',
];
const ALTI = 'https://data.geopf.fr/altimetrie/calcul/alti/rest/elevation.json';

export const KINDS = {
  signals: 'Feu',
  stop: 'Stop',
  give_way: 'Cédez-le-passage',
  roundabout: 'Rond-point',
};
const RANK = { signals: 0, stop: 1, give_way: 2, roundabout: 3 };

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- Géométrie ---------- */

const R = 6371008.8;
const rad = Math.PI / 180;

export function dist(a, b) {
  const x = (b[1] - a[1]) * rad * Math.cos(((a[0] + b[0]) / 2) * rad);
  const y = (b[0] - a[0]) * rad;
  return Math.hypot(x, y) * R;
}

export function decode(str) {
  const out = [];
  let i = 0, lat = 0, lon = 0;
  const next = () => {
    let shift = 0, res = 0, b;
    do { b = str.charCodeAt(i++) - 63; res |= (b & 31) << shift; shift += 5; } while (b >= 32);
    return res & 1 ? ~(res >> 1) : res >> 1;
  };
  while (i < str.length) { lat += next(); lon += next(); out.push([lat / 1e6, lon / 1e6]); }
  return out;
}

export function measure(pts) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
  return cum;
}

// Position située à s mètres du début d'une ligne.
export function at(line, s) {
  const { pts, cum } = line;
  const end = cum[cum.length - 1];
  if (s <= 0) return pts[0];
  if (s >= end) return pts[pts.length - 1];
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
  const t = (s - cum[lo]) / (cum[hi] - cum[lo] || 1);
  return [pts[lo][0] + t * (pts[hi][0] - pts[lo][0]), pts[lo][1] + t * (pts[hi][1] - pts[lo][1])];
}

// Projette un point sur une ligne : distance à la ligne et position le long de la ligne.
export function project(line, p) {
  const { pts, cum } = line;
  const kx = Math.cos(p[0] * rad) * rad * R, ky = rad * R;
  let best = { d: Infinity, s: 0 };
  for (let i = 1; i < pts.length; i++) {
    const ax = (pts[i - 1][1] - p[1]) * kx, ay = (pts[i - 1][0] - p[0]) * ky;
    const bx = (pts[i][1] - p[1]) * kx, by = (pts[i][0] - p[0]) * ky;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (d < best.d) best = { d, s: cum[i - 1] + t * (cum[i] - cum[i - 1]) };
  }
  return best;
}

export function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const seg = { pts: [pts[a], pts[b]], cum: [0, dist(pts[a], pts[b])] };
    let max = 0, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const { d } = project(seg, pts[i]);
      if (d > max) { max = d; idx = i; }
    }
    if (max > tol) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

const makeLine = (pts) => ({ pts, cum: measure(pts) });

/* ---------- Appels aux services ---------- */

async function getJson(url, opts = {}, ms = 25000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(url, { ...opts, signal: ctl.signal });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* réponse non lisible, traitée plus bas */ }
    return { ok: res.ok && data !== null, status: res.status, data };
  } finally { clearTimeout(timer); }
}

export function routeUrl(from, to, opts, exclude = [], alternates = 0) {
  const q = {
    locations: [{ lat: from[0], lon: from[1] }, { lat: to[0], lon: to[1] }],
    costing: 'auto',
    costing_options: { auto: { use_highways: opts.noHighway ? 0 : 0.5, use_tolls: opts.noToll ? 0 : 0.5 } },
    directions_type: 'none',
  };
  if (alternates) q.alternates = alternates;
  if (exclude.length) q.exclude_locations = exclude.map((p) => ({ lat: +p[0].toFixed(6), lon: +p[1].toFixed(6) }));
  return `${VALHALLA}?json=${encodeURIComponent(JSON.stringify(q))}`;
}

export function parseRoutes(data) {
  return [data.trip, ...(data.alternates || []).map((a) => a.trip)].filter(Boolean).map((t) => {
    const pts = t.legs.flatMap((l) => decode(l.shape));
    return { ...makeLine(pts), time: t.summary.time, length: t.summary.length * 1000 };
  });
}

let lastRoute = 0;
async function fetchRoutes(from, to, opts, exclude, alternates) {
  const url = routeUrl(from, to, opts, exclude, alternates);
  for (let i = 0; i < 2; i++) {
    // Le serveur est partagé et gratuit : une demande par seconde au maximum.
    await wait(Math.max(0, lastRoute + 1100 - Date.now()));
    lastRoute = Date.now();
    let r;
    try { r = await getJson(url); } catch { continue; }
    if (r.ok) return parseRoutes(r.data);
    if (r.status === 400) return [];
  }
  throw new Error('route');
}

export function overpassQuery(routes) {
  const lines = routes.map((r) => simplify(r.pts, 4).map((p) => `${p[0].toFixed(5)},${p[1].toFixed(5)}`).join(','));
  const nodes = lines.map((l) => `node(around:12,${l})[highway~"^(traffic_signals|stop|give_way)$"];`).join('');
  const rings = lines.map((l) => `way(around:8,${l})[highway][junction~"^(roundabout|circular)$"];`).join('');
  return `[out:json][timeout:25];(${nodes})->.n;.n out;way(bn.n)[highway];out geom;(${rings});out geom;`;
}

// Copie locale des panneaux d'Île-de-France, préparée chaque semaine par GitHub (tools/panneaux.py).
let index;
const tileCache = new Map();
const NAMES = ['traffic_signals', 'stop', 'give_way'];

export function parseTiles(tiles) {
  const nodes = [], parents = new Map(), rings = [];
  const line = (la, lo, v) => {
    const pts = [];
    for (let i = 0; i < v.length; i += 2) pts.push([(la + v[i]) / 1e6, (lo + v[i + 1]) / 1e6]);
    return makeLine(pts);
  };
  for (const t of tiles) {
    for (const [la, lo, kind, dir, ways] of t.n) {
      const id = nodes.length, tags = { highway: NAMES[kind] };
      if (dir) tags.direction = dir === 1 ? 'forward' : 'backward';
      nodes.push({ id, p: [la / 1e6, lo / 1e6], tags });
      parents.set(id, ways.map(([ow, i, v]) => ({ way: { tags: { oneway: ow ? 'yes' : '' }, ...line(la, lo, v) }, i })));
    }
    for (const [la, lo, v] of t.r) rings.push(line(la, lo, v));
  }
  return { nodes, parents, rings };
}

export function tilesFor(routes, step) {
  const near = new Set(), under = new Set(), M = 0.003;
  const id = (la, lo) => `${Math.floor(la / step + 1e-9)}_${Math.floor(lo / step + 1e-9)}`;
  for (const r of routes) for (let s = 0; s <= r.cum[r.cum.length - 1] + 100; s += 100) {
    const [la, lo] = at(r, s);
    under.add(id(la, lo));
    for (const a of [-M, M]) for (const b of [-M, M]) near.add(id(la + a, lo + b));
  }
  return { near: [...near], under: [...under] };
}

async function localSigns(routes) {
  if (!index) {
    const r = await getJson('panneaux/index.json');
    if (!r.ok) return null;
    index = r.data;
  }
  const { near, under } = tilesFor(routes, index.step);
  if (!under.every((t) => index.full.includes(t))) return null;
  const tiles = await Promise.all(near.filter((t) => index.files.includes(t)).map(async (t) => {
    if (!tileCache.has(t)) {
      const r = await getJson(`panneaux/${t}.json?${index.date}`);
      if (!r.ok) throw new Error('signs');
      tileCache.set(t, r.data);
    }
    return tileCache.get(t);
  }));
  return parseTiles(tiles);
}

async function fetchSigns(routes) {
  try { const local = await localSigns(routes); if (local) return local; } catch { /* on passe au service public */ }
  const body = 'data=' + encodeURIComponent(overpassQuery(routes));
  for (let i = 0; i < OVERPASS.length; i++) {
    if (i) await wait(2000);
    try {
      const r = await getJson(OVERPASS[i], {
        method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      });
      // Overpass signale parfois une panne dans "remark" avec un code 200.
      if (r.ok && !/error/i.test(r.data.remark || '')) return parseSigns(r.data);
    } catch { /* on essaie le serveur suivant */ }
  }
  throw new Error('signs');
}

export function parseSigns(data) {
  const nodes = [], ways = new Map();
  for (const e of data.elements) {
    if (e.type === 'node') nodes.push({ id: e.id, p: [e.lat, e.lon], tags: e.tags || {} });
    else if (e.geometry) ways.set(e.id, { ids: e.nodes, tags: e.tags || {}, ...makeLine(e.geometry.map((g) => [g.lat, g.lon])) });
  }
  const parents = new Map();
  for (const w of ways.values()) w.ids.forEach((id, i) => {
    if (!parents.has(id)) parents.set(id, []);
    parents.get(id).push({ way: w, i });
  });
  const rings = [...ways.values()].filter((w) => /^(roundabout|circular)$/.test(w.tags.junction || ''));
  return { nodes, parents, rings };
}

const altiCache = new Map();
const key = (p) => p[1].toFixed(5) + ',' + p[0].toFixed(5);

export function altiUrl(points) {
  const lon = points.map((p) => p[1].toFixed(5)).join('|');
  const lat = points.map((p) => p[0].toFixed(5)).join('|');
  return `${ALTI}?lon=${encodeURIComponent(lon)}&lat=${encodeURIComponent(lat)}&resource=ign_rge_alti_wld&delimiter=${encodeURIComponent('|')}&zonly=true`;
}

export async function altitudes(points) {
  const todo = [...new Map(points.filter((p) => !altiCache.has(key(p))).map((p) => [key(p), p])).values()];
  for (let i = 0; i < todo.length; i += 120) {
    const part = todo.slice(i, i + 120);
    let ok = false;
    for (let n = 0; n < 3 && !ok; n++) {
      if (i || n) await wait(n ? 1200 : 260);
      try {
        const r = await getJson(altiUrl(part));
        if (r.ok && r.data.elevations?.length === part.length) {
          part.forEach((p, k) => {
            const e = r.data.elevations[k];
            const z = typeof e === 'number' ? e : e.z;
            altiCache.set(key(p), z > -1000 ? z : null);
          });
          ok = true;
        }
      } catch { /* nouvel essai */ }
    }
    if (!ok) throw new Error('alti');
  }
  return points.map((p) => altiCache.get(key(p)));
}

/* ---------- Repérage des arrêts ---------- */

// Le panneau concerne-t-il le sens dans lequel on arrive ?
function facesUs(node, route, s, parents) {
  const before = at(route, Math.max(0, s - 6));
  for (const { way, i } of parents.get(node.id) || []) {
    const pr = project(way, before);
    if (pr.d > 3) continue;
    const here = way.cum[i];
    const forward = pr.s < here;
    const tag = node.tags['traffic_signals:direction'] || node.tags.direction;
    if (tag === 'forward' || tag === 'backward') return (tag === 'forward') === forward;
    if (node.tags.highway === 'traffic_signals' || /^(yes|1|-1)$/.test(way.tags.oneway || '')) return true;
    // Sens non précisé : un panneau proche d'un bout de rue vise ceux qui vont vers ce bout.
    const end = way.cum[way.cum.length - 1];
    const ahead = forward ? end - here : here;
    const behind = end - ahead;
    return !(behind < 30 && ahead > 2 * behind);
  }
  return false;
}

// Écarte d'emblée tout ce qui est loin du trajet, pour rester rapide sur un téléphone.
function nearby(route, signs) {
  const G = 0.0005, cells = new Set(), k = (a, b) => a * 1e6 + b;
  for (let s = 0; s <= route.cum[route.cum.length - 1] + 20; s += 20) {
    const [la, lo] = at(route, s), a = Math.floor(la / G), b = Math.floor(lo / G);
    for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) cells.add(k(a + i, b + j));
  }
  const has = (p) => cells.has(k(Math.floor(p[0] / G), Math.floor(p[1] / G)));
  return { parents: signs.parents, nodes: signs.nodes.filter((n) => has(n.p)), rings: signs.rings.filter((r) => r.pts.some(has)) };
}

export function findStops(route, all) {
  const signs = nearby(route, all);
  const found = [];
  const total = route.cum[route.cum.length - 1];
  for (const n of signs.nodes) {
    const pr = project(route, n.p);
    if (pr.d > 4 || pr.s < 15 || pr.s > total - 5) continue;
    if (!facesUs(n, route, pr.s, signs.parents)) continue;
    found.push({ s: pr.s, kind: n.tags.highway === 'traffic_signals' ? 'signals' : n.tags.highway });
  }
  // Entrées de rond-point : premier point du trajet posé sur l'anneau.
  let inside = signs.rings.some((r) => project(r, route.pts[0]).d < 1.5);
  for (let i = 1; i < route.pts.length; i++) {
    const on = signs.rings.some((r) => project(r, route.pts[i]).d < 1.5);
    const nextOn = i + 1 < route.pts.length && signs.rings.some((r) => project(r, route.pts[i + 1]).d < 1.5);
    if (on && !inside && nextOn && route.cum[i] > 15) found.push({ s: route.cum[i] - 3, kind: 'roundabout' });
    inside = on;
  }
  found.sort((a, b) => a.s - b.s);
  // Un même carrefour porte souvent plusieurs feux ou panneaux : on n'en garde qu'un.
  const out = [];
  for (const f of found) {
    const last = out[out.length - 1];
    const gap = last && f.kind === 'signals' && last.kind === 'signals' ? 45 : 30;
    if (last && f.s - last.end < gap) {
      last.end = f.s;
      if (RANK[f.kind] < RANK[last.kind]) last.kind = f.kind;
    } else out.push({ s: f.s, end: f.s, kind: f.kind });
  }
  return out.map((o) => ({ s: o.s, kind: o.kind, p: at(route, o.s) }));
}

const BACK = [30, 20, 10, 0];
export const slopePoints = (route, stop) => BACK.map((b) => at(route, Math.max(0, stop.s - b)));

// Pente des 30 derniers mètres avant l'arrêt, en %. Positif : ça monte.
export function grade(stop, z) {
  if (z.some((v) => v == null)) return null;
  const x = BACK.map((b) => Math.max(0, stop.s - b));
  const mx = x.reduce((a, b) => a + b) / 4, mz = z.reduce((a, b) => a + b) / 4;
  let num = 0, den = 0;
  for (let i = 0; i < 4; i++) { num += (x[i] - mx) * (z[i] - mz); den += (x[i] - mx) ** 2; }
  return den ? (num / den) * 100 : 0;
}

/* ---------- Recherche complète ---------- */

async function analyse(routes) {
  const signs = await fetchSigns(routes);
  for (const r of routes) r.stops = findStops(r, signs);
  const pts = routes.flatMap((r) => r.stops.flatMap((s) => slopePoints(r, s)));
  const z = await altitudes(pts);
  let k = 0;
  for (const r of routes) for (const s of r.stops) { s.grade = grade(s, z.slice(k, k + 4)); k += 4; }
}

export const uphill = (route, limit) => route.stops.filter((s) => s.grade != null && s.grade >= limit);

export function compare(limit) {
  const sum = (r) => uphill(r, limit).reduce((a, s) => a + s.grade, 0);
  return (a, b) => uphill(a, limit).length - uphill(b, limit).length || sum(a) - sum(b) || a.time - b.time;
}

const same = (a, b) => Math.abs(a.length - b.length) < 25 && Math.abs(a.time - b.time) < 5
  && [0.25, 0.5, 0.75].every((f) => dist(at(a, f * a.length), at(b, f * b.length)) < 40);

// Garde le meilleur trajet, le plus rapide, et un intermédiaire s'il apporte quelque chose.
export function choose(all, opts) {
  const fastest = all.reduce((a, b) => (b.time < a.time ? b : a));
  const allowed = all.filter((r) => r.time <= fastest.time + opts.detour * 60 + 1).sort(compare(opts.limit));
  const best = allowed[0];
  const nBest = uphill(best, opts.limit).length, nFast = uphill(fastest, opts.limit).length;
  const mid = allowed.filter((r) => {
    const n = uphill(r, opts.limit).length;
    return n > nBest && n < nFast && r.time < best.time;
  })[0];
  return [...new Set([best, mid, fastest].filter(Boolean))];
}

export async function search(from, to, opts, progress = () => {}) {
  progress('Je cherche des trajets possibles…');
  const all = await fetchRoutes(from, to, opts, [], 2);
  if (!all.length) throw new Error('noroute');
  progress('Je repère les feux, stops et ronds-points…');
  await analyse(all);

  // On redemande un trajet en interdisant les arrêts en montée, plusieurs fois si besoin.
  const banned = [];
  let base = all[0];
  for (let round = 0; round < 3; round++) {
    const total = base.cum[base.cum.length - 1];
    const bad = uphill(base, opts.limit).filter((s) => s.s > 60 && s.s < total - 60);
    if (!bad.length) break;
    banned.push(...bad.map((s) => at(base, s.s - 8)));
    progress(`J’évite les arrêts en montée, essai ${round + 1}…`);
    let extra = [];
    try { extra = await fetchRoutes(from, to, opts, banned.slice(-40), 0); } catch { break; }
    const fresh = extra.filter((r) => !all.some((a) => same(a, r)));
    if (!fresh.length) break;
    try { await analyse(fresh); } catch { break; }
    all.push(...fresh);
    base = fresh[0];
    if (base.time > all[0].time + opts.detour * 60 + 300) break;
  }
  return all;
}

export async function profile(route, n = 90) {
  const total = route.cum[route.cum.length - 1];
  const s = Array.from({ length: n }, (_, i) => (i / (n - 1)) * total);
  const z = await altitudes(s.map((v) => at(route, v)));
  return s.map((v, i) => ({ s: v, z: z[i] })).filter((p) => p.z != null);
}

/* ---------- Envoi vers Google Maps ou Plans ---------- */

// Trois étapes, la limite de Google Maps dans un navigateur mobile. Placées d'abord là où le
// trajet s'écarte du plus rapide, et loin des carrefours.
export function viaPoints(route, fastest) {
  const total = route.cum[route.cum.length - 1];
  const picks = [];
  if (fastest && fastest !== route) {
    let start = null;
    const parts = [];
    for (let s = 0; s <= total; s += 40) {
      const off = project(fastest, at(route, s)).d > 30 && s < total - 40;
      if (off && start == null) start = s;
      if (!off && start != null) { parts.push([start, s]); start = null; }
    }
    parts.sort((a, b) => b[1] - b[0] - (a[1] - a[0]));
    picks.push(...parts.slice(0, 3).map(([a, b]) => (a + b) / 2));
  }
  for (const f of [0.5, 0.25, 0.75]) {
    if (picks.length >= 3) break;
    if (picks.every((p) => Math.abs(p - f * total) > total * 0.12)) picks.push(f * total);
  }
  const clear = (s) => route.stops.every((x) => Math.abs(x.s - s) > 35);
  return picks.sort((a, b) => a - b).map((s) => {
    for (let k = 0; k <= 200; k += 10) for (const v of [s + k, s - k]) if (v > 50 && v < total - 50 && clear(v)) return at(route, v);
    return at(route, s);
  });
}

const c = (p) => `${p[0].toFixed(6)},${p[1].toFixed(6)}`;
export function googleLink(from, to, vias) {
  const q = new URLSearchParams({ api: '1', destination: c(to), travelmode: 'driving' });
  if (from) q.set('origin', c(from));
  if (vias.length) q.set('waypoints', vias.map(c).join('|'));
  return 'https://www.google.com/maps/dir/?' + q;
}
export function appleLink(from, to, vias) {
  const q = new URLSearchParams();
  if (from) q.set('source', c(from));
  q.set('destination', c(to));
  vias.forEach((v) => q.append('waypoint', c(v)));
  q.set('mode', 'driving');
  return 'https://maps.apple.com/directions?' + q;
}
