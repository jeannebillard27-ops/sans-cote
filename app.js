import * as L from './vendor/leaflet/leaflet.js';
import { search, choose, uphill, profile, viaPoints, googleLink, appleLink, KINDS, dist } from './core.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('sanscote.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('sanscote.' + k, JSON.stringify(v)); } catch { /* navigation privée */ } },
};
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;
const fr = (n, d = 0) => n.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
const mins = (s) => Math.max(1, Math.round(s / 60));

/* ---------- Carte ---------- */

const map = L.map('map', { zoomControl: false }).setView([48.8566, 2.45], 11);
L.control.zoom({ position: 'bottomright', zoomInTitle: 'Zoomer', zoomOutTitle: 'Dézoomer' }).addTo(map);
map.attributionControl.setPrefix(false);
L.tileLayer('https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2&STYLE=normal&FORMAT=image/png&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}', {
  maxZoom: 19, attribution: '© IGN, © OpenStreetMap',
}).addTo(map);
const layer = L.layerGroup().addTo(map);

/* ---------- Adresses ---------- */

const picked = { from: null, to: null };
const recents = () => store.get('recents', []);

async function suggest(text) {
  const url = 'https://data.geopf.fr/geocodage/completion/?' + new URLSearchParams({
    text, type: 'StreetAddress,PositionOfInterest', maximumResponses: '8', terr: 'METROPOLE',
  });
  const res = await fetch(url);
  if (!res.ok) throw new Error('adresse');
  const data = await res.json();
  // Les lieux à moins de 80 km de l'autre adresse, ou de Paris par défaut, passent en premier.
  const ref = (picked.from || picked.to)?.p || [48.8566, 2.3522];
  const found = (data.results || []).map((r) => ({ label: r.fulltext, p: [r.y, r.x] }));
  const far = (f) => dist(f.p, ref) > 80000;
  return [...found.filter((f) => !far(f)), ...found.filter(far)];
}

function setPlace(which, place) {
  picked[which] = place;
  $(which).value = place ? place.label : '';
}

function combo(which) {
  const input = $(which), list = $(which + '-list');
  let items = [], active = -1, timer, turn = 0;
  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); active = -1; };
  const pick = (i) => { setPlace(which, items[i]); close(); if (which === 'from' && !picked.to) $('to').focus(); else input.blur(); };
  const mark = (i) => {
    active = i;
    [...list.children].forEach((li, k) => li.setAttribute('aria-selected', k === i));
    if (i >= 0) input.setAttribute('aria-activedescendant', `${which}-${i}`);
  };
  const show = (found) => {
    items = found;
    list.replaceChildren(...found.map((f, i) => {
      const [first, ...rest] = f.label.split(', ');
      const li = el('li', { id: `${which}-${i}` }, first, el('small', { textContent: rest.join(', ') }));
      li.setAttribute('role', 'option');
      li.addEventListener('pointerdown', (e) => e.preventDefault());
      li.addEventListener('click', () => pick(i));
      return li;
    }));
    list.hidden = !found.length;
    input.setAttribute('aria-expanded', String(!!found.length));
    mark(-1);
  };
  input.addEventListener('focus', () => { if (picked[which]) input.select(); else if (!input.value) show(recents()); });
  input.addEventListener('blur', () => setTimeout(close, 120));
  input.addEventListener('input', () => {
    picked[which] = null;
    clearTimeout(timer);
    const text = input.value.trim(), mine = ++turn;
    if (text.length < 3) return show(text ? [] : recents());
    timer = setTimeout(async () => {
      try { const r = await suggest(text); if (mine === turn && document.activeElement === input) show(r); } catch { /* la recherche affichera l'erreur */ }
    }, 250);
  });
  input.addEventListener('keydown', (e) => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); mark((active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length); }
    else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); pick(active); }
    else if (e.key === 'Escape') close();
  });
}
combo('from');
combo('to');

