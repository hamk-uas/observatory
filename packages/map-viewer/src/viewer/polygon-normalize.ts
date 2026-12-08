import type { LonLat } from './custom-polygon';

/** One polygon: `[outerRing, ...holeRings]`, each ring an open list of WGS84 `[lon, lat]` vertices. */
export type PolygonRings = readonly (readonly LonLat[])[];

/** Fill rule used to interpret self-intersecting rings: OpenLayers/Canvas (`nonzero`) or GDAL/OGC (`evenodd`). */
export type WindingRule = 'nonzero' | 'evenodd';

const coordEps = 1e-9;
const paramEps = 1e-9;
const denomEps = 1e-12;
const tau = Math.PI * 2;

/** Non-zero winding number of `point` in `ring` (same half-open rule as OpenLayers and `mask-raster.ts`). */
export function windingNumber(point: LonLat, ring: readonly LonLat[]): number {
  const [px, py] = point;
  let winding = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const [x1, y1] = ring[i]!;
    const [x2, y2] = ring[(i + 1) % n]!;
    if (y1 <= py) {
      if (y2 > py && (x2 - x1) * (py - y1) - (px - x1) * (y2 - y1) > 0) winding++;
    } else if (y2 <= py && (x2 - x1) * (py - y1) - (px - x1) * (y2 - y1) < 0) {
      winding--;
    }
  }
  return winding;
}

function insideRing(point: LonLat, ring: readonly LonLat[], rule: WindingRule): boolean {
  const w = windingNumber(point, ring);
  return rule === 'evenodd' ? (Math.abs(w) % 2) === 1 : w !== 0;
}

/** Exact coverage predicate for a list of polygons with optional holes under the chosen winding rule. */
export function isCoveredByPolygons(point: LonLat, polygons: readonly PolygonRings[], rule: WindingRule = 'nonzero'): boolean {
  return polygons.some(rings =>
    rings.length > 0
    && insideRing(point, rings[0]!, rule)
    && rings.slice(1).every(hole => !insideRing(point, hole, rule)),
  );
}

/** Twice the signed area of an open ring (> 0 for CCW outer rings, < 0 for CW holes). */
export function signedArea2(ring: readonly LonLat[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i]!;
    const [x2, y2] = ring[(i + 1) % ring.length]!;
    sum += x1 * y2 - x2 * y1;
  }
  return sum;
}

/** Returns a copy of `ring` oriented counterclockwise (`ccw = true`) or clockwise (`ccw = false`). */
export function orientRing(ring: readonly LonLat[], ccw: boolean): LonLat[] {
  const area = signedArea2(ring);
  if ((ccw && area < 0) || (!ccw && area > 0)) return [...ring].reverse();
  return [...ring];
}

/** Returns true if any ring self-intersects or any pair of rings improperly intersects/overlaps. */
export function hasSelfIntersection(polygons: readonly PolygonRings[]): boolean {
  interface TaggedSeg { a: LonLat; b: LonLat; ringId: number; segIndex: number; ringLen: number }
  const segments: TaggedSeg[] = [];
  let ringId = 0;
  for (const rings of polygons) {
    for (const ring of rings) {
      const n = ring.length;
      if (n < 3) continue;
      for (let i = 0; i < n; i++) {
        const a = ring[i]!, b = ring[(i + 1) % n]!;
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) > coordEps) {
          segments.push({ a, b, ringId, segIndex: i, ringLen: n });
        }
      }
      ringId++;
    }
  }
  for (let i = 0; i < segments.length; i++) {
    const s1 = segments[i]!;
    const dax = s1.b[0] - s1.a[0], day = s1.b[1] - s1.a[1];
    const lenA = Math.hypot(dax, day);
    const minAx = Math.min(s1.a[0], s1.b[0]) - coordEps, maxAx = Math.max(s1.a[0], s1.b[0]) + coordEps;
    const minAy = Math.min(s1.a[1], s1.b[1]) - coordEps, maxAy = Math.max(s1.a[1], s1.b[1]) + coordEps;
    for (let j = i + 1; j < segments.length; j++) {
      const s2 = segments[j]!;
      if (Math.max(s2.a[0], s2.b[0]) < minAx || Math.min(s2.a[0], s2.b[0]) > maxAx
        || Math.max(s2.a[1], s2.b[1]) < minAy || Math.min(s2.a[1], s2.b[1]) > maxAy) continue;
      const adjacent = s1.ringId === s2.ringId
        && ((s1.segIndex + 1) % s1.ringLen === s2.segIndex || (s2.segIndex + 1) % s2.ringLen === s1.segIndex);
      const dbx = s2.b[0] - s2.a[0], dby = s2.b[1] - s2.a[1];
      const qpx = s2.a[0] - s1.a[0], qpy = s2.a[1] - s1.a[1];
      const denom = dax * dby - day * dbx;
      if (Math.abs(denom) > denomEps) {
        if (adjacent) continue;
        const t = (qpx * dby - qpy * dbx) / denom;
        const u = (qpx * day - qpy * dax) / denom;
        if (t > paramEps && t < 1 - paramEps && u > paramEps && u < 1 - paramEps) return true;
        // Touching interior of another segment at an endpoint also breaks simplicity.
        if ((t >= -paramEps && t <= 1 + paramEps && u > paramEps && u < 1 - paramEps)
          || (u >= -paramEps && u <= 1 + paramEps && t > paramEps && t < 1 - paramEps)) return true;
      } else {
        const dist = Math.abs(qpx * day - qpy * dax) / lenA;
        if (dist <= coordEps) {
          const lenA2 = dax * dax + day * day;
          const t0 = ((s2.a[0] - s1.a[0]) * dax + (s2.a[1] - s1.a[1]) * day) / lenA2;
          const t1 = ((s2.b[0] - s1.a[0]) * dax + (s2.b[1] - s1.a[1]) * day) / lenA2;
          const lo = Math.max(0, Math.min(t0, t1));
          const hi = Math.min(1, Math.max(t0, t1));
          if (hi - lo > paramEps) return true;
        }
      }
    }
  }
  return false;
}

