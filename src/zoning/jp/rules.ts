/**
 * Japanese building-envelope rules as "allowed region" solids.
 *
 * CLAUDE.md: every rule is a pure function that returns a limit surface;
 * envelope.ts intersects them. Each rule here provides
 *   - heightAt(p): the analytic height limit at plan point p (Infinity when
 *     the rule does not limit p), used by tests and by the UI probe, and
 *   - build(M, box): the allowed region as a Manifold solid inside `box`.
 *
 * Frame: X east, Y north, Z up (metres), right-handed. The site ring is
 * counter-clockwise, so each edge's inward normal is its direction rotated
 * +90°.
 *
 * Every rule cites its article. Interpretations that need an architect's
 * check are marked TODO(legal-review) and listed in todo.md 開放問題.
 */

import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import table from './zoning-table.json';

export type Vec2 = [number, number];

export type ZoneCategory = 'lowRise' | 'midRise' | 'residential' | 'commercial' | 'industrial';

export interface EdgeSpec {
  kind: 'road' | 'adjacent';
  /** 前面道路の幅員 (m), road edges only. */
  roadWidth?: number;
  /** 後退距離 (m) for 道路斜線の後退緩和 (法56条2項), road edges only. */
  setback?: number;
}

export interface JpZoningInput {
  /** Site boundary, counter-clockwise in (east, north). */
  ring: Vec2[];
  /** One spec per edge; edge k runs from ring[k] to ring[k + 1]. */
  edges: EdgeSpec[];
  /** PLATEAU Common_districtsAndZonesType code, 1-13. */
  zoneCode: number;
  /** 指定容積率 (%). */
  floorAreaRate: number;
  /** 指定建蔽率 (%). */
  buildingCoverageRate: number;
  /** 絶対高さ (m) for low-rise zones, from 都市計画 (法55条). */
  absoluteHeight?: number;
  /** 絶対高さ型高度地区の最高限度 (m) (法58条). */
  heightDistrictMax?: number;
  /** 東京都の斜線型高度地区 1-3 (法58条); not in PLATEAU data, chosen by the user. */
  tokyoHeightDistrict?: '1' | '2' | '3';
  /** 日影規制の対象区域か (exempts 北側斜線 in 中高層 zones, 法56条1項3号). */
  shadowRegulation?: boolean;
}

export type RuleGroup = 'absolute' | 'heightDistrict' | 'road' | 'adjacent' | 'north' | 'tokyoHeight';

export const GROUP_LABELS: Record<RuleGroup, string> = {
  absolute: 'Absolute height limit', // 絶対高さ
  heightDistrict: 'Height control district (absolute type)', // 高度地区（絶対高さ型）
  road: 'Road setback plane', // 道路斜線
  adjacent: 'Adjacent-lot setback plane', // 隣地斜線
  north: 'North-side setback plane', // 北側斜線
  tokyoHeight: 'Height control district (slant-plane type)', // 高度地区（斜線型）
};

export interface LimitRule {
  id: string;
  group: RuleGroup;
  label: string;
  law: string;
  heightAt(p: Vec2): number;
  build(M: ManifoldToplevel, box: BoxSpec): Manifold;
}

export interface BoxSpec {
  min: Vec2;
  max: Vec2;
  height: number;
}

interface ZoneRules {
  road: { slope: number; law: string } | null;
  adjacent: { rise: number; slope: number; law: string } | null;
  north: { rise: number; slope: number; law: string; exemptWithShadowRegulation?: boolean } | null;
  absoluteHeight: { law: string } | null;
  roadWidthFactor: number;
}

export function zoneInfo(code: number): { name: string; category: ZoneCategory; rules: ZoneRules } {
  const z = (table.zones as Record<string, { name: string; category: string }>)[String(code)];
  if (!z) throw new Error(`Use district code ${code} is not supported (1-13)`);
  const category = z.category as ZoneCategory;
  return { name: z.name, category, rules: (table.rules as Record<string, ZoneRules>)[category] };
}

/** 別表第3 (は)欄: 道路斜線の適用距離 (m). */
export function roadApplicationDistance(category: ZoneCategory, floorAreaRate: number): number {
  const rows = (table.roadApplicationDistance as unknown as Record<string, { maxFar: number | null; distance: number }[]>)[category];
  for (const r of rows) if (r.maxFar === null || floorAreaRate <= r.maxFar) return r.distance;
  return rows[rows.length - 1].distance;
}

/**
 * 法52条2項: with 前面道路 narrower than 12 m the FAR is capped at
 * width x 0.4 (住居系) or 0.6 (その他) x 100%, using the widest road.
 * TODO(legal-review): 特定行政庁が指定する区域の 0.6 / 0.8 は未対応。
 */