const HERE = 'Ma position';
const position = () => new Promise((ok, no) => {
  if (!navigator.geolocation) return no(new Error('gps'));
  navigator.geolocation.getCurrentPosition((g) => ok([g.coords.latitude, g.coords.longitude]), () => no(new Error('gps')), { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 });
});
$('locate').addEventListener('click', async () => {
  say('Je cherche ta position…');
  try { setPlace('from', { label: HERE, p: await position(), here: true }); say(''); }
  catch { fail('gps'); }
});
$('swap').addEventListener('click', () => {
  const a = picked.from, b = picked.to, ta = $('from').value, tb = $('to').value;
  picked.from = b; picked.to = a; $('from').value = tb; $('to').value = ta;
});

async function resolve(which) {
  if (picked[which]) return picked[which];
  const text = $(which).value.trim();
  if (!text) throw new Error('empty');
  const [first] = await suggest(text).catch(() => { throw new Error('address-net'); });
  if (!first) throw new Error(which === 'from' ? 'nofrom' : 'noto');
  setPlace(which, first);
  return first;
}

/* ---------- Réglages ---------- */

const opts = { limit: 4, detour: 10, noHighway: false, noToll: false, ...store.get('opts', {}) };
function paintOpts() {
  $('limit').value = opts.limit;
  $('limit-out').textContent = `${opts.limit} %`;
  $('detour').value = opts.detour;
  $('noHighway').checked = opts.noHighway;
  $('noToll').checked = opts.noToll;
  $('summary').textContent = `(dès ${opts.limit} %, détour ${opts.detour} min)`;
}
paintOpts();
$('options').addEventListener('input', () => {
  const old = { ...opts };
  Object.assign(opts, { limit: +$('limit').value, detour: +$('detour').value, noHighway: $('noHighway').checked, noToll: $('noToll').checked });
  store.set('opts', opts);
  paintOpts();
  if (!current) return;
  if (old.noHighway !== opts.noHighway || old.noToll !== opts.noToll) say('Relance la recherche pour appliquer ce réglage.');
  else { show(); say('Trajets reclassés. Relance la recherche pour en trouver d’autres.'); }
});

/* ---------- Recherche ---------- */

const say = (t) => { $('status').className = ''; $('status').textContent = t; };
const ERRORS = {
  empty: 'Indique un départ et une arrivée.',
  nofrom: 'Adresse de départ introuvable. Ajoute la ville.',
  noto: 'Adresse d’arrivée introuvable. Ajoute la ville.',
  gps: 'Position indisponible. Autorise la localisation pour ce site dans ton téléphone, ou tape une adresse.',
  far: 'Trajet trop long : cette version s’arrête à 80 km à vol d’oiseau.',
  near: 'Le départ et l’arrivée sont au même endroit.',
  noroute: 'Aucun trajet en voiture entre ces deux adresses.',
  route: 'Le service de trajets ne répond pas. Réessaie dans une minute.',
  signs: 'Le service des feux et panneaux est saturé. Réessaie dans une minute.',
  alti: 'Le service d’altitude ne répond pas. Réessaie dans une minute.',
  'address-net': 'La recherche d’adresse ne répond pas. Vérifie ta connexion.',
};
function fail(code) { say(ERRORS[code] || 'Un problème est survenu. Vérifie ta connexion et réessaie.'); $('status').className = 'error'; }

let current = null; // { from, to, all, routes, selected }

$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if ($('go').disabled) return;
  document.activeElement?.blur();
  $('go').disabled = true;
  // On masque l'ancien trajet pour ne jamais ouvrir le mauvais.
  current = null;
  layer.clearLayers();
  $('result').hidden = $('more').hidden = true;
  try {
    const from = await resolve('from'), to = await resolve('to');
    const d = dist(from.p, to.p);
    if (d < 100) throw new Error('near');
    if (d > 80000) throw new Error('far');
    const all = await search(from.p, to.p, { ...opts }, say);
    current = { from, to, all };
    store.set('recents', [to, from, ...recents()].filter((x, i, a) => !x.here && a.findIndex((y) => y.label === x.label) === i).slice(0, 5));
    say('');
    show();
    if (matchMedia('(max-width: 899px)').matches) $('result').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  } catch (err) { fail(err.message); }
  $('go').disabled = false;
});

