// Отрисовка проекта в SVG (мировые координаты — мм, ось Y вниз).

import { SYSTEMS } from './model.js';
import { sidePoint } from './graph.js';
import { projectOnSegment, wallDimensions, segmentIntersection, outerChains, thick } from './geometry.js';

const NS = 'http://www.w3.org/2000/svg';
export const ICON_OFFSET = 380; // насколько значок точки отстоит от оси стены, мм

export function el(tag, attrs = {}, parent, text) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  if (parent) parent.appendChild(e);
  return e;
}

/**
 * Расстояние оси трубы от поверхности стены на плане: канализация ближе всего к стене,
 * затем ХВС, затем ГВС; подводки от коллектора (strand ≥ 1) — рядом друг с другом.
 */
export function laneFn(plan) {
  const gap = 30;
  const count = (sys) => 1 + (plan.systems[sys]?.branches?.length || 0);
  const cold0 = SYSTEMS.cold.lane, hot0 = Math.max(SYSTEMS.hot.lane, cold0 + count('cold') * gap + 10);
  return (sys, strand = 0) => (sys === 'sewer' ? SYSTEMS.sewer.lane : (sys === 'cold' ? cold0 : hot0) + strand * gap);
}

/** Линия ручного участка на плане: со своей стороны стены, на «дорожке» своей системы. */
export function manualRouteLine(project, r) {
  const a = { x: r.x1, y: r.y1 }, b = { x: r.x2, y: r.y2 };
  const w = project.walls.find((q) => projectOnSegment(a, { x: q.x1, y: q.y1 }, { x: q.x2, y: q.y2 }).dist < 1.5
    && projectOnSegment(b, { x: q.x1, y: q.y1 }, { x: q.x2, y: q.y2 }).dist < 1.5);
  const l = Math.hypot(r.x2 - r.x1, r.y2 - r.y1) || 1;
  const n = r.nx !== undefined ? { x: r.nx, y: r.ny } : { x: -(r.y2 - r.y1) / l, y: (r.x2 - r.x1) / l };
  const d = (w ? thick(w) : 120) / 2 + SYSTEMS[r.sys].lane;
  return { x1: r.x1 + n.x * d, y1: r.y1 + n.y * d, x2: r.x2 + n.x * d, y2: r.y2 + n.y * d };
}

export const iconPos = (p) => ({ x: p.x + p.nx * ICON_OFFSET, y: p.y + p.ny * ICON_OFFSET });

const shortName = (p) => {
  if (p.type === 'source') return SYSTEMS[p.system].label;
  if (p.type === 'outlet') return 'Ст';
  if (p.type === 'collector') return `К ${SYSTEMS[p.system].label}`;
  return p.name.slice(0, 2);
};

