// Графы трасс.
//
// 1) Базовый граф (buildGraph) — осевые линии стен. Узлы: концы стен, пересечения/примыкания
//    и проекции точек подключения на стены.
// 2) Граф сторон (buildSideGraph) — то, по чему реально идёт трассировка. У каждой стены две
//    поверхности. В узле базового графа стены делят пространство на секторы (углы между соседними
//    стенами); узел графа сторон — это пара (узел, сектор). Труба вдоль поверхности стены переходит
//    к соседней стене только внутри своего сектора: внутренний угол остаётся внутренним, свободный
//    торец перегородки огибается. На другую сторону стены можно попасть только проходом сквозь
//    стену (ребро 'pass', со штрафом). Внешняя сторона наружных стен (улица) для трасс закрыта.

import { projectOnSegment, segmentIntersection, wallA, wallB, wallLength, nodeKey, dist } from './geometry.js';

/**
 * Базовый граф по осям стен. Входят все стены (они делят пространство на помещения);
 * runnable=false у рёбер стен, вдоль которых трубы вести нельзя. Точки привязываются
 * только к стенам, где трубы вести можно.
 * @param walls  [{id,x1,y1,x2,y2,allowPipes,thickness}]
 * @param points [{id,x,y}] — точки подключения (вводы, приборы, выпуски, концы ручных участков)
 * @param snapTol допуск привязки точки к стене, мм
 */
export function buildGraph(walls, points, snapTol = 50) {
  const all = walls.filter((w) => wallLength(w) > 1);
  const splits = all.map(() => [0, 1]);

  // Пересечения стен
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const r = segmentIntersection(wallA(all[i]), wallB(all[i]), wallA(all[j]), wallB(all[j]));
      if (r) { splits[i].push(r.t); splits[j].push(r.u); }
    }
  }
  // Примыкания (конец одной стены на другой, в т.ч. коллинеарные стены)
  for (let i = 0; i < all.length; i++) {
    for (let j = 0; j < all.length; j++) {
      if (i === j) continue;
      for (const e of [wallA(all[j]), wallB(all[j])]) {
        const pr = projectOnSegment(e, wallA(all[i]), wallB(all[i]));
        if (pr.dist < 1) splits[i].push(pr.t);
      }
    }
  }
  // Привязка точек к ближайшей стене, где можно вести трубы
  const terminalNode = new Map();
  for (const p of points) {
    let best = null;
    all.forEach((w, i) => {
      if (w.allowPipes === false) return;
      const pr = projectOnSegment(p, wallA(w), wallB(w));
      if (pr.dist <= snapTol && (!best || pr.dist < best.pr.dist)) best = { i, pr };
    });
    if (best) {
      splits[best.i].push(best.pr.t);
      terminalNode.set(p.id, nodeKey(best.pr.point.x, best.pr.point.y));
    }
  }

  const nodes = new Map();
  const adj = new Map();
  const edges = new Map();
  const addNode = (x, y) => {
    const k = nodeKey(x, y);
    if (!nodes.has(k)) { nodes.set(k, { key: k, x: Math.round(x), y: Math.round(y) }); adj.set(k, []); }
    return k;
  };

  all.forEach((w, i) => {
    const a = wallA(w), b = wallB(w);
    const keys = [...new Set(splits[i])].sort((s, t) => s - t)
      .map((t) => addNode(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t));
    for (let n = 1; n < keys.length; n++) {
      const ka = keys[n - 1], kb = keys[n];
      if (ka === kb) continue;
      const id = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      if (edges.has(id)) { // наложенные стены: трубы можно, если можно хотя бы вдоль одной
        if (w.allowPipes !== false) edges.get(id).runnable = true;
        continue;
      }
      const len = dist(nodes.get(ka), nodes.get(kb));
      edges.set(id, { id, a: ka, b: kb, len, wallId: w.id, thickness: +w.thickness || 100, runnable: w.allowPipes !== false });
      adj.get(ka).push({ to: kb, edge: id });
      adj.get(kb).push({ to: ka, edge: id });
    }
  });

  return { nodes, adj, edges, terminalNode };
}

