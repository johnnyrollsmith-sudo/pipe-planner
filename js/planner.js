// Расчёт разводки: трассы, высоты, диаметры, фитинги, раскрой, спецификация, предупреждения.

import { buildSideGraph, edgeNormal } from './graph.js';
import { steinerTree } from './router.js';
import { SYSTEMS, slopeFor } from './model.js';
import { material, sizesOf, fittingName } from './materials.js';
import { deepSystems, layerGap } from './inwall.js';
import { dot3, projectOnSegment } from './geometry.js';

const H_TOL = 10;        // мм: разница высот, которую считаем нулевой
const ANG_TOL = 0.035;   // ~2° в косинусах

function terminalsOf(project, sys) {
  const sources = [], targets = [];
  for (const p of project.points) {
    if (sys === 'sewer') {
      if (p.type === 'outlet') sources.push({ p, h: +p.height, role: 'source' });
      else if (p.type === 'fixture' && p.drain) targets.push({ p, h: +p.drainHeight, role: 'target' });
    } else {
      if (p.type === 'source' && p.system === sys) sources.push({ p, h: +p.height, role: 'source' });
      else if (p.type === 'fixture' && p[sys]) targets.push({ p, h: +p.waterHeight, role: 'target' });
    }
  }
  return { sources, targets };
}

const turnName = (sewer, turn) => {
  const r = Math.round(turn);
  if (Math.abs(turn - 90) < 2) return sewer ? 'Отвод 87°' : 'Уголок 90°';
  if (Math.abs(turn - 45) < 2) return sewer ? 'Отвод 45°' : 'Уголок 45°';
  return `Отвод ${r}°`;
};

/**
 * Классификация узла по направлениям выходящих из него труб (3D-векторы).
 * Возвращает {kind, name, pair?, branch?} или null для прямого прохода.
 */
export function classifyNode(dirs, sewer) {
  const n = dirs.length;
  if (n < 2) return null;
  if (n === 2) {
    const turn = 180 - Math.acos(Math.max(-1, Math.min(1, dot3(dirs[0], dirs[1])))) * 180 / Math.PI;
    if (turn < 2) return null;
    // канализация, по направлению стока: с вертикали на горизонталь и горизонтальный поворот — двумя
    // отводами по 45°, с горизонтали вниз, в вертикаль, — одним отводом 87°
    if (sewer && Math.abs(turn - 90) < 2 && !dirs.some((v) => v.z < -0.99)) {
      return { kind: 'elbow', name: 'Отвод 45°', qty: 2, note: dirs.some((v) => v.z > 0.99)
        ? 'переход с вертикали на горизонталь — 2 отвода по 45°' : 'горизонтальный поворот — 2 отвода по 45°' };
    }
    if (turn > 178) {
      return { kind: 'uturn', name: sewer ? 'Обход торца стены (4 отвода 45°)' : 'Обход торца стены (2 уголка 90°)' };
    }
    return { kind: 'elbow', name: turnName(sewer, turn) };
  }
  if (n === 3) {
    for (let i = 0; i < 3; i++) {
      for (let j = i + 1; j < 3; j++) {
        if (dot3(dirs[i], dirs[j]) < -1 + ANG_TOL) {
          const k = 3 - i - j;
          const c = dot3(dirs[k], dirs[i]);
          if (Math.abs(c) < ANG_TOL) {
            // канализация: вертикальный подвод в горизонтальную трубу — косой тройник 45° и отвод 45°
            const horizMain = Math.abs(dirs[i].z) < 0.01 && Math.abs(dirs[j].z) < 0.01;
            if (sewer && horizMain && Math.abs(dirs[k].z) > 0.99) {
              return { kind: 'tee', name: 'Тройник 45° (косой)', pair: [i, j], branch: k, extra: 'Отвод 45°',
                note: 'вертикальный подвод — косой тройник 45° + отвод 45°' };
            }
            return { kind: 'tee', name: sewer ? 'Тройник 87°' : 'Тройник 90°', pair: [i, j], branch: k };
          }
          const ang = Math.round(Math.acos(Math.abs(c)) * 180 / Math.PI);
          return { kind: 'tee', name: `Тройник ${ang}° (косой)`, pair: [i, j], branch: k };
        }
      }
    }
    const perp = Math.abs(dot3(dirs[0], dirs[1])) < ANG_TOL && Math.abs(dot3(dirs[0], dirs[2])) < ANG_TOL
      && Math.abs(dot3(dirs[1], dirs[2])) < ANG_TOL;
    if (perp) return { kind: 'tee3d', name: 'Тройник угловой (3 перпендикулярных выхода)' };
    return { kind: 'custom', name: 'Нестандартный узел на 3 выхода' };
  }
  if (n === 4) {
    const pairs = [];
    const used = new Set();
    for (let i = 0; i < 4; i++) {
      for (let j = i + 1; j < 4; j++) {
        if (!used.has(i) && !used.has(j) && dot3(dirs[i], dirs[j]) < -1 + ANG_TOL) { pairs.push([i, j]); used.add(i); used.add(j); }
      }
    }
    if (pairs.length === 2 && Math.abs(dot3(dirs[pairs[0][0]], dirs[pairs[1][0]])) < ANG_TOL) {
      return { kind: 'cross', name: sewer ? 'Крестовина 87°' : 'Крестовина' };
    }
  }
  return { kind: 'custom', name: `Нестандартный узел на ${n} выхода — разнесите отводы` };
}

