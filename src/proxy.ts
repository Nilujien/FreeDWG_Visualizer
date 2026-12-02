/**
 * Décodage des « graphismes proxy » d'un DWG.
 *
 * Les objets personnalisés (murs, portes, fenêtres d'AutoCAD Architecture…) ne sont lisibles
 * que par l'application qui les a créés. Pour que les autres logiciels puissent quand même les
 * afficher, AutoCAD enregistre avec chacun une suite de primitives graphiques simples :
 * c'est ce flux, décrit dans la spécification DWG de l'Open Design Alliance, qui est décodé ici.
 *
 * Format : int32 taille totale, int32 nombre de commandes, puis pour chaque commande
 * int32 taille (en-tête compris), int32 code, données. Tout est en little-endian.
 */

export type Vec = { x: number; y: number };

export type Primitive =
  | { kind: 'line'; pts: Vec[]; closed: boolean; color: number | null; bulges?: number[] }
  | { kind: 'fill'; pts: Vec[]; color: number | null }
  | { kind: 'circle'; c: Vec; r: number; color: number | null }
  | { kind: 'arc'; c: Vec; r: number; start: number; sweep: number; color: number | null }
  | { kind: 'ellipse'; c: Vec; rx: number; ry: number; rot: number; start: number; end: number; color: number | null }
  | { kind: 'text'; p: Vec; h: number; rot: number; wf: number; text: string; color: number | null };

export interface ProxyResult {
  prims: Primitive[];
  /** Codes de commande rencontrés mais non dessinés (pour le diagnostic). */
  unsupported: Set<number>;
}

/** Couleur courante : ACI (1-255) ou RVB (0xRRGGBB marqué par `rgb`), null = DuCalque/DuBloc. */
interface Color { aci: number | null; rgb: number | null }

/** Lecteur de flux de bits DWG (bits de poids fort en premier), pour les LWPOLYLINE. */
class BitReader {
  private bit = 0;
  constructor(private b: Uint8Array) {}
  private readBit(): number {
    const byte = this.b[this.bit >> 3];
    const v = (byte >> (7 - (this.bit & 7))) & 1;
    this.bit++;
    return v;
  }
  private bits(n: number): number {
    let v = 0;
    for (let i = 0; i < n; i++) v = (v << 1) | this.readBit();
    return v >>> 0;
  }
  private bytes(n: number): Uint8Array {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = this.bits(8);
    return out;
  }
  rawLong(): number { return new DataView(this.bytes(4).buffer).getInt32(0, true); }
  rawDouble(): number { return new DataView(this.bytes(8).buffer).getFloat64(0, true); }
  bitShort(): number {
    switch (this.bits(2)) {
      case 0: return new DataView(this.bytes(2).buffer).getInt16(0, true);
      case 1: return this.bits(8);
      case 2: return 0;
      default: return 256;
    }
  }
  bitLong(): number {
    switch (this.bits(2)) {
      case 0: return this.rawLong();
      case 1: return this.bits(8);
      default: return 0;
    }
  }
  bitDouble(): number {
    switch (this.bits(2)) {
      case 0: return this.rawDouble();
      case 1: return 1;
      default: return 0;
    }
  }
  /** Double avec valeur par défaut (code DD de la spécification). */
  bitDoubleDefault(def: number): number {
    const buf = new DataView(new ArrayBuffer(8));
    buf.setFloat64(0, def, true);
    switch (this.bits(2)) {
      case 0: return def;
      case 1: { const b = this.bytes(4); for (let i = 0; i < 4; i++) buf.setUint8(i, b[i]); return buf.getFloat64(0, true); }
      case 2: {
        const b = this.bytes(6);
        buf.setUint8(4, b[0]); buf.setUint8(5, b[1]);
        for (let i = 0; i < 4; i++) buf.setUint8(i, b[i + 2]);
        return buf.getFloat64(0, true);
      }
      default: return this.rawDouble();
    }
  }
}

/** Matrice 4×4 en lignes (x' = m0·x + m1·y + m2·z + m3). */
type M4 = number[];
const apply = (m: M4 | undefined, x: number, y: number, z = 0): Vec =>
  m ? { x: m[0] * x + m[1] * y + m[2] * z + m[3], y: m[4] * x + m[5] * y + m[6] * z + m[7] } : { x, y };
const mul4 = (a: M4, b: M4): M4 => {
  const r = new Array(16).fill(0);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) r[i * 4 + j] += a[i * 4 + k] * b[k * 4 + j];
  return r;
};

