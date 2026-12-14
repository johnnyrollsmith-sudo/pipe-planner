// Трассировка одной системы: приближённое дерево Штейнера на графе стен.
// Жадно присоединяем ближайший неподключённый прибор к уже построенному дереву.
// Поворот трассы штрафуется (turnPenalty, мм эквивалентной длины) — меньше уголков.

class MinHeap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(item) {
    const a = this.a; a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][0] <= a[i][0]) break;
      [a[p], a[i]] = [a[i], a[p]]; i = p;
    }
  }
  pop() {
    const a = this.a; const top = a[0]; const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]]; i = m;
      }
    }
    return top;
  }
}

function direction(from, to) {
  let deg = Math.round(Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI);
  if (deg === -180) deg = 180;
  return deg;
}

/**
 * blocked — рёбра, по которым трассу вести нельзя; manual — рёбра ручной трассы
 * (почти бесплатные, поэтому трасса идёт по ним и к ним подключаются приборы).
 * @returns {{treeNodes:Set<string>, treeEdges:Set<string>, unreachable:string[]}}
 */
export function steinerTree(graph, sourceKeys, targetKeys, turnPenalty = 0, { blocked = new Set(), manual = new Set() } = {}) {
  const treeNodes = new Set(sourceKeys.filter((k) => graph.nodes.has(k)));
  const treeEdges = new Set();
  const remaining = new Set(targetKeys.filter((k) => !treeNodes.has(k)));
  if (!treeNodes.size) return { treeNodes, treeEdges, unreachable: [...remaining] };

  while (remaining.size) {
    const best = new Map();
    const prev = new Map();
    const heap = new MinHeap();
    for (const k of treeNodes) {
      const s = `${k}|*`;
      best.set(s, 0);
      heap.push([0, s, k, null]);
    }
    let found = null;
    while (heap.size) {
      const [d, s, node, dir] = heap.pop();
      if (d > best.get(s)) continue;
      if (remaining.has(node)) { found = s; break; }
      const from = graph.nodes.get(node);
      for (const { to, edge } of graph.adj.get(node)) {
        if (blocked.has(edge) && !manual.has(edge)) continue;
        const e = graph.edges.get(edge);
        const toN = graph.nodes.get(to);
        // проход сквозь стену (узлы в одной точке плана) направление трассы не меняет
        const nd = from.x === toN.x && from.y === toN.y ? dir : direction(from, toN);
        const len = e.len * (manual.has(edge) ? 1e-3 : 1) + (e.extra || 0);
        const cost = d + len + (dir !== null && nd !== dir ? turnPenalty : 0);
        const ns = `${to}|${nd}`;
        if (cost < (best.get(ns) ?? Infinity)) {
          best.set(ns, cost);
          prev.set(ns, { s, edge });
          heap.push([cost, ns, to, nd]);
        }
      }
    }
    if (!found) break;
    let s = found;
    while (prev.has(s)) {
      const p = prev.get(s);
      treeEdges.add(p.edge);
      treeNodes.add(s.split('|')[0]);
      s = p.s;
    }
    for (const k of treeNodes) remaining.delete(k);
  }
  return { treeNodes, treeEdges, unreachable: [...remaining] };
}
