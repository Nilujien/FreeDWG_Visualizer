/**
 * Sélection d'objets : désignation au clic (objet le plus proche dans une tolérance en pixels)
 * et fenêtre de sélection, comme dans AutoCAD :
 *  - de gauche à droite (« fenêtre ») : objets entièrement contenus ;
 *  - de droite à gauche (« capture ») : objets contenus ou qui touchent le cadre.
 */
import type { Pick, Rect, TextItem } from './scene';

/** Coins (dans le repère du dessin) du rectangle approximatif occupé par un texte. */
export function textCorners(t: TextItem): [number, number][] {
  const w = t.h * 0.62 * t.wf * Math.max(1, t.text.length);
  const x0 = t.align === 'left' ? 0 : t.align === 'center' ? -w / 2 : -w;
  const [y0, y1] = t.base === 'top' ? [-1.25 * t.h, 0] : t.base === 'middle' ? [-0.6 * t.h, 0.6 * t.h]
    : t.base === 'bottom' ? [0, 1.25 * t.h] : [-0.25 * t.h, t.h];
  const c = Math.cos(t.rot), s = Math.sin(t.rot);
  return ([[x0, y0], [x0 + w, y0], [x0 + w, y1], [x0, y1]] as [number, number][])
    .map(([x, y]) => [t.x + x * c - y * s, t.y + x * s + y * c]);
}

function distSeg(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1, dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - x1) * dx + (py - y1) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function inPolygon(px: number, py: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Distance d'un point à un objet (0 s'il est à l'intérieur d'une surface ou d'un texte). */
export function distance(p: Pick, x: number, y: number): number {
  let d = Infinity;
  const s = p.segs;
  for (let i = 0; i < s.length; i += 4) d = Math.min(d, distSeg(x, y, s[i], s[i + 1], s[i + 2], s[i + 3]));
  for (let i = 0; i < p.pts.length; i += 2) d = Math.min(d, Math.hypot(x - p.pts[i], y - p.pts[i + 1]));
  const t = p.tris;
  for (let i = 0; i < t.length && d > 0; i += 6) {
    if (inPolygon(x, y, [[t[i], t[i + 1]], [t[i + 2], t[i + 3]], [t[i + 4], t[i + 5]]])) d = 0;
  }
  for (const tx of p.texts) if (d > 0 && inPolygon(x, y, textCorners(tx))) d = 0;
  return d;
}

/** Objet le plus proche du point, à moins de `tol` unités du dessin. */
export function pickAt(picks: Pick[], x: number, y: number, tol: number, visible: (layer: string) => boolean): Pick | null {
  let best: Pick | null = null, bestD = tol;
  for (const p of picks) {
    const b = p.bbox;
    if (x < b.minX - tol || x > b.maxX + tol || y < b.minY - tol || y > b.maxY + tol) continue;
    if (!visible(p.layer)) continue;
    const d = distance(p, x, y);
    // À distance égale, on préfère le plus petit objet (souvent celui qu'on vise).
    if (d < bestD || (best && d === bestD && area(b) < area(best.bbox))) { best = p; bestD = d; }
  }
  return best;
}

const area = (b: Rect) => (b.maxX - b.minX) * (b.maxY - b.minY);
const inside = (r: Rect, x: number, y: number) => x >= r.minX && x <= r.maxX && y >= r.minY && y <= r.maxY;

/** Le segment coupe-t-il le rectangle ? (algorithme de Liang-Barsky) */
function segHitsRect(r: Rect, x1: number, y1: number, x2: number, y2: number): boolean {
  let t0 = 0, t1 = 1;
  const dx = x2 - x1, dy = y2 - y1;
  const tests: [number, number][] = [[-dx, x1 - r.minX], [dx, r.maxX - x1], [-dy, y1 - r.minY], [dy, r.maxY - y1]];
  for (const [p, q] of tests) {
    if (p === 0) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return true;
}

function touches(p: Pick, r: Rect): boolean {
  const s = p.segs;
  for (let i = 0; i < s.length; i += 4) if (segHitsRect(r, s[i], s[i + 1], s[i + 2], s[i + 3])) return true;
  for (let i = 0; i < p.pts.length; i += 2) if (inside(r, p.pts[i], p.pts[i + 1])) return true;
  const corners: [number, number][] = [[r.minX, r.minY], [r.maxX, r.minY], [r.maxX, r.maxY], [r.minX, r.maxY]];
  const t = p.tris;
  for (let i = 0; i < t.length; i += 6) {
    const tri: [number, number][] = [[t[i], t[i + 1]], [t[i + 2], t[i + 3]], [t[i + 4], t[i + 5]]];
    if (tri.some(([x, y]) => inside(r, x, y)) || corners.some(([x, y]) => inPolygon(x, y, tri))) return true;
    for (let k = 0; k < 3; k++) if (segHitsRect(r, ...tri[k], ...tri[(k + 1) % 3])) return true;
  }
  for (const tx of p.texts) {
    const c = textCorners(tx);
    if (c.some(([x, y]) => inside(r, x, y)) || corners.some(([x, y]) => inPolygon(x, y, c))) return true;
  }
  return false;
}

export function pickInRect(picks: Pick[], r: Rect, crossing: boolean, visible: (layer: string) => boolean): Pick[] {
  return picks.filter((p) => {
    if (!visible(p.layer)) return false;
    const b = p.bbox;
    if (b.maxX < r.minX || b.minX > r.maxX || b.maxY < r.minY || b.minY > r.maxY) return false;
    const contained = b.minX >= r.minX && b.maxX <= r.maxX && b.minY >= r.minY && b.maxY <= r.maxY;
    return contained || (crossing && touches(p, r));
  });
}
