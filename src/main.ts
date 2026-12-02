import { dwgVersion, readDwg } from './dwg';
import { buildDrawing } from './scene';
import { Viewer } from './viewer';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = $('status');
const viewer = new Viewer($('view'));
(window as any).viewer = viewer;

function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}
const fmt = (n: number) => n.toLocaleString('fr-FR', { maximumFractionDigits: 2 });

async function load(name: string, bytes: ArrayBuffer) {
  status.textContent = `Lecture de « ${name} »…`;
  const t0 = performance.now();
  try {
    const db = await readDwg(bytes);
    const t1 = performance.now();
    const drawing = buildDrawing(db);
    viewer.load(drawing);
    const t2 = performance.now();
    const empty = $('empty');
    empty.hidden = drawing.drawn.size > 0;
    empty.textContent = 'Aucune entité à afficher dans l’espace objet de ce fichier.';

    let segs = 0, texts = 0;
    for (const l of drawing.layers.values()) { segs += l.segs.length / 4; texts += l.texts.length; }
    const b = drawing.bounds;
    $('summary').innerHTML = [
      ['Version', esc(dwgVersion(bytes))],
      ['Calques', db.tables.LAYER.entries.length],
      ['Emprise', b ? `${fmt(b.maxX - b.minX)} × ${fmt(b.maxY - b.minY)}` : '—'],
      ['Segments', segs.toLocaleString('fr-FR')],
      ['Textes', texts.toLocaleString('fr-FR')],
      ['Lecture', `${Math.round(t1 - t0)} ms`],
      ['Préparation', `${Math.round(t2 - t1)} ms`],
    ].map(([k, v]) => `<div class="card"><span>${k}</span><strong>${v}</strong></div>`).join('');

    const list = (m: Map<string, number>) => [...m].sort((p, q) => q[1] - p[1])
      .map(([t, n]) => `<tr><td>${esc(t)}</td><td class="num">${n}</td></tr>`).join('');
    $('details').innerHTML =
      `<h2>Entités affichées</h2><table>${list(drawing.drawn) || '<tr><td>Aucune</td></tr>'}</table>` +
      (drawing.skipped.size ? `<h2>Non affichées</h2><table>${list(drawing.skipped)}</table>` : '');

    status.textContent = name;
    (window as any).dwg = db;
    (window as any).drawing = drawing;
  } catch (err) {
    console.error(err);
    status.textContent = `Échec de la lecture de « ${name} » : ${(err as Error).message}`;
  }
}

$<HTMLInputElement>('file').addEventListener('change', async (ev) => {
  const input = ev.target as HTMLInputElement;
  const f = input.files?.[0];
  if (f) load(f.name, await f.arrayBuffer());
  input.value = '';
});
$('sample').addEventListener('click', async () => {
  const res = await fetch(`${import.meta.env.BASE_URL}samples/exemple.dwg`);
  load('exemple.dwg', await res.arrayBuffer());
});
$('fit').addEventListener('click', () => viewer.fit());
$('zoom-in').addEventListener('click', () => viewer.zoomBy(1 / 1.5));
$('zoom-out').addEventListener('click', () => viewer.zoomBy(1.5));

document.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('drag'); });
document.addEventListener('dragleave', () => document.body.classList.remove('drag'));
document.addEventListener('drop', async (e) => {
  e.preventDefault();
  document.body.classList.remove('drag');
  const f = e.dataTransfer?.files[0];
  if (f) load(f.name, await f.arrayBuffer());
});
