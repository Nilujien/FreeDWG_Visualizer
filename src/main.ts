import { dwgVersion, readDwg, type DwgFile } from './dwg';
import { aecLabel, summarize, toProxyEntities, isAec } from './aec';
import { buildDrawing, listLayouts, type Drawing, type Layout } from './scene';
import { Viewer } from './viewer';
import { Viewer3D } from './viewer3d';
import { describe, entityLabel } from './properties';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = $('status');
const viewer = new Viewer($('view'));
const viewer3d = new Viewer3D($('view'));
(window as any).viewer = viewer;
(window as any).viewer3d = viewer3d;
let mode3d = false;
const HINT_2D = 'Clic : sélectionner · Maj + glisser : fenêtre · Glisser : déplacer · Molette : zoom';
const HINT_3D = 'Glisser : tourner · Clic droit ou Maj + glisser : déplacer · Molette : zoom · Double-clic : recadrer';

/** Calques masqués du dessin courant (pour la vue 3D). */
const hiddenLayers = () => new Set([...(drawing?.layers.values() ?? [])].filter((b) => !b.visible).map((b) => b.name));

function set3D(on: boolean) {
  mode3d = on && !!drawing;
  $('mode-3d').setAttribute('aria-pressed', String(mode3d));
  viewer.setHidden(mode3d);
  if (mode3d && drawing) viewer3d.load(drawing, hiddenLayers());
  viewer3d.setActive(mode3d);
  $('hint').textContent = mode3d ? HINT_3D : HINT_2D;
  $('coords').hidden = mode3d;
  if (mode3d) {
    const s = viewer3d.stats;
    status.textContent = `${current?.name ?? ''} · vue 3D : ${s.solids} volume${s.solids > 1 ? 's' : ''} AEC, ` +
      `${s.real3d} objet${s.real3d > 1 ? 's' : ''} en 3D, ${s.flat} à plat`;
  } else if (current) status.textContent = current.name;
}
$('mode-3d').addEventListener('click', () => set3D(!mode3d));

function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}
const fmt = (n: number, d = 2) => n.toLocaleString('fr-FR', { maximumFractionDigits: d });
const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

/** Fichier ouvert : base DWG, présentations, et calques masqués par l'utilisateur (gardés d'un onglet à l'autre). */
let current: { name: string; bytes: ArrayBuffer; file: DwgFile; db: DwgFile['db']; layouts: Layout[]; readMs: number;
  extraModel: any[]; extraPaper: any[] } | null = null;
let drawing: Drawing | null = null;
const userVisibility = new Map<string, boolean>();

async function load(name: string, bytes: ArrayBuffer) {
  status.textContent = `Lecture de « ${name} »…`;
  const t0 = performance.now();
  try {
    const file = await readDwg(bytes);
    const db = file.db;
    current = {
      name, bytes, file, db, layouts: listLayouts(db), readMs: performance.now() - t0,
      extraModel: toProxyEntities(file.custom, 'model', file.year),
      extraPaper: toProxyEntities(file.custom, 'paper', file.year),
    };
    renderAec(file);
    userVisibility.clear();
    status.textContent = name;
    renderTabs(0);
    show(current.layouts[0]);
    (window as any).dwg = db;
  } catch (err) {
    console.error(err);
    status.textContent = `Échec de la lecture de « ${name} » : ${(err as Error).message}`;
  }
}

function renderTabs(active: number) {
  const tabs = $('tabs');
  if (!current || current.layouts.length < 2) { tabs.innerHTML = ''; return; }
  tabs.innerHTML = current.layouts
    .map((l, i) => `<button role="tab" data-i="${i}" aria-selected="${i === active}">${esc(l.name)}</button>`).join('');
}

$('tabs').addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest('button');
  if (!btn || !current) return;
  const i = +btn.dataset.i!;
  renderTabs(i);
  show(current.layouts[i]);
});

