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

export function dwgVersion(bytes: ArrayBuffer): string {
  const code = new TextDecoder().decode(new Uint8Array(bytes, 0, 6));
  return VERSIONS[code] ? `${VERSIONS[code]} (${code})` : code;
}

export async function readDwg(bytes: ArrayBuffer): Promise<DwgDatabase> {
  const libredwg = await getLib();
  const raw = libredwg.dwg_read_data(bytes, Dwg_File_Type.DWG);
  if (!raw) throw new Error('Le fichier n’a pas pu être lu.');
  try {
    return libredwg.convert(raw);
  } finally {
    libredwg.dwg_free(raw);
  }
}