const reducerName = (from, to) => `Переход ${from}→${to}`;

/**
 * Размер фитинга по диаметрам его выходов (ports — в том же порядке, что dirs).
 * Тройник с меньшим отводом — редукционный («110×50»); если соосные выходы разные —
 * тройник по большему и переход на меньшую сторону.
 * @returns {{name:string, reducers:string[]}}
 */
export function sizeFitting(c, ports) {
  const max = Math.max(...ports), min = Math.min(...ports);
  if (max === min) return { name: `${c.name} Ø${max}`, reducers: [] };
  const reducers = [];
  if (c.kind === 'tee') {
    const [i, j] = c.pair, k = c.branch;
    const main = Math.max(ports[i], ports[j]);
    const body = Math.max(main, ports[k]);
    for (const idx of [i, j]) if (ports[idx] < body) reducers.push(reducerName(body, ports[idx]));
    const name = ports[k] < main ? `${c.name} Ø${main}×${ports[k]}` : `${c.name} Ø${body}`;
    return { name, reducers };
  }
  for (const d of ports) if (d < max) reducers.push(reducerName(max, d));
  return { name: `${c.name} Ø${max}`, reducers };
}

const NO_EDITS = { manual: new Set(), blocked: new Set(), anchors: [] };

/**
 * Система целиком. Без коллектора — тройниковая схема (одно дерево от ввода ко всем приборам).
 * С коллектором (только ХВС/ГВС) — подающая труба от ввода к коллекторам (дерево)
 * и отдельная труба от коллектора к каждому прибору.
 */
function planSystem(project, graph, sys, edits = NO_EDITS) {
  const { sources, targets } = terminalsOf(project, sys);
  const collectors = sys === 'sewer' ? [] : project.points
    .filter((p) => p.type === 'collector' && p.system === sys).map((p) => ({ p, h: +p.height, role: 'target' }));
  if (!collectors.length) return planTree(project, graph, sys, sources, targets, edits);
  // ручные участки в коллекторной схеме — предпочтительные коридоры, но не обязательные точки
  const soft = { manual: edits.manual, blocked: edits.blocked, anchors: [], sections: edits.sections };
  const res = planTree(project, graph, sys, sources, collectors, soft);
  res.warnings = res.warnings.map((w) => w.replace('приборы не подключены', 'коллектор не подключён к подаче'));
  addBranches(res, project, graph, sys, collectors, targets, soft);
  return res;
}