function pointSegmentDistance(p: LonLat, a: LonLat, b: LonLat): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function simplifyCollinear(ring: readonly [number, number][]): [number, number][] {
  const current = ring.slice();
  let changed = true;
  while (changed && current.length >= 3) {
    changed = false;
    for (let i = 0; i < current.length; i++) {
      const prev = current[(i - 1 + current.length) % current.length]!;
      const curr = current[i]!;
      const next = current[(i + 1) % current.length]!;
      const dx1 = curr[0] - prev[0], dy1 = curr[1] - prev[1];
      const dx2 = next[0] - curr[0], dy2 = next[1] - curr[1];
      const len1 = Math.hypot(dx1, dy1), len2 = Math.hypot(dx2, dy2);
      if (len1 <= coordEps || len2 <= coordEps) {
        current.splice(i, 1);
        changed = true;
        break;
      }
      const cross = Math.abs(dx1 * dy2 - dy1 * dx2) / (len1 * len2);
      const dot = dx1 * dx2 + dy1 * dy2;
      if (cross < 1e-8 && dot > 0) {
        current.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return current;
}

/**
 * Removes uninformative segments (those with identical coverage on both sides) and produces strictly
 * valid RFC 7946 + OGC Simple Features rings (CCW outer rings, CW holes) preserving exact coverage
 * under `rule` (`'nonzero'` for OpenLayers/user-drawn, `'evenodd'` for GDAL/imported GeoJSON).
 */
export function normalizeCustomPolygons(polygons: readonly PolygonRings[], rule: WindingRule = 'nonzero'): PolygonRings[] {
  interface RawSeg { a: LonLat; b: LonLat }
  const rawSegments: RawSeg[] = [];
  for (const rings of polygons) {
    for (const ring of rings) {
      if (ring.length < 3) continue;
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]!;
        const b = ring[(i + 1) % ring.length]!;
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) > coordEps) rawSegments.push({ a, b });
      }
    }
  }
  if (rawSegments.length < 3) return polygons.map(rings => rings.map(ring => ring.slice()));

  // 1. Collect all pairwise intersection / collinear overlap split parameters on each segment.
  const splits: number[][] = rawSegments.map(() => [0, 1]);
  for (let i = 0; i < rawSegments.length; i++) {
    const { a: a1, b: a2 } = rawSegments[i]!;
    const dax = a2[0] - a1[0], day = a2[1] - a1[1];
    const lenA = Math.hypot(dax, day);
    const minAx = Math.min(a1[0], a2[0]) - coordEps, maxAx = Math.max(a1[0], a2[0]) + coordEps;
    const minAy = Math.min(a1[1], a2[1]) - coordEps, maxAy = Math.max(a1[1], a2[1]) + coordEps;
    for (let j = i + 1; j < rawSegments.length; j++) {
      const { a: b1, b: b2 } = rawSegments[j]!;
      if (Math.max(b1[0], b2[0]) < minAx || Math.min(b1[0], b2[0]) > maxAx
        || Math.max(b1[1], b2[1]) < minAy || Math.min(b1[1], b2[1]) > maxAy) continue;
      const dbx = b2[0] - b1[0], dby = b2[1] - b1[1];
      const qpx = b1[0] - a1[0], qpy = b1[1] - a1[1];
      const denom = dax * dby - day * dbx;
      if (Math.abs(denom) > denomEps) {
        const t = (qpx * dby - qpy * dbx) / denom;
        const u = (qpx * day - qpy * dax) / denom;
        if (t >= -paramEps && t <= 1 + paramEps && u >= -paramEps && u <= 1 + paramEps) {
          splits[i]!.push(Math.max(0, Math.min(1, t)));
          splits[j]!.push(Math.max(0, Math.min(1, u)));
        }
      } else {
        // Parallel: check collinearity and split at overlapping endpoints.
        const dist = Math.abs(qpx * day - qpy * dax) / lenA;
        if (dist <= coordEps) {
          const lenA2 = dax * dax + day * day;
          const lenB2 = dbx * dbx + dby * dby;
          for (const pt of [b1, b2]) {
            const t = ((pt[0] - a1[0]) * dax + (pt[1] - a1[1]) * day) / lenA2;
            if (t > paramEps && t < 1 - paramEps) splits[i]!.push(t);
          }
          for (const pt of [a1, a2]) {
            const u = ((pt[0] - b1[0]) * dbx + (pt[1] - b1[1]) * dby) / lenB2;
            if (u > paramEps && u < 1 - paramEps) splits[j]!.push(u);
          }
        }
      }
    }
  }

  // 2. Build merged vertices and deduplicated elementary undirected segments.
  const vertices: [number, number][] = [];
  const internVertex = (x: number, y: number): number => {
    for (let i = 0; i < vertices.length; i++) {
      if (Math.hypot(vertices[i]![0] - x, vertices[i]![1] - y) <= coordEps) return i;
    }
    vertices.push([x, y]);
    return vertices.length - 1;
  };

  const elementary: [number, number][] = [];
  const seenSeg = new Set<string>();
  for (let i = 0; i < rawSegments.length; i++) {
    const { a, b } = rawSegments[i]!;
    const params = splits[i]!.sort((left, right) => left - right);
    const unique: number[] = [];
    for (const t of params) {
      if (!unique.length || t - unique.at(-1)! > paramEps) unique.push(t);
    }
    for (let k = 0; k + 1 < unique.length; k++) {
      const t1 = unique[k]!, t2 = unique[k + 1]!;
      const u = internVertex(a[0] + t1 * (b[0] - a[0]), a[1] + t1 * (b[1] - a[1]));
      const v = internVertex(a[0] + t2 * (b[0] - a[0]), a[1] + t2 * (b[1] - a[1]));
      if (u === v) continue;
      const key = u < v ? `${u}:${v}` : `${v}:${u}`;
      if (!seenSeg.has(key)) {
        seenSeg.add(key);
        elementary.push([u, v]);
      }
    }
  }

  // 3. Probe both sides of every elementary segment's midpoint against the exact original coverage.
  //    Discard segments with identical coverage on both sides; orient surviving boundary segments
  //    so interior lies on the LEFT (CCW outer rings, CW hole rings).
  interface HalfEdge { from: number; to: number; angle: number; used: boolean }
  const halfEdges: HalfEdge[] = [];
  const outgoing = new Map<number, HalfEdge[]>();
  const addEdge = (from: number, to: number) => {
    const p1 = vertices[from]!, p2 = vertices[to]!;
    const edge: HalfEdge = { from, to, angle: Math.atan2(p2[1] - p1[1], p2[0] - p1[0]), used: false };
    halfEdges.push(edge);
    let list = outgoing.get(from);
    if (!list) outgoing.set(from, list = []);
    list.push(edge);
  };

  for (let i = 0; i < elementary.length; i++) {
    const [u, v] = elementary[i]!;
    const p1 = vertices[u]!, p2 = vertices[v]!;
    const dx = p2[0] - p1[0], dy = p2[1] - p1[1];
    const len = Math.hypot(dx, dy);
    if (len <= coordEps) continue;
    const mid: [number, number] = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
    let minDist = Infinity;
    for (let j = 0; j < elementary.length; j++) {
      if (i === j) continue;
      const [ou, ov] = elementary[j]!;
      const d = pointSegmentDistance(mid, vertices[ou]!, vertices[ov]!);
      if (d < minDist) minDist = d;
    }
    const eps = Math.max(1e-11, Math.min(1e-6, 0.25 * len, 0.25 * minDist));
    const nx = -dy / len, ny = dx / len;
    const leftIn = isCoveredByPolygons([mid[0] + eps * nx, mid[1] + eps * ny], polygons, rule);
    const rightIn = isCoveredByPolygons([mid[0] - eps * nx, mid[1] - eps * ny], polygons, rule);
    if (leftIn === rightIn) continue;
    if (leftIn) addEdge(u, v);
    else addEdge(v, u);
  }

  if (!halfEdges.length) return [];

  // 4. Trace directed half-edges into simple closed rings, hugging the interior on the left at pinch vertices.
  const traced: [number, number][][] = [];
  for (const startEdge of halfEdges) {
    if (startEdge.used) continue;
    const ring: [number, number][] = [];
    let current: HalfEdge | undefined = startEdge;
    while (current && !current.used) {
      current.used = true;
      ring.push(vertices[current.from]!);
      const candidates: HalfEdge[] = (outgoing.get(current.to) ?? []).filter(edge => !edge.used);
      if (!candidates.length) break;
      if (candidates.length === 1) {
        current = candidates[0]!;
        continue;
      }
      // Reverse incoming direction (to -> from); smallest positive CW turn hugs the interior on the left.
      const prev = vertices[current.from]!, curr = vertices[current.to]!;
      const inAngle = Math.atan2(prev[1] - curr[1], prev[0] - curr[0]);
      let best = candidates[0]!;
      let bestCw = Infinity;
      for (const candidate of candidates) {
        let cw = (inAngle - candidate.angle) % tau;
        if (cw <= 0) cw += tau;
        if (cw < bestCw) { bestCw = cw; best = candidate; }
      }
      current = best;
    }
    const simplified = simplifyCollinear(ring);
    if (simplified.length >= 3 && Math.abs(signedArea2(simplified)) > denomEps) {
      traced.push(simplified);
    }
  }

  // 5. Partition traced rings into outer rings (area > 0) and hole rings (area < 0), assigning each hole
  //    to its smallest enclosing outer ring.
  const outers: { ring: [number, number][]; area: number; holes: [number, number][][] }[] = [];
  const holes: [number, number][][] = [];
  for (const ring of traced) {
    const area = signedArea2(ring);
    if (area > 0) outers.push({ ring, area, holes: [] });
    else if (area < 0) holes.push(ring);
  }

  for (const hole of holes) {
    // Pick a probe point strictly inside the hole (slightly to the right of its first CW edge).
    const p1 = hole[0]!, p2 = hole[1]!;
    const dx = p2[0] - p1[0], dy = p2[1] - p1[1];
    const len = Math.hypot(dx, dy);
    const probe: LonLat = len > coordEps
      ? [(p1[0] + p2[0]) / 2 + 1e-7 * (dy / len), (p1[1] + p2[1]) / 2 - 1e-7 * (dx / len)]
      : p1;
    let parent: typeof outers[number] | undefined;
    for (const outer of outers) {
      if (windingNumber(probe, outer.ring) !== 0 && (!parent || outer.area < parent.area)) {
        parent = outer;
      }
    }
    if (parent) parent.holes.push(hole);
  }

  const result: PolygonRings[] = outers.map(outer => [outer.ring, ...outer.holes]);
  return result.length ? result : polygons.map(rings => rings.map(ring => ring.slice()));
}

/**
 * Converts polygons to RFC 7946 + OGC Simple Features rings under `rule` (`'nonzero'` or `'evenodd'`),
 * reporting whether self-intersections/overlaps were detected and dissolved.
 */
export function toRfcOgcPolygons(
  polygons: readonly PolygonRings[],
  rule: WindingRule = 'nonzero',
): { polygons: PolygonRings[]; selfIntersecting: boolean } {
  const selfIntersecting = hasSelfIntersection(polygons);
  if (!selfIntersecting && polygons.length === 1 && polygons[0]!.length === 1) {
    return { polygons: [[orientRing(polygons[0]![0]!, true)]], selfIntersecting: false };
  }
  const normalized = normalizeCustomPolygons(polygons, rule);
  return { polygons: normalized, selfIntersecting };
}
