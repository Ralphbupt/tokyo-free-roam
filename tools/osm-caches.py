#!/usr/bin/env python3
"""Rebuilds the three all-Tokyo OpenStreetMap caches from a Geofabrik extract, without Overpass.

    data/raw/osm-cache/tokyo.water.overpass.44km.json     sea coast, water, riverbanks in a 44 km box
    data/raw/osm-cache/tokyo.green.overpass.17.22km.json  parks, woods, cemeteries ... in a 17.22 km box
    data/raw/osm-cache/tokyo.far-roads.overpass.json      motorway/trunk/primary/secondary in a 16 km box

Read by tools/far-city.mjs and tools/nature-from-cache.mjs. They used to be Overpass answers saved by the
deleted ~/tokyo-nights project (tools/fetch-water.mjs, fetch-green.mjs, fetch-far-roads.mjs). This script
asks the same questions of a .osm.pbf and writes the answer in the shape Overpass gives for `out geom`:
{"elements": [{type, id, bounds, nodes, geometry: [{lat, lon}], tags}, {type: "relation", id, bounds,
members: [{type, ref, role, geometry | lat, lon}], tags}]}, ways before relations, each by id.

The boxes are squares around Shibuya station (35.658, 139.7016) of half-side R km, as those tools drew
them. A way is in a box when one of its nodes is inside or one of its segments crosses it; a relation
when one of its member nodes is inside or one of its member ways is (Overpass's own rule). Whole ways
and relations are written, not clipped, as Overpass does.

Needs pyosmium, outside the repository's own dependencies:
    python3 -m venv /tmp/osmenv && /tmp/osmenv/bin/pip install osmium
    curl -L -o data/raw/osm/kanto-latest.osm.pbf https://download.geofabrik.de/asia/japan/kanto-latest.osm.pbf
    /tmp/osmenv/bin/python -I tools/osm-caches.py data/raw/osm/kanto-latest.osm.pbf data/raw/osm-cache

(c) OpenStreetMap contributors, ODbL.
"""
import json
import math
import os
import sys
import time

import osmium

ORIGIN_LAT, ORIGIN_LON = 35.658, 139.7016


def box(r_km):
    d_lat = r_km / 110.54
    d_lon = r_km / (111.32 * math.cos(ORIGIN_LAT * math.pi / 180))
    return (ORIGIN_LAT - d_lat, ORIGIN_LON - d_lon, ORIGIN_LAT + d_lat, ORIGIN_LON + d_lon)  # S, W, N, E


GREEN_KINDS = [
    ('leisure', 'park'), ('leisure', 'garden'), ('leisure', 'golf_course'),
    ('leisure', 'pitch'), ('leisure', 'nature_reserve'),
    ('landuse', 'forest'), ('landuse', 'cemetery'), ('landuse', 'grass'),
    ('landuse', 'recreation_ground'), ('landuse', 'village_green'),
    ('natural', 'wood'), ('natural', 'scrub'),
]
ROADS = {'motorway', 'trunk', 'primary', 'secondary'}

# name, box, does a way qualify, does a relation qualify (by tags)
CACHES = [
    ('tokyo.water.overpass.44km.json', box(44),
     lambda t: t.get('natural') in ('coastline', 'water') or t.get('waterway') == 'riverbank',
     lambda t: t.get('natural') == 'water'),
    ('tokyo.green.overpass.17.22km.json', box(17.22),
     lambda t: any(t.get(k) == v for k, v in GREEN_KINDS),
     lambda t: any(t.get(k) == v for k, v in GREEN_KINDS)),
    ('tokyo.far-roads.overpass.json', box(16),
     lambda t: t.get('highway') in ROADS,
     lambda t: False),
]


def point_in(b, lat, lon):
    return b[0] <= lat <= b[2] and b[1] <= lon <= b[3]


def segment_hits(b, a, c):
    """Liang-Barsky: does segment a-c (lat, lon) touch box b?"""
    s, w, n, e = b
    t0, t1 = 0.0, 1.0
    dx, dy = c[1] - a[1], c[0] - a[0]
    for p, q in ((-dx, a[1] - w), (dx, e - a[1]), (-dy, a[0] - s), (dy, n - a[0])):
        if p == 0:
            if q < 0:
                return False
            continue
        t = q / p
        if p < 0:
            t0 = max(t0, t)
        else:
            t1 = min(t1, t)
        if t0 > t1:
            return False
    return True


def way_hits(b, geom):
    if any(point_in(b, lat, lon) for lat, lon in geom):
        return True
    return any(segment_hits(b, geom[i], geom[i + 1]) for i in range(len(geom) - 1))