const TAU = 2 * Math.PI;
const rot = (u) => ({ x: -u.y, y: u.x });            // поворот на +90° (в сторону роста угла)
const unit = (from, to) => { const l = dist(from, to); return { x: (to.x - from.x) / l, y: (to.y - from.y) / l }; };

/** Левая нормаль ребра базового графа (для его направления a→b). */
export function edgeNormal(base, e) {
  return rot(unit(base.nodes.get(e.a), base.nodes.get(e.b)));
}

/**
 * Граф сторон стен.
 * @param anchors [{id,x,y,nx,ny}] — точки со стороной (нормаль смотрит в помещение)
 * @param opts.passPenalty штраф за проход сквозь стену, мм эквивалентной длины
 */
export function buildSideGraph(walls, anchors, { passPenalty = 1000 } = {}) {
  const base = buildGraph(walls, anchors, 50);

  // Рёбра в каждом узле — по возрастанию угла; секторы j — между ребром j и j+1
  const around = new Map();
  for (const [k, list] of base.adj) {
    const v = base.nodes.get(k);
    const sorted = list.map(({ to, edge }) => {
      const u = unit(v, base.nodes.get(to));
      return { edge, to, u, ang: Math.atan2(u.y, u.x), t: base.edges.get(edge).thickness };
    }).sort((p, q) => p.ang - q.ang);
    around.set(k, sorted);
  }
  const indexAt = (v, edgeId) => around.get(v).findIndex((x) => x.edge === edgeId);
  /** Сектор узла v со стороны side (+1 — левая нормаль ребра a→b) ребра e. */
  const sectorAt = (v, e, side) => {
    const k = around.get(v).length, j = indexAt(v, e.id);
    const inc = e.a === v ? side === 1 : side === -1;
    return inc ? j : (j - 1 + k) % k;
  };
  /** Сектор узла v, в который смотрит направление dir. */
  const sectorContaining = (v, dir) => {
    const list = around.get(v), k = list.length;
    if (k <= 1) return 0;
    const a = Math.atan2(dir.y, dir.x);
    for (let j = 0; j < k; j++) {
      const span = ((list[(j + 1) % k].ang - list[j].ang) % TAU + TAU) % TAU || TAU;
      const rel = ((a - list[j].ang) % TAU + TAU) % TAU;
      if (rel < span) return j;
    }
    return 0;
  };

  const nodes = new Map(), adj = new Map(), edges = new Map();
  const sub = (v, j) => `${v}#${j}`;
  for (const [v, list] of around) {
    const k = list.length;
    for (let j = 0; j < Math.max(k, 1); j++) {
      const key = sub(v, j);
      const bv = base.nodes.get(v);
      const e1 = list[j], e2 = list[(j + 1) % k];
      // нормали внутрь сектора у двух ограничивающих его стен
      const faces = k ? [
        { u: e1.u, n: rot(e1.u), t: e1.t, wallId: base.edges.get(e1.edge).wallId },
        { u: e2.u, n: { x: -rot(e2.u).x, y: -rot(e2.u).y }, t: e2.t, wallId: base.edges.get(e2.edge).wallId },
      ] : [];
      nodes.set(key, { key, x: bv.x, y: bv.y, base: v, sector: j, faces });
      adj.set(key, []);
    }
  }

  // Рёбра вдоль поверхностей стен (по одному на каждую сторону)
  const faceEdges = [];
  for (const e of base.edges.values()) {
    const n = edgeNormal(base, e);
    for (const side of [1, -1]) {
      const id = `${e.id}#${side > 0 ? 'L' : 'R'}`;
      const fe = { id, kind: 'face', a: sub(e.a, sectorAt(e.a, e, side)), b: sub(e.b, sectorAt(e.b, e, side)),
        len: e.len, base: e.id, wallId: e.wallId, side, normal: { x: n.x * side, y: n.y * side }, runnable: e.runnable };
      faceEdges.push(fe);
    }
  }

  // Внешняя сторона: сектор самого левого узла, смотрящий влево, и всё, что связано с ним поверхностями
  const parent = new Map([...nodes.keys()].map((k) => [k, k]));
  const find = (k) => { while (parent.get(k) !== k) { parent.set(k, parent.get(parent.get(k))); k = parent.get(k); } return k; };
  for (const fe of faceEdges) parent.set(find(fe.a), find(fe.b));
  let exterior = null;
  if (base.nodes.size) {
    const left = [...base.nodes.values()].sort((p, q) => p.x - q.x || p.y - q.y)[0];
    exterior = find(sub(left.key, sectorContaining(left.key, { x: -1, y: 0.001 })));
  }

  // Привязка точек: узел + сектор по нормали (у угла — со сдвигом к «своей» стене)
  const terminalNode = new Map();
  for (const p of anchors) {
    const v = base.terminalNode.get(p.id);
    if (!v || p.split) continue; // split — только точка разбиения стены (концы правок участков)
    const n = { x: p.nx ?? 0, y: p.ny ?? 0 };
    const own = around.get(v).find((x) => Math.abs(x.u.x * n.x + x.u.y * n.y) < 0.2);
    const dir = own ? { x: n.x + own.u.x * 0.05, y: n.y + own.u.y * 0.05 } : n;
    terminalNode.set(p.id, sub(v, sectorContaining(v, dir)));
  }
  // Улица закрыта, если к ней ничего не подключено (иначе контур, видимо, не замкнут)
  const blockedFace = exterior && ![...terminalNode.values()].some((k) => find(k) === exterior) ? exterior : null;
  const open = (k) => !blockedFace || find(k) !== blockedFace;

  const addEdge = (e) => {
    if (!open(e.a) || !open(e.b)) return;
    edges.set(e.id, e);
    adj.get(e.a).push({ to: e.b, edge: e.id });
    adj.get(e.b).push({ to: e.a, edge: e.id });
  };
  for (const fe of faceEdges) if (fe.runnable) addEdge(fe);

  // Проходы сквозь стену: между соседними секторами узла через разделяющую их стену
  for (const [v, list] of around) {
    const k = list.length;
    if (k < 2) continue;
    const seen = new Set();
    for (let j = 0; j < k; j++) {
      const from = sub(v, (j - 1 + k) % k), to = sub(v, j);
      const pair = from < to ? `${from}>${to}` : `${to}>${from}`;
      if (from === to || seen.has(pair)) continue;
      seen.add(pair);
      const e = base.edges.get(list[j].edge);
      addEdge({ id: `pass:${v}#${j}`, kind: 'pass', a: from, b: to, len: e.thickness, extra: passPenalty,
        base: e.id, wallId: e.wallId, dir: rot(list[j].u) }); // dir — из сектора a в сектор b
    }
  }

  return { base, nodes, adj, edges, terminalNode, exteriorBlocked: !!blockedFace };
}

/**
 * Положение трубы в узле графа сторон на плане: на расстоянии lane от поверхностей стен,
 * ограничивающих сектор (во внутреннем углу — в углу, у торца — перед торцом).
 */
export function sidePoint(graph, key, lane) {
  const node = graph.nodes.get(key);
  const [f1, f2] = node.faces;
  if (!f1) return { x: node.x, y: node.y };
  const d1 = f1.t / 2 + lane, d2 = f2.t / 2 + lane;
  const det = f1.n.x * f2.n.y - f1.n.y * f2.n.x;
  let px, py;
  if (Math.abs(det) < 1e-6) {
    if (f1.n.x * f2.n.x + f1.n.y * f2.n.y > 0) { px = f1.n.x * d1; py = f1.n.y * d1; } // прямая стена
    else { px = -f1.u.x * d1; py = -f1.u.y * d1; }                                    // торец стены
  } else {
    px = (d1 * f2.n.y - f1.n.y * d2) / det;
    py = (f1.n.x * d2 - d1 * f2.n.x) / det;
  }
  return { x: node.x + px, y: node.y + py };
}
