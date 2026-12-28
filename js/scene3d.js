// 3D-сцена проекта для Fusion 360: стены, трубы, фитинги, коллекторы и подписи.
// Координаты в мм, правая тройка: X — как на плане, Y — вверх по плану (на плане ось Y вниз), Z — от пола.

import { SYSTEMS } from './model.js';
import { sidePoint } from './graph.js';
import { laneFn } from './render.js';
import { tapDepth, layerGap } from './inwall.js';
import { material, fittingName } from './materials.js';
import { add, joint, marks, pipe, pipeBend, manifold, sleeve, htSize, riserSpace, MANIFOLD } from './fittings3d.js';
import { wallA, wallB, wallLength, dist, dot3 } from './geometry.js';

const TAP_SPREAD = 75;    // выводы ХВС и ГВС разнесены от оси прибора, мм (150 мм между ними)
const STACK_D = 110;      // Ø стояка канализации, мм
const STACK_BELOW = 300;  // стояк уходит ниже пола, мм
const LABEL_OFFSET = 350; // начало подписи на полу — от оси стены, мм

const flip = (p, z) => ({ x: p.x, y: -p.y, z });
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

/** Склеить соосные отрезки одного диаметра, между которыми нет ответвлений; шаг назад по той же линии убрать. */
export function mergeStraight(segs, keep = new Map()) {
  let out = segs.filter((s) => len3(s.a, s.b) > 1);
  for (let again = true; again;) {
    again = false;
    for (const { p, ends } of pointsOf(out).values()) {
      if (keep.has(key3(p)) || ends.length !== 2 || ends[0].seg.d !== ends[1].seg.d || Math.abs(dot3(ends[0].dir, ends[1].dir)) < 0.999) continue; // до 2,5° — излом от уклона, не поворот
      const far = ({ seg }) => (key3(seg.a) === key3(p) ? seg.b : seg.a);
      const joined = { a: far(ends[0]), b: far(ends[1]), d: ends[0].seg.d, ...(ends[0].seg.stack && ends[1].seg.stack && { stack: ends[0].seg.stack }) };
      out = out.filter((s) => s !== ends[0].seg && s !== ends[1].seg);
      if (len3(joined.a, joined.b) > 1) out.push(joined);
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

/** Разрезать отрезки в точках, где на них приходят другие, и убрать наложения. */
export function splitOverlaps(segs) {
  const pts = segs.flatMap((s) => [s.a, s.b]);
  const out = new Map();
  for (const s of segs) {
    const L = len3(s.a, s.b);
    if (L < 1) continue;
    const v = dir3(s.a, s.b);
    const cuts = pts.map((p) => ({ p, t: (p.x - s.a.x) * v.x + (p.y - s.a.y) * v.y + (p.z - s.a.z) * v.z }))
      .filter(({ p, t }) => t > 1 && t < L - 1 && len3(p, add(s.a, v, t)) < 0.5).sort((a, b) => a.t - b.t);
    let prev = s.a;
    for (const p of [...cuts.map((c) => c.p), s.b]) {
      if (len3(prev, p) < 1) continue;
      const k = [key3(prev), key3(p)].sort().join('|');
      if (!out.has(k) || out.get(k).d < s.d) out.set(k, { ...s, a: prev, b: p });
      prev = p;
    }
  }
  return [...out.values()];
}

/**
 * Сдвинуть место подъёма вдоль трассы: из точки base на s мм по направлению u.
 * Возвращает новую точку или null, если рядом угол или другой узел. moved — куда переехал проход сквозь стену.
 */
export function shiftAlong(segs, base, u, s, moved = new Map()) {
  const S = add(base, u, s);
  const ends = segs.filter((q) => key3(q.a) === key3(base) || key3(q.b) === key3(base));
  if (!ends.length) { // точка посреди прямой трубы: сдвиг внутри неё, разрежет splitOverlaps
    const inside = segs.some((q) => {
      const L = len3(q.a, q.b), v = dir3(q.a, q.b), on = (p) => { const t = dot3(add(p, q.a, -1), v); return t > 60 && t < L - 60 && len3(p, add(q.a, v, t)) < 0.5; };
      return Math.abs(dot3(v, u)) > 0.99 && on(base) && on(S);
    });
    return inside ? S : null;
  }
  const toward = [], away = [];
  for (const q of ends) {
    const far = key3(q.a) === key3(base) ? q.b : q.a, c = dot3(dir3(base, far), u) * Math.sign(s);
    // c уклоном труба чуть наклонена, поэтому допуск на направление мягкий
    if (Math.abs(c) < 0.99) {
      // труба приходит сквозь стену: сдвигаем и её, вместе с дальним концом
      if (ends.length > 1 || Math.abs(c) > 0.01 || Math.abs(dir3(base, far).z) > 0.1) return null;
      const rest = segs.filter((o) => o !== q), F = shiftAlong(rest, far, u, s, moved);
      if (!F) return null;
      segs.splice(0, segs.length, ...rest, { ...q, a: S, b: F });
      moved.set(key3(base), S); moved.set(key3(far), F);
      return S;
    }
    (c > 0 ? toward : away).push({ q, far });
  }
  if (toward.length && len3(base, toward[0].far) < Math.abs(s) + 60) return null;
  if (toward.length && !away.length) segs.splice(segs.indexOf(toward[0].q), 1, { ...toward[0].q, a: S, b: toward[0].far });
  else if (!toward.length && away.length) segs.push({ ...away[0].q, a: base, b: S });
  return S;
}

/** Наименьший подъём канализации: внизу косой тройник с отводом 45° или пара отводов 45°, наверху пара отводов. */
function riserMin(segs, base, d) {
  const ends = segs.filter((q) => key3(q.a) === key3(base) || key3(q.b) === key3(base));
  return riserSpace(ends.length > 1 ? Math.max(...ends.map((q) => q.d)) : 0, d);
}

/** Название фитинга, которого нет в плане отдельным узлом (обход торца, низ коллектора). */
function plainName(sewer, arms) {
  const d = Math.max(...arms.map((a) => a.d));
  if (arms.length > 2) return `Тройник Ø${d}`;
  const turn = arms.length === 2 ? 180 - Math.acos(Math.max(-1, Math.min(1, dot3(arms[0].dir, arms[1].dir)))) * 180 / Math.PI : 0;
  return `${sewer ? 'Отвод' : 'Уголок'} ${Math.abs(turn - 90) < 2 ? (sewer ? 87 : 90) : Math.round(turn)}° Ø${d}`;
}

const CAP = /^Заглушка/;

/** Дорожки для 3D: как на плане, но подводки дальше от подачи — чтобы хватило места повороту к коллектору. */
function lanes3d(plan) {
  const plain = laneFn(plan), n = (sys) => plan.systems[sys]?.branches?.length || 0, gap = 80;
  const extra = { sewer: 0, cold: 0, hot: n('cold') ? gap - 30 : 0 };
  return (sys, strand = 0) => {
    const r = plan.systems[sys];
    if (!r?.inWall) return plain(sys, strand) + extra[sys] + (strand ? gap - 30 : 0);
    return -(tapDepth(r.material, r.diameter) + (r.deep ? systemGap(r) : 0)); // в толще стены
  };
}

/** От ближнего слоя до дальнего — по самым крупным фитингам системы. */
const systemGap = (r) => Math.max(layerGap(r.material, r.diameter), ...(r.branches.length ? [layerGap(r.branchMaterial, r.branchDiameter)] : []));

const STEP = 32; // между подводками, идущими в стене друг над другом, мм

/** Высоты подводок в стене: друг под другом, в стороне от коллектора и не вплотную к выходу своего прибора. */
function strandHeights(project, plan) {
  const s = project.settings, base = { cold: +s.waterRouteHeight, hot: +s.hotRouteHeight }, taken = Object.values(base), out = new Map();
  for (const sys of ['cold', 'hot']) {
    for (const b of plan.systems[sys].branches) {
      const dir = +b.collector.height < base[sys] ? 1 : -1, free = (z) => taken.every((t) => Math.abs(t - z) >= STEP - 1);
      const slots = Array.from({ length: 60 }, (_, i) => base[sys] + dir * STEP * (i + 1)).filter((z) => z >= 40);
      const h = +b.point.waterHeight;
      const z = slots.find((v) => free(v) && Math.abs(v - h) >= 90) ?? slots.find(free) ?? base[sys];
      taken.push(z);
      out.set(`${sys}|${b.strand}`, z);
    }
  }
  return out;
}

function systemShapes(project, plan, r, lane, height, strandZ) {
  const graph = plan.graph, sys = r.sys, sewer = sys === 'sewer';
  const at = (node, h, strand = 0) => flip(sidePoint(graph, node, lane(sys, strand)), (r.inWall && strandZ.get(`${sys}|${strand}`)) || h);
  const issues = [];
  const groups = new Map();                          // нитка → { segs, open, names, bends }
  const group = (strand) => {
    if (!groups.has(strand)) groups.set(strand, { segs: [], open: new Map(), names: new Map(), bends: new Set(), free: new Set(), moved: new Map(), roots: [] });
    return groups.get(strand);
  };
  const bodies = [];
  // у свободного торца стены труба огибает его под прямыми углами: торец → угол → вдоль стены
  const corner = (node, e, h, strand) => {
    const [f, g] = graph.nodes.get(node).faces;
    if (e.kind !== 'face' || !f || f.n.x * g.n.x + f.n.y * g.n.y > -0.999) return [];
    const nd = graph.nodes.get(node), k = f.t / 2 + lane(sys, strand);
    return [flip({ x: nd.x + (e.normal.x - f.u.x) * k, y: nd.y + (e.normal.y - f.u.y) * k }, h)];
  };
  const run = (strand, e, na, nb, ha, hb, d) => {
    const pts = [at(na, ha, strand), ...corner(na, e, ha, strand), ...corner(nb, e, hb, strand), at(nb, hb, strand)];
    for (let i = 1; i < pts.length; i++) group(strand).segs.push({ a: pts[i - 1], b: pts[i], d });
  };

  for (const id of r.edges) {
    const e = graph.edges.get(id);
    run(0, e, e.a, e.b, r.heights.get(e.a), r.heights.get(e.b), r.edgeDiam.get(id) ?? r.diameter);
  }
  const h0 = +project.settings[sys === 'hot' ? 'hotRouteHeight' : 'waterRouteHeight'];
  for (const b of r.branches) {
    for (let i = 1; i < b.nodes.length; i++) run(b.strand, graph.edges.get(b.edges[i - 1]), b.nodes[i - 1], b.nodes[i], h0, h0, r.branchDiameter);
  }
  // точки подключения не склеиваем: из-за уклона они могут чуть отойти от прямой, и узел потеряется
  const nodesAt = new Map(r.connections.map((c) => [key3(at(c.node, c.hp, c.strand || 0)), true]));
  for (const g of groups.values()) g.segs = mergeStraight(g.segs, nodesAt);

  for (const f of r.fittings) {
    if (f.kind !== 'pass') group(f.strand || 0).names.set(key3(at(f.node, f.h, f.strand)), f.name);
  }

  // ---------- коллекторы ----------
  const cols = new Map();
  for (const c of r.connections) {
    if (c.point.type !== 'collector') continue;
    if (!cols.has(c.point.id)) cols.set(c.point.id, { p: c.point, node: c.node, strands: [], fed: false });
    if (c.strand) cols.get(c.point.id).strands.push(c.strand); else cols.get(c.point.id).fed = true;
  }
  for (const { p, node, strands, fed } of cols.values()) {
    const n = { x: p.nx, y: -p.ny, z: 0 }, base = at(node, h0);
    const segAt = (strand) => group(strand).segs.find((q) => key3(q.a) === key3(at(node, h0, strand)) || key3(q.b) === key3(at(node, h0, strand)));
    const heading = (strand, u) => {
      const q = segAt(strand), P = at(node, h0, strand);
      return q ? dot3(dir3(P, key3(q.a) === key3(P) ? q.b : q.a), u) : 0;
    };
    // коллектор — в сторону, противоположную подаче: тогда подводки её не пересекают
    let u = { x: -n.y, y: n.x, z: 0 };
    if (heading(0, u) > 0.5) u = { x: n.y, y: -n.x, z: 0 };
    // выходы по порядку: сначала подводки, идущие назад, затем вперёд — дальние от стены раньше
    // в стене подводки идут друг над другом: тот же порядок, но по удалению от коллектора по высоте
    const rank = (s) => (r.inWall ? Math.abs(strandZ.get(`${sys}|${s}`) - +p.height) : s);
    const back = strands.filter((s) => heading(s, u) < 0).sort((a, b) => rank(a) - rank(b));
    const order = [...back, ...strands.filter((s) => !back.includes(s)).sort((a, b) => rank(b) - rank(a))];
    // между трассой и коллектором нужно место для поворотов и гаек «евроконус»
    const dz = +p.height - h0, zc = h0 + (dz < 0 ? -1 : 1) * Math.max(Math.abs(dz), 160);
    const top = { ...base, z: zc }, out = { x: 0, y: 0, z: zc > h0 ? -1 : 1 };
    bodies.push(...manifold(top, u, n, out, order.length, r.inWall ? 24 : lane(sys), p.name));
    if (fed) {
      const end = add(top, u, MANIFOLD.start - 20);
      group(0).segs.push({ a: base, b: top, d: r.diameter }, { a: top, b: end, d: r.diameter });
      group(0).free.add(key3(end));
    }
    order.forEach((strand, i) => {
      const g = group(strand), s = MANIFOLD.start + MANIFOLD.half + i * MANIFOLD.pitch, P = at(node, h0, strand);
      const own = segAt(strand);
      let S = add(P, u, s);
      if (own && Math.abs(heading(strand, u)) > 0.99) {
        if (key3(own.a) === key3(P)) own.a = S; else own.b = S;
      } else g.segs.push({ a: P, b: S, d: r.branchDiameter });
      const foot = { ...add(base, u, s), z: S.z }, end = add({ ...foot, z: zc }, out, MANIFOLD.outlet);
      g.segs.push({ a: S, b: foot, d: r.branchDiameter }, { a: foot, b: end, d: r.branchDiameter });
      if (key3(S) !== key3(foot)) g.bends.add(key3(S));
      g.free.add(key3(end));
    });
  }

  // из дальнего слоя стены — к плоскости водорозеток, затем вертикально к выходу
  const other = sys === 'hot' ? +project.settings.waterRouteHeight : +project.settings.hotRouteHeight;
  const otherNear = plan.systems[sys === 'hot' ? 'cold' : 'hot'];
  function outOfDepth(g, c, base, n, strand) {
    const mat = strand ? r.branchMaterial : r.material, dz = c.h - base.z, sg = Math.sign(dz);
    const k3 = (q) => { if (!g.open.has(key3(q))) g.open.set(key3(q), [{ dir: n, d: c.d, open: true, up: true }]); };
    if (Math.abs(dz) < 10) { k3(base); return; }
    let z = base.z;
    // ближний слой на пути занят магистралью другой системы — проходим её в глубине
    if (!r.collectorMode && otherNear.nodes.size && !otherNear.deep && (other - z) * sg > -40 && (c.h - other) * sg > -40) z = other + sg * 60;
    if ((c.h - z) * sg < 60) issues.push(`«${c.point.name}» (${SYSTEMS[sys].label}): выход ${Math.round(c.h)} мм слишком близко к трассе ${Math.round(z)} мм`);
    const turn = { ...base, z }, front = add(turn, n, -lane(sys, strand) - tapDepth(mat, c.d)), top = { ...front, z: c.h };
    // труба пришла с другой стороны стены: сразу поворачиваем к водорозетке, без захода вглубь и обратно
    let from = turn;
    const mine = g.segs.filter((q) => key3(q.a) === key3(base) || key3(q.b) === key3(base));
    if (z === base.z && mine.length === 1) {
      const far = key3(mine[0].a) === key3(base) ? mine[0].b : mine[0].a;
      if (dot3(dir3(base, far), n) > 0.999) { g.segs.splice(g.segs.indexOf(mine[0]), 1); from = far; }
    }
    g.segs.push({ a: base, b: turn, d: c.d }, { a: from, b: front, d: c.d }, { a: front, b: top, d: c.d });
    k3(top);
  }

  // ---------- приборы, вводы, стояк ----------
  const shifted = new Map();
  for (const c of r.connections) {
    const p = c.point, strand = c.strand || 0;
    if (p.type === 'collector') continue;
    const g = group(strand), n = { x: p.nx, y: -p.ny, z: 0 };
    let base = at(c.node, c.hp, strand);
    if (p.type === 'outlet') {
      const d = Math.max(STACK_D, c.d), foot = { ...base, z: -STACK_BELOW };
      const h = c.vertical ? { ...base, z: c.h } : base;
      if (c.vertical) g.segs.push({ a: base, b: h, d: c.d });
      g.segs.push({ a: foot, b: h, d, stack: p.name }, { a: h, b: { ...base, z: height }, d, stack: p.name });
      g.names.set(key3(h), 'Тройник стояка');
      g.roots.push(foot);
      continue;
    }
    // выводы воды разносим от оси прибора: ХВС — вправо, ГВС — влево, если смотреть на стену; слив остаётся по оси
    if (!sewer && p.type === 'fixture' && (p.hot || p.drain)) {
      const u = { x: -n.y, y: n.x, z: 0 };
      const s = Math.max(TAP_SPREAD, p.drain ? (+p.drainDiameter || +project.settings.sewerDiameter) / 2 + 60 : 0) * (sys === 'cold' ? 1 : -1);
      const k = `${strand}|${key3(base)}|${Math.round(s)}`;
      if (!shifted.has(k)) shifted.set(k, shiftAlong(g.segs, base, u, s, g.moved));
      const S = shifted.get(k);
      if (S) { g.names.set(key3(S), g.names.get(key3(base))); base = S; }
    }
    // канализация: низкий подъём короче самих отводов — показываем один отвод на высоте трубы
    const need = sewer && c.vertical ? riserMin(g.segs, base, c.d) : 0;
    if (c.vertical < need) issues.push(`«${p.name}»: подъём слива ${Math.round(c.vertical)} мм, а отводам Ø${c.d} нужно ${Math.ceil(need)} мм`);
    const lift = c.vertical && c.vertical >= need;
    if (r.inWall && r.deep && p.type === 'fixture') { outOfDepth(g, c, base, n, strand); continue; }
    if (c.vertical && !lift) g.names.delete(key3(base)); // узел уже не «с вертикали на горизонталь»
    const top = lift ? { ...base, z: c.h } : base;
    if (lift) g.segs.push({ a: base, b: top, d: c.d });
    const k = key3(top);
    if (!g.open.has(k)) g.open.set(k, []);
    if (!g.open.get(k).length) g.open.get(k).push({ dir: n, d: c.d, open: true, up: true });
  }

  // гильзы — там, где труба в итоге проходит сквозь стену
  for (const f of r.fittings) {
    if (f.kind !== 'pass' || f.free) continue;
    const strand = f.strand || 0, { moved } = group(strand);
    const w = project.walls.find((q) => q.id === graph.base.edges.get(f.baseEdge)?.wallId);
    const place = (node, h) => { const q = at(node, h, strand); return moved.get(key3(q)) || q; };
    const a = place(f.node, f.h), b = place(f.other, r.heights.get(f.other) ?? f.h), l = len3(a, b);
    if (l < 1) continue;
    const t = Math.min(l, (+w?.thickness || 100) + 20), v = dir3(a, b);
    bodies.push(sleeve(add(a, v, (l - t) / 2), v, t, +/Ø([\d.]+)/.exec(f.name)?.[1] || r.diameter, f.name));
  }

  // ---------- узлы и трубы ----------
  for (const [strand, g] of groups) {
    const mat = strand ? r.branchMaterial : r.material, kind = sewer ? 'sewer' : material(mat).joint;
    const copper = !sewer && mat === 'copper', look = copper ? 'copper' : 'system';
    const segs = mergeStraight(splitOverlaps(g.segs), g.open);
    const pts = pointsOf(segs);
    // направление течения: расстояние от низа стояка
    const level = new Map(g.roots.map((p) => [key3(p), 0]));
    const queue = [...level.keys()];
    while (queue.length) {
      const k = queue.shift();
      for (const { seg } of pts.get(k)?.ends || []) {
        const o = key3(seg.a) === k ? key3(seg.b) : key3(seg.a);
        if (!level.has(o)) { level.set(o, level.get(k) + 1); queue.push(o); }
      }
    }
    const nodes = new Map();
    for (const [k, { p, ends }] of pts) {
      const arms = ends.map(({ seg, dir }) => ({ seg, dir, d: seg.d,
        up: (level.get(key3(seg.a) === k ? key3(seg.b) : key3(seg.a)) ?? 0) > (level.get(k) ?? 0) }));
      arms.push(...(g.open.get(k) || []));
      const name = (arms.length > 1 && /^Обход/.test(g.names.get(k)) ? null : g.names.get(k)) || (sewer ? plainName(true, arms) : fittingName(mat, plainName(false, arms)));
      if (g.bends.has(k) && arms.length === 2) nodes.set(k, { p, arms, bend: true });
      else if (!g.free.has(k) && (arms.length > 1 || CAP.test(name))) nodes.set(k, { p, arms, name, sc: 1 });
    }
    const solve = (nd) => {
      const T = 40;
      const j = nd.bend ? { z: [T, T], bodies: [{ name: `Труба Ø${nd.arms[0].d} (изгиб)`, look, add: pipeBend(nd.p, nd.arms[0].dir, nd.arms[1].dir, T, nd.arms[0].d) }] }
        : joint(kind, nd.p, nd.arms, nd.sc, nd.name);
      Object.assign(nd, j);
    };
    nodes.forEach(solve);
    // не помещаются между соседними узлами — уменьшаем и сообщаем
    const zOf = (k, seg) => { const nd = nodes.get(k); return nd ? nd.z[nd.arms.findIndex((a) => a.seg === seg)] : 0; };
    for (const seg of segs) {
      const ka = key3(seg.a), kb = key3(seg.b), need = zOf(ka, seg) + zOf(kb, seg) + (sewer && nodes.has(ka) && nodes.has(kb) ? htSize(seg.d).l1 : 0), L = len3(seg.a, seg.b);
      if (need <= L + 0.5) continue;
      for (const k of [ka, kb]) { const nd = nodes.get(k); if (nd && !nd.bend) nd.want = Math.min(nd.want ?? 1, Math.max(0.3, L / need)); }
    }
    for (const nd of nodes.values()) if (nd.want < 1) { nd.sc = nd.want; solve(nd);
      nd.bodies = nd.bodies.map((b) => ({ ...b, name: `${b.name} (уменьшен)` }));
      issues.push(`${SYSTEMS[sys].label}: «${nd.name}» не помещается рядом с соседним фитингом`);
    }

    const to = strand ? r.branches.find((b) => b.strand === strand)?.point.name : null;
    for (const seg of segs) {
      const ka = key3(seg.a), kb = key3(seg.b);
      const [from, far] = sewer && (level.get(ka) ?? 0) > (level.get(kb) ?? 0) ? [seg.b, seg.a] : [seg.a, seg.b]; // от низа вверх по течению
      const v = dir3(from, far), z1 = zOf(key3(from), seg), z2 = zOf(key3(far), seg), L = len3(from, far);
      const inside = sewer ? 0 : 10;                 // конец трубы внутри фитинга
      const s = Math.max(0, z1 - (nodes.get(key3(from))?.bend ? 0 : inside)), e = L - Math.max(0, z2 - (nodes.get(key3(far))?.bend ? 0 : inside));
      if (e - s < 1) continue;
      const t = htSize(seg.d).t, hasSocket = sewer && nodes.has(key3(far)) && e - s > 2 * t + 10;
      bodies.push(pipe(add(from, v, s), v, e - s, seg.d, seg.stack || `Труба Ø${seg.d}${to ? ` к «${to}»` : ''}`, hasSocket, look));
      if (copper) bodies.push(...marks(add(from, v, s), v, e - s, seg.d));
    }
    for (const nd of nodes.values()) bodies.push(...nd.bodies);
  }
  return { bodies, issues };
}

/** Стены, в толщу которых трубы воды не помещаются: сама стена тонкая или трубы идут с двух её сторон. */
function thinWalls(project, plan, lane) {
  const need = new Map(), sides = new Map();
  for (const r of [plan.systems.cold, plan.systems.hot]) {
    if (!r.inWall) continue;
    const half = r.diameter * 0.7, depth = Math.ceil(-lane(r.sys) + half);
    for (const id of [...r.edges, ...r.branches.flatMap((b) => b.edges)]) {
      const e = plan.graph.edges.get(id);
      if (e.kind !== 'face') continue;
      const w = project.walls.find((q) => q.id === e.wallId), at = sides.get(e.base) || {};
      at[e.side] = Math.max(at[e.side] || 0, depth);
      sides.set(e.base, at);
      need.set(w, Math.max(need.get(w) || 0, at[e.side], at[1] && at[-1] ? at[1] + at[-1] : 0));
    }
  }
  return [...need].filter(([w, d]) => +w.thickness < d)
    .map(([w, d]) => `стена ${project.walls.indexOf(w) + 1} (${w.thickness} мм) тоньше, чем нужно трубам воды (${d} мм)`);
}

/** Всё, что нужно fusion/build.py, чтобы построить модель. */
export function buildScene(project, plan) {
  const lane = lanes3d(plan);
  const active = Object.values(plan.systems).filter((r) => r.nodes.size);
  // высота стен — как у развертки: заданная или с запасом над самым высоким выходом
  const top = Math.max(0, ...active.flatMap((r) => [...r.heights.values(), ...r.connections.map((c) => c.h)]));
  const height = +project.settings.ceilingHeight > 0 ? +project.settings.ceilingHeight
    : Math.max(1000, Math.ceil((top + 400) / 100) * 100);
  const strandZ = strandHeights(project, plan);
  const systems = active.map((r) => ({
    sys: r.sys, name: SYSTEMS[r.sys].title, color: SYSTEMS[r.sys].color, visible: !!project.settings.show[r.sys],
    ...systemShapes(project, plan, r, lane, height, strandZ),
  }));
  const { boxes, posts } = wallShapes(project.walls), thin = thinWalls(project, plan, lane);
  const labels = project.points.map((p) => ({ text: p.name || '', nx: p.nx, ny: -p.ny,
    ...flip({ x: p.x + p.nx * LABEL_OFFSET, y: p.y + p.ny * LABEL_OFFSET }, 0) })).filter((l) => l.text.trim());
  return { id: project.id, height, walls: boxes, posts, systems, labels, issues: [...new Set([...thin, ...systems.flatMap((s) => s.issues)])] };
}