function planTree(project, graph, sys, sources, targets, edits = NO_EDITS) {
  const s = project.settings;
  const sewer = sys === 'sewer';
  const baseD = sewer ? +s.sewerDiameter : +s.waterDiameter;
  const res = {
    sys, diameter: baseD, edges: new Set(), nodes: new Set(), edgeDiam: new Map(), fittings: [], endFittings: [],
    runs: [], verticals: [], heights: new Map(), connections: [], horizLen: 0, vertLen: 0, warnings: [], branches: [],
    usedSections: new Set(),
  };
  const label = SYSTEMS[sys].title;
  if (!targets.length) return res;
  if (!sources.length) {
    res.warnings.push(`${label}: не задан ${sewer ? 'выпуск в стояк' : 'ввод'} — приборы не подключены.`);
    return res;
  }
  const at = (t) => graph.terminalNode.get(t.p.id);
  const srcs = sources.filter(at), tgts = targets.filter(at);
  // концы ручных участков — обязательные точки трассы
  const tree = steinerTree(graph, srcs.map(at), [...tgts.map(at), ...edits.anchors], +s.turnPenalty || 0, edits);
  res.edges = tree.treeEdges;
  res.nodes = tree.treeNodes;
  const unreach = new Set(tree.unreachable);
  if (edits.anchors.some((k) => unreach.has(k))) {
    res.warnings.push(`${label}: ручной участок трассы не связан с ${sewer ? 'выпуском' : 'вводом'} (мешает запрет или нет стен).`);
  }
  for (const t of tgts) {
    if (unreach.has(at(t))) res.warnings.push(`${label}: «${t.p.name}» недостижим по стенам — нет связи стен с вводом или мешает запрет.`);
  }
  const live = (t) => res.nodes.has(at(t)) && !unreach.has(at(t));

  // Смежность внутри дерева
  const tadj = new Map([...res.nodes].map((k) => [k, []]));
  for (const id of res.edges) {
    const e = graph.edges.get(id);
    tadj.get(e.a).push({ to: e.b, len: e.len, edge: id });
    tadj.get(e.b).push({ to: e.a, len: e.len, edge: id });
    res.horizLen += e.len;
  }

  // Обход от вводов/стояков: порядок и родители (направление потока для канализации)
  const order = [], parent = new Map(), visited = new Set();
  for (const t of srcs) {
    const k = at(t);
    if (res.nodes.has(k) && !visited.has(k)) { visited.add(k); order.push(k); }
  }
  for (let i = 0; i < order.length; i++) {
    for (const n of tadj.get(order[i])) {
      if (!visited.has(n.to)) { visited.add(n.to); parent.set(n.to, { from: order[i], edge: n.edge }); order.push(n.to); }
    }
  }

  // Диаметры участков. «Вверх по дереву» (к вводу/стояку) труба не тоньше, чем дальше от него:
  // канализация — не меньше Ø слива приборов выше по течению; водопровод — не меньше участков дальше от ввода.
  // upD — что требуется от участка со стороны дальних концов (у водопровода общий Ø не требование:
  // концевой отвод к прибору можно сделать тоньше).
  const portD = (t) => (sewer && t.role === 'target' && +t.p.drainDiameter > 0 ? +t.p.drainDiameter : baseD);
  const upD = new Map(order.map((k) => [k, sewer ? baseD : 0]));
  if (sewer) for (const t of tgts) if (live(t)) upD.set(at(t), Math.max(upD.get(at(t)), portD(t)));
  // Ручные параметры участков: диаметр (и уклон у канализации), привязаны к оси стены
  const secOf = (id) => { const e = graph.edges.get(id); return e.kind === 'face' ? edits.sections?.get(e.base) : null; };
  const small = new Map();
  for (let i = order.length - 1; i > 0; i--) {
    const k = order[i], p = parent.get(k);
    const sec = secOf(p.edge);
    let dm = Math.max(baseD, upD.get(k));
    if (sec?.diameter) {
      if (+sec.diameter < upD.get(k)) small.set(sec, Math.max(small.get(sec) || 0, upD.get(k)));
      dm = +sec.diameter; // увеличение тянется к вводу/стояку, уменьшение — только здесь
    }
    if (sec) res.usedSections.add(sec);
    res.edgeDiam.set(p.edge, dm);
    upD.set(p.from, Math.max(upD.get(p.from), dm));
  }
  for (const [sec, need] of small) {
    res.warnings.push(`${label}: участок (${Math.round(sec.x1)}; ${Math.round(sec.y1)})–(${Math.round(sec.x2)}; ${Math.round(sec.y2)}) `
      + `задан Ø${sec.diameter}, а ${sewer ? 'приборам выше по течению' : 'трубам дальше от ввода'} нужен Ø${need}.`);
  }
  const edgeD = (id) => res.edgeDiam.get(id) ?? baseD;

  // Высоты оси трубы в узлах
  if (sewer) {
    const queue = [];
    for (const t of srcs) {
      const k = at(t);
      if (!res.nodes.has(k)) continue;
      if (!res.heights.has(k) || t.h < res.heights.get(k)) res.heights.set(k, t.h);
      queue.push(k);
    }
    while (queue.length) {
      const k = queue.shift();
      for (const { to, len, edge } of tadj.get(k)) {
        const sec = secOf(edge);
        const slope = sec?.slope !== undefined && sec?.slope !== null && sec?.slope !== '' ? +sec.slope : slopeFor(s, edgeD(edge));
        const h = res.heights.get(k) + slope / 100 * len;
        if (h < (res.heights.get(to) ?? Infinity) - 1e-6) { res.heights.set(to, h); queue.push(to); }
      }
    }
  } else {
    const h = sys === 'hot' ? +s.hotRouteHeight : +s.waterRouteHeight;
    for (const k of res.nodes) res.heights.set(k, h);
  }

  // Подключения точек: вертикальный подъём/опуск или выход перпендикулярно стене
  const termDirs = new Map();
  for (const t of [...srcs, ...tgts]) {
    if (!live(t)) continue;
    const k = at(t);
    const hp = res.heights.get(k);
    const dh = t.h - hp;
    // ввод/стояк принимает трубу того диаметра, что к нему подходит
    const incident = tadj.get(k).map((n) => edgeD(n.edge));
    const d = t.role === 'source' ? Math.max(baseD, ...incident)
      : sewer || !incident.length ? portD(t)
        : Math.min(...incident); // водопровод: выход к прибору — по диаметру подходящей трубы
    const normal = { x: t.p.nx, y: t.p.ny, z: 0 };
    let dir = normal, vertical = 0;
    if (sewer && t.role === 'target' && dh < -H_TOL) {
      res.warnings.push(`${label}: слив «${t.p.name}» на ${t.h} мм ниже трубы (${Math.round(hp)} мм) на ${Math.round(-dh)} мм — `
        + 'поднимите прибор (подиум), сократите трассу или уменьшите уклон.');
    } else if (Math.abs(dh) > H_TOL) {
      dir = { x: 0, y: 0, z: Math.sign(dh) };
      vertical = Math.abs(dh);
    }
    res.vertLen += vertical;
    if (vertical) res.verticals.push({ name: t.p.name, len: vertical, d });
    if (!termDirs.has(k)) termDirs.set(k, []);
    termDirs.get(k).push({ dir, t, d });
    res.connections.push({ node: k, point: t.p, vertical, hp, h: t.h, d });

    let endName;
    if (t.p.type === 'outlet') endName = `Подключение к стояку (${incident.length > 1 ? 'крестовина' : 'тройник'} стояка)`;
    else if (t.p.type === 'collector') endName = 'Подключение коллектора к подаче (переходник)';
    else if (t.p.type === 'source') endName = 'Подключение к вводу (муфта комбинированная)';
    else if (sewer) endName = vertical ? 'Отвод 87° выхода к прибору' : 'Манжета подключения прибора';
    else endName = vertical ? 'Водорозетка (настенный уголок)' : 'Муфта комбинированная (выход из стены)';
    res.endFittings.push({ name: `${endName} Ø${d}`, point: t.p.name });
  }

  // Фитинги в узлах
  const isBreak = new Set();
  for (const k of res.nodes) {
    const node = graph.nodes.get(k);
    // трубу принимает тройник стояка (он посчитан отдельно): своего фитинга в этом узле нет
    if (termDirs.get(k)?.length === 1 && termDirs.get(k)[0].t.p.type === 'outlet') { isBreak.add(k); continue; }
    const dirs = [], labels = [], ports = [];
    for (const { to, edge } of tadj.get(k)) {
      const e = graph.edges.get(edge);
      if (e.kind === 'pass') { // сквозь стену — перпендикулярно её поверхности
        const sg = e.a === k ? 1 : -1;
        dirs.push({ x: e.dir.x * sg, y: e.dir.y * sg, z: 0 });
      } else {
        const o = graph.nodes.get(to);
        const l = Math.hypot(o.x - node.x, o.y - node.y);
        dirs.push({ x: (o.x - node.x) / l, y: (o.y - node.y) / l, z: 0 });
      }
      labels.push(null);
      ports.push(edgeD(edge));
    }
    for (const { dir, t, d } of termDirs.get(k) || []) { dirs.push(dir); labels.push(t.p.name); ports.push(d); }
    const c = classifyNode(dirs, sewer);
    if (c || termDirs.has(k) || tadj.get(k).length !== 2) isBreak.add(k);
    if (dirs.length === 1 && !termDirs.has(k)) {
      // тупик (обычно конец ручного участка, к которому ничего не подключено)
      res.fittings.push({ node: k, x: node.x, y: node.y, h: res.heights.get(k), kind: 'cap', name: `Заглушка Ø${ports[0]}`,
        reducers: [], note: 'тупиковый конец трассы' });
      res.warnings.push(`${label}: тупиковый конец трассы в точке (${node.x}; ${node.y}) — поставлена заглушка.`);
      continue;
    }
    if (!c) {
      // прямой проход со сменой диаметра — только переход
      if (ports.length === 2 && ports[0] !== ports[1]) {
        const r = reducerName(Math.max(...ports), Math.min(...ports));
        res.fittings.push({ node: k, x: node.x, y: node.y, h: res.heights.get(k), kind: 'reducer', name: r, reducers: [], note: '' });
        isBreak.add(k);
      }
      continue;
    }
    const sized = sizeFitting(c, ports);
    let note = labels.filter(Boolean).map((n) => `к «${n}»`).join(', ');
    if (c.kind === 'tee' && labels[c.branch]) {
      note = `отвод перпендикулярно ${dirs[c.branch].z ? 'вверх/вниз по стене' : 'из стены'} к «${labels[c.branch]}»`;
    }
    if (c.note) note = `${c.note}${note ? `; ${note}` : ''}`;
    if (sized.reducers.length) note += `${note ? '; ' : ''}+ ${sized.reducers.join(', ')}`;
    // дополнительный фитинг узла (отвод 45° к косому тройнику) — диаметра отвода
    const extras = c.extra ? [`${c.extra} Ø${ports[c.branch]}`] : [];
    if (extras.length) note += `${note ? '; ' : ''}+ ${extras.join(', ')}`;
    res.fittings.push({ node: k, x: node.x, y: node.y, h: res.heights.get(k), kind: c.kind, name: sized.name,
      qty: c.qty || 1, reducers: sized.reducers, extras, note });
    if (c.kind === 'custom') res.warnings.push(`${label}: ${c.name} в точке (${node.x}; ${node.y}).`);
  }

  // Проходы сквозь стены
  for (const id of res.edges) {
    const e = graph.edges.get(id);
    if (e.kind !== 'pass') continue;
    const node = graph.nodes.get(e.a);
    res.fittings.push({ node: e.a, other: e.b, x: node.x, y: node.y, h: res.heights.get(e.a), kind: 'pass',
      name: `Гильза (проход через стену) Ø${edgeD(id)}`, reducers: [], note: `стена ${e.len} мм`, baseEdge: e.base });
  }

  // Прямые отрезки между фитингами (раскрой); диаметр внутри отрезка постоянен
  const seen = new Set();
  for (const start of isBreak) {
    for (const first of tadj.get(start)) {
      if (seen.has(first.edge)) continue;
      let prev = start, cur = first.to, len = first.len;
      seen.add(first.edge);
      while (!isBreak.has(cur)) {
        const next = tadj.get(cur).find((n) => n.to !== prev);
        if (!next) break;
        seen.add(next.edge);
        len += next.len; prev = cur; cur = next.to;
      }
      res.runs.push({ a: start, b: cur, len, d: edgeD(first.edge) });
    }
  }
  return res;
}

