// The cut of a split garment laid flat: the wall where the cut goes through it, where a magnet fits in that wall,
// and the magnets, which are placed here by hand. It only shows and collects; the app cuts.
import { insideLoops, type CutSection, type SplitSite } from '../clothing.ts';

export interface CutViewModel {
  section: CutSection;
  sites: SplitSite[];
  /** disc diameter, mm */
  diameter: number;
  /** pads allowed: a magnet may then go anywhere on the wall */
  pads: boolean;
  /** what lies toward -u and toward +u, for the labels */
  sides: [string, string];
  /** true when the magnets shown were placed by hand */
  byHand: boolean;
  /** true when the garment shown does not have these magnets (or this cut) yet */
  pending: boolean;
  /** what the last cut said */
  note: string;
}

export interface CutViewEvents {
  /** the magnets were changed by hand */
  change(sites: [number, number][]): void;
  /** back to magnets placed automatically */
  automatic(): void;
  /** cut the garment with what is shown */
  apply(): void;
  close(): void;
}

const NS = 'http://www.w3.org/2000/svg';
const pathOf = (loops: [number, number][][]) => loops.map((l) => `M${l.map(([u, v]) => `${u.toFixed(2)} ${(-v).toFixed(2)}`).join('L')}Z`).join('');

/** The nearest point of the loops' edges to (x, y). */
function nearestOnLoops(loops: [number, number][][], x: number, y: number): { x: number; y: number; d: number } | null {
  let best: { x: number; y: number; d: number } | null = null;
  for (const loop of loops) for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const [ax, ay] = loop[j], [bx, by] = loop[i];
    const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
    const t = len ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / len)) : 0;
    const px = ax + t * dx, py = ay + t * dy, d = Math.hypot(px - x, py - y);
    if (!best || d < best.d) best = { x: px, y: py, d };
  }
  return best;
}

