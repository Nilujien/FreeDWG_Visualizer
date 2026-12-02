/** Propriétés affichées pour la sélection. */
import { ACI } from './aci';
import { cleanMText, cleanText, type Pick } from './scene';
import { aecLabel, isAec } from './aec';

/* eslint-disable @typescript-eslint/no-explicit-any */
const TYPES: Record<string, string> = {
  LINE: 'Ligne', CIRCLE: 'Cercle', ARC: 'Arc', ELLIPSE: 'Ellipse', LWPOLYLINE: 'Polyligne',
  POLYLINE2D: 'Polyligne 2D', POLYLINE3D: 'Polyligne 3D', SPLINE: 'Spline', POINT: 'Point',
  TEXT: 'Texte', MTEXT: 'Texte multiligne', ATTRIB: 'Attribut', INSERT: 'Référence de bloc',
  DIMENSION: 'Cote', HATCH: 'Hachure', SOLID: 'Solide 2D', TRACE: 'Trace', '3DFACE': 'Face 3D',
  XLINE: 'Droite', RAY: 'Demi-droite', MLINE: 'Multiligne', MULTILEADER: 'Multi-repère',
  ACAD_TABLE: 'Tableau', VIEWPORT: 'Fenêtre',
};

export const typeLabel = (t: string) => TYPES[t] ?? t;
export const entityLabel = (e: any) => (e.type === 'PROXY_GRAPHICS' ? aecLabel(e.className) : typeLabel(e.type));

/** Longueur et largeur de l'objet, mesurées dans l'axe de son plus long segment. */
function orientedSize(p: Pick): [number, number] | null {
  const s = p.segs;
  let best = 0, ang = 0;
  for (let i = 0; i < s.length; i += 4) {
    const l = Math.hypot(s[i + 2] - s[i], s[i + 3] - s[i + 1]);
    if (l > best) { best = l; ang = Math.atan2(s[i + 3] - s[i + 1], s[i + 2] - s[i]); }
  }
  if (!best) return null;
  const c = Math.cos(-ang), sn = Math.sin(-ang);
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (let i = 0; i < s.length; i += 2) {
    const u = s[i] * c - s[i + 1] * sn, v = s[i] * sn + s[i + 1] * c;
    u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
  }
  return [u1 - u0, v1 - v0];
}

function largestArea(e: any): number {
  let best = 0;
  for (const p of e.prims ?? []) {
    if (!((p.kind === 'line' && p.closed) || p.kind === 'fill') || p.pts.length < 3) continue;
    let a = 0;
    for (let i = 0, j = p.pts.length - 1; i < p.pts.length; j = i++) a += (p.pts[j].x + p.pts[i].x) * (p.pts[j].y - p.pts[i].y);
    best = Math.max(best, Math.abs(a / 2));
  }
  return best;
}

const num = (n: number | undefined, d = 3) =>
  n === undefined || !Number.isFinite(n) ? '—' : n.toLocaleString('fr-FR', { maximumFractionDigits: d });
const pt = (p: any) => (p ? `${num(p.x)} ; ${num(p.y)}` : '—');
const deg = (rad: number | undefined) => (rad === undefined ? '—' : `${num(((rad * 180) / Math.PI + 360) % 360, 2)}°`);
const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

function length(p: Pick): number {
  let l = 0;
  for (let i = 0; i < p.segs.length; i += 4) l += Math.hypot(p.segs[i + 2] - p.segs[i], p.segs[i + 3] - p.segs[i + 1]);
  return l;
}

function colorLabel(e: any, resolved: number): string {
  const ci = e.colorIndex ?? 256;
  const name = ci === 256 ? 'DuCalque' : ci === 0 ? 'DuBloc' : ci >= 1 && ci <= 255 && ACI[ci] === resolved ? `${ci}` : hex(resolved);
  return `<i class="swatch" style="background:${hex(resolved)}"></i> ${name}`;
}