/** Направление трубы из узла from по ребру (для прохода сквозь стену — перпендикулярно стене). */
function edgeDir(graph, from, edgeId) {
  const e = graph.edges.get(edgeId);
  if (e.kind === 'pass') { const sg = e.a === from ? 1 : -1; return { x: e.dir.x * sg, y: e.dir.y * sg, z: 0 }; }
  const a = graph.nodes.get(from), b = graph.nodes.get(e.a === from ? e.b : e.a);
  const l = Math.hypot(b.x - a.x, b.y - a.y);
  return { x: (b.x - a.x) / l, y: (b.y - a.y) / l, z: 0 };
}

/** Рёбра пути (из steinerTree с одной целью) по порядку от начала до узла end. */
function orderPath(graph, edgeIds, end) {
  const adj = new Map();
  for (const id of edgeIds) {
    const e = graph.edges.get(id);
    for (const [u, v] of [[e.a, e.b], [e.b, e.a]]) {
      if (!adj.has(u)) adj.set(u, []);
      adj.get(u).push({ to: v, edge: id });
    }
  }
  if (!adj.size) return { nodes: [end], edges: [] };
  const start = [...adj.keys()].find((k) => k !== end && adj.get(k).length === 1);
  const nodes = [start], edges = [];
  let prev = null, cur = start;
  while (cur !== end) {
    const next = adj.get(cur).find((n) => n.to !== prev);
    edges.push(next.edge); nodes.push(next.to); prev = cur; cur = next.to;
  }
  return { nodes, edges };
}