function show() {
  current.routes = choose(current.all, opts);
  current.fastest = current.all.reduce((a, b) => (b.time < a.time ? b : a));
  $('result').hidden = $('more').hidden = false;
  map.invalidateSize();
  select(current.routes[0]);
}

function select(route) {
  current.selected = route;
  const { routes, fastest, from, to } = current;
  const up = uphill(route, opts.limit);
  const nFast = uphill(fastest, opts.limit).length;
  const extra = Math.round((route.time - fastest.time) / 60);
  $('verdict').textContent = up.length ? plural(up.length, 'arrêt en montée', 'arrêts en montée') : 'Aucun arrêt en montée repéré';
  $('verdict-sub').textContent = route === fastest
    ? (routes.length === 1 ? 'C’est aussi le trajet le plus rapide trouvé.' : 'C’est le trajet le plus rapide.')
    : `${extra > 0 ? `${extra} min de plus` : 'Même durée'} que le plus rapide, qui en a ${nFast}.`;

  $('choices').hidden = routes.length < 2;
  $('choices').replaceChildren(...routes.map((r, i) => {
    const n = uphill(r, opts.limit).length;
    const b = el('button', { type: 'button', className: 'choice' },
      el('span', { textContent: i === 0 ? 'Conseillé' : r === fastest ? 'Plus rapide' : 'Intermédiaire' }),
      el('b', { textContent: `${mins(r.time)} min` }),
      el('span', { textContent: `${fr(r.length / 1000, 1)} km, ${n} en montée` }));
    b.setAttribute('aria-pressed', String(r === route));
    b.addEventListener('click', () => select(r));
    return b;
  }));

  draw(route, up);
  listStops(route, up);
  drawProfile(route, up);
  const vias = viaPoints(route, fastest);
  const start = from.here ? null : from.p;
  $('google').href = googleLink(start, to.p, vias);
  $('apple').href = appleLink(start, to.p, vias);
}

const hard = (s) => s.grade >= opts.limit + 3;
const signIcon = (s) => L.divIcon({
  className: 'sign', iconSize: [44, 40], iconAnchor: [22, 38],
  html: `<svg viewBox="0 0 48 44" aria-hidden="true"><path d="M24 4 45 40H3Z" fill="#fff" stroke="${hard(s) ? '#d3202f' : '#e08a00'}" stroke-width="4.5" stroke-linejoin="round"/></svg><b>${Math.round(s.grade)}%</b>`,
});

function draw(route, up) {
  layer.clearLayers();
  for (const r of current.routes) if (r !== route) L.polyline(r.pts, { color: '#66748a', weight: 5, opacity: 0.6 }).on('click', () => select(r)).addTo(layer);
  L.polyline(route.pts, { color: '#fff', weight: 10, interactive: false }).addTo(layer);
  L.polyline(route.pts, { color: '#0f4fae', weight: 6, interactive: false }).addTo(layer);
  for (const s of route.stops) if (!up.includes(s)) L.circleMarker(s.p, { radius: 4, color: '#0a3a82', weight: 2, fillColor: '#fff', fillOpacity: 1 }).bindPopup(label(s)).addTo(layer);
  for (const s of up) s.marker = L.marker(s.p, { icon: signIcon(s), title: label(s), alt: label(s) }).bindPopup(label(s)).addTo(layer);
  L.marker(route.pts[0], { icon: L.divIcon({ className: 'end', iconSize: [18, 18] }), title: 'Départ', alt: 'Départ' }).addTo(layer);
  L.marker(route.pts.at(-1), { icon: L.divIcon({ className: 'end b', iconSize: [18, 18] }), title: 'Arrivée', alt: 'Arrivée' }).addTo(layer);
  map.fitBounds(L.latLngBounds(route.pts), { paddingTopLeft: [28, 48], paddingBottomRight: [28, 28], animate: false });
}

