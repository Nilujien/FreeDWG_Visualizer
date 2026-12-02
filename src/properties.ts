/** Propriétés affichées pour la sélection. */
import { ACI } from './aci';
import { cleanMText, cleanText, type Pick } from './scene';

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
    ['Type', esc(typeLabel(e.type))],
    ['Calque', esc(p.layer)],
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