function show(layout: Layout | undefined) {
  if (!current) return;
  const t1 = performance.now();
  // Les objets personnalisés de l'espace papier appartiennent à la présentation active,
  // que LibreDWG n'indique pas : on les rattache à la première présentation.
  const firstPaper = current.layouts.find((l) => !l.isModel);
  drawing = buildDrawing(current.db, layout, {
    model: current.extraModel,
    paper: layout && layout === firstPaper ? current.extraPaper : [],
  });
  for (const [name, vis] of userVisibility) for (const b of drawing.layers.values()) if (b.name === name) b.visible = vis;
  viewer.load(drawing);
  // La vue 3D ne montre que l'espace objet.
  const paper = !!layout && !layout.isModel;
  ($('mode-3d') as HTMLButtonElement).disabled = paper;
  $('mode-3d').title = paper ? 'La vue 3D montre l’espace objet : revenez à l’onglet Objet' : 'Vue 3D de l’espace objet';
  if (mode3d) set3D(!paper);
  const prepMs = performance.now() - t1;

  const empty = $('empty');
  empty.hidden = drawing.drawn.size > 0;
  empty.textContent = layout && !layout.isModel
    ? 'Cette présentation est vide.'
    : 'Aucune entité à afficher dans l’espace objet de ce fichier.';

  let segs = 0, texts = 0;
  for (const l of drawing.layers.values()) { segs += l.segs.length / 4; texts += l.texts.length; }
  const b = drawing.bounds;
  $('summary').innerHTML = [
    ['Version', esc(dwgVersion(current.bytes))],
    ['Calques', current.db.tables.LAYER.entries.length],
    ['Emprise', b ? `${fmt(b.maxX - b.minX)} × ${fmt(b.maxY - b.minY)}` : '—'],
    ['Segments', segs.toLocaleString('fr-FR')],
    ['Textes', texts.toLocaleString('fr-FR')],
    ['Lecture', `${Math.round(current.readMs)} ms`],
    ['Préparation', `${Math.round(prepMs)} ms`],
  ].map(([k, v]) => `<div class="card"><span>${k}</span><strong>${v}</strong></div>`).join('');

  renderLayers();

  const list = (m: Map<string, number>) => [...m].sort((p, q) => q[1] - p[1])
    .map(([t, n]) => `<tr><td>${esc(isAec(t) ? aecLabel(t, true) : t)}</td><td class="num">${n}</td></tr>`).join('');
  $('details').innerHTML =
    `<h2>Affichées</h2><table>${list(drawing.drawn) || '<tr><td>Aucune</td></tr>'}</table>` +
    (drawing.skipped.size ? `<h2>Non affichées</h2><table>${list(drawing.skipped)}</table>` : '');
  $('details-wrap').hidden = false;
  (window as any).drawing = drawing;
}

function layerVisible(name: string): boolean {
  if (userVisibility.has(name)) return userVisibility.get(name)!;
  return drawing?.layerList.find((l) => l.name === name)?.visible ?? true;
}

function renderLayers() {
  if (!drawing) return;
  $('layers-section').hidden = drawing.layerList.length === 0;
  $('layers').innerHTML = drawing.layerList.map((l) => {
    const on = layerVisible(l.name);
    return `<li><label class="${on ? '' : 'off'}" title="${esc(l.name)}">` +
      `<input type="checkbox" data-layer="${esc(l.name)}" ${on ? 'checked' : ''} />` +
      `<i class="swatch" style="background:${hex(l.color)}"></i>` +
      `<span class="name">${esc(l.name)}</span><span class="n">${l.count}</span></label></li>`;
  }).join('');
}

function setLayer(name: string, on: boolean) {
  userVisibility.set(name, on);
  viewer.setLayerVisible(name, on);
  viewer3d.setLayerVisible(name, on);
}

$('layers').addEventListener('change', (e) => {
  const input = e.target as HTMLInputElement;
  const name = input.dataset.layer;
  if (name === undefined) return;
  setLayer(name, input.checked);
  input.closest('label')?.classList.toggle('off', !input.checked);
});
$('layers-all').addEventListener('click', () => { drawing?.layerList.forEach((l) => setLayer(l.name, true)); renderLayers(); });
$('layers-none').addEventListener('click', () => { drawing?.layerList.forEach((l) => setLayer(l.name, false)); renderLayers(); });