/** Отдельные трубы от коллектора к каждому прибору (каждая — своя «нитка», strand ≥ 1). */
function addBranches(res, project, graph, sys, collectors, targets, edits) {
  const s = project.settings;
  const label = SYSTEMS[sys].title;
  const d = +s.branchDiameter || 16;
  const h0 = sys === 'hot' ? +s.hotRouteHeight : +s.waterRouteHeight;
  const at = (t) => graph.terminalNode.get(t.p.id);
  const cols = collectors.filter(at);
  res.collectorMode = true;
  res.branchDiameter = d;
  if (!cols.length) { if (targets.length) res.warnings.push(`${label}: коллектор не стоит на стене — приборы не подключены.`); return; }
  const colAt = new Map();
  for (const c of cols) if (!colAt.has(at(c))) colAt.set(at(c), c);
  const outlets = new Map(cols.map((c) => [c.p.id, []]));
  const termDir = (t, vertical) => (vertical ? { x: 0, y: 0, z: Math.sign(t.h - h0) } : { x: t.p.nx, y: t.p.ny, z: 0 });

  let strand = 0;
  for (const t of targets) {
    const k = at(t);
    if (!k) continue;
    const tree = steinerTree(graph, [...colAt.keys()], [k], +s.turnPenalty || 0, edits);
    if (tree.unreachable.length) {
      res.warnings.push(`${label}: «${t.p.name}» недостижим от коллектора по стенам (мешает запрет или нет стен).`);
      continue;
    }
    strand += 1;
    const { nodes, edges } = orderPath(graph, tree.treeEdges, k);
    const c = colAt.get(nodes[0]);
    outlets.get(c.p.id).push(t.p.name);
    const vc = Math.abs(c.h - h0) > 10 ? Math.abs(c.h - h0) : 0;
    const vf = Math.abs(t.h - h0) > 10 ? Math.abs(t.h - h0) : 0;
    const startDir = termDir(c, vc), endDir = termDir(t, vf);

    // фитинги: повороты в узлах пути и проходы сквозь стены
    const breaks = new Set([0, nodes.length - 1]);
    for (let i = 0; i < nodes.length; i++) {
      const prev = i > 0 ? edgeDir(graph, nodes[i], edges[i - 1]) : startDir;
      const next = i < edges.length ? edgeDir(graph, nodes[i], edges[i]) : endDir;
      const cl = classifyNode([prev, next], false);
      if (cl) {
        breaks.add(i);
        res.fittings.push({ node: nodes[i], x: graph.nodes.get(nodes[i]).x, y: graph.nodes.get(nodes[i]).y, h: h0,
          kind: cl.kind, name: `${cl.name} Ø${d}`, reducers: [], note: `подводка к «${t.p.name}»`, strand });
      }
      if (i < edges.length && graph.edges.get(edges[i]).kind === 'pass') {
        const e = graph.edges.get(edges[i]);
        res.fittings.push({ node: nodes[i], other: nodes[i + 1], x: graph.nodes.get(nodes[i]).x, y: graph.nodes.get(nodes[i]).y,
          h: h0, kind: 'pass', name: `Гильза (проход через стену) Ø${d}`, reducers: [], note: `подводка к «${t.p.name}»`,
          baseEdge: e.base, strand });
      }
    }
    // прямые отрезки между фитингами
    let runStart = 0, len = 0, total = 0;
    for (let i = 0; i < edges.length; i++) {
      const l = graph.edges.get(edges[i]).len;
      len += l; total += l;
      if (breaks.has(i + 1)) { res.runs.push({ a: nodes[runStart], b: nodes[i + 1], len, d, strand }); runStart = i + 1; len = 0; }
    }
    for (const n of nodes) { res.nodes.add(n); if (!res.heights.has(n)) res.heights.set(n, h0); }
    res.horizLen += total;
    res.vertLen += vc + vf;
    if (vf) res.verticals.push({ name: t.p.name, len: vf, d, strand });
    if (vc) res.verticals.push({ name: `${c.p.name} → ${t.p.name}`, len: vc, d, strand });
    res.connections.push({ node: k, point: t.p, vertical: vf, hp: h0, h: t.h, d, strand });
    res.connections.push({ node: nodes[0], point: c.p, vertical: vc, hp: h0, h: c.h, d, strand, outlet: true });
    res.endFittings.push({ name: `${vf ? 'Водорозетка (настенный уголок)' : 'Муфта комбинированная (выход из стены)'} Ø${d}`, point: t.p.name, strand });
    res.endFittings.push({ name: `Фитинг подключения к коллектору (евроконус) Ø${d}`, point: t.p.name, strand, cone: d });
    res.branches.push({ strand, point: t.p, collector: c.p, nodes, edges, len: total + vc + vf });
  }
  for (const c of cols) {
    const n = outlets.get(c.p.id).length;
    res.endFittings.push({ name: `Коллектор ${SYSTEMS[sys].label} на ${n} ${n % 10 === 1 && n % 100 !== 11 ? 'выход' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'выхода' : 'выходов'}`, point: c.p.name, strand: 1 });
  }
  res.collectorOutlets = outlets;
}

