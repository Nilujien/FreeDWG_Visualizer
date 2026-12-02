/**
 * Conversion d'une base DWG (libredwg-web) en géométrie 2D prête à afficher.
 *
 * Tout est « aplati » dans le repère du dessin : les blocs (INSERT, cotes, tableaux)
 * sont développés avec leur transformation, et les courbes sont discrétisées en segments.
 * La géométrie est regroupée par calque pour pouvoir masquer un calque sans tout recalculer.
 */
import type { DwgDatabase } from '@mlightcad/libredwg-web';
import { ShapeUtils, Vector2 } from 'three';
import { ACI } from './aci';
import { textCorners } from './selection';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Ent = any;
type Pt = { x: number; y: number };
/** Matrice affine 2D : (x, y) → (a·x + c·y + e, b·x + d·y + f). */
type M = [number, number, number, number, number, number];

export interface TextItem {
  x: number; y: number; h: number; rot: number; wf: number;
  text: string; color: number;
  align: 'left' | 'center' | 'right';
  base: 'alphabetic' | 'bottom' | 'middle' | 'top';
}

export interface Rect { minX: number; minY: number; maxX: number; maxY: number }

/** Géométrie d'un calque ; en présentation, une par fenêtre (clip = cadre de la fenêtre). */
export interface LayerBatch {
  name: string;
  color: number;
  visible: boolean;
  clip: Rect | null;
  /** Segments : x1, y1, x2, y2 à la suite. */
  segs: number[];
  segColors: number[];
  /** Triangles pleins : x1, y1, x2, y2, x3, y3. */
  tris: number[];
  triColors: number[];
  points: number[];
  pointColors: number[];
  texts: TextItem[];
}

export interface LayerInfo { name: string; color: number; visible: boolean; count: number }

export interface Layout { name: string; blockHandle: string; isModel: boolean; limits: Rect | null }

/** Géométrie d'un objet de premier niveau, pour la sélection (coordonnées du dessin). */
export interface Pick {
  id: number;
  entity: Ent;
  layer: string;
  color: number;
  segs: number[];
  tris: number[];
  pts: number[];
  texts: TextItem[];
  bbox: Rect;
}

export interface Drawing {
  /** Objets sélectionnables de l'espace affiché (le contenu des fenêtres de présentation n'en fait pas partie). */
  picks: Pick[];
  /** Lots de géométrie (clé interne : calque + fenêtre). */
  layers: Map<string, LayerBatch>;
  /** Calques utilisés, dans l'ordre de la table des calques. */
  layerList: LayerInfo[];
  bounds: Rect | null;
  /** Feuille de la présentation (limites du papier), absente pour l'espace objet. */
  sheet: Rect | null;
  /** Nombre d'entités dessinées par type, et types ignorés. */
  drawn: Map<string, number>;
  skipped: Map<string, number>;
  /** Vue enregistrée dans le fichier (fenêtre « *Active »), affichée à l'ouverture comme dans AutoCAD. */
  savedView: Rect | null;
}

interface Ctx { m: M; layer: string | null; color: number | null; depth: number; clip: number }

/** Espace objet et présentations du fichier, dans l'ordre des onglets d'AutoCAD. */
export function listLayouts(db: DwgDatabase): Layout[] {
  const blocks = new Map<string, Ent>((db.tables.BLOCK_RECORD.entries as Ent[]).map((b) => [b.handle, b]));
  const objs: Ent[] = ((db as any).objects?.LAYOUT ?? []).slice().sort((a: Ent, b: Ent) => (a.tabOrder ?? 0) - (b.tabOrder ?? 0));
  const out: Layout[] = [];
  for (const l of objs) {
    const b = blocks.get(l.paperSpaceTableId ?? l.blockRecordHandle);
    if (!b) continue;
    const isModel = /^\*model_space$/i.test(b.name);
    const lim = l.minLimit && l.maxLimit && l.maxLimit.x > l.minLimit.x
      ? { minX: l.minLimit.x, minY: l.minLimit.y, maxX: l.maxLimit.x, maxY: l.maxLimit.y } : null;
    out.push({ name: isModel ? 'Objet' : l.layoutName, blockHandle: b.handle, isModel, limits: isModel ? null : lim });
  }
  if (!out.some((l) => l.isModel)) {
    const ms = [...blocks.values()].find((b) => /^\*model_space$/i.test(b.name));
    if (ms) out.unshift({ name: 'Objet', blockHandle: ms.handle, isModel: true, limits: null });
  }
  return out;
}

const ID: M = [1, 0, 0, 1, 0, 0];
const TAU = Math.PI * 2;
const STEP = Math.PI / 36; // 5° par segment pour les arcs

