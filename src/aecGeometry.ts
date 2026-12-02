/**
 * Reconstruction de la géométrie en plan des murs, portes et fenêtres AutoCAD Architecture.
 *
 * Certains fichiers ne contiennent, en guise de graphismes proxy, qu'un cadre et le nom de la
 * classe (« AecDbWall (AecArchBase80) ») : c'est ce qu'écrivent les logiciels qui enregistrent
 * un DWG sans le module d'AutoCAD Architecture. La vraie géométrie est alors à chercher dans les
 * données propres de l'objet, dont le format n'est pas documenté.
 *
 * Ce qu'on y repère de façon fiable :
 *  - un repère de placement : origine (3 réels) puis deux vecteurs unitaires orthogonaux ;
 *  - des cotes (longueur, épaisseur, largeur…) enregistrées comme réels « ronds ».
 * Comme on ne sait pas quel réel est quelle cote, chaque hypothèse est vérifiée contre le cadre
 * enregistré : elle n'est retenue que si la forme reconstruite a exactement la même emprise.
 * Sinon l'objet garde son cadre d'origine.
 */
import type { Primitive, Vec } from './proxy';

/* ---------- Lecture des réels du flux de bits DWG ---------- */

/** Réel « BD » du format DWG à la position `pos` (en bits) : préfixe 2 bits puis, si 00, 64 bits. */
function readBD(b: Uint8Array, pos: number): [number, number] | null {
  const nbits = b.length * 8;
  if (pos + 2 > nbits) return null;
  const bit = (p: number) => (b[p >> 3] >> (7 - (p & 7))) & 1;
  const pre = (bit(pos) << 1) | bit(pos + 1);
  if (pre === 1) return [1, pos + 2];
  if (pre === 2) return [0, pos + 2];
  if (pre === 3 || pos + 66 > nbits) return null;
  const bytes = new Uint8Array(8);
  for (let i = 0; i < 8; i++) {
    let v = 0;
    for (let k = 0; k < 8; k++) v = (v << 1) | bit(pos + 2 + i * 8 + k);
    bytes[i] = v;
  }
  return [new DataView(bytes.buffer).getFloat64(0, true), pos + 66];
}

interface Placement { o: Vec; z: number; x: Vec; y: Vec; end: number }

const unit = (v: number[]) => Math.abs(Math.hypot(v[0], v[1], v[2]) - 1) < 1e-9;

/** Cherche le repère de placement : 9 réels consécutifs, origine puis deux axes orthonormés. */
export function findPlacement(b: Uint8Array): Placement | null {
  const nbits = b.length * 8;
  for (let pos = 0; pos < nbits - 9 * 2; pos++) {
    const v: number[] = [];
    let p = pos;
    for (let i = 0; i < 9; i++) {
      const r = readBD(b, p);
      if (!r || !Number.isFinite(r[0]) || Math.abs(r[0]) > 1e9) break;
      v.push(r[0]); p = r[1];
    }
    if (v.length < 9) continue;
    const ax = v.slice(3, 6), ay = v.slice(6, 9);
    // Un plan d'étage : axes dans le plan XY, origine non triviale.
    if (!unit(ax) || !unit(ay) || Math.abs(ax[2]) > 1e-9 || Math.abs(ay[2]) > 1e-9) continue;
    if (Math.abs(ax[0] * ay[0] + ax[1] * ay[1]) > 1e-9) continue;
    // Origine : coordonnées nulles ou de grandeur raisonnable (écarte les lectures décalées).
    if (v.slice(0, 3).some((c) => c !== 0 && !(Math.abs(c) > 1e-6))) continue;
    if (v[0] === 0 && v[1] === 0 && v[2] === 0 && ax[0] === 1) continue;
    return { o: { x: v[0], y: v[1] }, z: v[2], x: { x: ax[0], y: ax[1] }, y: { x: ay[0], y: ay[1] }, end: p };
  }
  return null;
}

/** Réels « ronds » enregistrés après le placement : candidats pour les cotes. */
export function dimensionCandidates(b: Uint8Array, from: number): number[] {
  const out = new Set<number>();
  const nbits = b.length * 8;
  const dv = new DataView(new ArrayBuffer(8));
  for (let pos = from; pos + 66 <= nbits; pos++) {
    const r = readBD(b, pos);
    if (!r || r[1] - pos !== 66) continue;
    const v = r[0];
    if (!(v > 1e-2 && v < 1e6)) continue;
    // Une cote saisie a une mantisse courte : les 24 bits de poids faible sont nuls.
    dv.setFloat64(0, v, true);
    if ((dv.getUint32(0, true) & 0xffffff) !== 0) continue;
    out.add(v);
  }
  return [...out];
}