/** Сторона ручного участка: сохранённая нормаль или (старые проекты) левая нормаль отрезка. */
function routeNormal(r) {
  if (r.nx !== undefined) return { x: r.nx, y: r.ny };
  const l = Math.hypot(r.x2 - r.x1, r.y2 - r.y1) || 1;
  return { x: -(r.y2 - r.y1) / l, y: (r.x2 - r.x1) / l };
}

/** Концы ручных участков — дополнительные точки разбиения графа (со стороной стены). */
const routeAnchors = (routes) => routes.flatMap((r) => {
  const n = routeNormal(r);
  return [{ id: `route:${r.id}:1`, x: r.x1, y: r.y1, nx: n.x, ny: n.y }, { id: `route:${r.id}:2`, x: r.x2, y: r.y2, nx: n.x, ny: n.y }];
});

/** Рёбра базового графа (оси стен), лежащие на отрезке. */
function edgesOnSegment(base, a, b) {
  const out = [];
  for (const e of base.edges.values()) {
    const ok = [base.nodes.get(e.a), base.nodes.get(e.b)].every((n) => projectOnSegment(n, a, b).dist < 1.5);
    if (ok) out.push(e);
  }
  return out;
}

/** Ручные правки по системам: обязательные рёбра, запрещённые рёбра, обязательные узлы. */
function routeEdits(project, graph, warnings) {
  const edits = Object.fromEntries(Object.keys(SYSTEMS).map((k) => [k, { manual: new Set(), blocked: new Set(), anchors: [] }]));
  for (const r of project.routes || []) {
    const ka = graph.terminalNode.get(`route:${r.id}:1`), kb = graph.terminalNode.get(`route:${r.id}:2`);
    const baseEdges = ka && kb && ka !== kb ? edgesOnSegment(graph.base, { x: r.x1, y: r.y1 }, { x: r.x2, y: r.y2 }) : [];
    // ручной участок — по своей стороне стены, запрет — по обеим
    const rn = routeNormal(r);
    const edges = baseEdges.flatMap((e) => {
      if (r.kind === 'block') return [`${e.id}#L`, `${e.id}#R`];
      const n = edgeNormal(graph.base, e);
      return [`${e.id}#${n.x * rn.x + n.y * rn.y >= 0 ? 'L' : 'R'}`];
    });
    const what = r.kind === 'manual' ? 'Ручной участок трассы' : 'Запрет трассы';
    if (!edges.length) { warnings.push(`${what} (${Math.round(r.x1)}; ${Math.round(r.y1)}) не лежит на стене, где можно вести трубы — не учтён.`); continue; }
    for (const sys of r.sys === 'all' ? Object.keys(SYSTEMS) : [r.sys]) {
      const e = edits[sys];
      if (r.kind === 'manual') { edges.forEach((id) => e.manual.add(id)); e.anchors.push(ka, kb); }
      else edges.forEach((id) => e.blocked.add(id));
    }
  }
  return edits;
}