export function effectiveFloorAreaRate(input: JpZoningInput): { rate: number; roadLimited: boolean; maxRoadWidth: number } {
  const { rules } = zoneInfo(input.zoneCode);
  const widths = input.edges.filter((e) => e.kind === 'road').map((e) => e.roadWidth ?? 0);
  const maxRoadWidth = widths.length ? Math.max(...widths) : 0;
  if (maxRoadWidth >= 12 || maxRoadWidth === 0) return { rate: input.floorAreaRate, roadLimited: false, maxRoadWidth };
  const byRoad = maxRoadWidth * rules.roadWidthFactor * 100;
  return { rate: Math.min(input.floorAreaRate, byRoad), roadLimited: byRoad < input.floorAreaRate, maxRoadWidth };
}

// --- geometry helpers ----------------------------------------------------------

interface EdgeFrame {
  a: Vec2;
  b: Vec2;
  /** Inward unit normal. */
  n: Vec2;
  /** n . a, so the inward distance of p is n . p - na. */
  na: number;
}

function edgeFrame(a: Vec2, b: Vec2): EdgeFrame {
  const tx = b[0] - a[0];
  const ty = b[1] - a[1];
  const len = Math.hypot(tx, ty);
  const n: Vec2 = [-ty / len, tx / len];
  return { a, b, n, na: n[0] * a[0] + n[1] * a[1] };
}

const dot = (n: Vec2, p: Vec2) => n[0] * p[0] + n[1] * p[1];

function boxSolid(M: ManifoldToplevel, box: BoxSpec): Manifold {
  return M.Manifold.cube([box.max[0] - box.min[0], box.max[1] - box.min[1], box.height]).translate([box.min[0], box.min[1], 0]);
}

/** Part of the box where n . x >= offset (n not necessarily unit). */
function halfSpace(M: ManifoldToplevel, box: BoxSpec, n: [number, number, number], offset: number): Manifold {
  const len = Math.hypot(n[0], n[1], n[2]);
  return boxSolid(M, box).trimByPlane([n[0] / len, n[1] / len, n[2] / len], offset / len);
}

/** Part of the box under the plane Z = h0 + g . (X, Y). */
function belowPlane(M: ManifoldToplevel, box: BoxSpec, g: Vec2, h0: number): Manifold {
  return halfSpace(M, box, [g[0], g[1], -1], -h0);
}

/** Part of the box outside the X slab [x0, x1] (points the edge's northward rays do not reach). */
function outsideSlab(M: ManifoldToplevel, box: BoxSpec, x0: number, x1: number): Manifold {
  return halfSpace(M, box, [1, 0, 0], x1).add(halfSpace(M, box, [-1, 0, 0], -x0));
}

// --- rules --------------------------------------------------------------------------

/**
 * Rules that apply to the input, in a stable order. Each is independent;
 * envelope.ts intersects their solids.
 */
