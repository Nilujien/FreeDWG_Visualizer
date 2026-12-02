/**
 * Affichage 2D : Three.js (WebGL) pour la géométrie, un canvas 2D superposé pour les textes.
 * Zoom à la molette autour du curseur, déplacement au glisser, « ajuster à l'écran ».
 */
import * as THREE from 'three';
import type { Drawing, LayerBatch } from './scene';

export class Viewer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -10, 10);
  private overlay: HTMLCanvasElement;
  private ctx2d: CanvasRenderingContext2D;
  /** Un groupe Three.js par lot (calque, fenêtre), et la liste des groupes de chaque calque. */
  private groups: THREE.Object3D[] = [];
  private byLayer = new Map<string, THREE.Object3D[]>();
  private textBatches: LayerBatch[] = [];
  private drawing: Drawing | null = null;
  /** Origine locale : soustraite aux coordonnées pour garder la précision en float32. */
  private origin = { x: 0, y: 0 };
  /** Vue : centre (repère local) et unités de dessin par pixel CSS. */
  private center = { x: 0, y: 0 };
  private upp = 1;
  private w = 1;
  private h = 1;
  private frame = 0;
  onCursor?: (x: number, y: number) => void;

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.setClearColor(0x1b1d23);
    this.renderer.localClippingEnabled = true;
    this.overlay = document.createElement('canvas');
    this.overlay.className = 'overlay';
    this.ctx2d = this.overlay.getContext('2d')!;
    host.append(this.renderer.domElement, this.overlay);
    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    this.bindInput();
  }

  load(d: Drawing) {
    for (const g of this.groups) {
      this.scene.remove(g);
      g.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        (m.material as THREE.Material | undefined)?.dispose?.();
      });
    }
    this.groups = [];
    this.byLayer.clear();
    this.textBatches = [];
    this.drawing = d;
    const b = d.bounds ?? { minX: 0, minY: 0, maxX: 1, maxY: 1 };
    this.origin = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
    const ox = this.origin.x, oy = this.origin.y;
    const color = new THREE.Color();

    const colorsFor = (cols: number[], perItem: number) => {
      const arr = new Float32Array(cols.length * perItem * 3);
      cols.forEach((c, i) => {
        color.setHex(c, THREE.SRGBColorSpace);
        for (let k = 0; k < perItem; k++) arr.set([color.r, color.g, color.b], (i * perItem + k) * 3);
      });
      return arr;
    };
    const positions = (xy: number[]) => {
      const arr = new Float32Array((xy.length / 2) * 3);
      for (let i = 0, j = 0; i < xy.length; i += 2, j += 3) { arr[j] = xy[i] - ox; arr[j + 1] = xy[i + 1] - oy; }
      return arr;
    };

    const add = (name: string | null, g: THREE.Object3D) => {
      this.scene.add(g);
      this.groups.push(g);
      if (name !== null) {
        if (!this.byLayer.has(name)) this.byLayer.set(name, []);
        this.byLayer.get(name)!.push(g);
      }
    };

    // Feuille de la présentation : rectangle gris clair derrière le dessin.
    if (d.sheet) {
      const s = d.sheet;
      const shape = new THREE.Shape([
        new THREE.Vector2(s.minX - ox, s.minY - oy), new THREE.Vector2(s.maxX - ox, s.minY - oy),
        new THREE.Vector2(s.maxX - ox, s.maxY - oy), new THREE.Vector2(s.minX - ox, s.maxY - oy),
      ]);
      const paper = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: 0x25282f }));
      paper.position.z = -1;
      add(null, paper);
    }

    for (const layer of d.layers.values()) {
      const g = new THREE.Group();
      g.visible = layer.visible;
      // Fenêtre de présentation : on découpe la géométrie au cadre (4 plans de coupe).
      const planes = layer.clip ? [
        new THREE.Plane(new THREE.Vector3(1, 0, 0), -(layer.clip.minX - ox)),
        new THREE.Plane(new THREE.Vector3(-1, 0, 0), layer.clip.maxX - ox),
        new THREE.Plane(new THREE.Vector3(0, 1, 0), -(layer.clip.minY - oy)),
        new THREE.Plane(new THREE.Vector3(0, -1, 0), layer.clip.maxY - oy),
      ] : null;
      if (layer.tris.length) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(positions(layer.tris), 3));
        geo.setAttribute('color', new THREE.BufferAttribute(colorsFor(layer.triColors, 3), 3));
        g.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, clippingPlanes: planes })));
      }
      if (layer.segs.length) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(positions(layer.segs), 3));
        geo.setAttribute('color', new THREE.BufferAttribute(colorsFor(layer.segColors, 2), 3));
        g.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ vertexColors: true, clippingPlanes: planes })));
      }
      if (layer.points.length) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(positions(layer.points), 3));
        geo.setAttribute('color', new THREE.BufferAttribute(colorsFor(layer.pointColors, 1), 3));
        g.add(new THREE.Points(geo, new THREE.PointsMaterial({ vertexColors: true, size: 3, sizeAttenuation: false, clippingPlanes: planes })));
      }
      add(layer.name, g);
      if (layer.texts.length) this.textBatches.push(layer);
    }
    const v = d.savedView;
    if (v && (!d.bounds || (v.maxX > d.bounds.minX && v.minX < d.bounds.maxX && v.maxY > d.bounds.minY && v.minY < d.bounds.maxY))) {
      this.zoomTo(v.minX, v.minY, v.maxX, v.maxY);
    } else {
      this.fit();
    }
  }

  setLayerVisible(name: string, visible: boolean) {
    for (const g of this.byLayer.get(name) ?? []) g.visible = visible;
    for (const b of this.drawing?.layers.values() ?? []) if (b.name === name) b.visible = visible;
    this.requestRender();
  }

  /** Cadre la vue sur l'emprise du dessin, avec une marge de 5 %. */
  fit() {
    const b = this.drawing?.bounds;
    if (!b) { this.center = { x: 0, y: 0 }; this.upp = 1; this.requestRender(); return; }
    this.center = { x: (b.minX + b.maxX) / 2 - this.origin.x, y: (b.minY + b.maxY) / 2 - this.origin.y };
    const bw = Math.max(b.maxX - b.minX, 1e-6), bh = Math.max(b.maxY - b.minY, 1e-6);
    this.upp = Math.max(bw / this.w, bh / this.h) * 1.05;
    this.requestRender();
  }

  /** Cadre la vue sur une zone donnée en coordonnées du dessin. */
  zoomTo(minX: number, minY: number, maxX: number, maxY: number) {
    this.center = { x: (minX + maxX) / 2 - this.origin.x, y: (minY + maxY) / 2 - this.origin.y };
    this.upp = Math.max((maxX - minX) / this.w, (maxY - minY) / this.h, 1e-9);
    this.requestRender();
  }

  zoomBy(factor: number, sx = this.w / 2, sy = this.h / 2) {
    const before = this.toLocal(sx, sy);
    this.upp = Math.min(Math.max(this.upp * factor, 1e-9), 1e12);
    const after = this.toLocal(sx, sy);
    this.center.x += before.x - after.x;
    this.center.y += before.y - after.y;
    this.requestRender();
  }

  /** Coordonnées écran (px CSS) → repère local. */
  private toLocal(sx: number, sy: number) {
    return { x: this.center.x + (sx - this.w / 2) * this.upp, y: this.center.y - (sy - this.h / 2) * this.upp };
  }

  private resize() {
    const r = this.host.getBoundingClientRect();
    this.w = Math.max(1, r.width);
    this.h = Math.max(1, r.height);
    this.renderer.setSize(this.w, this.h);
    const dpr = window.devicePixelRatio;
    this.overlay.width = Math.round(this.w * dpr);
    this.overlay.height = Math.round(this.h * dpr);
    this.overlay.style.width = `${this.w}px`;
    this.overlay.style.height = `${this.h}px`;
    this.requestRender();
  }

  private bindInput() {
    const el = this.overlay;
    let drag: { x: number; y: number } | null = null;
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      this.zoomBy(Math.exp(e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
    el.addEventListener('pointerdown', (e) => {
      drag = { x: e.clientX, y: e.clientY };
      el.setPointerCapture(e.pointerId);
      el.classList.add('panning');
    });
    el.addEventListener('pointermove', (e) => {
      const r = el.getBoundingClientRect();
      if (drag) {
        this.center.x -= (e.clientX - drag.x) * this.upp;
        this.center.y += (e.clientY - drag.y) * this.upp;
        drag = { x: e.clientX, y: e.clientY };
        this.requestRender();
      }
      const p = this.toLocal(e.clientX - r.left, e.clientY - r.top);
      this.onCursor?.(p.x + this.origin.x, p.y + this.origin.y);
    });
    const end = () => { drag = null; el.classList.remove('panning'); };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('dblclick', () => this.fit());
  }

  requestRender() {
    if (!this.frame) this.frame = requestAnimationFrame(() => { this.frame = 0; this.render(); });
  }

  private render() {
    const hw = (this.w / 2) * this.upp, hh = (this.h / 2) * this.upp;
    const c = this.camera;
    c.left = this.center.x - hw; c.right = this.center.x + hw;
    c.top = this.center.y + hh; c.bottom = this.center.y - hh;
    c.updateProjectionMatrix();
    this.renderer.render(this.scene, c);
    this.renderTexts();
  }

  /** Textes : dessinés seulement s'ils sont visibles à l'écran et assez grands pour être lus. */
  private renderTexts() {
    const g = this.ctx2d, dpr = window.devicePixelRatio;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.overlay.width, this.overlay.height);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const minX = this.center.x - (this.w / 2) * this.upp, maxX = this.center.x + (this.w / 2) * this.upp;
    const minY = this.center.y - (this.h / 2) * this.upp, maxY = this.center.y + (this.h / 2) * this.upp;
    let drawnCount = 0;
    for (const batch of this.textBatches) {
      if (!batch.visible) continue;
      const clip = batch.clip;
      if (clip) {
        const x0 = (clip.minX - this.origin.x - this.center.x) / this.upp + this.w / 2;
        const y0 = this.h / 2 - (clip.maxY - this.origin.y - this.center.y) / this.upp;
        g.save();
        g.beginPath();
        g.rect(x0, y0, (clip.maxX - clip.minX) / this.upp, (clip.maxY - clip.minY) / this.upp);
        g.clip();
      }
      for (const t of batch.texts) {
        const px = t.h / this.upp;
        if (px < 2) continue;
        const x = t.x - this.origin.x, y = t.y - this.origin.y;
        const reach = t.h * Math.max(8, t.text.length);
        if (x + reach < minX || x - reach > maxX || y + reach < minY || y - reach > maxY) continue;
        if (++drawnCount > 20000) break;
        const sx = (x - this.center.x) / this.upp + this.w / 2;
        const sy = this.h / 2 - (y - this.center.y) / this.upp;
        g.save();
        g.translate(sx, sy);
        g.rotate(-t.rot);
        g.scale(t.wf, 1);
        // La hauteur CAO correspond à la hauteur des majuscules (~0,72 em pour une police sans empattement).
        g.font = `${px / 0.72}px "Segoe UI", Roboto, Arial, sans-serif`;
        g.fillStyle = `#${t.color.toString(16).padStart(6, '0')}`;
        g.textAlign = t.align;
        g.textBaseline = 'alphabetic';
        const dy = t.base === 'top' ? px : t.base === 'middle' ? px / 2 : t.base === 'bottom' ? -px * 0.25 : 0;
        g.fillText(t.text, 0, dy);
        g.restore();
      }
      if (clip) g.restore();
    }
  }
}
