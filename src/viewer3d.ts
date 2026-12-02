/**
 * Vue 3D (orbite) de l'espace objet.
 *
 * Chaque objet sélectionnable du dessin 2D est repris :
 *  - en vraie 3D quand le fichier donne les cotes Z (faces 3D, polylignes 3D, maillages, lignes),
 *  - extrudé quand il a une épaisseur (propriété « hauteur » d'AutoCAD),
 *  - en volumes pour les murs, portes et fenêtres AutoCAD Architecture reconstruits,
 *  - à plat, à son élévation, pour tout le reste (textes exceptés).
 * Les solides ACIS (3DSOLID, REGION, BODY) ne sont pas lisibles : LibreDWG n'en décode pas la géométrie.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Drawing, Pick } from './scene';
import type { Solid } from './aecGeometry';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Ent = any;
type P3 = [number, number, number];

/** Couleurs par défaut des objets AEC (dessinés « DuCalque » sur un pseudo-calque blanc). */
const AEC_COLORS: Record<string, number> = { AEC_WALL: 0xd9d4c7, AEC_DOOR: 0xb98250, AEC_WINDOW: 0x9fc4e0 };

interface Bucket { segs: number[]; segCols: number[]; tris: number[]; triCols: number[]; glass: number[] }

export class Viewer3D {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(45, 1, 1, 1e7);
  private controls: OrbitControls;
  private byLayer = new Map<string, THREE.Object3D>();
  private content = new THREE.Group();
  private bounds = new THREE.Box3();
  /** Cadrage initial (vue enregistrée du fichier), en coordonnées locales. */
  private home: THREE.Box3 | null = null;
  private frame = 0;
  /** Nombre d'objets dessinés en volume, en 3D et à plat (pour la barre d'état). */
  stats = { solids: 0, real3d: 0, flat: 0, skipped: 0 };

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.setClearColor(0x1b1d23);
    this.renderer.domElement.className = 'view3d';
    this.renderer.domElement.hidden = true;
    host.append(this.renderer.domElement);
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = false;
    this.controls.screenSpacePanning = true;
    this.controls.addEventListener('change', () => this.requestRender());
    this.renderer.domElement.addEventListener('dblclick', () => this.fit(true));
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x404048, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(-0.5, -0.8, 1.2);
    this.scene.add(sun, this.content);
    new ResizeObserver(() => this.resize()).observe(host);
  }

  get active() { return !this.renderer.domElement.hidden; }

  setActive(on: boolean) {
    this.renderer.domElement.hidden = !on;
    if (on) { this.resize(); this.requestRender(); }
  }

  load(d: Drawing, hidden: Set<string>) {
    this.home = null;
    this.content.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose?.();
    });
    this.content.clear();
    this.byLayer.clear();
    this.stats = { solids: 0, real3d: 0, flat: 0, skipped: 0 };

    const buckets = new Map<string, Bucket>();
    const bucket = (layer: string) => {
      let b = buckets.get(layer);
      if (!b) { b = { segs: [], segCols: [], tris: [], triCols: [], glass: [] }; buckets.set(layer, b); }
      return b;
    };
    for (const p of d.picks) {
      try { this.addPick(p, bucket(p.layer)); } catch { this.stats.skipped++; }
    }

    // Origine locale (précision float32) : centre de l'emprise.
    const all = new THREE.Box3();
    for (const b of buckets.values()) for (const arr of [b.segs, b.tris, b.glass]) {
      for (let i = 0; i < arr.length; i += 3) all.expandByPoint(new THREE.Vector3(arr[i], arr[i + 1], arr[i + 2]));
    }
    if (all.isEmpty()) all.set(new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 1, 1));
    const c = all.getCenter(new THREE.Vector3());
    this.bounds = all.clone().translate(c.clone().negate());
    // Comme en 2D, on ouvre sur la vue enregistrée quand elle ne montre qu'une partie du dessin.
    const v = d.savedView;
    if (v) {
      const h = new THREE.Box3(new THREE.Vector3(v.minX, v.minY, all.min.z), new THREE.Vector3(v.maxX, v.maxY, all.max.z))
        .intersect(all);
      if (!h.isEmpty()) this.home = h.translate(c.clone().negate());
    }
    const local = (arr: number[]) => {
      const f = new Float32Array(arr.length);
      for (let i = 0; i < arr.length; i += 3) { f[i] = arr[i] - c.x; f[i + 1] = arr[i + 1] - c.y; f[i + 2] = arr[i + 2] - c.z; }
      return f;
    };
    const cols = (list: number[], per: number) => {
      const f = new Float32Array(list.length * per * 3);
      const col = new THREE.Color();
      list.forEach((h, i) => { col.setHex(h, THREE.SRGBColorSpace); for (let k = 0; k < per; k++) f.set([col.r, col.g, col.b], (i * per + k) * 3); });
      return f;
    };

    for (const [layer, b] of buckets) {
      const g = new THREE.Group();
      g.visible = !hidden.has(layer);
      if (b.tris.length) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(local(b.tris), 3));
        geo.setAttribute('color', new THREE.BufferAttribute(cols(b.triCols, 3), 3));
        geo.computeVertexNormals();
        const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({
          vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
        }));
        g.add(mesh);
      }
      if (b.glass.length) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(local(b.glass), 3));
        geo.computeVertexNormals();
        g.add(new THREE.Mesh(geo, new THREE.MeshLambertMaterial({
          color: 0x8fc8ff, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false,
        })));
      }
      if (b.segs.length) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(local(b.segs), 3));
        geo.setAttribute('color', new THREE.BufferAttribute(cols(b.segCols, 2), 3));
        g.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ vertexColors: true })));
      }
      this.byLayer.set(layer, g);
      this.content.add(g);
    }
    this.fit();
  }

  setLayerVisible(name: string, visible: boolean) {
    const g = this.byLayer.get(name);
    if (g) { g.visible = visible; this.requestRender(); }
  }

  /** Vue axonométrique depuis le sud-ouest, cadrée sur tout le modèle. */
  fit(all = false) {
    const sphere = (all || !this.home ? this.bounds : this.home).getBoundingSphere(new THREE.Sphere());
    const r = Math.max(sphere.radius, 1e-3);
    const dist = r / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2)) * 1.1;
    const dir = new THREE.Vector3(-1, -1.3, 1).normalize();
    this.camera.position.copy(sphere.center).addScaledVector(dir, dist);
    this.camera.near = dist / 1000;
    this.camera.far = dist * 100;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(sphere.center);
    this.controls.update();
    this.requestRender();
  }

  zoomBy(factor: number) {
    const t = this.controls.target;
    this.camera.position.sub(t).multiplyScalar(factor).add(t);
    this.controls.update();
    this.requestRender();
  }

  /* ---------- Conversion des objets ---------- */

  private addPick(p: Pick, b: Bucket) {
    const e: Ent = p.entity;
    const color = p.color;
    const seg = (a: P3, c: P3, col = color) => { b.segs.push(...a, ...c); b.segCols.push(col); };
    const tri = (a: P3, c: P3, d: P3, col = color) => { b.tris.push(...a, ...c, ...d); b.triCols.push(col); };
    const quad = (a: P3, c: P3, d: P3, f: P3, col = color) => { tri(a, c, d, col); tri(a, d, f, col); };
    const P = (q: any): P3 => [q.x, q.y, q.z ?? 0];

    // Objets AEC reconstruits : volumes.
    if (e.type === 'PROXY_GRAPHICS' && e.solids?.length) {
      const base = color === 0xffffff ? AEC_COLORS[e.className] ?? color : color;
      for (const s of e.solids as Solid[]) this.addSolid(s, b, base, seg, quad);
      this.stats.solids++;
      return;
    }

    switch (e.type) {
      case '3DFACE': {
        const c = [e.corner1, e.corner2, e.corner3, e.corner4 ?? e.corner3].map(P);
        quad(c[0], c[1], c[2], c[3]);
        for (let i = 0; i < 4; i++) if (!((e.flag ?? 0) & (1 << i))) seg(c[i], c[(i + 1) % 4]);
        this.stats.real3d++;
        return;
      }
      case 'LINE': {
        const a = P(e.startPoint), c = P(e.endPoint);
        seg(a, c);
        if (e.thickness) this.extrudeSegs([a[0], a[1], c[0], c[1]], [a[2], c[2]], e.thickness * zSign(e), b, color);
        this.stats.real3d++;
        return;
      }
      case 'POLYLINE3D':
      case 'POLYLINE2D': {
        const vs: Ent[] = e.vertices ?? [];
        if (e.flag & 64) { // maillage polyface
          const pts = vs.filter((v) => v.flag & 64).map(P);
          for (const f of vs.filter((v) => (v.flag & 128) && !(v.flag & 64))) {
            const idx = [f.polyfaceIndex0, f.polyfaceIndex1, f.polyfaceIndex2, f.polyfaceIndex3].filter((i) => i);
            const q = idx.map((i) => pts[Math.abs(i) - 1]);
            if (q.some((x) => !x)) continue;
            for (let k = 1; k + 1 < q.length; k++) tri(q[0], q[k], q[k + 1]);
            for (let k = 0; k < q.length; k++) if (idx[k] > 0) seg(q[k], q[(k + 1) % q.length]);
          }
          this.stats.real3d++;
          return;
        }
        if (e.flag & 16) { // maillage polygonal M × N
          const m = e.meshMVertexCount ?? 0, n = e.meshNVertexCount ?? 0;
          const pts = vs.map(P);
          if (m * n !== pts.length || !m || !n) break;
          const at = (i: number, j: number) => pts[(i % m) * n + (j % n)];
          const im = e.flag & 1 ? m : m - 1, jn = e.flag & 32 ? n : n - 1;
          for (let i = 0; i < im; i++) for (let j = 0; j < jn; j++) {
            quad(at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1));
            seg(at(i, j), at(i + 1, j)); seg(at(i, j), at(i, j + 1));
          }
          this.stats.real3d++;
          return;
        }
        if (e.type === 'POLYLINE3D') {
          const pts = vs.filter((v) => !(v.flag & 16)).map(P);
          for (let k = 0; k + 1 < pts.length; k++) seg(pts[k], pts[k + 1]);
          if (e.flag & 1 && pts.length > 2) seg(pts[pts.length - 1], pts[0]);
          this.stats.real3d++;
          return;
        }
        break;
      }
    }

    // Le reste : la géométrie 2D de l'objet, à son élévation, extrudée s'il a une épaisseur.
    const z = elevation(e);
    if (!p.segs.length && !p.tris.length) { if (p.texts.length) return; this.stats.skipped++; return; }
    for (let i = 0; i < p.segs.length; i += 4) seg([p.segs[i], p.segs[i + 1], z], [p.segs[i + 2], p.segs[i + 3], z]);
    for (let i = 0; i < p.tris.length; i += 6) {
      tri([p.tris[i], p.tris[i + 1], z], [p.tris[i + 2], p.tris[i + 3], z], [p.tris[i + 4], p.tris[i + 5], z]);
    }
    const th = (e.thickness ?? 0) * zSign(e);
    if (th) { this.extrudeSegs(p.segs, [z, z], th, b, color); this.stats.real3d++; }
    else this.stats.flat++;
  }

  /** Épaisseur AutoCAD : chaque segment devient un pan vertical. */
  private extrudeSegs(segs: number[], z: [number, number], th: number, b: Bucket, color: number) {
    for (let i = 0; i < segs.length; i += 4) {
      const a: P3 = [segs[i], segs[i + 1], z[0]], c: P3 = [segs[i + 2], segs[i + 3], z[1]];
      const a2: P3 = [a[0], a[1], a[2] + th], c2: P3 = [c[0], c[1], c[2] + th];
      b.tris.push(...a, ...c, ...c2, ...a, ...c2, ...a2); b.triCols.push(color, color);
      b.segs.push(...a2, ...c2, ...a, ...a2); b.segCols.push(color, color);
    }
  }

  private addSolid(s: Solid, b: Bucket, color: number,
    seg: (a: P3, c: P3, col?: number) => void, quad: (a: P3, c: P3, d: P3, f: P3, col?: number) => void) {
    const z0 = s.z0, z1 = s.z0 + s.h;
    const base = [s.o, { x: s.o.x + s.u.x, y: s.o.y + s.u.y }, { x: s.o.x + s.u.x + s.v.x, y: s.o.y + s.u.y + s.v.y }, { x: s.o.x + s.v.x, y: s.o.y + s.v.y }];
    const lo = base.map((q): P3 => [q.x, q.y, z0]), hi = base.map((q): P3 => [q.x, q.y, z1]);
    if (s.glass) {
      const push = (a: P3, c: P3, d: P3) => b.glass.push(...a, ...c, ...d);
      const f = (a: P3, c: P3, d: P3, e: P3) => { push(a, c, d); push(a, d, e); };
      f(lo[0], lo[1], lo[2], lo[3]); f(hi[0], hi[1], hi[2], hi[3]);
      for (let i = 0; i < 4; i++) f(lo[i], lo[(i + 1) % 4], hi[(i + 1) % 4], hi[i]);
      return;
    }
    quad(lo[0], lo[1], lo[2], lo[3], color); quad(hi[0], hi[1], hi[2], hi[3], color);
    for (let i = 0; i < 4; i++) quad(lo[i], lo[(i + 1) % 4], hi[(i + 1) % 4], hi[i], color);
    const edge = darker(color);
    for (let i = 0; i < 4; i++) { seg(lo[i], lo[(i + 1) % 4], edge); seg(hi[i], hi[(i + 1) % 4], edge); seg(lo[i], hi[i], edge); }
  }

  /* ---------- Rendu ---------- */

  private resize() {
    const r = this.host.getBoundingClientRect();
    const w = Math.max(1, r.width), h = Math.max(1, r.height);
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }

  requestRender() {
    if (!this.active) return;
    if (!this.frame) this.frame = requestAnimationFrame(() => { this.frame = 0; this.renderer.render(this.scene, this.camera); });
  }
}

/** Sens de l'axe Z du repère de l'objet : -1 quand il est retourné (extrusion vers le bas). */
function zSign(e: Ent): number {
  const n = e.extrusionDirection;
  return n && n.z < 0 ? -1 : 1;
}

/** Élévation d'un objet 2D (repère de l'objet supposé parallèle au plan XY). */
function elevation(e: Ent): number {
  const s = zSign(e);
  if (typeof e.elevation === 'number') return e.elevation * s;
  const p = e.center ?? e.insertionPoint ?? e.startPoint ?? e.position ?? e.corner1;
  return typeof p?.z === 'number' ? p.z * s : 0;
}

function darker(c: number): number {
  const r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
  return ((r * 0.45) << 16) | ((g * 0.45) << 8) | (b * 0.45);
}
