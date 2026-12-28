// 3D-сцена проекта для Fusion 360: стены, трубы, фитинги, коллекторы и подписи.
// Координаты в мм, правая тройка: X — как на плане, Y — вверх по плану (на плане ось Y вниз), Z — от пола.

import { SYSTEMS } from './model.js';
import { sidePoint } from './graph.js';
import { laneFn } from './render.js';
import { tapDepth, layerGap } from './inwall.js';
import { material, fittingName } from './materials.js';
import { add, joint, marks, pipe, pipeBend, manifold, sleeve, htSize, riserSpace, MANIFOLD } from './fittings3d.js';
import { thick, wallA, wallB, wallLength, dist, dot3 } from './geometry.js';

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
        if (cos < 0.02) ext = Math.max(ext, thick(o) / 2);
        else if (cos < 0.9999) posts.push({ ...flip(P, 0), r: Math.min(thick(w), thick(o)) / 2 });
      }
      return ext;
    };
    const e1 = extend(wallA(w)), e2 = extend(wallB(w));
    return { name: `Стена ${i + 1}`, t: thick(w),
      a: flip({ x: w.x1 - u.x * e1, y: w.y1 - u.y * e1 }, 0), b: flip({ x: w.x2 + u.x * e2, y: w.y2 + u.y * e2 }, 0) };
  });
  return { boxes, posts };
}