def bounds(points):
    lats = [p[0] for p in points]
    lons = [p[1] for p in points]
    return {'minlat': min(lats), 'minlon': min(lons), 'maxlat': max(lats), 'maxlon': max(lons)}


def main(pbf, outdir):
    t_start = time.time()
    # 1. relations with any of the tags, and the ids of their members
    rels = {}
    for r in osmium.FileProcessor(pbf, osmium.osm.RELATION):
        t = dict(r.tags)
        if not any(rq(t) for _, _, _, rq in CACHES):
            continue
        rels[r.id] = {'tags': t, 'members': [(m.type, m.ref, m.role) for m in r.members]}
    want_ways = {ref for r in rels.values() for typ, ref, _ in r['members'] if typ == 'w'}
    want_nodes = {ref for r in rels.values() for typ, ref, _ in r['members'] if typ == 'n'}
    print(f'relations: {len(rels)} tagged, {len(want_ways)} member ways, {len(want_nodes)} member nodes '
          f'({time.time() - t_start:.0f} s)', flush=True)

    # 2. ways (tagged, or members of those relations) with their node locations, and the member nodes
    ways, nodes, broken = {}, {}, 0
    proc = osmium.FileProcessor(pbf, osmium.osm.NODE | osmium.osm.WAY).with_locations('sparse_mem_array')
    for o in proc:
        if o.is_node():
            if o.id in want_nodes:
                nodes[o.id] = (o.location.lat, o.location.lon)
            continue
        t = dict(o.tags)
        if o.id not in want_ways and not any(wq(t) for _, _, wq, _ in CACHES):
            continue
        try:
            geom = [(n.location.lat, n.location.lon) for n in o.nodes]
            ids = [n.ref for n in o.nodes]
        except osmium.InvalidLocationError:
            broken += 1
            continue
        ways[o.id] = {'tags': t, 'nodes': ids, 'geom': geom}
    print(f'ways: {len(ways)} kept, {broken} with nodes missing from the extract ({time.time() - t_start:.0f} s)',
          flush=True)

    def way_el(wid, w):
        return {'type': 'way', 'id': wid, 'bounds': bounds(w['geom']), 'nodes': w['nodes'],
                'geometry': [{'lat': la, 'lon': lo} for la, lo in w['geom']], 'tags': w['tags']}

    os.makedirs(outdir, exist_ok=True)
    for name, b, wq, rq in CACHES:
        els, missing = [], 0
        for wid in sorted(ways):
            w = ways[wid]
            if wq(w['tags']) and way_hits(b, w['geom']):
                els.append(way_el(wid, w))
        for rid in sorted(rels):
            r = rels[rid]
            if not rq(r['tags']):
                continue
            hit, members, pts = False, [], []
            for typ, ref, role in r['members']:
                if typ == 'w':
                    m = {'type': 'way', 'ref': ref, 'role': role}
                    w = ways.get(ref)
                    if w:
                        m['geometry'] = [{'lat': la, 'lon': lo} for la, lo in w['geom']]
                        pts += w['geom']
                        hit = hit or way_hits(b, w['geom'])
                    else:
                        missing += 1
                elif typ == 'n':
                    m = {'type': 'node', 'ref': ref, 'role': role}
                    if ref in nodes:
                        m['lat'], m['lon'] = nodes[ref]
                        pts.append(nodes[ref])
                        hit = hit or point_in(b, *nodes[ref])
                else:
                    m = {'type': 'relation', 'ref': ref, 'role': role}
                members.append(m)
            if hit:
                els.append({'type': 'relation', 'id': rid, 'bounds': bounds(pts), 'members': members,
                            'tags': r['tags']})
        path = os.path.join(outdir, name)
        with open(path, 'w') as f:
            json.dump({'version': 0.6, 'generator': 'tools/osm-caches.py from ' + os.path.basename(pbf),
                       'osm3s': {'copyright': 'The data included in this document is from www.openstreetmap.org. '
                                              'The data is made available under ODbL.'},
                       'elements': els}, f, separators=(',', ':'))
        nw = sum(1 for e in els if e['type'] == 'way')
        print(f'{name}: {nw} ways, {len(els) - nw} relations, {missing} member ways not in the extract, '
              f'{os.path.getsize(path) / 1e6:.1f} MB', flush=True)
    print(f'done in {time.time() - t_start:.0f} s')


if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit('usage: python -I tools/osm-caches.py <extract.osm.pbf> <out-dir>')
    main(sys.argv[1], sys.argv[2])
