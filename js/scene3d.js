// 3D-сцена проекта для Fusion 360: стены, трубы, фитинги, коллекторы и подписи.
// Координаты в мм, правая тройка: X — как на плане, Y — вверх по плану (на плане ось Y вниз), Z — от пола.

import { SYSTEMS } from './model.js';
import { sidePoint } from './graph.js';
import { laneFn } from './render.js';
import { wallA, wallB, wallLength, dist, dot3 } from './geometry.js';

const TAP_SPREAD = 75;    // водорозетки ХВС и ГВС одного прибора разнесены от его оси, мм (150 мм между ними)
const STACK_D = 110;      // Ø стояка канализации, мм
const LABEL_OFFSET = 350; // начало подписи на полу — от оси стены, мм

const flip = (p, z) => ({ x: p.x, y: -p.y, z });
const add = (p, v, k) => ({ x: p.x + v.x * k, y: p.y + v.y * k, z: p.z + v.z * k });
const len3 = (a, b) => Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
const dir3 = (a, b) => { const l = len3(a, b); return { x: (b.x - a.x) / l, y: (b.y - a.y) / l, z: (b.z - a.z) / l }; };
const key3 = (p) => [p.x, p.y, p.z].map((v) => Math.round(v * 2)).join(':');

/** Отрезки, сходящиеся в каждой точке: ключ → { p, ends: [{ seg, dir }] }. */
function pointsOf(segs) {
  const m = new Map();
  for (const seg of segs) {
    for (const [p, q] of [[seg.a, seg.b], [seg.b, seg.a]]) {
      const k = key3(p);
      if (!m.has(k)) m.set(k, { p, ends: [] });
      m.get(k).ends.push({ seg, dir: dir3(p, q) });
    }
  }
  return m;
}

/** Склеить соосные отрезки одного диаметра, между которыми нет ответвлений. */
export function mergeStraight(segs) {
  let out = segs.filter((s) => len3(s.a, s.b) > 1);
  for (let again = true; again;) {
    again = false;
    for (const { p, ends } of pointsOf(out).values()) {
      if (ends.length !== 2 || ends[0].seg.d !== ends[1].seg.d || dot3(ends[0].dir, ends[1].dir) > -0.99999) continue;
      const far = ({ seg }) => (key3(seg.a) === key3(p) ? seg.b : seg.a);
      const joined = { a: far(ends[0]), b: far(ends[1]), d: ends[0].seg.d };
      out = out.filter((s) => s !== ends[0].seg && s !== ends[1].seg);
      out.push(joined);
      again = true;
      break;
    }
  }
  return out;
}

function wallShapes(walls) {
  const posts = [];
  const boxes = walls.map((w, i) => ({ w, i })).filter(({ w }) => wallLength(w) > 1).map(({ w, i }) => {
    const L = wallLength(w), u = { x: (w.x2 - w.x1) / L, y: (w.y2 - w.y1) / L };
    // в углу продлеваем стену до наружной грани соседней, косой угол закрываем цилиндром
    const extend = (P) => {
      let ext = 0;
      for (const o of walls) {
        const l = wallLength(o);
        if (o === w || l <= 1 || Math.min(dist(P, wallA(o)), dist(P, wallB(o))) > 1) continue;
        const cos = Math.abs((u.x * (o.x2 - o.x1) + u.y * (o.y2 - o.y1)) / l);
        if (cos < 0.02) ext = Math.max(ext, o.thickness / 2);
        else if (cos < 0.9999) posts.push({ ...flip(P, 0), r: Math.min(w.thickness, o.thickness) / 2 });
      }
      return ext;
    };
    const e1 = extend(wallA(w)), e2 = extend(wallB(w));
    return { name: `Стена ${i + 1}`, t: +w.thickness,
      a: flip({ x: w.x1 - u.x * e1, y: w.y1 - u.y * e1 }, 0), b: flip({ x: w.x2 + u.x * e2, y: w.y2 + u.y * e2 }, 0) };
  });
  return { boxes, posts };
}