const label = (s) => `${KINDS[s.kind]}, ${s.grade == null ? 'pente inconnue' : s.grade >= 0.5 ? `montée de ${fr(s.grade, 1)} %` : s.grade <= -0.5 ? `descente de ${fr(-s.grade, 1)} %` : 'terrain plat'}`;

function listStops(route, up) {
  const unknown = route.stops.filter((s) => s.grade == null).length;
  const rows = up.map((s) => {
    const b = el('button', { type: 'button' },
      el('b', { textContent: `${fr(s.grade, 1)} %`, className: hard(s) ? 'hard' : '' }),
      el('span', { textContent: KINDS[s.kind] }),
      el('small', { textContent: `à ${fr(s.s / 1000, 1)} km du départ` }));
    b.addEventListener('click', () => {
      map.setView(s.p, 17);
      s.marker.openPopup();
      $('map').scrollIntoView({ block: 'nearest' });
    });
    return el('li', {}, b);
  });
  if (!up.length) rows.push(el('li', {}, el('p', { textContent: `Aucun arrêt repéré à ${opts.limit} % de pente ou plus.` })));
  const rest = route.stops.length - up.length - unknown;
  if (rest) rows.push(el('li', {}, el('p', { className: 'note', textContent: `${plural(rest, 'autre arrêt possible', 'autres arrêts possibles')} sur du plat, en descente ou en pente plus douce.` })));
  if (unknown) rows.push(el('li', {}, el('p', { className: 'note', textContent: `${plural(unknown, 'arrêt', 'arrêts')} sans altitude connue.` })));
  $('stops').replaceChildren(...rows);
}

async function drawProfile(route, up) {
  const box = $('profile');
  box.replaceChildren(el('figcaption', { textContent: 'Chargement du relief…' }));
  try { route.profile ??= await profile(route); } catch { route.profile = null; }
  if (current?.selected !== route) return;
  const pr = route.profile;
  if (!pr || pr.length < 2) { box.replaceChildren(el('figcaption', { textContent: 'Relief indisponible pour le moment.' })); return; }
  const W = 360, H = 120, zs = pr.map((p) => p.z), lo = Math.min(...zs), hi = Math.max(...zs);
  const span = Math.max(20, hi - lo), end = pr.at(-1).s;
  const X = (s) => (s / end) * W, Y = (z) => H - 6 - ((z - lo) / span) * (H - 34);
  const zAt = (s) => { const i = Math.max(1, pr.findIndex((p) => p.s >= s)); const a = pr[i - 1], b = pr[i]; return a.z + ((s - a.s) / (b.s - a.s)) * (b.z - a.z); };
  const line = pr.map((p) => `${X(p.s).toFixed(1)},${Y(p.z).toFixed(1)}`).join(' ');
  const marks = up.map((s) => { const x = X(s.s), y = Y(zAt(s.s)) - 4; return `<path d="M${x.toFixed(1)} ${(y - 13).toFixed(1)}l7.5 13h-15z" fill="#fff" stroke="${hard(s) ? '#d3202f' : '#e08a00'}" stroke-width="2.5" stroke-linejoin="round"/>`; }).join('');
  box.innerHTML = `<svg viewBox="-10 0 ${W + 20} ${H}" role="img" aria-label="Profil d’altitude du trajet"><polygon points="0,${H} ${line} ${W},${H}" fill="#dbe5f4"/><polyline points="${line}" fill="none" stroke="#0a3a82" stroke-width="2.5" stroke-linejoin="round"/>${marks}</svg>`;
  box.append(el('figcaption', { textContent: `Altitude de ${fr(lo)} à ${fr(hi)} m. Les triangles marquent les arrêts en montée.` }));
}
