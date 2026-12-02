import { Dwg_File_Type, LibreDwg, type DwgDatabase } from '@mlightcad/libredwg-web';

let lib: Promise<LibreDwg> | null = null;

/** Charge le module WebAssembly une seule fois (Vite copie le .wasm dans dist/assets). */
function getLib(): Promise<LibreDwg> {
  lib ??= LibreDwg.create();
  return lib;
}

const VERSIONS: Record<string, string> = {
  AC1012: 'R13', AC1014: 'R14', AC1015: 'AutoCAD 2000', AC1018: 'AutoCAD 2004',
  AC1021: 'AutoCAD 2007', AC1024: 'AutoCAD 2010', AC1027: 'AutoCAD 2013', AC1032: 'AutoCAD 2018',
};
const YEARS: Record<string, number> = {
  AC1012: 1994, AC1014: 1997, AC1015: 2000, AC1018: 2004, AC1021: 2007, AC1024: 2010, AC1027: 2013, AC1032: 2018,
};

export function dwgVersion(bytes: ArrayBuffer): string {
  const code = new TextDecoder().decode(new Uint8Array(bytes, 0, 6));
  return VERSIONS[code] ? `${VERSIONS[code]} (${code})` : code;
}

/** Objet graphique personnalisé (AutoCAD Architecture, etc.), que LibreDWG ne sait pas décoder. */
export interface CustomEntity {
  handle: string;
  /** Nom de classe DXF, par ex. AEC_WALL. */
  className: string;
  /** Application qui l'a créé, par ex. AecArchBase80. */
  appName: string;
  /** Espace : 'model' (espace objet), 'paper' (présentation active) ou 'block' (dans une définition de bloc). */
  space: 'model' | 'paper' | 'block';
  /** Graphismes proxy enregistrés avec l'objet, s'il y en a. */
  graphics: Uint8Array | null;
  /** Données propres de l'objet, non décodées par LibreDWG (flux de bits brut). */
  data: Uint8Array | null;
}

export interface DwgFile {
  db: DwgDatabase;
  /** Année de la version du format (2000, 2004, 2007, 2010, 2013, 2018). */
  year: number;
  custom: CustomEntity[];
  /** Objets non graphiques personnalisés (styles, représentations d'affichage…), par classe. */
  customObjects: Map<string, number>;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Flux de bits brut qu'a gardé LibreDWG pour un objet qu'il ne sait pas décoder
 * (champs `num_unknown_bits` et `unknown_bits` de la structure Dwg_Object, en WebAssembly 32 bits).
 */
function unknownBits(w: any, o: number): Uint8Array | null {
  if (!w.dwg_ptr_to_uint32_t_array || !w.dwg_ptr_to_unsigned_char_array) return null;
  const f = w.dwg_ptr_to_uint32_t_array(o, 32) as ArrayLike<number>;
  const size = f[0], nbits = f[27], ptr = f[28];
  if (!ptr || !nbits || nbits > (size + 16) * 8) return null;
  return Uint8Array.from(w.dwg_ptr_to_unsigned_char_array(ptr, Math.ceil(nbits / 8)) as ArrayLike<number>);
}

/**
 * Parcourt les objets bruts du fichier pour retrouver les entités personnalisées
 * (classe ≥ 500) et leurs graphismes proxy, que la conversion standard ignore.
 */
function readCustom(libredwg: LibreDwg, raw: any): Pick<DwgFile, 'custom' | 'customObjects'> {
  const w = (libredwg as any).wasmInstance;
  const custom: CustomEntity[] = [];
  const customObjects = new Map<string, number>();
  if (!w?.dwg_get_num_objects) return { custom, customObjects };
  const classes: any[] = [];
  const nc = libredwg.dwg_get_num_classes(raw);
  for (let k = 0; k < nc; k++) classes.push(libredwg.dwg_get_class(raw, k));
  const n = w.dwg_get_num_objects(raw);
  // La lecture des données brutes suppose la disposition mémoire de Dwg_Object (128 octets).
  const layoutOk = n > 1 && w.dwg_get_object(raw, 1) - w.dwg_get_object(raw, 0) === 128;
  for (let k = 0; k < n; k++) {
    try {
      const o = w.dwg_get_object(raw, k);
      const type = w.dwg_object_get_type(o);
      if (type < 500) continue;
      const cls = classes[type - 500];
      const className: string = cls?.dxfname || w.dwg_object_get_dxfname(o) || `CLASSE_${type}`;
      if (w.dwg_object_get_supertype(o) !== 0) {
        customObjects.set(className, (customObjects.get(className) ?? 0) + 1);
        continue;
      }
      // Les entités que LibreDWG sait décoder (images, MULTILEADER…) passent par la conversion standard.
      if (!/^UNKNOWN/.test(w.dwg_object_get_dxfname(o) ?? '')) continue;
      const ent = w.dwg_object_to_entity(o);
      const mode = w.dwg_object_entity_get_entmode(ent);
      const h = w.dwg_object_get_handle_object(o);
      const graphics = libredwg.dwg_entity_get_preview(o);
      custom.push({
        handle: BigInt(h?.value ?? 0).toString(16).toUpperCase(),
        className, appName: cls?.appname ?? '',
        space: mode === 2 ? 'model' : mode === 1 ? 'paper' : 'block',
        graphics: graphics && graphics.length > 8 ? new Uint8Array(graphics) : null,
        data: layoutOk ? unknownBits(w, o) : null,
      });
    } catch (err) {
      console.warn('Objet personnalisé illisible', k, err);
    }
  }
  return { custom, customObjects };
}

export async function readDwg(bytes: ArrayBuffer): Promise<DwgFile> {
  const libredwg = await getLib();
  const raw = libredwg.dwg_read_data(bytes, Dwg_File_Type.DWG);
  if (!raw) throw new Error('Le fichier n’a pas pu être lu.');
  try {
    const code = new TextDecoder().decode(new Uint8Array(bytes, 0, 6));
    const extra = readCustom(libredwg, raw);
    return { db: libredwg.convert(raw), year: YEARS[code] ?? 2018, ...extra };
  } finally {
    libredwg.dwg_free(raw);
  }
}
