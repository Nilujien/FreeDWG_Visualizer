/** Objets AutoCAD Architecture (AEC) : noms en français et préparation pour l'affichage. */
import type { CustomEntity } from './dwg';
import { decodeProxyGraphics, type Primitive } from './proxy';
import { reconstructAec, type AecInfo, type Solid } from './aecGeometry';

const NAMES: Record<string, [string, string]> = {
  // classe : [singulier, pluriel]
  AEC_WALL: ['Mur', 'Murs'],
  AEC_DOOR: ['Porte', 'Portes'],
  AEC_WINDOW: ['Fenêtre', 'Fenêtres'],
  AEC_WINDOW_ASSEMBLY: ['Assemblage de fenêtres', 'Assemblages de fenêtres'],
  AEC_OPENING: ['Ouverture', 'Ouvertures'],
  AEC_CURTAIN_WALL: ['Mur-rideau', 'Murs-rideaux'],
  AEC_CURTAIN_WALL_UNIT: ['Unité de mur-rideau', 'Unités de mur-rideau'],
  AEC_SPACE: ['Espace', 'Espaces'],
  AEC_AECDBSPACE: ['Espace', 'Espaces'],
  AEC_ZONE: ['Zone', 'Zones'],
  AEC_SPACE_BOUNDARY: ['Limite d’espace', 'Limites d’espace'],
  AEC_STAIR: ['Escalier', 'Escaliers'],
  AEC_RAILING: ['Garde-corps', 'Garde-corps'],
  AEC_ROOF: ['Toit', 'Toits'],
  AEC_ROOFSLAB: ['Pan de toit', 'Pans de toit'],
  AEC_SLAB: ['Dalle', 'Dalles'],
  AEC_CEILING_GRID: ['Grille de plafond', 'Grilles de plafond'],
  AEC_COLUMN_GRID: ['Grille de poteaux', 'Grilles de poteaux'],
  AEC_LAYOUT_GRID2D: ['Grille de disposition 2D', 'Grilles de disposition 2D'],
  AEC_LAYOUT_GRID3D: ['Grille de disposition 3D', 'Grilles de disposition 3D'],
  AEC_LAYOUT_CURVE: ['Courbe de disposition', 'Courbes de disposition'],
  AEC_MEMBER: ['Élément structurel', 'Éléments structurels'],
  AEC_MASS_ELEM: ['Élément de volume', 'Éléments de volume'],
  AEC_MASS_GROUP: ['Groupe de volumes', 'Groupes de volumes'],
  AEC_MVBLOCK_REF: ['Bloc multivue', 'Blocs multivues'],
  AEC_SCHEDULE_TABLE: ['Nomenclature', 'Nomenclatures'],
  AEC_POLYGON: ['Polygone AEC', 'Polygones AEC'],
  AEC_DIM: ['Cote AEC', 'Cotes AEC'],
  AEC_BDG_SECTION_LINE: ['Ligne de coupe', 'Lignes de coupe'],
  AEC_BDG_ELEVLINE: ['Ligne d’élévation', 'Lignes d’élévation'],
  AEC_BDG_SECTION: ['Coupe 2D/3D', 'Coupes 2D/3D'],
  AEC_ANCHOR_BUB_TO_GRID: ['Bulle de grille', 'Bulles de grille'],
  AEC_CLIP_VOLUME: ['Volume de découpe', 'Volumes de découpe'],
  AEC_CLIP_VOLUME_RESULT: ['Résultat de découpe', 'Résultats de découpe'],
  AEC_ENT_REF: ['Référence d’objet AEC', 'Références d’objets AEC'],
  AEC_MASKBLOCK_REF: ['Bloc de masquage', 'Blocs de masquage'],
  AEC_SLICE: ['Tranche', 'Tranches'],
  AEC_CAMERA: ['Caméra', 'Caméras'],
};

export const isAec = (className: string) => /^AEC_|^AECC_|^AECS_|^AECB_/i.test(className);

/** Nom lisible d'une classe d'objet personnalisé. */
export function aecLabel(className: string, plural = false): string {
  const n = NAMES[className.toUpperCase()];
  if (n) return plural ? n[1] : n[0];
  return className.replace(/^AEC_/, 'AEC ').replace(/_/g, ' ').toLowerCase().replace(/^aec /, 'Objet AEC : ');
}

/** Pseudo-calque d'un objet personnalisé : LibreDWG ne lit pas le vrai calque de ces objets. */
export const aecLayerName = (className: string) =>
  isAec(className) ? `AutoCAD Architecture · ${aecLabel(className, true)}` : `Objets personnalisés · ${className}`;

/** Entité synthétique transmise au moteur d'affichage. */
export interface ProxyEntity {
  type: 'PROXY_GRAPHICS';
  handle: string;
  className: string;
  appName: string;
  layer: string;
  colorIndex: number;
  isVisible: boolean;
  prims: Primitive[];
  unsupported: number[];
  /** Cotes retrouvées dans les données de l'objet, quand sa géométrie a été reconstruite. */
  aec?: AecInfo;
  /** Volumes reconstruits, pour la vue 3D. */
  solids?: Solid[];
}

export function toProxyEntities(list: CustomEntity[], space: 'model' | 'paper', year: number): ProxyEntity[] {
  const ents: ProxyEntity[] = list.filter((c) => c.space === space).map((c) => {
    const decoded = c.graphics ? decodeProxyGraphics(c.graphics, year) : { prims: [], unsupported: new Set<number>() };
    return {
      type: 'PROXY_GRAPHICS', handle: c.handle, className: c.className, appName: c.appName,
      layer: aecLayerName(c.className), colorIndex: 256, isVisible: true,
      prims: decoded.prims, unsupported: [...decoded.unsupported],
    };
  });
  // Graphismes réduits à un cadre : on reconstruit la géométrie à partir des données de l'objet.
  const data = new Map(list.map((c) => [c.handle, c.data]));
  try {
    const shapes = reconstructAec(ents.map((e) => ({ handle: e.handle, className: e.className, prims: e.prims, data: data.get(e.handle) ?? null })));
    for (const e of ents) {
      const sh = shapes.get(e.handle);
      if (sh) { e.prims = sh.prims; e.aec = sh.info; e.solids = sh.solids; }
    }
  } catch (err) {
    console.warn('Reconstruction AEC impossible', err);
  }
  return ents;
}

/** Résumé par classe pour le panneau de diagnostic. */
export interface AecSummaryRow { className: string; label: string; count: number; withGraphics: number }

export function summarize(list: CustomEntity[]): AecSummaryRow[] {
  const m = new Map<string, AecSummaryRow>();
  for (const c of list) {
    let r = m.get(c.className);
    if (!r) { r = { className: c.className, label: aecLabel(c.className, true), count: 0, withGraphics: 0 }; m.set(c.className, r); }
    r.count++;
    if (c.graphics) r.withGraphics++;
  }
  return [...m.values()].sort((a, b) => b.count - a.count);
}