/* ---------- Géométrie ---------- */

type Box = { minX: number; minY: number; maxX: number; maxY: number };
const add = (a: Vec, b: Vec, k = 1): Vec => ({ x: a.x + b.x * k, y: a.y + b.y * k });
const dot = (a: Vec, b: Vec) => a.x * b.x + a.y * b.y;
const sub = (a: Vec, b: Vec): Vec => ({ x: a.x - b.x, y: a.y - b.y });

function boxOf(pts: Vec[]): Box {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const p of pts) {
    b.minX = Math.min(b.minX, p.x); b.minY = Math.min(b.minY, p.y);
    b.maxX = Math.max(b.maxX, p.x); b.maxY = Math.max(b.maxY, p.y);
  }
  return b;
}
function sameBox(a: Box, b: Box): boolean {
  const tol = 1e-3 + 1e-7 * Math.max(b.maxX - b.minX, b.maxY - b.minY, Math.abs(b.minX), Math.abs(b.minY));
  return Math.abs(a.minX - b.minX) < tol && Math.abs(a.minY - b.minY) < tol &&
    Math.abs(a.maxX - b.maxX) < tol && Math.abs(a.maxY - b.maxY) < tol;
}
function quarterArc(c: Vec, r: number, u: Vec, v: Vec, n = 24): Vec[] {
  const pts: Vec[] = [];
  for (let i = 0; i <= n; i++) {
    const a = (Math.PI / 2) * (i / n);
    pts.push(add(add(c, u, r * Math.cos(a)), v, r * Math.sin(a)));
  }
  return pts;
}

/** Graphismes « de remplacement » : un texte « AecDb… » et des cadres. Renvoie l'emprise des cadres. */
export function placeholderBox(prims: Primitive[]): Box | null {
  if (!prims.some((p) => p.kind === 'text' && /^AecDb\w+/.test(p.text))) return null;
  const pts: Vec[] = [];
  for (const p of prims) {
    if (p.kind === 'text') continue;
    if (p.kind !== 'line') return null;
    pts.push(...p.pts);
  }
  return pts.length ? boxOf(pts) : null;
}

/* ---------- Reconstruction ---------- */

export interface AecSource { handle: string; className: string; prims: Primitive[]; data: Uint8Array | null }

/** Cotes reconstruites, affichées dans les propriétés. */
export type AecInfo =
  | { kind: 'wall'; length: number; width: number; height: number }
  | { kind: 'door'; width: number; frame: number; height: number }
  | { kind: 'window'; width: number; sill: number; height: number };

/** Volume pour la vue 3D : base en parallélogramme (o, o+u, o+u+v, o+v) extrudée de z0 à z0+h. */
export interface Solid { o: Vec; u: Vec; v: Vec; z0: number; h: number; glass?: boolean }

export interface AecShape { prims: Primitive[]; info: AecInfo; solids: Solid[] }

interface Hole { a: number; b: number; bottom: number; top: number }
interface Wall {
  handle: string; o: Vec; x: Vec; n: Vec; z0: number; length: number; width: number; height: number;
  gaps: [number, number][]; sills: [number, number][]; holes: Hole[];
}

/**
 * Hauteur parmi les cotes restantes. Le format ne dit pas quel réel est la hauteur :
 * pour une ouverture c'est la cote qui suit la largeur, pour un mur la première plus grande que l'épaisseur.
 */
function heightAfter(cand: number[], used: number[], min: number, fallback: number, afterValue?: number): number {
  const start = afterValue === undefined ? 0 : cand.indexOf(afterValue) + 1;
  for (const v of cand.slice(start)) if (!used.includes(v) && v > min) return v;
  return fallback;
}
const solid = (o: Vec, u: Vec, v: Vec, z0: number, h: number, glass = false): Solid => ({ o, u, v, z0, h, glass });
const scl = (a: Vec, k: number): Vec => ({ x: a.x * k, y: a.y * k });