const mul = (p: M, q: M): M => [
  p[0] * q[0] + p[2] * q[1], p[1] * q[0] + p[3] * q[1],
  p[0] * q[2] + p[2] * q[3], p[1] * q[2] + p[3] * q[3],
  p[0] * q[4] + p[2] * q[5] + p[4], p[1] * q[4] + p[3] * q[5] + p[5],
];
const translate = (x: number, y: number): M => [1, 0, 0, 1, x, y];
const rotate = (a: number): M => [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0];
const scale = (sx: number, sy: number): M => [sx, 0, 0, sy, 0, 0];
const MIRROR_X: M = [-1, 0, 0, 1, 0, 0];

/** Entités définies dans leur système de coordonnées objet (OCS) : normale (0,0,-1) = miroir en X. */
function ocs(e: Ent, m: M): M {
  return e.extrusionDirection && e.extrusionDirection.z < -0.5 ? mul(m, MIRROR_X) : m;
}

export function cleanMText(s: string): string {
  return s
    .replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\S([^^#/;]*)[\^#/]([^;]*);/g, '$1/$2')
    .replace(/\\P/g, '\n')
    .replace(/\\[LOlo]/g, '')
    .replace(/\\[Ff][^;\\]*?(?:\|[^;\\]*)*;/g, '')
    .replace(/\\[KkCcHhWwTtAaQp][^;\\]*;?/g, '')
    .replace(/\\~/g, ' ')
    .replace(/\\\\/g, '\\')
    .replace(/[{}]/g, '');
}

export function cleanText(s: string): string {
  return s
    .replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±').replace(/%%[cC]/g, 'Ø')
    .replace(/%%[uUoOkK]/g, '').replace(/%%%/g, '%')
    .replace(/%%(\d{3})/g, (_, n) => String.fromCharCode(+n));
}

function arcPoints(cx: number, cy: number, rx: number, ry: number, rot: number, a0: number, sweep: number): Pt[] {
  const n = Math.max(2, Math.ceil(Math.abs(sweep) / STEP));
  const cr = Math.cos(rot), sr = Math.sin(rot);
  const pts: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (sweep * i) / n;
    const x = rx * Math.cos(a), y = ry * Math.sin(a);
    pts.push({ x: cx + x * cr - y * sr, y: cy + x * sr + y * cr });
  }
  return pts;
}

const ccwSweep = (a0: number, a1: number) => {
  let s = (a1 - a0) % TAU;
  if (s <= 1e-9) s += TAU;
  return s;
};

/** Points d'une polyligne avec renflements (bulge) entre sommets. */
function bulgePoints(v: (Pt & { bulge?: number })[], closed: boolean): Pt[] {
  const out: Pt[] = [];
  const n = v.length;
  const last = closed ? n : n - 1;
  if (n) out.push(v[0]);
  for (let i = 0; i < last; i++) {
    const p1 = v[i], p2 = v[(i + 1) % n], b = p1.bulge ?? 0;
    if (Math.abs(b) < 1e-9) { out.push(p2); continue; }
    const dx = p2.x - p1.x, dy = p2.y - p1.y;
    const k = (1 - b * b) / (4 * b);
    const cx = (p1.x + p2.x) / 2 - dy * k, cy = (p1.y + p2.y) / 2 + dx * k;
    const r = Math.hypot(p1.x - cx, p1.y - cy);
    const pts = arcPoints(cx, cy, r, r, 0, Math.atan2(p1.y - cy, p1.x - cx), 4 * Math.atan(b));
    for (let j = 1; j < pts.length; j++) out.push(pts[j]);
  }
  return out;
}

/** Évaluation d'une B-spline (rationnelle si poids) par l'algorithme de De Boor. */
function bspline(ctrl: Pt[], deg: number, knots: number[], weights?: number[]): Pt[] {
  const n = ctrl.length;
  if (n <= deg || knots.length !== n + deg + 1) return ctrl;
  const lo = knots[deg], hi = knots[n];
  const samples = Math.min(2000, Math.max(24, n * 12));
  const out: Pt[] = [];
  const w = (i: number) => (weights && weights.length === n ? weights[i] : 1);
  for (let k = 0; k <= samples; k++) {
    const u = lo + ((hi - lo) * k) / samples;
    let s = deg;
    while (s < n - 1 && knots[s + 1] <= u) s++;
    const d = [];
    for (let j = 0; j <= deg; j++) {
      const p = ctrl[s - deg + j], wt = w(s - deg + j);
      d.push([p.x * wt, p.y * wt, wt]);
    }
    for (let r = 1; r <= deg; r++) {
      for (let j = deg; j >= r; j--) {
        const i = s - deg + j;
        const den = knots[i + deg + 1 - r] - knots[i];
        const a = den === 0 ? 0 : (u - knots[i]) / den;
        for (let c = 0; c < 3; c++) d[j][c] = (1 - a) * d[j - 1][c] + a * d[j][c];
      }
    }
    const [x, y, wt] = d[deg];
    out.push({ x: x / wt, y: y / wt });
  }
  return out;
}

/** Courbe passant par les points d'ajustement (Catmull-Rom), quand la spline n'a pas de points de contrôle. */
function catmullRom(p: Pt[], closed: boolean): Pt[] {
  if (p.length < 3) return p;
  const n = p.length, out: Pt[] = [];
  const at = (i: number) => (closed ? p[(i + n) % n] : p[Math.max(0, Math.min(n - 1, i))]);
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    for (let k = 0; k < 12; k++) {
      const t = k / 12, t2 = t * t, t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push({ x: f(p0.x, p1.x, p2.x, p3.x), y: f(p0.y, p1.y, p2.y, p3.y) });
    }
  }
  out.push(closed ? p[0] : p[n - 1]);
  return out;
}