export function createCutView(host: HTMLElement, on: CutViewEvents) {
  host.innerHTML = `<header><strong data-k="title">The cut, flat</strong><button type="button" class="icon" data-k="close" title="Close">✕</button></header>
    <svg xmlns="${NS}" preserveAspectRatio="xMidYMid meet"><path class="wall" /><path class="room" /><line class="mid" /><text class="side-name" data-k="lo"></text><text class="side-name" data-k="hi" text-anchor="end"></text><g data-k="magnets"></g></svg>
    <p class="small" data-k="count"></p>
    <p class="small muted" data-k="help"></p>
    <div class="actions"><button type="button" data-k="auto">Place them for me</button><button type="button" data-k="apply" class="primary">Cut with these magnets</button><button type="button" data-k="fit">Show all</button></div>`;
  const el = <T extends Element>(k: string) => host.querySelector<T>(`[data-k="${k}"]`)!;
  const svg = host.querySelector('svg')!;
  const wall = svg.querySelector<SVGPathElement>('.wall')!, room = svg.querySelector<SVGPathElement>('.room')!, mid = svg.querySelector<SVGLineElement>('.mid')!;
  let model: CutViewModel | null = null;
  let sites: [number, number][] = [];
  let box = { x: 0, y: 0, w: 100, h: 100 }, home = box;
  const setBox = () => svg.setAttribute('viewBox', `${box.x} ${box.y} ${box.w} ${box.h}`);
  /** a pointer position as [u, v] on the cut */
  const at = (e: { clientX: number; clientY: number }): [number, number] => {
    const m = svg.getScreenCTM();
    if (!m) return [0, 0];
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return [p.x, -p.y];
  };
  const allowed = () => (model ? (model.pads ? model.section.outline : model.section.room) : []);
  const fits = (u: number, v: number, but = -1) => !!model && insideLoops(allowed(), u, v) && !sites.some(([a, b], i) => i !== but && Math.hypot(a - u, b - v) < model!.diameter + 1);
  /** where a click lands: itself when a magnet fits there, else the nearest place within reach that one does */
  const landing = (u: number, v: number, but = -1): [number, number] | null => {
    if (fits(u, v, but)) return [u, v];
    const reach = Math.max(3, box.w / 40);
    const near = nearestOnLoops(allowed(), u, v);
    if (!near || near.d > reach) return null;
    // a little inside the edge, on the far side of it from the click
    const k = 0.08 / Math.max(near.d, 1e-6), p: [number, number] = [near.x + (near.x - u) * k, near.y + (near.y - v) * k];
    return fits(p[0], p[1], but) ? p : null;
  };
  function draw() {
    if (!model) return;
    const g = el<SVGGElement>('magnets');
    g.textContent = '';
    sites.forEach(([u, v], i) => {
      const c = document.createElementNS(NS, 'circle');
      c.setAttribute('class', `magnet${insideLoops(model!.section.room, u, v) ? '' : ' pad'}`);
      c.setAttribute('cx', u.toFixed(2)); c.setAttribute('cy', (-v).toFixed(2)); c.setAttribute('r', (model!.diameter / 2).toFixed(2));
      c.dataset.i = String(i);
      g.append(c);
    });
    const hasRoom = model.section.room.length > 0;
    el<HTMLElement>('count').textContent = `${sites.length} magnet${sites.length === 1 ? '' : 's'}${model.byHand ? ', placed by hand' : ', placed for you'}.${model.pending ? ' The garment shown does not have this yet: press Cut with these magnets.' : ''} ${model.note}`;
    el<HTMLElement>('help').textContent = (hasRoom
      ? `Green is where a ${model.diameter} mm disc fits with wall round it. Click there to add a magnet, click a magnet to take it away, drag one to move it.`
      : `Nowhere on this cut is the wall thick enough for a ${model.diameter} mm disc${model.pads ? ', so every magnet sits in a pad: click the wall to add one' : ': use smaller discs, or tick the pad box'}.`) + ' Scroll to zoom, drag the background to move.';
    el<HTMLButtonElement>('apply').disabled = !model.pending;
    el<HTMLButtonElement>('auto').disabled = !model.byHand;
  }
  function show(m: CutViewModel, keepZoom = false) {
    model = m;
    sites = m.sites.map((s) => [s.u, s.v]);
    wall.setAttribute('d', pathOf(m.section.outline));
    room.setAttribute('d', pathOf(m.section.room));
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const l of m.section.outline) for (const [u, v] of l) { x0 = Math.min(x0, u); x1 = Math.max(x1, u); y0 = Math.min(y0, -v); y1 = Math.max(y1, -v); }
    if (!(x1 > x0)) { x0 = -50; x1 = 50; y0 = -50; y1 = 50; }
    const pad = 8;
    home = { x: x0 - pad, y: y0 - pad - 6, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad + 6 };
    if (!keepZoom) box = { ...home };
    setBox();
    mid.setAttribute('x1', '0'); mid.setAttribute('x2', '0'); mid.setAttribute('y1', String(home.y)); mid.setAttribute('y2', String(home.y + home.h));
    const lo = el<SVGTextElement>('lo'), hi = el<SVGTextElement>('hi');
    lo.textContent = `← ${m.sides[0]}`; hi.textContent = `${m.sides[1]} →`;
    lo.setAttribute('x', String(home.x + 1)); lo.setAttribute('y', String(home.y + 1 + home.w / 34)); hi.setAttribute('x', String(home.x + home.w - 1)); hi.setAttribute('y', String(home.y + 1 + home.w / 34));
    for (const t of [lo, hi]) t.setAttribute('font-size', (home.w / 34).toFixed(2));
    host.classList.remove('hidden');
    draw();
  }
  const changed = () => { if (model) { model.byHand = true; model.pending = true; } draw(); on.change(sites.map(([u, v]) => [Math.round(u * 100) / 100, Math.round(v * 100) / 100])); };

  // clicks, drags and zoom
  let down: { x: number; y: number; magnet: number; from: [number, number]; box: typeof box; moved: boolean } | null = null;
  svg.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !model) return;
    const t = e.target as SVGElement;
    const magnet = t.classList.contains('magnet') ? Number(t.dataset.i) : -1;
    down = { x: e.clientX, y: e.clientY, magnet, from: magnet >= 0 ? [...sites[magnet]] as [number, number] : [0, 0], box: { ...box }, moved: false };
    svg.setPointerCapture(e.pointerId);
  });
  svg.addEventListener('pointermove', (e) => {
    if (!down || !model) return;
    if (!down.moved && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 4) return;
    down.moved = true;
    if (down.magnet >= 0) {
      const [u, v] = at(e);
      const to = landing(u, v, down.magnet);
      if (to) { sites[down.magnet] = to; draw(); }
    } else {
      const k = box.w / svg.clientWidth, kh = box.h / svg.clientHeight, s = Math.max(k, kh);
      box = { ...box, x: down.box.x - (e.clientX - down.x) * s, y: down.box.y - (e.clientY - down.y) * s };
      setBox();
    }
  });
  svg.addEventListener('pointerup', (e) => {
    if (!down || !model) return;
    const d = down;
    down = null;
    if (d.magnet >= 0) {
      if (!d.moved) sites.splice(d.magnet, 1); // a click on a magnet takes it away
      else if (sites[d.magnet][0] === d.from[0] && sites[d.magnet][1] === d.from[1]) return;
      changed();
      return;
    }
    if (d.moved) return;
    const [u, v] = at(e);
    const to = landing(u, v);
    if (!to) { el<HTMLElement>('count').textContent = insideLoops(model.section.outline, u, v) ? `The wall is too thin there for a ${model.diameter} mm disc${sites.some(([a, b]) => Math.hypot(a - u, b - v) < model!.diameter + 1) ? ', or too near another magnet' : ''}. Green shows where one fits.` : 'Click on the green part of the wall.'; return; }
    sites.push(to);
    changed();
  });
  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    const [u, v] = at(e), f = e.deltaY > 0 ? 1.2 : 1 / 1.2;
    const w = Math.min(home.w * 1.5, Math.max(4, box.w * f)), k = w / box.w;
    box = { x: u - (u - box.x) * k, y: -v - (-v - box.y) * k, w, h: box.h * k };
    setBox();
  }, { passive: false });
  el<HTMLButtonElement>('close').onclick = () => { host.classList.add('hidden'); on.close(); };
  el<HTMLButtonElement>('auto').onclick = () => on.automatic();
  el<HTMLButtonElement>('apply').onclick = () => on.apply();
  el<HTMLButtonElement>('fit').onclick = () => { box = { ...home }; setBox(); };
  return {
    show,
    hide() { host.classList.add('hidden'); },
    get visible() { return !host.classList.contains('hidden'); },
    /** the magnets as they are shown */
    get sites() { return sites.map(([u, v]) => [u, v] as [number, number]); },
    set title(t: string) { el<HTMLElement>('title').textContent = t; },
    /** for tests: the place on the screen of a point of the cut */
    screenOf(u: number, v: number): [number, number] { const m = svg.getScreenCTM(); if (!m) return [0, 0]; const p = new DOMPoint(u, -v).matrixTransform(m); return [p.x, p.y]; },
  };
}