/** Lignes [libellé, valeur HTML] décrivant un objet. Les valeurs textuelles sont échappées par l'appelant via esc. */
export function describe(p: Pick, esc: (s: unknown) => string): [string, string][] {
  const e = p.entity;
  const rows: [string, string][] = [
    ['Type', esc(entityLabel(e))],
    ['Calque', e.type === 'PROXY_GRAPHICS' ? '<span class="muted">non lisible (regroupé par type)</span>' : esc(p.layer)],
    ['Couleur', colorLabel(e, p.color)],
  ];
  const add = (k: string, v: string) => rows.push([k, esc(v)]);
  switch (e.type) {
    case 'LINE': {
      const dx = e.endPoint.x - e.startPoint.x, dy = e.endPoint.y - e.startPoint.y;
      add('Début', pt(e.startPoint)); add('Fin', pt(e.endPoint));
      add('Longueur', num(Math.hypot(dx, dy))); add('Angle', deg(Math.atan2(dy, dx)));
      break;
    }
    case 'CIRCLE':
      add('Centre', pt(e.center)); add('Rayon', num(e.radius)); add('Diamètre', num(2 * e.radius));
      add('Circonférence', num(2 * Math.PI * e.radius)); add('Aire', num(Math.PI * e.radius * e.radius));
      break;
    case 'ARC':
      add('Centre', pt(e.center)); add('Rayon', num(e.radius));
      add('Angle de départ', deg(e.startAngle)); add('Angle de fin', deg(e.endAngle)); add('Longueur', num(length(p)));
      break;
    case 'ELLIPSE':
      add('Centre', pt(e.center)); add('Grand axe', num(2 * Math.hypot(e.majorAxisEndPoint.x, e.majorAxisEndPoint.y)));
      add('Rapport des axes', num(e.axisRatio)); add('Longueur', num(length(p)));
      break;
    case 'LWPOLYLINE': case 'POLYLINE2D': case 'POLYLINE3D': case 'SPLINE': case 'MLINE':
      if (e.vertices) add('Sommets', String(e.vertices.length));
      if (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE2D') add('Fermée', e.flag & 1 ? 'Oui' : 'Non');
      if (e.type === 'SPLINE') add('Degré', String(e.degree));
      add('Longueur', num(length(p)));
      break;
    case 'TEXT': case 'ATTRIB': {
      const t = typeof e.text === 'object' ? e.text : e;
      if (e.tag) add('Étiquette', e.tag);
      add('Contenu', cleanText(String(t.text ?? ''))); add('Hauteur', num(t.textHeight));
      add('Rotation', deg(t.rotation ?? 0)); add('Position', pt(t.startPoint)); add('Style', t.styleName ?? '—');
      break;
    }
    case 'MTEXT':
      add('Contenu', cleanText(cleanMText(e.text ?? ''))); add('Hauteur', num(e.textHeight));
      add('Position', pt(e.insertionPoint)); add('Style', e.styleName ?? '—');
      break;
    case 'INSERT':
      add('Bloc', e.name); add('Point d’insertion', pt(e.insertionPoint));
      add('Échelle', `${num(e.xScale)} × ${num(e.yScale)}`); add('Rotation', deg(e.rotation ?? 0));
      if ((e.columnCount ?? 1) > 1 || (e.rowCount ?? 1) > 1) add('Réseau', `${e.columnCount} × ${e.rowCount}`);
      for (const a of e.attribs ?? []) add(`Attribut ${a.tag ?? ''}`.trim(), cleanText(String(a.text?.text ?? a.text ?? '')));
      break;
    case 'DIMENSION':
      add('Mesure', num(e.measurement));
      if (e.text) add('Texte', cleanText(cleanMText(e.text)));
      add('Style', e.styleName ?? '—');
      break;
    case 'HATCH':
      add('Motif', e.solidFill === 1 ? 'Plein' : e.patternName ?? '—');
      add('Contours', String(e.boundaryPaths?.length ?? 0));
      break;
    case 'PROXY_GRAPHICS': {
      add('Classe', e.className);
      if (e.appName && e.appName.length > 2) add('Application', e.appName);
      const g = e.aec;
      if (g?.kind === 'wall') { add('Longueur', num(g.length)); add('Épaisseur', num(g.width)); }
      else if (g?.kind === 'door') { add('Largeur du vantail', num(g.width)); if (g.frame) add('Montants', num(g.frame)); }
      else if (g?.kind === 'window') { add('Largeur', num(g.width)); add('Hauteur d’allège', num(g.sill)); }
      if (g) add('Hauteur (déduite)', num(g.height));
      const size = g ? null : orientedSize(p);
      if (size) add(isAec(e.className) && /WALL/.test(e.className) ? 'Longueur × épaisseur (graphismes)' : 'Dimensions (graphismes)', `${num(size[0])} × ${num(size[1])}`);
      if (/SPACE|ZONE|SLAB/.test(e.className)) { const a = largestArea(e); if (a) add('Aire (graphismes)', num(a)); }
      add(g ? 'Géométrie' : 'Primitives', g ? 'reconstruite depuis les données de l’objet' : String(e.prims.length));
      if (e.unsupported?.length) add('Codes non décodés', e.unsupported.join(', '));
      break;
    }
    case 'POINT':
      add('Position', pt(e.position));
      break;
    case 'VIEWPORT':
      add('Centre', pt(e.viewportCenter)); add('Taille', `${num(e.width)} × ${num(e.height)}`);
      if (e.viewHeight > 0) add('Échelle', `1 : ${num(e.viewHeight / e.height, 4)}`);
      break;
    default:
      if (p.segs.length) add('Longueur', num(length(p)));
  }
  if (e.lineType) add('Type de ligne', e.lineType);
  if (e.handle) add('Identifiant', e.handle);
  return rows;
}