const area = (p: Pt[]) => {
  let a = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += (p[j].x + p[i].x) * (p[j].y - p[i].y);
  return a / 2;
};

/** Objets supplémentaires à dessiner (objets personnalisés décodés depuis leurs graphismes proxy). */
export interface ExtraEntities { model: Ent[]; paper: Ent[] }

export function buildDrawing(db: DwgDatabase, layout?: Layout, extra?: ExtraEntities): Drawing {
  const layerDefs = new Map<string, Ent>();
  for (const l of db.tables.LAYER.entries as Ent[]) layerDefs.set(l.name, l);
  const blocksByName = new Map<string, Ent>();
  const blocksByHandle = new Map<string, Ent>();
  for (const b of db.tables.BLOCK_RECORD.entries as Ent[]) {
    blocksByName.set(b.name, b);
    blocksByHandle.set(b.handle, b);
  }

  const layers = new Map<string, LayerBatch>();
  const drawn = new Map<string, number>();
  const skipped = new Map<string, number>();
  const infinite: { p: Pt; d: Pt; both: boolean; batch: LayerBatch; color: number; pick: Pick | null }[] = [];
  const picks: Pick[] = [];
  let pick: Pick | null = null; // objet de premier niveau en cours de dessin
  const clips: Rect[] = [];
  const layerCount = new Map<string, number>();
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let growOn = true; // désactivé dans les fenêtres : leur emprise est celle du cadre

  const grow = (x: number, y: number) => {
    if (!growOn || !Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  };

  const layerColor = (l: Ent | undefined): number => {
    if (!l) return 0xffffff;
    const ci = Math.abs(l.colorIndex ?? 7);
    if (ci >= 1 && ci <= 255) return ACI[ci];
    return typeof l.color === 'number' ? l.color : 0xffffff;
  };

  const batchFor = (name: string, clip = -1): LayerBatch => {
    const key = clip < 0 ? name : `${name}\u0000${clip}`;
    let b = layers.get(key);
    if (!b) {
      const def = layerDefs.get(name);
      b = {
        name, color: layerColor(def), clip: clip < 0 ? null : clips[clip],
        visible: !def || !(def.off || def.frozen || (def.colorIndex ?? 0) < 0),
        segs: [], segColors: [], tris: [], triColors: [], points: [], pointColors: [], texts: [],
      };
      layers.set(key, b);
    }
    return b;
  };

  const effLayer = (e: Ent, ctx: Ctx) => (e.layer === '0' && ctx.layer ? ctx.layer : e.layer ?? '0');

  const effColor = (e: Ent, ctx: Ctx, layer: string): number => {
    if (typeof e.color === 'number' && e.color >= 0 && e.color <= 0xffffff) return e.color;
    const ci = e.colorIndex ?? 256;
    if (ci === 0) return ctx.color ?? 0xffffff; // ByBlock
    if (ci >= 1 && ci <= 255) return ACI[ci];
    return batchFor(layer).color; // ByLayer
  };

  const tf = (m: M, p: Pt): Pt => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] });

  const addPolyline = (b: LayerBatch, color: number, m: M, pts: Pt[], closed = false) => {
    if (pts.length < 2) return;
    let prev = tf(m, pts[0]);
    grow(prev.x, prev.y);
    const first = prev;
    for (let i = 1; i < pts.length; i++) {
      const q = tf(m, pts[i]);
      b.segs.push(prev.x, prev.y, q.x, q.y);
      b.segColors.push(color);
      pick?.segs.push(prev.x, prev.y, q.x, q.y);
      grow(q.x, q.y);
      prev = q;
    }
    if (closed) {
      b.segs.push(prev.x, prev.y, first.x, first.y);
      b.segColors.push(color);
      pick?.segs.push(prev.x, prev.y, first.x, first.y);
    }
  };

  const addTri = (b: LayerBatch, color: number, m: M, a: Pt, c: Pt, d: Pt) => {
    const p = [tf(m, a), tf(m, c), tf(m, d)];
    for (const q of p) { b.tris.push(q.x, q.y); pick?.tris.push(q.x, q.y); grow(q.x, q.y); }
    b.triColors.push(color);
  };

  const addText = (b: LayerBatch, color: number, m: M, t: Omit<TextItem, 'color'>) => {
    if (!t.text.trim() || !(t.h > 0)) return;
    const p = tf(m, t);
    const sy = Math.hypot(m[2], m[3]);
    const rot = Math.atan2(m[1], m[0]);
    const item = { ...t, x: p.x, y: p.y, h: t.h * sy, rot: t.rot + rot, color };
    b.texts.push(item);
    pick?.texts.push(item);
    grow(p.x, p.y);
  };

  /** Contours d'une hachure, sous forme de boucles de points. */
  const hatchLoops = (e: Ent): Pt[][] => {
    const loops: Pt[][] = [];
    for (const path of e.boundaryPaths ?? []) {
      if (Array.isArray(path.vertices)) {
        loops.push(bulgePoints(path.vertices, true));
        continue;
      }
      const loop: Pt[] = [];
      for (const ed of path.edges ?? []) {
        let pts: Pt[] = [];
        if (ed.type === 1) pts = [ed.start, ed.end];
        else if (ed.type === 2 || ed.type === 3) {
          const ccw = ed.isCCW !== false;
          let a0 = ed.startAngle, a1 = ed.endAngle;
          if (!ccw) { a0 = -a0; a1 = -a1; }
          const sweep = ccw ? ccwSweep(a0, a1) : -ccwSweep(a1, a0);
          if (ed.type === 2) pts = arcPoints(ed.center.x, ed.center.y, ed.radius, ed.radius, 0, a0, sweep);
          else {
            const rx = Math.hypot(ed.end.x, ed.end.y);
            pts = arcPoints(ed.center.x, ed.center.y, rx, rx * ed.lengthOfMinorAxis, Math.atan2(ed.end.y, ed.end.x), a0, sweep);
          }
        } else if (ed.type === 4) {
          pts = ed.controlPoints?.length ? bspline(ed.controlPoints, ed.degree, ed.knots ?? [], ed.weights)
            : catmullRom(ed.fitDatum ?? ed.fitPoints ?? [], false);
        }
        for (const p of pts) {
          const l = loop[loop.length - 1];
          if (!l || Math.abs(l.x - p.x) > 1e-9 || Math.abs(l.y - p.y) > 1e-9) loop.push(p);
        }
      }
      if (loop.length > 2) loops.push(loop);
    }
    return loops;
  };

  /** Lignes du motif d'une hachure, découpées par les contours (règle pair-impair). */
  const hatchPattern = (b: LayerBatch, color: number, m: M, e: Ent, loops: Pt[][]): boolean => {
    const defs = e.definitionLines ?? [];
    if (!defs.length) return false;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const l of loops) for (const p of l) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    const out: number[] = [];
    for (const d of defs) {
      const dir = { x: Math.cos(d.angle), y: Math.sin(d.angle) };
      const nrm = { x: -dir.y, y: dir.x };
      const off = d.offset ?? { x: 0, y: 0 };
      const step = off.x * nrm.x + off.y * nrm.y; // écart entre deux lignes
      const shift = off.x * dir.x + off.y * dir.y; // décalage le long de la ligne
      if (Math.abs(step) < 1e-9) continue;
      const base = d.base ?? { x: 0, y: 0 };
      const corners = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([x, y]) => (x - base.x) * nrm.x + (y - base.y) * nrm.y);
      const kMin = Math.ceil(Math.min(...corners) / step), kMax = Math.floor(Math.max(...corners) / step);
      const lo = Math.min(kMin, kMax), hi = Math.max(kMin, kMax);
      if (hi - lo > 5000) return false; // motif trop dense : on se contente du contour
      const dashes: number[] = d.dashLengths ?? [];
      const period = dashes.reduce((s, v) => s + Math.abs(v), 0);
      for (let k = lo; k <= hi; k++) {
        const o = { x: base.x + nrm.x * step * k + dir.x * shift * k, y: base.y + nrm.y * step * k + dir.y * shift * k };
        const ts: number[] = [];
        for (const l of loops) {
          for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
            const a = l[j], c = l[i];
            const da = (a.x - o.x) * nrm.x + (a.y - o.y) * nrm.y;
            const dc = (c.x - o.x) * nrm.x + (c.y - o.y) * nrm.y;
            if ((da > 0) === (dc > 0)) continue;
            const t = da / (da - dc);
            ts.push((a.x + (c.x - a.x) * t - o.x) * dir.x + (a.y + (c.y - a.y) * t - o.y) * dir.y);
          }
        }
        ts.sort((p, q) => p - q);
        for (let i = 0; i + 1 < ts.length; i += 2) {
          const s0 = ts[i], s1 = ts[i + 1];
          const seg = (u: number, v: number) => out.push(o.x + dir.x * u, o.y + dir.y * u, o.x + dir.x * v, o.y + dir.y * v);
          if (!dashes.length || period < 1e-9) { seg(s0, s1); continue; }
          let u = Math.floor(s0 / period) * period;
          if ((s1 - u) / period > 2000) { seg(s0, s1); continue; }
          while (u < s1) {
            for (const dl of dashes) {
              const len = Math.abs(dl);
              if (dl >= 0) {
                const a = Math.max(u, s0), c = Math.min(u + Math.max(len, period * 1e-3), s1);
                if (c > a) seg(a, c);
              }
              u += len;
              if (u >= s1) break;
            }
          }
        }
        if (out.length > 400000) return false;
      }
    }
    for (let i = 0; i < out.length; i += 4) {
      const p = tf(m, { x: out[i], y: out[i + 1] }), q = tf(m, { x: out[i + 2], y: out[i + 3] });
      b.segs.push(p.x, p.y, q.x, q.y);
      b.segColors.push(color);
    }
    return true;
  };

  const drawBlock = (block: Ent | undefined, ctx: Ctx) => {
    if (!block || ctx.depth > 16) return;
    for (const child of block.entities ?? []) drawEntity(child, ctx);
  };

  const count = (map: Map<string, number>, k: string) => map.set(k, (map.get(k) ?? 0) + 1);

  function drawEntity(e: Ent, ctx: Ctx) {
    if (e.isVisible === false) return;
    const layer = effLayer(e, ctx);
    const b = batchFor(layer, ctx.clip);
    layerCount.set(layer, (layerCount.get(layer) ?? 0) + 1);
    const color = effColor(e, ctx, layer);
    const m = ocs(e, ctx.m);
    let ok = true;

    switch (e.type) {
      case 'LINE':
        addPolyline(b, color, ctx.m, [e.startPoint, e.endPoint]);
        break;
      case 'CIRCLE':
        addPolyline(b, color, m, arcPoints(e.center.x, e.center.y, e.radius, e.radius, 0, 0, TAU));
        break;
      case 'ARC':
        addPolyline(b, color, m, arcPoints(e.center.x, e.center.y, e.radius, e.radius, 0, e.startAngle, ccwSweep(e.startAngle, e.endAngle)));
        break;
      case 'ELLIPSE': {
        const mj = e.majorAxisEndPoint, rx = Math.hypot(mj.x, mj.y);
        addPolyline(b, color, ctx.m, arcPoints(e.center.x, e.center.y, rx, rx * e.axisRatio, Math.atan2(mj.y, mj.x),
          e.startAngle, ccwSweep(e.startAngle, e.endAngle)));
        break;
      }
      case 'LWPOLYLINE': {
        const closed = (e.flag & 1) === 1;
        addPolyline(b, color, m, bulgePoints(e.vertices ?? [], closed));
        break;
      }
      case 'POLYLINE2D':
      case 'POLYLINE3D': {
        const verts: Ent[] = e.vertices ?? [];
        if (e.flag & 64) {
          // Maillage polyface : sommets (flag 64) puis faces (indices 1-based, négatif = arête cachée)
          const vs = verts.filter((v) => v.flag & 64);
          for (const f of verts.filter((v) => (v.flag & 128) && !(v.flag & 64))) {
            const idx = [f.polyfaceIndex0, f.polyfaceIndex1, f.polyfaceIndex2, f.polyfaceIndex3].filter((i) => i);
            for (let i = 0; i < idx.length; i++) {
              const a = idx[i], c = idx[(i + 1) % idx.length];
              if (a > 0 && vs[a - 1] && vs[Math.abs(c) - 1]) addPolyline(b, color, ctx.m, [vs[a - 1], vs[Math.abs(c) - 1]]);
            }
          }
        } else if (e.flag & 16) {
          ok = false; // maillage polygonal 3D : pas en 2D
        } else {
          const vs = verts.filter((v) => !(v.flag & 16));
          const pm = e.type === 'POLYLINE2D' ? m : ctx.m;
          addPolyline(b, color, pm, bulgePoints(vs, (e.flag & 1) === 1), false);
        }
        break;
      }
      case 'SPLINE': {
        const closed = (e.flag & 1) === 1;
        const pts = e.controlPoints?.length > e.degree
          ? bspline(e.controlPoints, e.degree, e.knots ?? [], e.weights)
          : catmullRom(e.fitPoints ?? [], closed);
        addPolyline(b, color, ctx.m, pts);
        break;
      }
      case 'POINT': {
        const p = tf(ctx.m, e.position);
        b.points.push(p.x, p.y);
        b.pointColors.push(color);
        pick?.pts.push(p.x, p.y);
        grow(p.x, p.y);
        break;
      }
      case 'SOLID':
      case 'TRACE': {
        const c4 = e.corner4 ?? e.corner3;
        addTri(b, color, m, e.corner1, e.corner2, e.corner3);
        addTri(b, color, m, e.corner2, c4, e.corner3);
        break;
      }
      case '3DFACE':
        addPolyline(b, color, ctx.m, [e.corner1, e.corner2, e.corner3, e.corner4 ?? e.corner3], true);
        break;
      case 'TEXT':
      case 'ATTRIB': {
        if (e.type === 'ATTRIB' && (e.flags & 1)) break; // attribut invisible
        const t = typeof e.text === 'object' ? { ...e.text } : e;
        const str = cleanText(String(t.text ?? ''));
        const ha = t.halign ?? 0, va = t.valign ?? 0;
        const useEnd = (ha !== 0 || va !== 0) && ha !== 3 && ha !== 5 && t.endPoint && (t.endPoint.x || t.endPoint.y);
        const anchor = useEnd ? t.endPoint : t.startPoint;
        let rot = t.rotation ?? 0;
        if ((ha === 3 || ha === 5) && t.endPoint) rot = Math.atan2(t.endPoint.y - t.startPoint.y, t.endPoint.x - t.startPoint.x);
        addText(b, color, m, {
          x: anchor.x, y: anchor.y, h: t.textHeight, rot, wf: t.xScale || 1, text: str,
          align: ha === 1 || ha === 4 ? 'center' : ha === 2 ? 'right' : 'left',
          base: ha === 4 ? 'middle' : (['alphabetic', 'bottom', 'middle', 'top'] as const)[va] ?? 'alphabetic',
        });
        break;
      }
      case 'MTEXT':
        drawMText(b, color, ctx.m, e.insertionPoint, e.text ?? '', e.textHeight, e.attachmentPoint ?? 1,
          e.direction && (e.direction.x || e.direction.y) ? Math.atan2(e.direction.y, e.direction.x) : e.rotation ?? 0,
          e.lineSpacing || 1);
        break;
      case 'INSERT': {
        const blk = blocksByName.get(e.name);
        if (!blk) { ok = false; break; }
        const base = blk.basePoint ?? { x: 0, y: 0 };
        const cols = Math.max(1, e.columnCount || 1), rows = Math.max(1, e.rowCount || 1);
        const inner: M = mul(rotate(e.rotation ?? 0), mul(scale(e.xScale ?? 1, e.yScale ?? 1), translate(-base.x, -base.y)));
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const off = tf(rotate(e.rotation ?? 0), { x: c * (e.columnSpacing || 0), y: r * (e.rowSpacing || 0) });
            const im = mul(m, mul(translate(e.insertionPoint.x + off.x, e.insertionPoint.y + off.y), inner));
            drawBlock(blk, { m: im, layer, color, depth: ctx.depth + 1, clip: ctx.clip });
          }
        }
        for (const a of e.attribs ?? []) drawEntity(a, ctx);
        break;
      }
      case 'DIMENSION':
        if (!blocksByName.has(e.name)) { ok = false; break; }
        drawBlock(blocksByName.get(e.name), { m: ctx.m, layer, color, depth: ctx.depth + 1, clip: ctx.clip });
        break;
      case 'ACAD_TABLE': {
        const blk = blocksByHandle.get(e.blockRecordHandle);
        if (!blk) { ok = false; break; }
        const dv = e.directionVector;
        const rot = dv && (dv.x || dv.y) ? Math.atan2(dv.y, dv.x) : 0;
        drawBlock(blk, { m: mul(ctx.m, mul(translate(e.startPoint.x, e.startPoint.y), rotate(rot))), layer, color, depth: ctx.depth + 1, clip: ctx.clip });
        break;
      }
      case 'HATCH': {
        const loops = hatchLoops(e);
        if (!loops.length) { ok = false; break; }
        if (e.solidFill === 1 || e.isGradient) {
          const sorted = [...loops].sort((p, q) => Math.abs(area(q)) - Math.abs(area(p)));
          const outer = sorted[0].map((p) => new Vector2(p.x, p.y));
          const holes = sorted.slice(1).map((l) => l.map((p) => new Vector2(p.x, p.y)));
          const all = [outer, ...holes].flat();
          for (const [i, j, k] of ShapeUtils.triangulateShape(outer, holes)) addTri(b, color, m, all[i], all[j], all[k]);
        } else if (!hatchPattern(b, color, m, e, loops)) {
          for (const l of loops) addPolyline(b, color, m, l, true);
        }
        break;
      }
      case 'MLINE': {
        const vs: Ent[] = e.vertices ?? [];
        const nl = e.numberOfLines ?? vs[0]?.lines?.length ?? 0;
        for (let li = 0; li < nl; li++) {
          const pts = vs.map((v) => {
            const d = v.lines?.[li]?.segmentParams?.[0] ?? 0;
            return { x: v.vertex.x + v.miterDirection.x * d, y: v.vertex.y + v.miterDirection.y * d };
          });
          addPolyline(b, color, ctx.m, pts, (e.flags & 2) === 2);
        }
        break;
      }
      case 'MULTILEADER': {
        for (const sec of e.leaderSections ?? []) {
          for (const ll of sec.leaderLines ?? []) {
            const pts = [...(ll.vertices ?? [])];
            if (sec.lastLeaderLinePoint) pts.push(sec.lastLeaderLinePoint);
            addPolyline(b, color, ctx.m, pts);
          }
        }
        if (e.hasMText && e.textContent && e.textAnchor) {
          const td = e.textDirection;
          drawMText(b, color, ctx.m, e.textAnchor, e.textContent, e.textHeight || 2.5, e.textAttachmentPoint || 1,
            td && (td.x || td.y) ? Math.atan2(td.y, td.x) : 0, e.textLineSpacingFactor || 1);
        }
        break;
      }
      case 'RAY':
      case 'XLINE':
        infinite.push({ p: tf(ctx.m, e.firstPoint), d: { x: e.unitDirection.x, y: e.unitDirection.y }, both: e.type === 'XLINE', batch: b, color, pick });
        break;
      case 'PROXY_GRAPHICS': {
        // Objet personnalisé (AutoCAD Architecture…) : primitives décodées depuis ses graphismes proxy.
        if (!e.prims?.length) { ok = false; break; }
        const pc = (c: number | null) => (c === null ? color : c >= 0x1000000 ? c & 0xffffff : ACI[c] ?? color);
        for (const p of e.prims as Ent[]) {
          const c = pc(p.color);
          switch (p.kind) {
            case 'line': {
              const pts = p.bulges ? bulgePoints(p.pts.map((q: Pt, k: number) => ({ ...q, bulge: p.bulges[k] ?? 0 })), p.closed) : p.pts;
              addPolyline(b, c, ctx.m, pts, p.closed && !p.bulges);
              break;
            }
            case 'fill': {
              if (p.pts.length < 3) break;
              const contour = p.pts.map((q: Pt) => new Vector2(q.x, q.y));
              for (const [i1, i2, i3] of ShapeUtils.triangulateShape(contour, [])) addTri(b, c, ctx.m, p.pts[i1], p.pts[i2], p.pts[i3]);
              break;
            }
            case 'circle':
              addPolyline(b, c, ctx.m, arcPoints(p.c.x, p.c.y, p.r, p.r, 0, 0, TAU));
              break;
            case 'arc':
              addPolyline(b, c, ctx.m, arcPoints(p.c.x, p.c.y, p.r, p.r, 0, p.start, p.sweep));
              break;
            case 'ellipse':
              addPolyline(b, c, ctx.m, arcPoints(p.c.x, p.c.y, p.rx, p.ry, p.rot, p.start, ccwSweep(p.start, p.end)));
              break;
            case 'text':
              addText(b, c, ctx.m, { x: p.p.x, y: p.p.y, h: p.h, rot: p.rot, wf: p.wf, text: cleanText(p.text), align: 'left', base: 'alphabetic' });
              break;
          }
        }
        break;
      }
      case 'VIEWPORT':
        if (!drawViewport(e, ctx)) return;
        break;
      case 'ATTDEF': // définitions d'attributs : invisibles hors de l'éditeur de blocs
        return;
      default:
        ok = false;
    }
    count(ok ? drawn : skipped, e.type === 'PROXY_GRAPHICS' ? e.className : e.type);
  }

  /**
   * Fenêtre de présentation : l'espace objet vu à travers un cadre, à l'échelle de la fenêtre.
   * La fenêtre n°1 représente la feuille elle-même et n'affiche rien.
   */
  function drawViewport(e: Ent, ctx: Ctx): boolean {
    if (!layout || layout.isModel || ctx.depth > 0 || e.viewportId === 1 || e.status === 0) return false;
    if (!(e.viewHeight > 0) || !(e.width > 0) || !(e.height > 0)) return false;
    const c = e.viewportCenter, hw = e.width / 2, hh = e.height / 2;
    const rect = { minX: c.x - hw, minY: c.y - hh, maxX: c.x + hw, maxY: c.y + hh };
    clips.push(rect);
    const k = e.height / e.viewHeight;
    const t = e.targetPoint ?? { x: 0, y: 0 }, dc = e.viewCenter ?? e.displayCenter ?? { x: 0, y: 0 };
    const vm = mul(translate(c.x, c.y), mul(scale(k, k), mul(rotate(-(e.twistAngle ?? 0)), translate(-(t.x + dc.x), -(t.y + dc.y)))));
    const frozen = new Set<string>((e.frozenLayers ?? e.frozenLayerNames ?? []).map(String));
    const vctx: Ctx = { m: vm, layer: null, color: null, depth: 1, clip: clips.length - 1 };
    growOn = false;
    const own = pick;
    pick = null; // le contenu de la fenêtre n'appartient pas à la fenêtre sélectionnée
    for (const child of modelEntities()) {
      if (frozen.has(child.layer)) continue;
      try { drawEntity(child, vctx); } catch { count(skipped, child.type); }
    }
    growOn = true;
    pick = own;
    grow(rect.minX, rect.minY);
    grow(rect.maxX, rect.maxY);
    // Cadre de la fenêtre, sur le calque de la fenêtre
    const lay = effLayer(e, ctx);
    addPolyline(batchFor(lay), effColor(e, ctx, lay), ID,
      [{ x: rect.minX, y: rect.minY }, { x: rect.maxX, y: rect.minY }, { x: rect.maxX, y: rect.maxY }, { x: rect.minX, y: rect.maxY }], true);
    return true;
  }

  function modelEntities(): Ent[] {
    const ms = blocksByName.get('*Model_Space') ?? blocksByName.get('*MODEL_SPACE');
    const base: Ent[] = ms?.entities?.length ? ms.entities : (db.entities as Ent[]).filter((x) => !ms || x.ownerBlockRecordSoftId === ms.handle);
    return extra?.model.length ? [...base, ...extra.model] : base;
  }

  function drawMText(b: LayerBatch, color: number, m: M, ins: Pt, raw: string, h: number, ap: number, rot: number, spacing: number) {
    const lines = cleanText(cleanMText(raw)).split('\n');
    const ls = h * 1.6667 * spacing;
    const total = h + (lines.length - 1) * ls;
    const col = (ap - 1) % 3, row = Math.floor((ap - 1) / 3);
    const top = row === 0 ? 0 : row === 1 ? total / 2 : total;
    const cr = Math.cos(rot), sr = Math.sin(rot);
    lines.forEach((text, i) => {
      const dy = top - i * ls;
      addText(b, color, m, {
        x: ins.x - dy * sr, y: ins.y + dy * cr, h, rot, wf: 1, text,
        align: (['left', 'center', 'right'] as const)[col], base: 'top',
      });
    });
  }

  const root: Ctx = { m: ID, layer: null, color: null, depth: 0, clip: -1 };
  const space = layout && !layout.isModel ? blocksByHandle.get(layout.blockHandle) : null;
  const entities: Ent[] = space
    ? [...(space.entities?.length ? space.entities : (db.entities as Ent[]).filter((e) => e.ownerBlockRecordSoftId === space.handle)), ...(extra?.paper ?? [])]
    : modelEntities();
  for (const e of entities) {
    pick = {
      id: picks.length, entity: e, layer: e.layer ?? '0', color: 0xffffff,
      segs: [], tris: [], pts: [], texts: [], bbox: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    };
    try {
      if (e.isVisible !== false) pick.color = effColor(e, root, pick.layer);
      drawEntity(e, root);
      picks.push(pick);
    } catch (err) {
      console.warn('Entité ignorée', e.type, e.handle, err);
      count(skipped, e.type);
    }
  }
  pick = null;

  // Droites infinies (XLINE, RAY) : prolongées bien au-delà de l'emprise du dessin.
  if (infinite.length) {
    if (!Number.isFinite(minX)) { for (const r of infinite) grow(r.p.x, r.p.y); }
    const L = Math.max(maxX - minX, maxY - minY, 1) * 50;
    for (const r of infinite) {
      const a = r.both ? { x: r.p.x - r.d.x * L, y: r.p.y - r.d.y * L } : r.p;
      r.batch.segs.push(a.x, a.y, r.p.x + r.d.x * L, r.p.y + r.d.y * L);
      r.pick?.segs.push(a.x, a.y, r.p.x + r.d.x * L, r.p.y + r.d.y * L);
      r.batch.segColors.push(r.color);
    }
  }

  // Emprise de chaque objet sélectionnable ; on écarte ceux qui ne dessinent rien.
  const selectable = picks.filter((pk) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const add = (x: number, y: number) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
    for (const arr of [pk.segs, pk.tris, pk.pts]) for (let i = 0; i < arr.length; i += 2) add(arr[i], arr[i + 1]);
    for (const t of pk.texts) for (const [x, y] of textCorners(t)) add(x, y);
    pk.bbox = { minX: x0, minY: y0, maxX: x1, maxY: y1 };
    return Number.isFinite(x0);
  });
  selectable.forEach((pk, i) => { pk.id = i; });

  const sheet = layout && !layout.isModel ? layout.limits : null;
  if (sheet) { grow(sheet.minX, sheet.minY); grow(sheet.maxX, sheet.maxY); }

  const layerList: LayerInfo[] = [];
  for (const l of db.tables.LAYER.entries as Ent[]) {
    const b = batchFor(l.name);
    layerList.push({ name: l.name, color: b.color, visible: b.visible, count: layerCount.get(l.name) ?? 0 });
  }
  for (const [name, n] of layerCount) {
    if (!layerDefs.has(name)) layerList.push({ name, color: 0xffffff, visible: true, count: n });
  }

  const vp = ((db.tables as any).VPORT?.entries ?? []).find((v: Ent) => /^\*active$/i.test(v.name));
  let savedView: Drawing['savedView'] = null;
  if (!sheet && vp?.center && vp.viewHeight > 0) {
    const hw = (vp.viewHeight * (vp.aspectRatio || 1)) / 2, hh = vp.viewHeight / 2;
    savedView = { minX: vp.center.x - hw, minY: vp.center.y - hh, maxX: vp.center.x + hw, maxY: vp.center.y + hh };
  }

  return {
    layers, layerList, sheet, drawn, skipped, savedView, picks: selectable,
    bounds: Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null,
  };
}