/** Разрезать отрезки в точках, где на них приходят другие или стоят выводы (taps), и убрать наложения. */
export function splitOverlaps(segs, taps = []) {
  const pts = [...taps, ...segs.flatMap((s) => [s.a, s.b])];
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

/** Наименьший подъём канализации: внизу косой тройник с отводом 45° или пара отводов 45°, наверху отвод 87°. */
function riserMin(segs, base, d) {
  const ends = segs.filter((q) => key3(q.a) === key3(base) || key3(q.b) === key3(base));
  return riserSpace(ends.length > 1 ? Math.max(d, ...ends.map((q) => q.d)) : 0, d);
}

/** Название фитинга, которого нет в плане отдельным узлом (обход торца, низ коллектора). */
function plainName(sewer, arms) {
  const d = Math.max(...arms.map((a) => a.d));
  if (arms.length > 2) return `${arms.length > 3 ? 'Крестовина' : 'Тройник'} Ø${d}`;
  const turn = arms.length === 2 ? 180 - Math.acos(Math.max(-1, Math.min(1, dot3(arms[0].dir, arms[1].dir)))) * 180 / Math.PI : 0;
  return `${sewer ? 'Отвод' : 'Уголок'} ${Math.abs(turn - 90) < 2 ? (sewer ? (arms.some((a) => !a.up && a.dir.z < -0.99) ? 87 : '2×45') : 90) : Math.round(turn)}° Ø${d}`;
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

/**
 * Куда смотрит каждый коллектор и на сколько сдвинут вдоль стены от своей точки: id → { u, shift }.
 * Гребёнка — в сторону, противоположную подаче. Соседние на одной стене не должны накладываться:
 * опуски одного прошли бы сквозь другой, поэтому дальний по ходу отодвигаем. nudge — добавочный сдвиг, id → мм.
 */
function placeCollectors(plan, nudge = new Map()) {
  const items = [], out = new Map();
  for (const r of [plan.systems.cold, plan.systems.hot]) {
    const pos = (id) => flip(sidePoint(plan.graph, id, 0), 0);
    for (const c of r.connections) {
      if (c.point.type !== 'collector' || items.some((i) => i.id === c.point.id)) continue;
      const n = { x: c.point.nx, y: -c.point.ny, z: 0 }, P = pos(c.node);
      let u = { x: -n.y, y: n.x, z: 0 };
      const feed = [...r.edges].map((id) => plan.graph.edges.get(id)).filter((e) => e.a === c.node || e.b === c.node)
        .map((e) => pos(e.a === c.node ? e.b : e.a)).filter((q) => len3(P, q) > 1);
      if (feed.some((q) => dot3(dir3(P, q), u) > 0.5)) u = { x: n.y, y: -n.x, z: 0 };
      // ввод вплотную к коллектору: отступаем, чтобы его фитинг и подъём не заняли одно место
      const source = r.connections.some((q) => q.point.type === 'source' && len3(pos(q.node), P) < 100);
      const count = r.connections.filter((q) => q.strand && q.point.id === c.point.id).length;
      items.push({ id: c.point.id, n, u, P, size: MANIFOLD.start + Math.max(1, count) * MANIFOLD.pitch + 15, shift: (r.inWall && source ? 80 : 0) + (nudge.get(c.point.id) || 0) });
    }
  }
  const GAP = 30, done = [];
  for (const it of items.sort((a, b) => dot3(a.P, a.u) - dot3(b.P, b.u))) {
    for (let again = true; again;) {
      again = false;
      for (const o of done) {
        if (dot3(o.n, it.n) < 0.99 || Math.abs(dot3(add(o.P, it.P, -1), it.n)) > 1) continue; // другая стена
        const along = (q, s) => dot3(add(add(q.P, q.u, q.shift + s), it.P, -1), it.u);
        const [lo, hi] = [along(o, -20), along(o, o.size)].sort((a, b) => a - b);
        if (it.shift - 20 < hi + GAP && it.shift + it.size > lo - GAP) { it.shift = hi + GAP + 21; again = true; }
      }
    }
    done.push(it);
    out.set(it.id, { u: it.u, shift: it.shift });
  }
  return out;
}

/** Расстояние между отрезками a и b. */
function segDist(a, b) {
  const sub = (p, q) => add(p, q, -1), d1 = sub(a.b, a.a), d2 = sub(b.b, b.a), w = sub(a.a, b.a);
  const A = dot3(d1, d1), E = dot3(d2, d2), F = dot3(d2, w), C = dot3(d1, w), B = dot3(d1, d2), den = A * E - B * B;
  const lim = (x) => Math.max(0, Math.min(1, x));
  let s = den > 1e-6 * A * E ? lim((B * F - C * E) / den) : 0, t = (B * s + F) / E;
  if (t < 0 || t > 1) { t = lim(t); s = lim((B * t - C) / A); }
  return len3(add(a.a, d1, s), add(b.a, d2, t));
}

/** Трубы и коллекторы, проходящие друг сквозь друга; clear — какой ещё зазор между ними нужен, мм. */
export function clashes(axes, clear = -1) {
  const out = new Set();
  const joined = (a, b) => [a.a, a.b].some((p) => [b.a, b.b].some((q) => len3(p, q) < 1));
  axes.forEach((a, i) => axes.slice(i + 1).forEach((b) => {
    // внутри одной нитки соседние отрезки сходятся в фитинге, а коллектор стоит на своей подаче
    if (a.group === b.group && (a.sewer || a.manifold || b.manifold || joined(a, b))) return;
    if (segDist(a, b) < (a.d + b.d) / 2 + clear) out.add(a.label === b.label ? `труба накладывается сама на себя: ${a.label}` : `пересекаются трубы: ${a.label} и ${b.label}`);
  }));
  return [...out];
}

/**
 * Вода в стене, проход сквозь перегородку: слои двух её сторон отмерены каждый от своей поверхности и в тонкой
 * стене заходят друг за друга. Двум уголкам между ними места нет, поэтому за проходом труба идёт в той же
 * плоскости, что и до него. Возвращает сдвиги узлов по ниткам, `${strand}|${node}` → вектор, и узлы таких проходов.
 */
function alignPasses(plan, r, lane) {
  const { graph } = plan, off = new Map(), joints = new Set();
  if (!r.inWall) return { off, joints };
  const zero = { x: 0, y: 0, z: 0 };
  const align = (strand, edges, starts) => {
    const L = lane(r.sys, strand), adj = new Map();
    const pos = (id) => add(flip(sidePoint(graph, id, L), 0), off.get(`${strand}|${id}`) || zero);
    for (const id of edges) { const e = graph.edges.get(id); for (const [p, q] of [[e.a, e.b], [e.b, e.a]]) { if (!adj.has(p)) adj.set(p, []); adj.get(p).push({ to: q, e }); } }
    // ближнему слою нужно ещё разойтись с дальним, где идёт магистраль другой системы
    const other = plan.systems[r.sys === 'hot' ? 'cold' : 'hot'];
    const need = Math.max(layerGap(strand ? r.branchMaterial : r.material, strand ? r.branchDiameter : r.diameter),
      !r.deep && other.deep && other.nodes.size ? -lane(other.sys) + lane(r.sys) + 1.5 * other.diameter : 0);
    const seen = new Set(starts), queue = [...starts];
    while (queue.length) {
      const k = queue.shift();
      for (const { to, e } of adj.get(k) || []) {
        if (seen.has(to)) continue;
        seen.add(to); queue.push(to);
        if (e.kind !== 'pass') continue;
        const sg = e.a === k ? 1 : -1, v = { x: e.dir.x * sg, y: -e.dir.y * sg, z: 0 }, gap = dot3(add(pos(to), pos(k), -1), v);
        if (gap >= need) continue;
        // вместе с узлом сдвигается всё, что идёт вдоль этой стороны стены
        const side = new Set([k, to]), stack = [to];
        while (stack.length) {
          const q = stack.pop();
          off.set(`${strand}|${q}`, add(off.get(`${strand}|${q}`) || zero, v, -gap));
          for (const n of adj.get(q) || []) {
            if (n.e.kind === 'pass' || side.has(n.to) || Math.abs(dot3(add(pos0(n.to), pos0(q), -1), v)) > 1) continue;
            side.add(n.to); stack.push(n.to);
          }
        }
        joints.add(`${strand}|${k}`).add(`${strand}|${to}`);
      }
    }
    function pos0(id) { return flip(sidePoint(graph, id, L), 0); }
  };
  align(0, r.edges, r.connections.filter((c) => c.point.type === 'source').map((c) => c.node));
  for (const b of r.branches) align(b.strand, b.edges, [b.nodes[0]]);
  return { off, joints };
}

function systemShapes(project, plan, r, lane, height, strandZ, places) {
  const graph = plan.graph, sys = r.sys, sewer = sys === 'sewer';
  const { off, joints } = alignPasses(plan, r, lane);
  const at = (node, h, strand = 0) => {
    const p = flip(sidePoint(graph, node, lane(sys, strand)), (r.inWall && strandZ.get(`${sys}|${strand}`)) || h), o = off.get(`${strand}|${node}`);
    return o ? add(p, o) : p;
  };
  // от оси трубы в узле до поверхности стены, на которую смотрит прибор
  const depthAt = (node, strand, n) => -lane(sys, strand) - (off.has(`${strand}|${node}`) ? dot3(off.get(`${strand}|${node}`), n) : 0);
  const issues = [];
  const groups = new Map();                          // нитка → { segs, open, names, bends }
  const group = (strand) => {
    if (!groups.has(strand)) groups.set(strand, { segs: [], open: new Map(), names: new Map(), bends: new Set(), free: new Set(), moved: new Map(), roots: [], taps: [] });
    return groups.get(strand);
  };
  const bodies = [], axes = [];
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
    if (f.kind !== 'pass' && !joints.has(`${f.strand || 0}|${f.node}`)) group(f.strand || 0).names.set(key3(at(f.node, f.h, f.strand)), f.name);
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
    const { u, shift } = places.get(p.id);
    // выходы по порядку: сначала подводки, идущие назад, затем вперёд — дальние от стены раньше
    // в стене подводки идут друг над другом: тот же порядок, но по удалению от коллектора по высоте
    const rank = (s) => (r.inWall ? Math.abs(strandZ.get(`${sys}|${s}`) - +p.height) : s);
    const back = strands.filter((s) => heading(s, u) < 0).sort((a, b) => rank(a) - rank(b));
    const order = [...back, ...strands.filter((s) => !back.includes(s)).sort((a, b) => rank(b) - rank(a))];
    // между трассой и коллектором нужно место для поворотов и гаек «евроконус»
    const dz = +p.height - h0, zc = h0 + (dz < 0 ? -1 : 1) * Math.max(Math.abs(dz), 160);
    // в стене гребёнка и опуски — в ближнем слое, горизонтальные трубы — в дальнем: так они расходятся
    const start = add(base, u, shift), front = r.inWall ? add(start, n, depthAt(node, 0, n) - tapDepth(r.material, r.diameter)) : start;
    const top = { ...front, z: zc }, out = { x: 0, y: 0, z: zc > h0 ? -1 : 1 };
    bodies.push(...manifold(top, u, n, out, order.length, r.inWall ? 24 : lane(sys), p.name));
    axes.push({ a: add(top, u, MANIFOLD.start), b: add(top, u, MANIFOLD.start + order.length * MANIFOLD.pitch), d: 32, manifold: true, group: `${sys}|0`, label: `«${p.name}»` });
    if (fed) {
      const end = add(top, u, MANIFOLD.start - 20);
      group(0).segs.push({ a: base, b: start, d: r.diameter }, { a: start, b: front, d: r.diameter }, { a: front, b: top, d: r.diameter }, { a: top, b: end, d: r.diameter });
      group(0).free.add(key3(end));
    }
    order.forEach((strand, i) => {
      const g = group(strand), s = MANIFOLD.start + MANIFOLD.half + i * MANIFOLD.pitch, P = at(node, h0, strand);
      const own = segAt(strand);
      const S = add(P, u, shift + s);
      if (own && Math.abs(heading(strand, u)) > 0.99) {
        if (key3(own.a) === key3(P)) own.a = S; else own.b = S;
      } else g.segs.push({ a: P, b: S, d: r.branchDiameter });
      const foot = { ...add(front, u, s), z: S.z }, end = add({ ...foot, z: zc }, out, MANIFOLD.outlet);
      g.segs.push({ a: S, b: foot, d: r.branchDiameter }, { a: foot, b: end, d: r.branchDiameter });
      if (!r.inWall && key3(S) !== key3(foot)) g.bends.add(key3(S));
      g.free.add(key3(end));
    });
  }

  // из дальнего слоя стены — к плоскости водорозеток, затем вертикально к выходу
  const other = sys === 'hot' ? +project.settings.waterRouteHeight : +project.settings.hotRouteHeight;
  const otherNear = plan.systems[sys === 'hot' ? 'cold' : 'hot'];
  function outOfDepth(g, c, base, n, strand) {
    const mat = strand ? r.branchMaterial : r.material, dz = c.h - base.z, sg = Math.sign(dz);
    const depth = depthAt(c.node, strand, n), tap = tapDepth(mat, c.d);
    const k3 = (q, face) => { g.taps.push(q); if (!g.open.has(key3(q))) g.open.set(key3(q), [{ dir: n, d: c.d, open: true, up: true, face }]); };
    if (Math.abs(dz) < 10) { k3(base, depth); return; }
    // до водорозетки ближе, чем два уголка (или нельзя выходить вперёд — там магистраль): поднимаемся в своей плоскости, а водорозетку удлиняем до поверхности
    if (!r.deep || depth - tap < layerGap(mat, c.d) - 1) {
      const top = { ...base, z: c.h };
      g.segs.push({ a: base, b: top, d: c.d });
      k3(top, depth);
      return;
    }
    let z = base.z;
    // ближний слой на пути занят магистралью другой системы — проходим её в глубине
    if (!r.collectorMode && otherNear.nodes.size && !otherNear.deep && (other - z) * sg > -40 && (c.h - other) * sg > -40) z = other + sg * 60;
    if ((c.h - z) * sg < 60) issues.push(`«${c.point.name}» (${SYSTEMS[sys].label}): выход ${Math.round(c.h)} мм слишком близко к трассе ${Math.round(z)} мм`);
    const turn = { ...base, z }, front = add(turn, n, depth - tap), top = { ...front, z: c.h };
    // труба пришла с другой стороны стены: сразу поворачиваем к водорозетке, без захода вглубь и обратно
    let from = turn;
    const mine = g.segs.filter((q) => key3(q.a) === key3(base) || key3(q.b) === key3(base));
    if (z === base.z && mine.length === 1) {
      const far = key3(mine[0].a) === key3(base) ? mine[0].b : mine[0].a;
      if (dot3(dir3(base, far), n) > 0.999) { g.segs.splice(g.segs.indexOf(mine[0]), 1); from = far; }
    }
    g.segs.push({ a: base, b: turn, d: c.d }, { a: from, b: front, d: c.d }, { a: front, b: top, d: c.d });
    k3(top, tap);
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
    if (r.inWall && (r.deep || off.has(`${strand}|${c.node}`)) && p.type === 'fixture') { outOfDepth(g, c, base, n, strand); continue; }
    if (c.vertical && !lift) g.names.delete(key3(base)); // узел уже не «с вертикали на горизонталь»
    const top = lift ? { ...base, z: c.h } : base;
    if (lift) g.segs.push({ a: base, b: top, d: c.d });
    const k = key3(top);
    if (!g.open.has(k)) g.open.set(k, []);
    if (!g.open.get(k).length) g.open.get(k).push({ dir: n, d: c.d, open: true, up: true, ...(r.inWall && { face: depthAt(c.node, strand, n) }) });
    g.taps.push(top);
  }

  // гильзы — там, где труба в итоге проходит сквозь стену
  for (const f of r.fittings) {
    if (f.kind !== 'pass' || f.free) continue;
    const strand = f.strand || 0, { moved } = group(strand);
    const w = project.walls.find((q) => q.id === graph.base.edges.get(f.baseEdge)?.wallId);
    const place = (node, h) => { const q = at(node, h, strand); return moved.get(key3(q)) || q; };
    const a = place(f.node, f.h), b = place(f.other, r.heights.get(f.other) ?? f.h), l = len3(a, b);
    if (l < 1) continue;
    const t = Math.min(l, (w ? thick(w) : 100) + 20), v = dir3(a, b);
    bodies.push(sleeve(add(a, v, (l - t) / 2), v, t, +/Ø([\d.]+)/.exec(f.name)?.[1] || r.diameter, f.name));
  }

  // ---------- узлы и трубы ----------
  for (const [strand, g] of groups) {
    const mat = strand ? r.branchMaterial : r.material, kind = sewer ? 'sewer' : material(mat).joint;
    const copper = !sewer && mat === 'copper', look = copper ? 'copper' : 'system';
    const segs = mergeStraight(splitOverlaps(g.segs, g.taps), g.open);
    const who = strand ? ` к «${r.branches.find((b) => b.strand === strand)?.point.name}»` : '';
    axes.push(...segs.map((q) => ({ a: q.a, b: q.b, d: q.d, sewer, group: `${sys}|${strand}`, label: `${SYSTEMS[sys].label}${who}` })));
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
    if ([...g.open.keys()].some((k) => !pts.has(k))) issues.push(`${SYSTEMS[sys].label}${who}: вывод к прибору не попал на трубу и не показан`);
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
  return { bodies, issues, axes };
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
  return [...need].filter(([w, d]) => thick(w) < d)
    .map(([w, d]) => `стена ${project.walls.indexOf(w) + 1} (${thick(w)} мм) тоньше, чем нужно трубам воды (${d} мм)`);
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
  const build = (nudge) => {
    const places = placeCollectors(plan, nudge), axes = [];
    const systems = active.map((r) => {
      const { axes: own, ...shapes } = systemShapes(project, plan, r, lane, height, strandZ, places);
      axes.push(...own);
      return { sys: r.sys, name: SYSTEMS[r.sys].title, color: SYSTEMS[r.sys].color, visible: !!project.settings.show[r.sys], ...shapes };
    });
    // для выбора места нужен зазор и под фитинги, а не только под трубы
    return { systems, axes, score: clashes(axes, 8).length + systems.reduce((n, x) => n + x.issues.length, 0) };
  };
  // выход коллектора может оказаться прямо над подъёмом к прибору: двигаем гребёнку вдоль стены, пока трубы не разойдутся
  const nudge = new Map(), cols = project.points.filter((p) => p.type === 'collector');
  let best = build(nudge);
  const floor = best.systems.filter((x) => x.sys === 'sewer').reduce((n, x) => n + x.issues.length, 0);
  for (const c of cols) {
    for (let mm = 10; mm <= 200 && best.score > floor; mm += 10) {
      const next = build(new Map(nudge).set(c.id, mm));
      if (next.score < best.score) { best = next; nudge.set(c.id, mm); }
    }
  }
  const { systems, axes } = best;
  const { boxes, posts } = wallShapes(project.walls), thin = thinWalls(project, plan, lane);
  const labels = project.points.map((p) => ({ text: p.name || '', nx: p.nx, ny: -p.ny,
    ...flip({ x: p.x + p.nx * LABEL_OFFSET, y: p.y + p.ny * LABEL_OFFSET }, 0) })).filter((l) => l.text.trim());
  return { id: project.id, height, walls: boxes, posts, systems, labels, issues: [...new Set([...thin, ...systems.flatMap((s) => s.issues), ...clashes(axes)])] };
}

/** Что сказать после построения: первый аргумент — ответ fusion/build.py, issues — замечания сцены. */
export function resultText({ updated, failed = 0 }, issues) {
  const parts = [updated ? 'Модель в Fusion 360 обновлена.' : 'Модель построена в новом документе Fusion 360.'];
  if (failed) parts.push(`Fusion не смог собрать часть деталей (${failed}): фитинги местами могут быть без отверстий или из кусков.`);
  if (issues.length) parts.push(`Проверьте: ${issues.slice(0, 3).join('; ')}${issues.length > 3 ? ` и ещё ${issues.length - 3}` : ''}.`);
  return parts.join(' ');
}