export function decodeProxyGraphics(bytes: Uint8Array, version = 2018): ProxyResult {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const prims: Primitive[] = [];
  const unsupported = new Set<number>();
  const stack: M4[] = [];
  const color: Color = { aci: null, rgb: null };
  let fill = false;
  const col = () => (color.rgb !== null ? color.rgb | 0x1000000 : color.aci);
  const top = () => stack[stack.length - 1];

  let i = 8;
  while (i + 8 <= bytes.length) {
    const size = dv.getUint32(i, true), code = dv.getUint32(i + 4, true);
    if (size < 8 || i + size > bytes.length) break;
    let o = i + 8;
    const end = i + size;
    const d = () => { const v = dv.getFloat64(o, true); o += 8; return v; };
    const l = () => { const v = dv.getInt32(o, true); o += 4; return v; };
    const v3 = () => { const x = d(), y = d(), z = d(); return [x, y, z] as const; };
    const pt = () => { const [x, y, z] = v3(); return apply(top(), x, y, z); };
    // Rayon et angle transformés par la matrice courante (échelle uniforme supposée).
    const scaleOf = () => { const m = top(); return m ? Math.hypot(m[0], m[4]) : 1; };
    const rotOf = () => { const m = top(); return m ? Math.atan2(m[4], m[0]) : 0; };
    const str = (unicode: boolean) => {
      let s = '';
      if (unicode) {
        while (o + 1 < end) { const c = dv.getUint16(o, true); o += 2; if (!c) break; s += String.fromCharCode(c); }
      } else {
        const start = o;
        while (o < end && bytes[o]) o++;
        s = new TextDecoder(version < 2007 ? 'windows-1252' : 'utf-8').decode(bytes.subarray(start, o));
        o++;
      }
      o = i + 8 + Math.ceil((o - (i + 8)) / 4) * 4; // chaînes alignées sur 4 octets
      return s;
    };
    try {
      switch (code) {
        case 2: { // CIRCLE : centre, rayon, normale
          const c = pt(), r = d() * scaleOf();
          prims.push({ kind: 'circle', c, r, color: col() });
          break;
        }
        case 3: { // CIRCLE_3P
          const a = pt(), b = pt(), c = pt();
          const cc = circumcenter(a, b, c);
          if (cc) prims.push({ kind: 'circle', c: cc, r: Math.hypot(a.x - cc.x, a.y - cc.y), color: col() });
          break;
        }
        case 4: { // CIRCULAR_ARC : centre, rayon, normale, vecteur de départ, angle balayé
          const c = pt(), r = d() * scaleOf();
          const [, , nz] = v3();
          const [sx, sy] = v3();
          let sweep = d();
          let start = Math.atan2(sy, sx) + rotOf();
          if (nz < 0) { start = Math.PI - start; sweep = -sweep; }
          prims.push({ kind: 'arc', c, r, start, sweep, color: col() });
          break;
        }
        case 5: { // CIRCULAR_ARC_3P : départ, milieu, fin
          const a = pt(), m = pt(), b = pt();
          const cc = circumcenter(a, m, b);
          if (!cc) { prims.push({ kind: 'line', pts: [a, b], closed: false, color: col() }); break; }
          const a0 = Math.atan2(a.y - cc.y, a.x - cc.x), am = Math.atan2(m.y - cc.y, m.x - cc.x), a1 = Math.atan2(b.y - cc.y, b.x - cc.x);
          const ccw = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
          let sweep = ccw(a1 - a0);
          if (ccw(am - a0) > sweep) sweep -= 2 * Math.PI; // le milieu n'est pas sur l'arc direct : sens horaire
          prims.push({ kind: 'arc', c: cc, r: Math.hypot(a.x - cc.x, a.y - cc.y), start: a0, sweep, color: col() });
          break;
        }
        case 6: case 7: case 32: { // POLYLINE, POLYGON, POLYLINE_WITH_NORMALS
          const n = l();
          const pts: Vec[] = [];
          for (let k = 0; k < n; k++) pts.push(pt());
          if (code === 7 && fill) prims.push({ kind: 'fill', pts, color: col() });
          else prims.push({ kind: 'line', pts, closed: code === 7, color: col() });
          break;
        }
        case 9: { // SHELL : sommets, puis faces (nombre de sommets, négatif = trou, puis indices)
          const nv = l();
          const vs: Vec[] = [];
          for (let k = 0; k < nv; k++) vs.push(pt());
          const entries = l();
          let read = 0;
          while (read < entries && o < end) {
            const n = l();
            const idx: number[] = [];
            for (let k = 0; k < Math.abs(n); k++) idx.push(l());
            read += 1 + Math.abs(n);
            const face = idx.map((k) => vs[k]).filter(Boolean);
            if (face.length < 2) continue;
            if (fill && n > 0) prims.push({ kind: 'fill', pts: face, color: col() });
            prims.push({ kind: 'line', pts: face, closed: true, color: col() });
          }
          break;
        }
        case 8: { // MESH : grille de sommets ; on dessine les arêtes
          const rows = l(), cols = l();
          const vs: Vec[] = [];
          for (let k = 0; k < rows * cols; k++) vs.push(pt());
          for (let r = 0; r < rows; r++) prims.push({ kind: 'line', pts: vs.slice(r * cols, r * cols + cols), closed: false, color: col() });
          for (let c = 0; c < cols; c++) prims.push({ kind: 'line', pts: Array.from({ length: rows }, (_, r) => vs[r * cols + c]), closed: false, color: col() });
          break;
        }
        case 10: case 36: case 11: case 38: { // TEXT, UNICODE_TEXT, TEXT2, UNICODE_TEXT2
          const p = pt();
          v3();
          const [dx, dy] = v3();
          let h: number, wf = 1, text: string;
          if (code === 10 || code === 36) {
            h = d(); wf = d(); d();
            text = str(code === 36);
          } else {
            text = str(code === 38);
            l(); l();
            h = d(); wf = d(); d(); d();
          }
          prims.push({ kind: 'text', p, h: h * scaleOf(), wf: wf || 1, rot: Math.atan2(dy, dx) + rotOf(), text, color: col() });
          break;
        }
        case 12: case 13: { // XLINE, RAY : on les limite au segment donné
          const a = pt(), b = pt();
          prims.push({ kind: 'line', pts: [a, b], closed: false, color: col() });
          break;
        }
        case 14: { // ATTRIBUTE_COLOR
          const c = l();
          color.rgb = null;
          color.aci = c >= 1 && c <= 255 ? c : null;
          break;
        }
        case 20: fill = l() !== 0; break; // ATTRIBUTE_FILL
        case 22: { // ATTRIBUTE_TRUE_COLOR : octet de méthode + RVB
          const raw = dv.getUint32(o, true); o += 4;
          const method = raw >>> 24;
          if (method === 0xc2) { color.rgb = raw & 0xffffff; color.aci = null; }
          else if (method === 0xc3) { color.rgb = null; color.aci = (raw & 0xff) || null; }
          else { color.rgb = null; color.aci = null; }
          break;
        }
        case 29: { // PUSH_MATRIX : 16 doubles
          const m: number[] = [];
          for (let k = 0; k < 16; k++) m.push(d());
          stack.push(top() ? mul4(top(), m) : m);
          break;
        }
        case 31: stack.pop(); break; // POP_MATRIX
        case 33: { // LWPOLYLINE : données au format binaire DWG
          const n = l();
          const br = new BitReader(bytes.subarray(o, Math.min(end, o + n)));
          const flag = br.bitShort();
          if (flag & 4) br.bitDouble();
          if (flag & 8) br.bitDouble();
          if (flag & 2) br.bitDouble();
          if (flag & 1) { br.bitDouble(); br.bitDouble(); br.bitDouble(); }
          const np = br.bitLong();
          if (np <= 0 || np > 1e6) break;
          const nb = flag & 16 ? br.bitLong() : 0;
          let nids = 0, nw = 0;
          if (version >= 2010) { if (flag & 1024) nids = br.bitLong(); if (flag & 32) nw = br.bitLong(); }
          else if (flag & 32) nw = br.bitLong();
          const raw: Vec[] = [{ x: br.rawDouble(), y: br.rawDouble() }];
          for (let k = 1; k < np; k++) {
            const prev = raw[k - 1];
            const x = br.bitDoubleDefault(prev.x), y = br.bitDoubleDefault(prev.y);
            raw.push({ x, y });
          }
          const bulges: number[] = [];
          for (let k = 0; k < nb; k++) bulges.push(br.bitDouble());
          void nids; void nw;
          prims.push({ kind: 'line', pts: raw.map((p) => apply(top(), p.x, p.y)), closed: (flag & 512) !== 0, color: col(), bulges: nb ? bulges : undefined });
          break;
        }
        case 44: { // ELLIPTIC_ARC
          const c = pt();
          v3();
          const major = d(), minor = d(), s = d(), e = d(), ang = d();
          prims.push({ kind: 'ellipse', c, rx: major * scaleOf(), ry: minor * scaleOf(), rot: ang + rotOf(), start: s, end: e, color: col() });
          break;
        }
        // Attributs sans effet sur un rendu 2D simple : calque, type de ligne, marqueur,
        // épaisseur, échelle de type de ligne, style de tracé, découpage, matériaux.
        case 1: case 16: case 18: case 19: case 23: case 24: case 25: case 26:
        case 27: case 28: case 30: case 34: case 35: case 21:
          break;
        default:
          unsupported.add(code);
      }
    } catch {
      unsupported.add(code);
    }
    i = end;
  }
  return { prims, unsupported };
}

function circumcenter(a: Vec, b: Vec, c: Vec): Vec | null {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1e-12) return null;
  const a2 = a.x * a.x + a.y * a.y, b2 = b.x * b.x + b.y * b.y, c2 = c.x * c.x + c.y * c.y;
  return { x: (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d, y: (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d };
}