export function computePlan(project) {
  const routes = project.routes || [];
  const sectionAnchors = (project.sections || []).flatMap((sec) => [
    { id: `sec:${sec.id}:1`, x: sec.x1, y: sec.y1, split: true }, { id: `sec:${sec.id}:2`, x: sec.x2, y: sec.y2, split: true }]);
  const graph = buildSideGraph(project.walls, [...project.points, ...routeAnchors(routes), ...sectionAnchors],
    { passPenalty: +project.settings.passPenalty || 0 });
  const warnings = [];
  for (const p of project.points) {
    if (!graph.terminalNode.has(p.id)) warnings.push(`«${p.name}» не стоит на стене, разрешённой для труб.`);
  }
  const edits = routeEdits(project, graph, warnings);
  // ручные параметры участков: по системам, ось стены → участок
  for (const sys of Object.keys(SYSTEMS)) edits[sys].sections = new Map();
  for (const sec of project.sections || []) {
    const map = edits[sec.sys || 'sewer']?.sections;
    if (!map) continue;
    for (const e of edgesOnSegment(graph.base, { x: sec.x1, y: sec.y1 }, { x: sec.x2, y: sec.y2 })) map.set(e.id, sec);
  }
  const systems = {};
  for (const sys of Object.keys(SYSTEMS)) {
    systems[sys] = planSystem(project, graph, sys, edits[sys]);
    if (sys !== 'sewer') applyMaterial(systems[sys], project.settings);
    warnings.push(...systems[sys].warnings);
  }
  for (const sec of project.sections || []) {
    const sys = sec.sys || 'sewer';
    if (!systems[sys]?.usedSections.has(sec)) {
      warnings.push(`${SYSTEMS[sys]?.title ?? sys}: изменённый участок (${Math.round(sec.x1)}; ${Math.round(sec.y1)})–(${Math.round(sec.x2)}; ${Math.round(sec.y2)}) `
        + 'больше не на трассе — его параметры не применены.');
    }
  }
  if (project.settings.waterInWall) hideInWall(project.settings, systems);
  warnings.push(...sizeWarnings(systems));
  const bom = buildBom(project, systems);
  const water = bom.filter((b) => b.sys === 'cold' || b.sys === 'hot');
  const waterPipes = mergePipes(water, stockLength(project.settings, 'cold'));
  // водоснабжение по материалам: у меди и металлопластика свои трубы и фитинги, даже если Ø совпал
  const waterGroups = [...new Set(water.flatMap((b) => [...b.byMaterial.keys()]))].map((mat) => ({
    mat, pipes: waterPipes.filter((p) => p.mat === mat), fittings: mergeCounts(water.map((b) => b.byMaterial.get(mat) || [])) }));
  return { graph, systems, warnings, bom, waterPipes, waterGroups, waterFittings: mergeCounts(water.map((b) => b.fittings)) };
}

/** Материал труб системы и названия фитингов под него. */
function applyMaterial(res, settings) {
  res.material = settings.waterMaterial;
  res.branchMaterial = settings.branchMaterial;
  for (const f of [...res.fittings, ...res.endFittings]) {
    const mat = f.strand ? res.branchMaterial : res.material;
    f.name = fittingName(mat, f.name);
    if (f.reducers) f.reducers = f.reducers.map((r) => fittingName(mat, r));
  }
}

/** Скрытая прокладка: гильзы не нужны, из дальнего слоя к водорозетке или коллектору — лишний уголок и отрезок между слоями. */
function hideInWall(settings, systems) {
  const deep = deepSystems(settings, systems);
  for (const r of [systems.cold, systems.hot]) {
    r.inWall = true;
    r.deep = deep.has(r.sys);
    for (const f of r.fittings) if (f.kind === 'pass') { f.name = 'Проход в толще стены (без гильзы)'; f.free = true; }
    if (!r.deep) continue;
    for (const c of r.connections) {
      if (!['fixture', 'collector'].includes(c.point.type) || !c.vertical) continue;
      const mat = c.strand ? r.branchMaterial : r.material, len = layerGap(mat, c.d);
      r.endFittings.push({ name: fittingName(mat, `Уголок 90° Ø${c.d}`), point: c.point.name, strand: c.strand });
      r.verticals.push({ name: `${c.point.name}: из глубины стены`, len, d: c.d, strand: c.strand });
      r.vertLen += len;
    }
  }
}

/** Диаметры, которых нет в сортаменте выбранного материала. */
function sizeWarnings(systems) {
  const odd = new Map();
  for (const r of [systems.cold, systems.hot]) {
    for (const x of [...r.runs, ...r.verticals]) {
      const mat = x.strand ? r.branchMaterial : r.material;
      if (!sizesOf(mat).includes(+x.d)) odd.set(`${mat}|${x.d}`, `Ø${x.d} не выпускается для типа «${material(mat).title}»: есть ${sizesOf(mat).map((d) => `Ø${d}`).join(', ')}.`);
    }
  }
  return [...odd.values()];
}

