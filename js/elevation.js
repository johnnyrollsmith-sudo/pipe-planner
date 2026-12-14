// Развертка стен: вид на каждую стену спереди (по горизонтали — вдоль стены, по вертикали — от пола).

import { SYSTEMS } from './model.js';
import { el } from './render.js';
import { projectOnSegment, segmentIntersection, wallA, wallB, wallLength, dist } from './geometry.js';

/** Откуда смотрим на стену (n — нормаль в сторону зрителя, ось Y плана направлена вниз). */
function sideName(n) {
  if (n.y > 0.7) return 'снизу по плану';
  if (n.y < -0.7) return 'сверху по плану';
  if (n.x > 0.7) return 'справа по плану';
  if (n.x < -0.7) return 'слева по плану';
  return 'под углом';
}

/**
 * Данные развертки по каждой стене, на которой есть трубы или точки подключения.
 * u — расстояние вдоль стены от левого (для зрителя) угла, h — высота от пола, мм.
 */
export function elevationData(project, plan) {
  const out = [];
  const base = plan.graph.base;
  project.walls.forEach((w, idx) => {
    const L = wallLength(w);
    if (L < 1) return;
    const A = wallA(w), B = wallB(w);
    const dir = { x: (B.x - A.x) / L, y: (B.y - A.y) / L };
    const left = { x: -dir.y, y: dir.x };
    const onWall = (P, tol = 1) => projectOnSegment(P, A, B).dist <= tol;
    const baseOnWall = (id) => { const e = base.edges.get(id); return e && onWall(base.nodes.get(e.a)) && onWall(base.nodes.get(e.b)); };

    // у стены две стороны — у каждой своя развертка
    for (const sigma of [1, -1]) {
      const n = { x: left.x * sigma, y: left.y * sigma };   // нормаль в сторону зрителя
      const facing = (v) => v.x * n.x + v.y * n.y > 0.5;
      const right = { x: n.y, y: -n.x };                     // правая рука зрителя, смотрящего на стену
      const uB = L * (dir.x * right.x + dir.y * right.y);
      const u0 = Math.min(0, uB);
      const U = (P) => (P.x - A.x) * right.x + (P.y - A.y) * right.y - u0;

      // точки на этой стороне этой стены (нормаль перпендикулярна стене и смотрит на зрителя)
      const pts = project.points.filter((p) => onWall(p, 50) && Math.abs(p.nx * dir.x + p.ny * dir.y) < 0.2
        && facing({ x: p.nx, y: p.ny }));
      // узел графа сторон лежит на этой стороне стены, если его сектор примыкает к ней с нашей стороны
      const nodeOnSide = (key) => {
        const nd = plan.graph.nodes.get(key);
        return onWall(nd) && nd.faces.some((f) => Math.abs(f.u.x * dir.y - f.u.y * dir.x) < 0.01 && facing(f.n));
      };

      const pipes = [], risers = [], fittings = [];
      for (const r of Object.values(plan.systems)) {
        for (const id of r.edges) {
          const e = plan.graph.edges.get(id);
          if (e.kind !== 'face' || !baseOnWall(e.base) || !facing(e.normal)) continue;
          const a = plan.graph.nodes.get(e.a), b = plan.graph.nodes.get(e.b);
          pipes.push({ sys: r.sys, u1: U(a), h1: r.heights.get(e.a), u2: U(b), h2: r.heights.get(e.b), d: r.edgeDiam.get(id) ?? r.diameter, strand: 0 });
        }
        // подводки от коллектора: у каждой своя «нитка»
        for (const b of r.branches || []) {
          b.edges.forEach((id, i) => {
            const e = plan.graph.edges.get(id);
            if (e.kind !== 'face' || !baseOnWall(e.base) || !facing(e.normal)) return;
            const a = plan.graph.nodes.get(b.nodes[i]), c = plan.graph.nodes.get(b.nodes[i + 1]);
            const h = r.heights.get(b.nodes[i]);
            pipes.push({ sys: r.sys, u1: U(a), h1: h, u2: U(c), h2: h, d: r.branchDiameter, strand: b.strand, to: b.point.name });
          });
        }
        for (const c of r.connections) {
          if (!pts.includes(c.point)) continue;
          const node = plan.graph.nodes.get(c.node);
          risers.push({ sys: r.sys, u: U(node), hp: c.hp, h: c.vertical ? c.h : c.hp, d: c.d, point: c.point,
            vertical: c.vertical, low: r.sys === 'sewer' && c.h < c.hp - 10, strand: c.strand || 0, outlet: !!c.outlet });
        }
        for (const f of r.fittings) {
          const show = f.kind === 'pass' ? baseOnWall(f.baseEdge) : nodeOnSide(f.node);
          if (show) fittings.push({ sys: r.sys, u: U(f), h: f.h, name: `${(f.qty || 1) > 1 ? `${f.qty} × ` : ''}${f.name}`, note: f.note, kind: f.kind, strand: f.strand || 0 });
        }
      }
      if (!pipes.length && !pts.length && !fittings.length) continue;

      const joints = [];
      project.walls.forEach((o, j) => {
        if (o === w) return;
        const r = segmentIntersection(A, B, wallA(o), wallB(o));
        let P = r ? { x: A.x + (B.x - A.x) * r.t, y: A.y + (B.y - A.y) * r.t } : null;
        if (!P) for (const e of [wallA(o), wallB(o)]) if (onWall(e)) P = e;
        // примыкающая стена видна, только если она с нашей стороны (или проходит насквозь)
        if (P) {
          const far = dist(P, wallA(o)) > dist(P, wallB(o)) ? wallA(o) : wallB(o);
          const toward = (far.x - P.x) * n.x + (far.y - P.y) * n.y;
          if (toward > 1 || segmentIntersection(A, B, wallA(o), wallB(o))?.u % 1 > 0.001) joints.push({ u: U(P), index: j + 1 });
        }
      });

      out.push({ key: `${w.id}:${sigma}`, wall: w, index: idx + 1, L, side: sideName(n), pipes, risers, fittings, joints,
        points: pts.map((p) => ({ p, u: U(p) })) });
    }
  });
  return out;
}