export function jpRules(input: JpZoningInput): LimitRule[] {
  const { ring, edges } = input;
  if (ring.length < 3) throw new Error('site ring needs at least 3 vertices');
  if (edges.length !== ring.length) throw new Error('one EdgeSpec per site edge');
  const zone = zoneInfo(input.zoneCode);
  const R = zone.rules;
  const out: LimitRule[] = [];
  const frames = ring.map((a, k) => edgeFrame(a, ring[(k + 1) % ring.length]));

  // 法55条1項: 第1種・第2種低層住居専用地域、田園住居地域の絶対高さ（10 m / 12 m）。
  if (R.absoluteHeight && input.absoluteHeight) {
    const H = input.absoluteHeight;
    out.push({
      id: 'absolute',
      group: 'absolute',
      label: `Absolute height limit ${H} m`,
      law: R.absoluteHeight.law,
      heightAt: () => H,
      build: (M, box) => halfSpace(M, box, [0, 0, -1], -H),
    });
  }

  // 法58条: 絶対高さ型の高度地区（PLATEAU urf の maximumBuildingHeight）。
  if (input.heightDistrictMax) {
    const H = input.heightDistrictMax;
    out.push({
      id: 'heightDistrict',
      group: 'heightDistrict',
      label: `Height control district, max ${H} m`,
      law: 'BSA Art. 58 (height control district)', // 法58条（高度地区）
      heightAt: () => H,
      build: (M, box) => halfSpace(M, box, [0, 0, -1], -H),
    });
  }

  // 法56条1項1号・別表第3: 道路斜線。前面道路の反対側の境界線からの水平距離 x 勾配。
  // 法56条2項: 後退距離 s があると反対側の境界線は s だけ外側にあるとみなす。
  // TODO(legal-review): 適用距離を「みなし境界線」から測っている。実境界線から測る解釈もある。
  // TODO(legal-review): 2以上の前面道路（令132条）と、住居系で勾配 1.5 になる特定行政庁指定は未対応。
  if (R.road) {
    const roadLaw = R.road.law;
    const slope = R.road.slope;
    const L = roadApplicationDistance(zone.category, input.floorAreaRate);
    edges.forEach((e, k) => {
      if (e.kind !== 'road') return;
      const f = frames[k];
      const W = e.roadWidth ?? 0;
      const s = e.setback ?? 0;
      out.push({
        id: `road-${k}`,
        group: 'road',
        label: `Road setback plane, edge ${k + 1} (road width ${W} m${s ? `, setback ${s} m` : ''}, application distance ${L} m)`,
        law: roadLaw + (s ? ', BSA Art. 56(2)' : ''), // 法56条2項
        heightAt: (p) => {
          const d = dot(f.n, p) - f.na;
          if (d < s) return 0; // setback strip must stay empty to use the relaxation
          const dRef = d + W + s;
          return dRef > L ? Infinity : slope * dRef;
        },
        build: (M, box) => {
          const g: Vec2 = [slope * f.n[0], slope * f.n[1]];
          const under = belowPlane(M, box, g, slope * (W + s - f.na));
          const beyond = halfSpace(M, box, [f.n[0], f.n[1], 0], L - W - s + f.na);
          let allowed = under.add(beyond);
          if (s > 0) allowed = allowed.intersect(halfSpace(M, box, [f.n[0], f.n[1], 0], f.na + s));
          return allowed;
        },
      });
    });
  }

  // 法56条1項2号: 隣地斜線（住居系 20 m + 1.25、商業・工業系 31 m + 2.5）。
  // TODO(legal-review): 距離を境界線の延長直線まで測っている（線分までではない）。後退緩和は未対応。
  if (R.adjacent) {
    const { rise, slope, law: adjacentLaw } = R.adjacent;
    edges.forEach((e, k) => {
      if (e.kind !== 'adjacent') return;
      const f = frames[k];
      out.push({
        id: `adjacent-${k}`,
        group: 'adjacent',
        label: `Adjacent-lot setback plane, edge ${k + 1} (${rise} m + ${slope})`,
        law: adjacentLaw,
        heightAt: (p) => rise + slope * (dot(f.n, p) - f.na),
        build: (M, box) => belowPlane(M, box, [slope * f.n[0], slope * f.n[1]], rise - slope * f.na),
      });
    });
  }

  /**
   * True-north limits (北側斜線, Tokyo 高度地区): for every boundary edge facing
   * north, the height above a point is limited by its distance due north to
   * that edge (to the far side of the road for road edges). Points whose
   * northward ray does not reach the edge are not limited by it.
   * TODO(legal-review): 凹形の敷地で北向きの光線が複数の辺を横切る場合は未対応。
   */
  const northEdges = edges
    .map((e, k) => ({ e, k, f: frames[k] }))
    .filter(({ f }) => f.n[1] < -1e-3); // inward normal points south -> edge faces north
  const northRule = (
    id: string,
    group: RuleGroup,
    label: string,
    law: string,
    segments: { rise: number; slope: number; from: number }[],
  ) => {
    for (const { e, k, f } of northEdges) {
      const ny = Math.abs(f.n[1]);
      const W = e.kind === 'road' ? (e.roadWidth ?? 0) : 0;
      const x0 = Math.min(f.a[0], f.b[0]);
      const x1 = Math.max(f.a[0], f.b[0]);
      // Due-north distance from p to the reference line: (inward distance + W) / |n_y|.
      const dN = (p: Vec2) => (dot(f.n, p) - f.na + W) / ny;
      out.push({
        id: `${id}-${k}`,
        group,
        label: `${label}, edge ${k + 1}${W ? ` (road ${W} m)` : ''}`,
        law,
        heightAt: (p) => {
          if (p[0] < x0 || p[0] > x1) return Infinity;
          const d = dN(p);
          return Math.min(...segments.map((sg) => sg.rise + sg.slope * (d - sg.from)));
        },
        build: (M, box) => {
          let under: Manifold | null = null;
          for (const sg of segments) {
            // Z <= rise + slope (dN - from), dN = (n.p - na + W)/ny
            const g: Vec2 = [(sg.slope * f.n[0]) / ny, (sg.slope * f.n[1]) / ny];
            const h0 = sg.rise + sg.slope * ((W - f.na) / ny - sg.from);
            const part = belowPlane(M, box, g, h0);
            under = under ? under.intersect(part) : part;
          }
          return under!.add(outsideSlab(M, box, x0, x1));
        },
      });
    }
  };

  // 法56条1項3号: 北側斜線。中高層住居専用地域は日影規制の対象区域なら適用しない。
  if (R.north && !(R.north.exemptWithShadowRegulation && input.shadowRegulation)) {
    northRule('north', 'north', `North-side setback plane (${R.north.rise} m + ${R.north.slope})`, R.north.law, [{ rise: R.north.rise, slope: R.north.slope, from: 0 }]);
  }

  // 法58条: 東京都の斜線型高度地区（種別はデータに無いので利用者が選ぶ）。
  if (input.tokyoHeightDistrict) {
    const hd = (table.tokyoHeightDistricts as unknown as Record<string, { name: string; segments: { rise: number; slope: number; from: number }[] }>)[input.tokyoHeightDistrict];
    northRule('tokyoHeight', 'tokyoHeight', hd.name, 'BSA Art. 58, Tokyo height control district', hd.segments); // 法58条・東京都高度地区
  }

  return out;
}