function countBy(items) {
  const m = new Map();
  for (const it of items) m.set(it, (m.get(it) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

/** Сложить списки [название, шт] нескольких систем. */
export function mergeCounts(lists) {
  const m = new Map();
  for (const [name, n] of lists.flat()) m.set(name, (m.get(name) || 0) + n);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

/**
 * Раскрой: из каких труб (хлыстов) длиной stock нарезать отрезки cuts (мм).
 * Отрезок длиннее хлыста набирается из целых хлыстов и остатка, стыки — соединительными муфтами.
 * Остатки раскладываются «лучший подходящий по убыванию» (best fit decreasing): каждый отрезок
 * кладём в тот начатый хлыст, где после него останется меньше всего.
 * Возвращает { stock, bars: [{ pieces: [мм], rest }], count, joints, used, waste }.
 */
export function cutPlan(cuts, stock) {
  stock = Math.round(+stock);
  if (!(stock > 0)) return null;
  const bars = [], pieces = [];
  let joints = 0;
  for (const c0 of cuts) {
    let c = Math.round(c0);
    if (c <= 0) continue;
    while (c > stock) { bars.push({ pieces: [stock], rest: 0, whole: true }); c -= stock; joints++; }
    pieces.push(c);
  }
  for (const c of pieces.sort((a, b) => b - a)) {
    let best = null;
    for (const b of bars) if (!b.whole && b.rest >= c && (!best || b.rest < best.rest)) best = b;
    if (!best) { best = { pieces: [], rest: stock }; bars.push(best); }
    best.pieces.push(c); best.rest -= c;
  }
  const used = cuts.reduce((s, c) => s + Math.max(0, Math.round(c)), 0);
  return { stock, bars, count: bars.length, joints, used, waste: bars.length * stock - used };
}

/** Длина хлыста трубы для системы, мм (0 — раскрой не считаем). */
export const stockLength = (settings, sys) => +(sys === 'sewer' ? settings.sewerPipeLength : settings.waterPipeLength) || 0;

/** Трубы нескольких систем одной суммой по диаметрам (ХВС + ГВС — одна и та же труба). */
export function mergePipes(entries, stock = 0) {
  const byD = new Map();
  for (const p of entries.flatMap((b) => b.pipes)) {
    const k = `${p.mat || ''}|${p.d}`, m = byD.get(k) || { d: p.d, mat: p.mat, horiz: 0, vert: 0, total: 0, withReserve: 0, cuts: [] };
    m.horiz += p.horiz; m.vert += p.vert; m.total += p.total; m.withReserve += p.withReserve; m.cuts.push(...p.cuts);
    byD.set(k, m);
  }
  return [...byD.values()].sort((a, b) => b.d - a.d)
    .map((m) => ({ ...m, cuts: m.cuts.sort((a, b) => b - a), cutting: cutPlan(m.cuts, stock) }));
}

export function buildBom(project, systems) {
  const reserve = 1 + (+project.settings.reservePercent || 0) / 100;
  return Object.values(systems).filter((r) => r.nodes.size).map((r) => {
    const byD = new Map();
    const matOf = (x) => (r.sys === 'sewer' ? undefined : x.strand ? r.branchMaterial : r.material);
    const get = (x) => {
      const mat = matOf(x), k = `${mat || ''}|${x.d}`;
      if (!byD.has(k)) byD.set(k, { d: x.d, mat, horiz: 0, vert: 0, cuts: [] });
      return byD.get(k);
    };
    for (const run of r.runs) { const p = get(run); p.horiz += run.len; p.cuts.push(Math.round(run.len)); }
    for (const v of r.verticals) { const p = get(v); p.vert += v.len; p.cuts.push(Math.round(v.len)); }
    const stock = stockLength(project.settings, r.sys);
    const pipes = [...byD.values()].sort((a, b) => b.d - a.d).map((p) => ({
      ...p, total: p.horiz + p.vert, withReserve: (p.horiz + p.vert) * reserve, cuts: p.cuts.sort((a, b) => b - a),
      cutting: cutPlan(p.cuts, stock),
    }));
    // отрезки длиннее трубы стыкуются из нескольких — на каждый стык соединительная муфта
    const items = [
      ...r.fittings.filter((f) => !f.free).flatMap((f) => [...Array(f.qty || 1).fill(f.name), ...f.reducers, ...(f.extras || [])].map((name) => ({ name, mat: matOf(f) }))),
      ...r.endFittings.map((f) => ({ name: f.name, mat: matOf(f) })),
      ...pipes.flatMap((p) => Array(p.cutting?.joints || 0).fill({ name: fittingName(p.mat, `Муфта соединительная (стык труб) Ø${p.d}`), mat: p.mat })),
    ];
    // PEX: надвижная гильза покупается отдельно — на каждый конец отрезка, кроме концов в евроконусе
    for (const p of pipes.filter((x) => x.mat === 'pex')) {
      const cones = r.endFittings.filter((f) => f.cone === p.d && matOf(f) === 'pex').length;
      const n = 2 * (p.cuts.length + (p.cutting?.joints || 0)) - cones;
      items.push(...Array(Math.max(0, n)).fill({ name: `Гильза надвижная Ø${p.d}`, mat: 'pex' }));
    }
    const byMaterial = new Map();
    for (const mat of new Set([...pipes, ...items].map((x) => x.mat))) byMaterial.set(mat, countBy(items.filter((x) => x.mat === mat).map((x) => x.name)));
    return { sys: r.sys, diameter: r.diameter, pipes, fittings: countBy(items.map((x) => x.name)), byMaterial };
  });
}