const line = (...pts: Vec[]): Primitive => ({ kind: 'line', pts, closed: false, color: null });

/** Reconstruit la géométrie en plan des objets dont les graphismes ne sont qu'un cadre. */
export function reconstructAec(list: AecSource[]): Map<string, AecShape> {
  const out = new Map<string, AecShape>();
  const parsed = list.map((s) => {
    const box = placeholderBox(s.prims);
    const pl = box && s.data ? findPlacement(s.data) : null;
    return { s, box, pl, cand: pl && s.data ? dimensionCandidates(s.data, pl.end) : [] };
  }).filter((p) => p.box && p.pl);

  // 1. Murs droits : rectangle (origine, longueur selon l'axe, épaisseur d'un côté ou de l'autre).
  const walls: Wall[] = [];
  for (const { s, box, pl, cand } of parsed) {
    if (s.className !== 'AEC_WALL') continue;
    const { o, x, z } = pl!;
    const left = { x: -x.y, y: x.x };
    found: for (const L of cand) for (const W of cand) for (const side of [1, -1]) {
      const n = { x: left.x * side, y: left.y * side };
      const e = add(o, x, L);
      if (!sameBox(boxOf([o, e, add(e, n, W), add(o, n, W)]), box!)) continue;
      const height = heightAfter(cand, [L, W], W, W * 12);
      walls.push({ handle: s.handle, o, x, n, z0: z, length: L, width: W, height, gaps: [], sills: [], holes: [] });
      break found;
    }
  }

  // Mur qui contient un point (tolérance relative), et position du point dans le repère du mur.
  const host = (p: Vec, dir: Vec) => {
    for (const w of walls) {
      if (Math.abs(w.x.x * dir.y - w.x.y * dir.x) > 1e-6) continue; // pas parallèle
      const t = dot(sub(p, w.o), w.x), u = dot(sub(p, w.o), w.n);
      const tol = 1e-3 * Math.max(1, w.width);
      if (t > -tol && t < w.length + tol && u > -tol && u < w.width + tol) return { w, t, u };
    }
    return null;
  };

  // 2. Portes et fenêtres, placées dans leur mur.
  for (const { s, box, pl, cand } of parsed) {
    const isDoor = s.className === 'AEC_DOOR', isWindow = s.className === 'AEC_WINDOW';
    if (!isDoor && !isWindow) continue;
    const { o, x, y, z } = pl!;
    const h = host(o, x);
    if (!h) continue;
    const { w, t, u } = h;
    const ny = dot(y, w.n); // ±1 : l'axe Y de l'ouverture traverse le mur
    if (Math.abs(Math.abs(ny) - 1) > 1e-6) continue;
    // Le dormant est centré dans l'épaisseur du mur : sa profondeur vaut deux fois la distance au milieu.
    let depth = 2 * (w.width / 2 - u) / ny;
    if (!(depth > 1e-6 && depth <= w.width + 1e-6)) depth = w.width;
    const dir = Math.sign(dot(x, w.x)); // sens de l'ouverture le long du mur
    const faces = (span: number) => {
      const a = w.o, t1 = t + dir * span;
      return [add(add(a, w.x, t), w.n, 0), add(add(a, w.x, t), w.n, w.width), add(add(a, w.x, t1), w.n, 0), add(add(a, w.x, t1), w.n, w.width)];
    };

    if (isWindow) {
      for (const wd of cand) {
        if (!sameBox(boxOf(faces(wd)), box!)) continue;
        const a = o, b = add(o, x, wd), c = add(b, y, depth), d = add(o, y, depth);
        const mid0 = add(o, y, depth / 2), mid1 = add(b, y, depth / 2);
        const hw = heightAfter(cand, [wd], wd * 0.2, wd, wd);
        const g = depth * 0.08;
        out.set(s.handle, {
          prims: [{ kind: 'line', pts: [a, b, c, d], closed: true, color: null }, line(mid0, mid1)],
          info: { kind: 'window', width: wd, sill: z - w.z0, height: hw },
          solids: [solid(add(o, y, depth / 2 - g / 2), scl(x, wd), scl(y, g), z, hw, true)],
        });
        const [ga, gb] = [Math.min(t, t + dir * wd), Math.max(t, t + dir * wd)];
        w.gaps.push([ga, gb]);
        w.sills.push([ga, gb]);
        w.holes.push({ a: ga, b: gb, bottom: z - w.z0, top: z - w.z0 + hw });
        break;
      }
      continue;
    }

    // Porte : vantail de largeur r entre deux montants f, ouvert à 90° du côté de l'axe Y.
    const frames = [0, ...cand];
    door: for (const r of cand) for (const f of frames) {
      if (f >= r / 2) continue;
      const span = r + 2 * f;
      const hinge = add(add(o, x, f), y, depth);
      const arc = quarterArc(hinge, r, x, y);
      const pts = [o, add(o, x, span), add(add(o, x, span), y, depth), add(o, y, depth), ...arc];
      if (!sameBox(boxOf(pts), box!)) continue;
      const prims: Primitive[] = [
        line(hinge, add(hinge, y, r)), // vantail ouvert
        { kind: 'line', pts: arc, closed: false, color: null }, // débattement
      ];
      const hd = Math.min(heightAfter(cand, [r, f], r, r * 2, r), w.height);
      const thick = Math.max(f * 0.8, r * 0.04);
      const solids: Solid[] = [solid(hinge, scl(y, r), scl(x, thick), z, hd)]; // vantail ouvert
      if (f > 0) for (const s0 of [0, span - f]) {
        const p0 = add(o, x, s0), p1 = add(p0, x, f);
        prims.push({ kind: 'line', pts: [p0, p1, add(p1, y, depth), add(p0, y, depth)], closed: true, color: null });
        solids.push(solid(p0, scl(x, f), scl(y, depth), z, hd));
      }
      out.set(s.handle, { prims, info: { kind: 'door', width: r, frame: f, height: hd }, solids });
      const [ga, gb] = [Math.min(t, t + dir * span), Math.max(t, t + dir * span)];
      w.gaps.push([ga, gb]);
      w.holes.push({ a: ga, b: gb, bottom: z - w.z0, top: z - w.z0 + hd });
      break door;
    }
  }

  // 3. Murs : deux faces interrompues aux ouvertures, retours en tableau et about aux extrémités.
  for (const w of walls) {
    const at = (t: number, u: number) => add(add(w.o, w.x, t), w.n, u);
    const gaps = w.gaps.map(([a, b]) => [Math.max(0, a), Math.min(w.length, b)] as [number, number])
      .sort((p, q) => p[0] - q[0]);
    const prims: Primitive[] = [];
    let t0 = 0;
    for (const [a, b] of [...gaps, [w.length, w.length] as [number, number]]) {
      if (a > t0 + 1e-9) for (const u of [0, w.width]) prims.push(line(at(t0, u), at(a, u)));
      t0 = Math.max(t0, b);
    }
    for (const [a, b] of gaps) {
      prims.push(line(at(a, 0), at(a, w.width)), line(at(b, 0), at(b, w.width)));
    }
    // Appuis de fenêtre : les faces du mur restent visibles sous la fenêtre.
    for (const [a, b] of w.sills) for (const u of [0, w.width]) prims.push(line(at(a, u), at(b, u)));
    if (!gaps.some(([a]) => a <= 1e-9)) prims.push(line(at(0, 0), at(0, w.width)));
    if (!gaps.some(([, b]) => b >= w.length - 1e-9)) prims.push(line(at(w.length, 0), at(w.length, w.width)));
    // Volume : pleins entre les ouvertures, allèges et linteaux au droit des ouvertures.
    const solids: Solid[] = [];
    const seg = (a: number, b: number, z0: number, z1: number) => {
      if (b - a > 1e-9 && z1 - z0 > 1e-9) solids.push(solid(at(a, 0), scl(w.x, b - a), scl(w.n, w.width), w.z0 + z0, z1 - z0));
    };
    const holes = [...w.holes].sort((p, q) => p.a - q.a);
    let s0 = 0;
    for (const hl of holes) {
      seg(s0, hl.a, 0, w.height);
      seg(Math.max(hl.a, 0), Math.min(hl.b, w.length), 0, Math.max(0, hl.bottom));
      seg(Math.max(hl.a, 0), Math.min(hl.b, w.length), Math.min(w.height, hl.top), w.height);
      s0 = Math.max(s0, hl.b);
    }
    seg(s0, w.length, 0, w.height);
    out.set(w.handle, { prims, info: { kind: 'wall', length: w.length, width: w.width, height: w.height }, solids });
  }
  return out;
}