viewer.onSelectionChange = (picks) => {
  const sec = $('selection');
  sec.hidden = picks.length === 0;
  if (!picks.length) return;
  $('sel-title').textContent = picks.length === 1 ? 'Sélection' : `Sélection : ${picks.length} objets`;
  let rows: [string, string][];
  if (picks.length === 1) rows = describe(picks[0], esc);
  else {
    const byType = new Map<string, number>();
    for (const p of picks) byType.set(entityLabel(p.entity), (byType.get(entityLabel(p.entity)) ?? 0) + 1);
    const layers = [...new Set(picks.map((p) => p.layer))];
    rows = [
      ...[...byType].sort((a, b) => b[1] - a[1]).map(([t, n]) => [esc(t), String(n)] as [string, string]),
      ['Calques', esc(layers.join(', '))],
    ];
  }
  $('sel-props').innerHTML = rows.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join('');
};
/** Panneau « AutoCAD Architecture » : objets personnalisés par type, et présence de graphismes. */
function renderAec(file: DwgFile) {
  const sec = $('aec-section');
  const rows = summarize(file.custom);
  const aecObjects = [...file.customObjects].filter(([k]) => isAec(k)).reduce((n, [, v]) => n + v, 0);
  sec.hidden = rows.length === 0 && aecObjects === 0;
  if (sec.hidden) return;
  const missing = rows.reduce((n, r) => n + r.count - r.withGraphics, 0);
  const total = rows.reduce((n, r) => n + r.count, 0);
  const rebuilt = current ? [...current.extraModel, ...current.extraPaper].filter((e) => e.aec).length : 0;
  $('aec-body').innerHTML =
    `<table>${rows.map((r) => `<tr><td>${esc(r.label)}</td><td class="num">${r.count}</td>` +
      `<td class="num ${r.withGraphics < r.count ? 'warn' : ''}" title="avec graphismes proxy">${r.withGraphics < r.count ? `${r.withGraphics} affichables` : '✓'}</td></tr>`).join('')}</table>` +
    `<p class="note">${total ? `${total} objet${total > 1 ? 's' : ''} graphique${total > 1 ? 's' : ''}, ` : ''}` +
    `${aecObjects} objet${aecObjects > 1 ? 's' : ''} non graphique${aecObjects > 1 ? 's' : ''} (styles, représentations d’affichage…).</p>` +
    (missing ? `<p class="note warn">${missing} objet${missing > 1 ? 's' : ''} sans graphismes proxy ne peu${missing > 1 ? 'vent' : 't'} pas être affiché${missing > 1 ? 's' : ''}. ` +
      `Dans AutoCAD Architecture, réglez PROXYGRAPHICS à 1 puis réenregistrez le fichier, ou utilisez « Exporter vers AutoCAD ».</p>` : '') +
    (rebuilt ? `<p class="note">${rebuilt} objet${rebuilt > 1 ? 's' : ''} (murs, portes, fenêtres) n’avai${rebuilt > 1 ? 'ent' : 't'} qu’un cadre comme graphisme enregistré : ${rebuilt > 1 ? 'leur' : 'sa'} géométrie a été reconstruite à partir des données de l’objet.</p>` : '') +
    `<p class="note">Les autres objets sont dessinés d’après la représentation enregistrée avec le fichier. Leur calque d’origine n’est pas lisible : ils sont regroupés par type dans la liste des calques.</p>`;
}

$('sel-clear').addEventListener('click', () => viewer.setSelection([]));
$('sel-zoom').addEventListener('click', () => {
  const picks = viewer.getSelection();
  if (!picks.length) return;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of picks) {
    x0 = Math.min(x0, p.bbox.minX); y0 = Math.min(y0, p.bbox.minY);
    x1 = Math.max(x1, p.bbox.maxX); y1 = Math.max(y1, p.bbox.maxY);
  }
  const m = Math.max(x1 - x0, y1 - y0, 1e-6) * 0.15;
  viewer.zoomTo(x0 - m, y0 - m, x1 + m, y1 + m);
});

viewer.onCursor = (x, y) => {
  if (!drawing) return;
  // Précision adaptée à l'étendue du dessin
  const span = drawing.bounds ? Math.max(drawing.bounds.maxX - drawing.bounds.minX, drawing.bounds.maxY - drawing.bounds.minY) : 1;
  const d = span > 10000 ? 1 : span > 100 ? 2 : 4;
  $('coords').textContent = `X ${fmt(x, d)} · Y ${fmt(y, d)}`;
};

$<HTMLInputElement>('file').addEventListener('change', async (ev) => {
  const input = ev.target as HTMLInputElement;
  const f = input.files?.[0];
  if (f) load(f.name, await f.arrayBuffer());
  input.value = '';
});
async function loadSample(file: string) {
  const res = await fetch(`${import.meta.env.BASE_URL}samples/${file}`);
  load(file, await res.arrayBuffer());
}
$('sample').addEventListener('click', () => loadSample('exemple.dwg'));
$('sample-aca').addEventListener('click', () => loadSample('architecture.dwg'));
$('fit').addEventListener('click', () => (mode3d ? viewer3d.fit(true) : viewer.fit()));
$('zoom-in').addEventListener('click', () => (mode3d ? viewer3d.zoomBy(1 / 1.5) : viewer.zoomBy(1 / 1.5)));
$('zoom-out').addEventListener('click', () => (mode3d ? viewer3d.zoomBy(1.5) : viewer.zoomBy(1.5)));

document.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('drag'); });
document.addEventListener('dragleave', () => document.body.classList.remove('drag'));
document.addEventListener('drop', async (e) => {
  e.preventDefault();
  document.body.classList.remove('drag');
  const f = e.dataTransfer?.files[0];
  if (f) load(f.name, await f.arrayBuffer());
});

// Accès depuis la console du navigateur, pratique pour explorer un fichier.
(window as any).dwgApp = { get current() { return current; }, show };
