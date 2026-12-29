"""Extrait les feux, stops, cédez-le-passage et ronds-points d'un fichier OpenStreetMap,
et les range par petites zones dans un dossier lisible par le site.

Usage : python panneaux.py ile-de-france-latest.osm.pbf dossier_sortie
"""
import json, math, os, sys
from collections import defaultdict
import osmium

STEP = 0.05   # taille d'une zone, en degrés
AROUND = 100  # longueur de rue gardée de chaque côté d'un panneau, en mètres
KINDS = {'traffic_signals': 0, 'stop': 1, 'give_way': 2}
NOT_ROADS = {'footway', 'cycleway', 'path', 'steps', 'pedestrian', 'track', 'bridleway', 'corridor',
             'platform', 'construction', 'proposed', 'elevator', 'bus_stop', 'raceway', 'busway'}

src, out = sys.argv[1:3]
tile = lambda lat, lon: (math.floor(lat / STEP + 1e-9), math.floor(lon / STEP + 1e-9))
e6 = lambda v: round(v * 1e6)


def dist(a, b):
    k = math.cos(math.radians(a[0]))
    return math.hypot(b[0] - a[0], (b[1] - a[1]) * k) * 111195


signs, parents, rings, seen = {}, defaultdict(list), [], set()
fp = osmium.FileProcessor(src).with_locations().with_filter(osmium.filter.KeyFilter('highway'))
for o in fp:
    kind = o.tags.get('highway')
    if o.is_node():
        if kind in KINDS:
            way = o.tags.get('traffic_signals:direction') or o.tags.get('direction') or ''
            signs[o.id] = (o.location.lat, o.location.lon, KINDS[kind], {'forward': 1, 'backward': 2}.get(way, 0))
    elif o.is_way() and kind not in NOT_ROADS:
        nodes = [(n.ref, n.location.lat, n.location.lon) for n in o.nodes if n.location.valid()]
        if len(nodes) < 2:
            continue
        pts = [n[1:] for n in nodes]
        seen.update(tile(*p) for p in pts)
        if o.tags.get('junction') in ('roundabout', 'circular'):
            rings.append(pts)
        oneway = 1 if o.tags.get('oneway') in ('yes', '1', '-1') else 0
        for i, n in enumerate(nodes):
            if n[0] not in signs:
                continue
            a = b = i
            d = 0
            while a > 0 and d < AROUND:
                d += dist(pts[a], pts[a - 1]); a -= 1
            d = 0
            while b < len(pts) - 1 and d < AROUND:
                d += dist(pts[b], pts[b + 1]); b += 1
            parents[n[0]].append((oneway, i - a, pts[a:b + 1]))

tiles = defaultdict(lambda: {'n': [], 'r': []})
for id_, (lat, lon, kind, way) in signs.items():
    if id_ not in parents:
        continue
    la, lo = e6(lat), e6(lon)
    ways = [[ow, i, [v for p in pts for v in (e6(p[0]) - la, e6(p[1]) - lo)]] for ow, i, pts in parents[id_]]
    tiles[tile(lat, lon)]['n'].append([la, lo, kind, way, ways])
for pts in rings:
    la, lo = e6(pts[0][0]), e6(pts[0][1])
    tiles[tile(*pts[0])]['r'].append([la, lo, [v for p in pts for v in (e6(p[0]) - la, e6(p[1]) - lo)]])

# Une zone est complète si toutes ses voisines ont aussi des routes (le bord de région est écarté).
full = [t for t in seen if all((t[0] + i, t[1] + j) in seen for i in (-1, 0, 1) for j in (-1, 0, 1))]
os.makedirs(out, exist_ok=True)
for t, data in tiles.items():
    with open(f'{out}/{t[0]}_{t[1]}.json', 'w') as f:
        json.dump(data, f, separators=(',', ':'))
stamp = osmium.io.Reader(src, osmium.osm.osm_entity_bits.NOTHING).header().get('osmosis_replication_timestamp', '')[:10]
with open(f'{out}/index.json', 'w') as f:
    json.dump({'date': stamp, 'step': STEP, 'full': sorted(f'{a}_{b}' for a, b in full),
               'files': sorted(f'{a}_{b}' for a, b in tiles)}, f, separators=(',', ':'))
used = sum(len(t['n']) for t in tiles.values())
print(f'{used} feux et panneaux, {len(rings)} ronds-points, {len(tiles)} zones, {len(full)} complètes, date {stamp}')
if len(sys.argv) < 4 and (used < 20000 or len(full) < 100):
    sys.exit('Extraction anormalement petite : le site en ligne reste inchangé.')