function systemShapes(project, plan, r, lane) {
  const graph = plan.graph, sys = r.sys;
  const at = (node, h, strand = 0) => flip(sidePoint(graph, node, lane(sys, strand)), h);
  const groups = new Map();                          // нитка → отрезки
  const put = (strand, a, b, d) => {
    if (!groups.has(strand)) groups.set(strand, []);
    groups.get(strand).push({ a, b, d });
  };
  const names = new Map();                           // точка → название фитинга
  const collectors = new Map();

  for (const id of r.edges) {
    const e = graph.edges.get(id);
    put(0, at(e.a, r.heights.get(e.a)), at(e.b, r.heights.get(e.b)), r.edgeDiam.get(id) ?? r.diameter);
  }
  for (const b of r.branches) {
    const h = +project.settings[sys === 'hot' ? 'hotRouteHeight' : 'waterRouteHeight'];
    for (let i = 1; i < b.nodes.length; i++) put(b.strand, at(b.nodes[i - 1], h, b.strand), at(b.nodes[i], h, b.strand), r.branchDiameter);
  }

  const stacks = [];
  for (const c of r.connections) {
    const strand = c.strand || 0, p = c.point;
    const n = { x: p.nx, y: -p.ny, z: 0 };
    const base = at(c.node, c.hp, strand), top = c.vertical ? { ...base, z: c.h } : base;
    if (c.vertical) put(strand, base, top, c.d);
    if (p.type === 'collector') {
      if (!collectors.has(p.id)) collectors.set(p.id, { name: p.name, n, pts: [] });
      collectors.get(p.id).pts.push(top);
      continue;
    }
    if (p.type === 'outlet') {
      stacks.push({ x: top.x, y: top.y, d: Math.max(STACK_D, c.d), name: p.name });
      continue;
    }
    // выход из стены к прибору; ХВС — справа, ГВС — слева, если смотреть на стену
    let end = top;
    if (sys !== 'sewer' && p.type === 'fixture' && p.cold && p.hot && c.vertical) {
      end = add(top, { x: -n.y, y: n.x, z: 0 }, sys === 'cold' ? TAP_SPREAD : -TAP_SPREAD);
      put(strand, top, end, c.d);
    }
    names.set(key3(end), `Выход «${p.name}»`);
    // короткий выход не достаёт до труб, идущих ближе к помещению
    put(strand, end, add(end, n, sys === 'sewer' ? 45 : c.vertical ? 60 : 25), c.d);
  }

  const sleeves = [];
  for (const f of r.fittings) {
    if (f.kind === 'pass') {
      const strand = f.strand || 0;
      const w = project.walls.find((q) => q.id === graph.base.edges.get(f.baseEdge)?.wallId);
      const a = at(f.node, f.h, strand), b = at(f.other, r.heights.get(f.other) ?? f.h, strand);
      const l = len3(a, b), t = Math.min(l, (+w?.thickness || 100) + 20), v = dir3(a, b);
      const d = strand ? r.branchDiameter : r.diameter;
      if (l > 1) sleeves.push({ a: add(a, v, (l - t) / 2), b: add(b, v, -(l - t) / 2), d: d * 1.5, name: f.name });
    } else {
      const k = key3(at(f.node, f.h, f.strand || 0));
      names.set(k, f.name);
    }
  }

  const pipes = [], joints = [];
  for (const [strand, raw] of groups) {
    const segs = mergeStraight(raw);
    const to = strand ? r.branches.find((b) => b.strand === strand)?.point.name : null;
    for (const s of segs) pipes.push({ ...s, name: `Труба Ø${s.d}${to ? ` к «${to}»` : ''}` });
    for (const [k, { p, ends }] of pointsOf(segs)) {
      if (ends.length < 2 && !/^Заглушка/.test(names.get(k) || '')) continue;
      joints.push({ p, name: names.get(k) || 'Соединение',
        arms: ends.map(({ seg, dir }) => ({ dir, d: seg.d, len: Math.min(seg.d, len3(seg.a, seg.b) * 0.45) })) });
    }
  }

  const boxes = [...collectors.values()].map(({ name, n, pts }) => {
    const depth = pts.map((q) => q.x * n.x + q.y * n.y), lo = Math.min(...depth), hi = Math.max(...depth);
    return { name, center: add(pts[0], n, (lo + hi) / 2 - depth[0]), n, depth: hi - lo + 50, width: 60, height: 50 };
  });
  return { pipes, joints, sleeves, stacks, boxes };
}

/** Всё, что нужно fusion/build.py, чтобы построить модель. */
export function buildScene(project, plan) {
  const lane = laneFn(plan);
  const systems = Object.values(plan.systems).filter((r) => r.nodes.size).map((r) => ({
    sys: r.sys, name: SYSTEMS[r.sys].title, color: SYSTEMS[r.sys].color, visible: !!project.settings.show[r.sys],
    ...systemShapes(project, plan, r, lane),
  }));
  // высота стен — как у развертки: заданная или с запасом над самым высоким выходом
  const top = Math.max(0, ...systems.flatMap((s) => s.pipes.flatMap((p) => [p.a.z, p.b.z])));
  const height = +project.settings.ceilingHeight > 0 ? +project.settings.ceilingHeight
    : Math.max(1000, Math.ceil((top + 400) / 100) * 100);
  const { boxes, posts } = wallShapes(project.walls);
  const labels = project.points.map((p) => ({ text: p.name || '', nx: p.nx, ny: -p.ny,
    ...flip({ x: p.x + p.nx * LABEL_OFFSET, y: p.y + p.ny * LABEL_OFFSET }, 0) })).filter((l) => l.text.trim());
  return { id: project.id, height, walls: boxes, posts, systems, labels };
}