const PAD = { l: 78, r: 76, t: 28, b: 78 }; // поля: слева шкала и размер, справа — размеры от пола до труб

/**
 * Высота листа развертки, мм: заданная в настройках или (0) авто — до самого высокого
 * выхода с запасом, чтобы рабочая зона у пола не терялась на высокой стене.
 */
export function elevationHeight(data, project) {
  const set = +project.settings.ceilingHeight;
  if (set > 0) return { H: set, cropped: false };
  let top = 0;
  for (const d of data) {
    for (const r of d.risers) top = Math.max(top, r.h);
    for (const p of d.pipes) top = Math.max(top, p.h1, p.h2);
  }
  return { H: Math.max(1000, Math.ceil((top + 400) / 100) * 100), cropped: true };
}

/** Рисует одну стену; возвращает <svg>. sc — пикселей на мм, view — результат elevationHeight. */
export function elevationSvg(d, project, sc, view) {
  const s = project.settings;
  const { H, cropped } = view;
  const W = PAD.l + PAD.r + d.L * sc, HH = PAD.t + PAD.b + H * sc;
  const svg = el('svg', { width: W, height: HH, viewBox: `0 0 ${W} ${HH}`, xmlns: 'http://www.w3.org/2000/svg',
    'font-family': 'system-ui, sans-serif', 'font-size': 11 });
  const X = (u) => PAD.l + u * sc, Y = (h) => PAD.t + (H - h) * sc;

  // Стена, пол, шкала высот
  el('rect', { x: X(0), y: Y(H), width: d.L * sc, height: H * sc, fill: '#f4f5f7', stroke: '#9aa5b1' }, svg);
  if (cropped) { // стена выше — показываем обрыв
    el('rect', { x: X(0) - 1, y: Y(H) - 1, width: d.L * sc + 2, height: 3, fill: '#fff' }, svg);
    el('line', { x1: X(0), y1: Y(H), x2: X(d.L), y2: Y(H), stroke: '#9aa5b1', 'stroke-dasharray': '10 3 2 3' }, svg);
  }
  el('line', { x1: X(0) - 8, y1: Y(0), x2: X(d.L) + 8, y2: Y(0), stroke: '#1f2933', 'stroke-width': 2 }, svg);
  for (let h = 0; h <= H; h += H > 1500 ? 500 : 250) {
    el('line', { x1: X(0) - 5, y1: Y(h), x2: X(0), y2: Y(h), stroke: '#6b7785' }, svg);
    el('text', { x: X(0) - 8, y: Y(h), 'text-anchor': 'end', 'dominant-baseline': 'central', fill: '#6b7785' }, svg, h);
  }

  // Примыкающие стены
  for (const j of d.joints) {
    el('line', { x1: X(j.u), y1: Y(H), x2: X(j.u), y2: Y(0), stroke: '#9aa5b1', 'stroke-dasharray': '6 4' }, svg);
    el('text', { x: X(j.u), y: Y(H) - 6, 'text-anchor': j.u < 1 ? 'start' : j.u > d.L - 1 ? 'end' : 'middle',
      fill: '#6b7785' }, svg, `Ст.${j.index}`);
  }

  // если ХВС и ГВС на одной высоте (рядом в глубину стены) — на развертке слегка разносим их по вертикали
  const sameWater = Math.abs(+s.hotRouteHeight - +s.waterRouteHeight) < 1;
  const vy = sameWater ? Math.max(s.waterDiameter * sc, 3) * 0.9 : 0;
  const dy = { cold: vy, hot: -vy, sewer: 0 };      // пиксели (вверх — минус)
  // подъёмы воды отодвигаем от подъёма канализации, чтобы толстая труба их не закрывала
  const sewerW = Math.max(0, ...d.risers.filter((r) => r.sys === 'sewer').map((r) => r.d * sc));
  const side = Math.max(7, sewerW / 2 + (s.waterDiameter * sc) / 2 + 3);
  const dx = { cold: side, hot: -side, sewer: 0 };  // горячая слева, холодная справа
  // подводки от коллектора идут параллельно — на развертке рисуем их «этажами» над подачей
  const branchD = Math.max(+s.branchDiameter || 16, 1);
  const stack = Math.max(branchD * sc * 1.6, 4);
  const sy = (o) => dy[o.sys] - (o.strand || 0) * stack;
  // разносим подъёмы в стороны, только если в том же месте есть подъём другой системы — иначе подъём
  // стоит ровно на конце трубы (раньше смещение давало разрыв между трубой и подъёмом)
  const crowded = (o) => d.risers.some((q) => q !== o && q.sys !== o.sys && q.vertical && visible(q.sys)
    && Math.abs(q.u - o.u) * sc < side + 2);
  const sx = (o) => (crowded(o) ? dx[o.sys] : 0) + (o.outlet ? (o.strand || 0) * 5 * Math.sign(dx[o.sys] || 1) : 0);
  const visible = (sys) => s.show[sys];
  const widthPx = (dm) => Math.max(dm * sc, 1.5);

  // Трубы
  for (const p of d.pipes) {
    if (!visible(p.sys)) continue;
    const line = el('line', { x1: X(p.u1), y1: Y(p.h1) + sy(p), x2: X(p.u2), y2: Y(p.h2) + sy(p),
      stroke: SYSTEMS[p.sys].color, 'stroke-width': widthPx(p.d), 'stroke-linecap': 'round' }, svg);
    el('title', {}, line, `${SYSTEMS[p.sys].title} Ø${p.d}${p.to ? ` (подводка к «${p.to}»)` : ''}: ${Math.round(Math.abs(p.u2 - p.u1))} мм, h ${Math.round(p.h1)}→${Math.round(p.h2)} мм`);
  }

  // Подъёмы к приборам и выходы
  const tops = new Map(), outs = [];
  for (const r of d.risers) {
    if (!visible(r.sys)) continue;
    const color = SYSTEMS[r.sys].color;
    const x = X(r.u) + sx(r);
    if (x !== X(r.u)) {
      // подъём отодвинут от соседнего — соединяем его с трубой коротким горизонтальным участком
      el('line', { x1: X(r.u), y1: Y(r.hp) + sy(r), x2: x, y2: Y(r.hp) + sy(r), stroke: color,
        'stroke-width': widthPx(r.d), 'stroke-linecap': 'round' }, svg);
    }
    if (r.vertical) {
      el('line', { x1: x, y1: Y(r.hp) + sy(r), x2: x, y2: Y(r.h), stroke: color, 'stroke-width': widthPx(r.d), 'stroke-linecap': 'round' }, svg);
    }
    const yo = r.vertical ? Y(r.h) : Y(r.h) + sy(r);
    const rad = Math.max(widthPx(r.d) / 2 + 2, 4);
    const c = el('circle', { cx: x, cy: yo, r: rad, fill: r.low ? '#fde68a' : '#fff', stroke: color, 'stroke-width': 2 }, svg);
    el('title', {}, c, `${r.point.name}: ${SYSTEMS[r.sys].title} Ø${r.d}, выход h=${Math.round(r.h)} мм${r.low ? ' — слив ниже трубы!' : ''}`);
    // у канализации без подъёма высоту и так показывает фитинг (h…)
    // при включённых размерах высоту выхода прибора показывает размер от пола (ниже), подпись не нужна
    const dimmed = s.showDims && r.point.type === 'fixture' && !r.outlet;
    if (s.showHeights && !dimmed && !r.outlet && (r.sys !== 'sewer' || r.vertical)) {
      // ГВС — слева, ХВС — справа, КАН — справа ниже выхода: подписи не налезают друг на друга
      const lx = r.sys === 'hot' ? x - 8 : r.sys === 'cold' ? x + 8 : x + Math.max(widthPx(r.d) / 2 + 4, 8);
      const ly = r.sys === 'sewer' ? yo + 12 : yo;
      el('text', { x: lx, y: ly, 'text-anchor': r.sys === 'hot' ? 'end' : 'start',
        'dominant-baseline': 'central', fill: color, 'font-size': 10 }, svg, Math.round(r.h));
    }
    tops.set(r.point.id, Math.min(tops.get(r.point.id) ?? Infinity, yo - rad));
    outs.push({ r, x, y: yo, rad });
  }

  // Размеры от пола до точек подключения приборов: у каждого прибора — столбик размеров слева от его подъёмов.
  // Ниже — ближе к прибору, выше — дальше: выносные линии верхних проходят над нижними размерами.
  if (s.showDims) {
    const C = '#374151';
    const byPoint = new Map();
    for (const o of outs) {
      if (o.r.point.type !== 'fixture' || o.r.outlet) continue;
      if (!byPoint.has(o.r.point.id)) byPoint.set(o.r.point.id, []);
      byPoint.get(o.r.point.id).push(o);
    }
    for (const group of byPoint.values()) {
      const left = Math.min(...group.map((o) => o.x - o.rad));
      const levels = [];
      for (const o of group.sort((a, b) => a.r.h - b.r.h)) {
        const same = levels.find((l) => Math.abs(l.h - o.r.h) < 1);
        if (same) { same.items.push(o); continue; }
        levels.push({ h: o.r.h, y: o.y, items: [o] });
      }
      levels.forEach((l, i) => {
        const cx = left - 7 - i * 13;
        const sys = new Set(l.items.map((o) => o.r.sys));
        const color = sys.size === 1 ? SYSTEMS[[...sys][0]].color : C;
        const from = Math.min(...l.items.map((o) => o.x - o.rad));
        el('line', { x1: from - 1, y1: l.y, x2: cx - 4, y2: l.y, stroke: C, 'stroke-width': 0.7 }, svg);   // выносная
        el('line', { x1: cx, y1: Y(0) + 3, x2: cx, y2: l.y - 3, stroke: C, 'stroke-width': 0.8 }, svg);  // размерная
        for (const y of [Y(0), l.y]) el('line', { x1: cx - 3, y1: y + 3, x2: cx + 3, y2: y - 3, stroke: C, 'stroke-width': 1.6 }, svg);
        const my = (Y(0) + l.y) / 2;
        const t = el('text', { x: cx - 3, y: my, 'text-anchor': 'middle', transform: `rotate(-90 ${cx - 3} ${my})`,
          fill: color, 'font-size': 10, stroke: '#fff', 'stroke-width': 3, 'paint-order': 'stroke', 'stroke-linejoin': 'round' },
        svg, Math.round(l.h)); // белая подложка — число читается поверх труб
        el('title', {}, t, `«${l.items[0].r.point.name}»: от пола до точки подключения `
          + `${[...sys].map((x) => SYSTEMS[x].label).join(', ')} — ${Math.round(l.h)} мм`);
      });
    }
  }

  // Фитинги
  for (const f of d.fittings) {
    if (!visible(f.sys)) continue;
    const x = X(f.u), y = Y(f.h) + sy(f);
    const m = f.kind === 'pass'
      ? el('path', { d: `M${x} ${y - 6}L${x + 6} ${y}L${x} ${y + 6}L${x - 6} ${y}Z` }, svg)
      : f.kind === 'elbow' || f.kind === 'uturn'
      ? el('rect', { x: x - 3.5, y: y - 3.5, width: 7, height: 7 }, svg)
      : el('circle', { cx: x, cy: y, r: 4 }, svg);
    m.setAttribute('fill', f.kind === 'custom' ? '#f59e0b' : f.kind === 'pass' ? SYSTEMS[f.sys].color : '#fff');
    m.setAttribute('stroke', f.kind === 'pass' ? '#fff' : SYSTEMS[f.sys].color);
    m.setAttribute('stroke-width', 1.5);
    el('title', {}, m, `${SYSTEMS[f.sys].label}: ${f.name}${f.note ? `\n${f.note}` : ''}\nh = ${Math.round(f.h)} мм`);
    if (s.showHeights && f.sys === 'sewer' && f.kind !== 'pass') {
      el('text', { x: x + 6, y: y + 12, fill: SYSTEMS.sewer.color, 'font-size': 10 }, svg, `h${Math.round(f.h)}`);
    }
  }

  // Подписи приборов
  for (const { p, u } of d.points) {
    const y = (tops.get(p.id) ?? Y(0)) - 8;
    el('text', { x: X(u), y, 'text-anchor': 'middle', 'font-weight': 600, fill: '#1f2933' }, svg, p.name);
  }
  // Размеры от пола до осей труб — как на чертеже: выносная линия от конца трубы, размерная от пола, засечки.
  // Справа — каждая система у правого конца своей трубы; слева — канализация у левого конца, если она с уклоном.
  if (s.showDims) {
    const C = '#374151';
    const dims = { R: [], L: [] };
    for (const sys of Object.keys(SYSTEMS)) {
      if (!visible(sys)) continue;
      const ends = d.pipes.filter((p) => p.sys === sys && !p.strand)
        .flatMap((p) => [{ u: p.u1, h: p.h1, p }, { u: p.u2, h: p.h2, p }]);
      if (!ends.length) continue;
      const r = ends.reduce((a, b) => (b.u > a.u ? b : a)), l = ends.reduce((a, b) => (b.u < a.u ? b : a));
      dims.R.push({ sys, u: r.u, h: r.h, y: Y(r.h) + sy(r.p) });
      if (Math.abs(l.h - r.h) > 5) dims.L.push({ sys, u: l.u, h: l.h, y: Y(l.h) + sy(l.p) });
    }
    for (const sideKey of ['R', 'L']) {
      // выше — ближе к стене, а число — над концом размерной линии: тогда выносные линии нижних труб
      // не пересекают числа и размерные линии верхних
      const list = dims[sideKey].sort((a, b) => b.h - a.h)
        .filter((x, i, a) => i === 0 || Math.round(x.h) !== Math.round(a[i - 1].h));  // одинаковые высоты — один размер
      const sg = sideKey === 'R' ? 1 : -1;
      const edge = sideKey === 'R' ? X(d.L) : X(0) - 34;     // слева — за шкалой высот
      list.forEach((m, i) => {
        const cx = edge + sg * (14 + i * 15);
        const color = SYSTEMS[m.sys].color;
        // выносные: от трубы и от пола
        el('line', { x1: sideKey === 'R' ? X(m.u) + 4 : X(0) - 3, y1: m.y, x2: cx + sg * 4, y2: m.y, stroke: C, 'stroke-width': 0.7,
          'stroke-dasharray': sideKey === 'R' && X(m.u) < X(d.L) - 2 ? '3 2' : null }, svg);
        el('line', { x1: sideKey === 'R' ? X(d.L) : X(0) - 3, y1: Y(0), x2: cx + sg * 4, y2: Y(0), stroke: C, 'stroke-width': 0.7 }, svg);
        // размерная линия с засечками под 45°
        el('line', { x1: cx, y1: Y(0) + 3, x2: cx, y2: m.y - 3, stroke: C, 'stroke-width': 0.8 }, svg);
        for (const y of [Y(0), m.y]) el('line', { x1: cx - 3, y1: y + 3, x2: cx + 3, y2: y - 3, stroke: C, 'stroke-width': 1.6 }, svg);
        const ty = m.y - 5;
        const t = el('text', { x: cx - 3, y: ty, 'text-anchor': 'start', transform: `rotate(-90 ${cx - 3} ${ty})`,
          fill: color, 'font-size': 10 }, svg, Math.round(m.h));
        el('title', {}, t, `${SYSTEMS[m.sys].title}: от пола до оси трубы ${Math.round(m.h)} мм`);
      });
    }
  }

  // Привязочные размеры от левого угла
  const marks = [0, d.L, ...d.risers.map((r) => r.u), ...d.fittings.map((f) => f.u), ...d.joints.map((j) => j.u)]
    .map((u) => Math.round(u)).sort((a, b) => a - b)
    .filter((u, i, a) => i === 0 || u - a[i - 1] > 5);
  const yd = Y(0) + 10;
  el('line', { x1: X(0), y1: yd, x2: X(d.L), y2: yd, stroke: '#6b7785' }, svg);
  let lastX = -Infinity;
  for (const u of marks) {
    el('line', { x1: X(u), y1: yd - 4, x2: X(u), y2: yd + 4, stroke: '#6b7785' }, svg);
    if (X(u) - lastX < 12 && u !== Math.round(d.L)) continue; // не налезаем на соседнюю подпись
    lastX = X(u);
    el('text', { x: X(u), y: yd + 7, transform: `rotate(-90 ${X(u)} ${yd + 7})`, 'text-anchor': 'end',
      'dominant-baseline': 'central', fill: '#1f2933', 'font-size': 10 }, svg, u);
  }
  return svg;
}