export function renderScene(L, project, plan, view, selection) {
  const px = 1 / view.scale; // 1 экранный пиксель в мм
  const font = 11 * px;
  for (const g of Object.values(L)) if (g !== L.overlay) g.replaceChildren();

  // Подложка
  const bg = project.background;
  if (bg?.src) {
    el('image', { href: bg.src, x: bg.x, y: bg.y, width: bg.w * bg.scale, height: bg.h * bg.scale,
      opacity: bg.opacity, preserveAspectRatio: 'none' }, L.background);
  }

  // Стены
  for (const w of project.walls) {
    const sel = selection?.kind === 'wall' && selection.id === w.id;
    el('line', { x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2, 'stroke-width': Math.max(thick(w), 2 * px),
      class: `wall${w.allowPipes === false ? ' nopipes' : ''}${sel ? ' sel' : ''}`, 'data-wall': w.id }, L.walls);
  }
  if (project.settings.showWallNumbers) {
    project.walls.forEach((w, i) => {
      const mx = (w.x1 + w.x2) / 2, my = (w.y1 + w.y2) / 2;
      el('text', { x: mx, y: my, 'font-size': font * 0.95, 'text-anchor': 'middle', 'dominant-baseline': 'central',
        fill: '#fff', 'font-weight': 600, class: 'lbl', style: 'stroke:#5b6672', 'stroke-width': 3 * px }, L.labels, i + 1);
    });
  }
  // Размеры в свету между параллельными стенами — как на строительных чертежах:
  // размерная линия с засечками под 45° и выступом за выносные линии, выносные линии по граням стен,
  // число над размерной линией, читается снизу или слева
  if (project.settings.showDims) {
    const g = el('g', { class: 'dims' }, L.labels);
    const C = '#374151';
    const ext = 7 * px, over = 3 * px, serif = 4 * px;          // выносные ±, выступ размерной, полузасечка
    const dims = wallDimensions(project.walls);
    for (const dm of dims) {
      const { a, b } = dm;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;     // вдоль размерной линии
      const vx = -uy, vy = ux;                                  // вдоль граней стен
      // размерная линия: от грани до грани и чуть дальше
      el('line', { x1: a.x - ux * over, y1: a.y - uy * over, x2: b.x + ux * over, y2: b.y + uy * over,
        stroke: C, 'stroke-width': 0.8 * px }, g);
      for (const p of [a, b]) {
        // выносная линия — по грани стены, выходит за размерную в обе стороны
        el('line', { x1: p.x - vx * ext, y1: p.y - vy * ext, x2: p.x + vx * ext, y2: p.y + vy * ext,
          stroke: C, 'stroke-width': 0.8 * px }, g);
        // засечка под 45°
        const sx = (ux + vx) * serif, sy = (uy + vy) * serif;
        el('line', { x1: p.x - sx, y1: p.y - sy, x2: p.x + sx, y2: p.y + sy, stroke: C, 'stroke-width': 1.8 * px }, g);
      }
      let ang = Math.atan2(uy, ux) * 180 / Math.PI;
      if (ang >= 90) ang -= 180; else if (ang < -90) ang += 180;
      // число — посередине самого длинного свободного куска (если размер пересекают другие размерные линии)
      const cuts = [0, 1, ...dims.filter((o) => o !== dm).map((o) => segmentIntersection(a, b, o.a, o.b)?.t)
        .filter((x) => x !== undefined)].sort((x, y) => x - y);
      let at = 0.5, gap = -1;
      for (let i = 1; i < cuts.length; i++) if (cuts[i] - cuts[i - 1] > gap) { gap = cuts[i] - cuts[i - 1]; at = (cuts[i] + cuts[i - 1]) / 2; }
      const mx = a.x + (b.x - a.x) * at, my = a.y + (b.y - a.y) * at;
      const t = el('text', { x: mx, y: my, 'font-size': font * 0.9, 'text-anchor': 'middle', dy: -3 * px,
        transform: `rotate(${ang} ${mx} ${my})`, fill: C, class: 'lbl', 'stroke-width': 3 * px }, g, dm.clear);
      el('title', {}, t, `Размер в свету между стенами ${project.walls.findIndex((w) => w.id === dm.wa) + 1} и `
        + `${project.walls.findIndex((w) => w.id === dm.wb) + 1}: ${dm.clear} мм`);
    }
  }
  // Внешние размерные цепочки: ближняя — стены и помещения, дальняя — габарит
  if (project.settings.showDims) {
    const oc = outerChains(project.walls);
    if (oc) {
      const g = el('g', { class: 'dims' }, L.labels);
      const C = '#374151', gap = 6 * px, over = 3 * px, serif = 4 * px, step = 26 * px;
      const fs = font * 0.85;
      for (const { side, coords } of oc.sides) {
        const horizSide = side === 'top' || side === 'bottom';
        const sgn = side === 'top' || side === 'left' ? -1 : 1;            // наружу
        const edge = { top: oc.box.minY, bottom: oc.box.maxY, left: oc.box.minX, right: oc.box.maxX }[side];
        // точка в мировых координатах: u — вдоль стороны, v — поперёк
        const P = (u, v) => (horizSide ? { x: u, y: v } : { x: v, y: u });
        const chains = [coords];
        if (coords.length > 2) chains.push([coords[0], coords[coords.length - 1]]); // габарит
        chains.forEach((cs, ci) => {
          const v = edge + sgn * (step * (ci + 1) + 10 * px);
          // выносные линии — от наружной грани (с зазором) до размерной и чуть дальше
          for (const u of cs) {
            const a = P(u, edge + sgn * gap), b = P(u, v + sgn * over * 2);
            el('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: C, 'stroke-width': 0.8 * px }, g);
          }
          const a = P(cs[0] - over, v), b = P(cs[cs.length - 1] + over, v);
          el('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: C, 'stroke-width': 0.8 * px }, g);
          for (const u of cs) {                                            // засечки под 45°
            const p = P(u, v);
            el('line', { x1: p.x - serif, y1: p.y + serif * (horizSide ? 1 : 1), x2: p.x + serif, y2: p.y - serif,
              stroke: C, 'stroke-width': 1.8 * px }, g);
          }
          let lift = 0;
          for (let i = 1; i < cs.length; i++) {
            const len = cs[i] - cs[i - 1], txt = String(Math.round(len));
            // не помещается между засечками — поднимаем через одно
            const tight = len < txt.length * fs * 0.62 + 4 * px;
            lift = tight ? (lift ? 0 : fs * 0.95) : 0;
            const m = P((cs[i] + cs[i - 1]) / 2, v);
            const attrs = { x: m.x, y: m.y, 'font-size': fs, 'text-anchor': 'middle', fill: C, class: 'lbl', 'stroke-width': 3 * px,
              dy: -(3 * px + lift) };
            if (!horizSide) attrs.transform = `rotate(-90 ${m.x} ${m.y})`;
            el('text', attrs, g, txt);
          }
        });
      }
    }
  }
  if (selection?.kind === 'wall') {
    const w = project.walls.find((x) => x.id === selection.id);
    if (w) for (const [x, y] of [[w.x1, w.y1], [w.x2, w.y2]]) {
      el('circle', { cx: x, cy: y, r: 5 * px, fill: '#fff', stroke: '#2563eb', 'stroke-width': 2 * px }, L.labels);
    }
  }

  // Трубы — на поверхности стены со своей стороны, каждая система на своём расстоянии от стены
  const s = project.settings;
  const lane = laneFn(plan);
  const maxLane = lane('hot', plan.systems.hot.branches?.length || 0);
  for (const [sys, r] of Object.entries(plan.systems)) {
    if (!s.show[sys] || !r.nodes.size) continue;
    const meta = SYSTEMS[sys];
    const P = (key, strand = 0) => sidePoint(plan.graph, key, lane(sys, strand));
    // участок с ручными параметрами — помечаем ✎ у подписи длины
    const edited = (run) => !run.strand && (project.sections || []).some((sec) => {
      if ((sec.sys || 'sewer') !== sys) return false;
      const A = plan.graph.nodes.get(run.a), B = plan.graph.nodes.get(run.b);
      const on = (q) => projectOnSegment(q, { x: sec.x1, y: sec.y1 }, { x: sec.x2, y: sec.y2 }).dist < 1.5;
      return on(A) && on(B);
    });
    const g = el('g', {}, L.pipes), fg = el('g', {}, L.fittings), lg = el('g', {}, L.labels);
    // участки разного диаметра — отдельными путями своей толщины
    const byD = new Map();
    for (const id of r.edges) {
      const e = plan.graph.edges.get(id);
      const a = P(e.a), b = P(e.b);
      const dm = r.edgeDiam.get(id) ?? r.diameter;
      byD.set(dm, (byD.get(dm) || '') + `M${a.x} ${a.y}L${b.x} ${b.y}`);
    }
    for (const [dm, d] of [...byD].sort((x, y) => y[0] - x[0])) {
      el('path', { d, class: 'pipe', stroke: meta.color, 'stroke-width': Math.max(dm, 2.5 * px) }, g);
    }
    // Выбранный участок — подсветка
    if (selection?.kind === 'section' && selection.sys === sys) {
      const run = r.runs.find((x) => {
        if (x.strand) return false;
        const A = plan.graph.nodes.get(x.a), B = plan.graph.nodes.get(x.b);
        return (A.x === selection.x1 && A.y === selection.y1 && B.x === selection.x2 && B.y === selection.y2)
          || (A.x === selection.x2 && A.y === selection.y2 && B.x === selection.x1 && B.y === selection.y1);
      });
      if (run) {
        const a = P(run.a), b = P(run.b);
        el('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: '#2563eb', 'stroke-opacity': 0.45,
          'stroke-width': Math.max(run.d, 2.5 * px) + 8 * px, 'stroke-linecap': 'round' }, g);
      }
    }

    // Подводки от коллектора — каждая своей линией
    for (const b of r.branches || []) {
      if (b.nodes.length < 2) continue;
      const d = b.nodes.map((k, i) => { const q = P(k, b.strand); return `${i ? 'L' : 'M'}${q.x} ${q.y}`; }).join('');
      const path = el('path', { d, class: 'pipe', stroke: meta.color, 'stroke-width': Math.max(r.branchDiameter, 2 * px) }, g);
      el('title', {}, path, `${meta.label}: подводка Ø${r.branchDiameter} «${b.collector.name}» → «${b.point.name}», ${Math.round(b.len)} мм`);
    }

    // Общая длина подводки — у прибора
    if (s.showLengths) {
      for (const b of r.branches || []) {
        const ip = iconPos(b.point);
        // под названием прибора, строка своей системы
        const y = ip.y + 110 + 4 * px + font * (1.3 + 1.15 * (meta.order - 1));
        el('text', { x: ip.x, y, 'font-size': font * 0.9, fill: meta.color, class: 'lbl', 'stroke-width': 3 * px,
          'text-anchor': 'middle', 'dominant-baseline': 'hanging' }, lg, `${meta.label} ${(b.len / 1000).toFixed(2)} м`);
      }
    }

    // Отводы к приборам
    for (const c of r.connections) {
      const n = P(c.node, c.strand), ip = iconPos(c.point);
      el('line', { x1: n.x, y1: n.y, x2: ip.x, y2: ip.y, stroke: meta.color, 'stroke-width': 1.5 * px,
        'stroke-dasharray': `${4 * px} ${3 * px}` }, g);
    }

    // Фитинги
    for (const f of r.fittings) {
      const size = 4 * px;
      let { x, y } = P(f.node, f.strand);
      if (f.kind === 'pass') { const q = P(f.other, f.strand); x = (x + q.x) / 2; y = (y + q.y) / 2; }
      const shape = f.kind === 'cap'
        ? el('rect', { x: x - size * 0.5, y: y - size * 1.3, width: size, height: size * 2.6 }, fg)
        : f.kind === 'reducer'
        ? el('path', { d: `M${x - size} ${y - size}L${x + size} ${y}L${x - size} ${y + size}Z` }, fg)
        : f.kind === 'pass'
        ? el('path', { d: `M${x} ${y - size * 1.4}L${x + size * 1.4} ${y}L${x} ${y + size * 1.4}L${x - size * 1.4} ${y}Z` }, fg)
        : f.kind === 'elbow' || f.kind === 'uturn'
        ? el('rect', { x: x - size, y: y - size, width: 2 * size, height: 2 * size }, fg)
        : el('circle', { cx: x, cy: y, r: size * 1.2 }, fg);
      shape.setAttribute('fill', f.kind === 'custom' ? '#f59e0b' : f.kind === 'pass' ? meta.color : '#fff');
      shape.setAttribute('stroke', f.kind === 'pass' ? '#fff' : meta.color);
      shape.setAttribute('stroke-width', 1.5 * px);
      el('title', {}, shape, `${meta.label}: ${(f.qty || 1) > 1 ? `${f.qty} × ` : ''}${f.name}${f.note ? `\n${f.note}` : ''}\nh = ${Math.round(f.h)} мм`);
      if (s.showHeights && sys === 'sewer' && f.kind !== 'pass') {
        el('text', { x: x + 6 * px, y: y - 6 * px, 'font-size': font * 0.9, fill: meta.color, class: 'lbl',
          'stroke-width': 3 * px }, lg, `h${Math.round(f.h)}`);
      }
    }

    // Длины прямых участков — снаружи от труб, у каждой системы своя строка
    if (s.showLengths) {
      for (const run of r.runs) {
        if (run.strand) continue; // у подводок от коллектора — одна подпись общей длины у прибора (ниже)
        const a = P(run.a, run.strand), b = P(run.b, run.strand);
        const l = Math.hypot(b.x - a.x, b.y - a.y);
        if (l < 1) continue;
        const base = plan.graph.nodes.get(run.a);
        let nx = -(b.y - a.y) / l, ny = (b.x - a.x) / l;
        if (nx * (a.x - base.x) + ny * (a.y - base.y) < 0) { nx = -nx; ny = -ny; }
        const st = run.strand || 0;
        const k = (12 + 13 * (2 - meta.order) + 13 * st) * px + (maxLane - lane(sys, st));
        const mx = (a.x + b.x) / 2 + nx * k, my = (a.y + b.y) / 2 + ny * k;
        const vertical = Math.abs(b.x - a.x) < Math.abs(b.y - a.y);
        el('text', { x: mx, y: my, 'font-size': font, fill: meta.color, class: 'lbl',
          'stroke-width': 3 * px, 'text-anchor': 'middle', 'dominant-baseline': 'central',
          transform: vertical ? `rotate(-90 ${mx} ${my})` : undefined },
        lg, `${run.d !== r.diameter ? `${Math.round(run.len)} Ø${run.d}` : Math.round(run.len)}${edited(run) ? ' ✎' : ''}`);
      }
    }
  }

  // Ручная правка трассы
  for (const r of project.routes || []) {
    const sel = selection?.kind === 'route' && selection.id === r.id;
    if (r.kind === 'manual') {
      if (!s.show[r.sys]) continue;
      const meta = SYSTEMS[r.sys];
      const { x1, y1, x2, y2 } = manualRouteLine(project, r);
      const g = el('g', {}, L.fittings);
      el('line', { x1, y1, x2, y2, stroke: sel ? '#2563eb' : meta.color, 'stroke-width': (sel ? 5 : 3) * px }, g);
      el('line', { x1, y1, x2, y2, stroke: '#fff', 'stroke-width': 1.5 * px, 'stroke-dasharray': `${6 * px} ${4 * px}` }, g);
      for (const [x, y] of [[x1, y1], [x2, y2]]) el('circle', { cx: x, cy: y, r: 2.5 * px, fill: meta.color }, g);
      el('title', {}, g, `Ручной участок трассы ${meta.label}`);
    } else {
      const color = sel ? '#2563eb' : '#d32f2f';
      const g = el('g', {}, L.fittings);
      el('line', { x1: r.x1, y1: r.y1, x2: r.x2, y2: r.y2, stroke: color, 'stroke-width': 3 * px,
        'stroke-dasharray': `${2 * px} ${5 * px}`, 'stroke-linecap': 'round' }, g);
      el('text', { x: (r.x1 + r.x2) / 2, y: (r.y1 + r.y2) / 2, 'font-size': font * 1.1, 'text-anchor': 'middle',
        'dominant-baseline': 'central', fill: color, class: 'lbl', 'stroke-width': 3 * px, 'font-weight': 700 },
      g, `✕ ${r.sys === 'all' ? 'все' : SYSTEMS[r.sys].label}`);
      el('title', {}, g, `Запрет трассы: ${r.sys === 'all' ? 'все системы' : SYSTEMS[r.sys].title}`);
    }
  }

  // Точки
  for (const p of project.points) {
    const ip = iconPos(p);
    const sel = selection?.kind === 'point' && selection.id === p.id;
    const g = el('g', { class: `pt${sel ? ' sel' : ''}`, 'data-point': p.id }, L.points);
    el('line', { x1: p.x, y1: p.y, x2: ip.x, y2: ip.y, stroke: '#9aa5b1', 'stroke-width': px }, g);
    const r = 110;
    if (p.type === 'collector') {
      const w = r * 1.6, hh = r * 0.9;
      el('rect', { x: ip.x - w, y: ip.y - hh, width: 2 * w, height: 2 * hh, rx: 12, fill: SYSTEMS[p.system].color,
        stroke: '#1f2933', 'stroke-width': 1.5 * px }, g);
      for (let i = -2; i <= 2; i++) {
        el('line', { x1: ip.x + i * w * 0.38, y1: ip.y + hh, x2: ip.x + i * w * 0.38, y2: ip.y + hh + 40, stroke: '#1f2933',
          'stroke-width': 2 * px }, g);
      }
    } else if (p.type === 'source') {
      el('rect', { x: ip.x - r, y: ip.y - r, width: 2 * r, height: 2 * r, rx: 20, fill: SYSTEMS[p.system].color,
        stroke: '#1f2933', 'stroke-width': 1.5 * px }, g);
    } else if (p.type === 'outlet') {
      el('circle', { cx: ip.x, cy: ip.y, r: r * 1.1, fill: SYSTEMS.sewer.color, stroke: '#1f2933', 'stroke-width': 1.5 * px }, g);
    } else {
      el('circle', { cx: ip.x, cy: ip.y, r, fill: '#fff', stroke: '#1f2933', 'stroke-width': 1.5 * px }, g);
      const marks = [['cold', p.cold], ['hot', p.hot], ['sewer', p.drain]].filter((m) => m[1]);
      marks.forEach(([sys], i) => {
        const a = Math.PI * (0.75 + i * 0.25);
        el('circle', { cx: ip.x + Math.cos(a) * r, cy: ip.y - Math.sin(a) * r, r: 28, fill: SYSTEMS[sys].color }, g);
      });
    }
    el('text', { x: ip.x, y: ip.y, 'font-size': Math.min(r * 0.9, font * 1.1), 'text-anchor': 'middle',
      'dominant-baseline': 'central', fill: p.type === 'fixture' ? '#1f2933' : '#fff' }, g, shortName(p));
    // число выходов коллектора
    if (p.type === 'collector') {
      const n = plan.systems[p.system]?.collectorOutlets?.get(p.id)?.length ?? 0;
      el('text', { x: ip.x + r * 1.6 + 6 * px, y: ip.y, 'font-size': font, 'dominant-baseline': 'central', class: 'lbl',
        'stroke-width': 3 * px, fill: SYSTEMS[p.system].color }, g, `×${n}`);
    }
    el('text', { x: ip.x, y: ip.y + r + (p.type === 'collector' ? 40 : 0) + 4 * px, 'font-size': font, 'text-anchor': 'middle', 'dominant-baseline': 'hanging',
      class: 'lbl', 'stroke-width': 3 * px }, g, p.name);
    el('title', {}, g, pointTooltip(p));
  }
}

function pointTooltip(p) {
  if (p.type === 'fixture') {
    const sys = [p.cold && 'ХВС', p.hot && 'ГВС', p.drain && 'слив'].filter(Boolean).join(', ');
    const dd = p.drain && +p.drainDiameter > 0 ? `, Ø слива ${p.drainDiameter}` : '';
    return `${p.name}: ${sys}\nвода h=${p.waterHeight} мм, слив h=${p.drainHeight} мм${dd}`;
  }
  return `${p.name}, h=${p.height} мм`;
}