/** Масштаб для всех стен один: самая длинная стена занимает доступную ширину. */
export function elevationScale(data, width) {
  const maxL = Math.max(...data.map((d) => d.L), 1);
  return Math.min(0.5, Math.max(0.03, (width - PAD.l - PAD.r) / maxL));
}

/** Собирает все развертки в один SVG (для выгрузки). */
export function elevationsExport(data, project, sc) {
  const gap = 36;
  const view = elevationHeight(data, project);
  const parts = data.map((d) => ({ d, svg: elevationSvg(d, project, sc, view) }));
  const W = Math.max(...parts.map((p) => +p.svg.getAttribute('width')));
  const H = parts.reduce((s, p) => s + +p.svg.getAttribute('height') + gap, 0);
  const root = el('svg', { xmlns: 'http://www.w3.org/2000/svg', width: W, height: H, viewBox: `0 0 ${W} ${H}`,
    'font-family': 'system-ui, sans-serif' });
  el('rect', { width: W, height: H, fill: '#fff' }, root);
  let y = 0;
  for (const { d, svg } of parts) {
    el('text', { x: 8, y: y + 20, 'font-size': 14, 'font-weight': 600 }, root, `Стена ${d.index} · ${Math.round(d.L)} мм · сторона, видимая ${d.side}`);
    svg.setAttribute('y', y + gap - 8);
    root.appendChild(svg);
    y += +svg.getAttribute('height') + gap;
  }
  return root;
}
