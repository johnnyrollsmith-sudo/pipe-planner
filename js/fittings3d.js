// Формы фитингов для 3D-модели по размерам реальных изделий.
//
// Канализация — раструбная система HT/PP (DIN EN 1451), размеры из каталога Ostendorf HT-System.
// Водопровод — сварные фитинги PP-R: для Ø20 уголок 28×40×40 мм и раструб 14,5 мм, остальные диаметры
// пересчитаны пропорционально. Медь — под пайку, металлопластик — пресс-фитинги, PEX — надвижные гильзы.
//
// Тело — { name, look, add: [...], cut: [...] }, где add/cut — простые формы (мм), их собирает fusion/build.py.

import { dot3 } from './geometry.js';

export const add = (p, v, k = 1) => ({ x: p.x + v.x * k, y: p.y + v.y * k, z: p.z + v.z * k });
const neg = (v) => ({ x: -v.x, y: -v.y, z: -v.z });
const norm = (v) => { const l = Math.hypot(v.x, v.y, v.z); return { x: v.x / l, y: v.y / l, z: v.z / l }; };
const cross = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });

// ---------- простые формы ----------
/** Конус (или цилиндр) вдоль dir: от расстояния s до e, радиусы r1 → r2. */
const cone = (p, dir, s, e, r1, r2 = r1) => ({ k: 'cone', a: add(p, dir, s), b: add(p, dir, e), ra: r1, rb: r2 });
const ball = (c, r) => ({ k: 'ball', c, r });
const ring = (p, dir, s, R, r) => ({ k: 'ring', c: add(p, dir, s), axis: dir, R, r });
const hex = (p, dir, s, e, af) => ({ k: 'hex', a: add(p, dir, s), b: add(p, dir, e), af });
const box = (c, x, y, l, w, h) => ({ k: 'box', c, x, y, l, w, h });

/** Плавный поворот трубы радиуса r в углу p между направлениями d1 и d2; T — расстояние от угла до касания. */
function bend(p, d1, d2, T, r) {
  const half = Math.acos(Math.max(-1, Math.min(1, dot3(d1, d2)))) / 2;
  const R = T * Math.tan(half);
  if (R <= r * 1.03) return [ball(p, r), cone(p, d1, 0, T, r), cone(p, d2, 0, T, r)]; // слишком круто для тора
  const c = add(p, norm(add(d1, d2)), T / Math.cos(half));
  const start = add(p, d1, T);
  return [{ k: 'bend', c, x: norm(add(start, c, -1)), y: neg(d1), R, r, ang: Math.PI - 2 * half }];
}

// ---------- канализация ----------
// D, t — наружный Ø и глубина раструба; l1 — длина гладкого конца; b45, b87 — отводы [z1 до гладкого конца, z2 до дна раструба]
const HT = {
  32: { D: 44, t: 40, l1: 42, b45: [9, 12], b87: [19, 23] },
  40: { D: 53, t: 55, l1: 44, b45: [10, 14], b87: [23, 26] },
  50: { D: 63, t: 56, l1: 46, b45: [12, 16], b87: [28, 31] },
  // в каталоге у отвода 45° Ø75 z2 = 12 — меньше z1, похоже на опечатку; взято 21, как у соседних размеров
  75: { D: 88, t: 61, l1: 51, b45: [16, 21], b87: [40, 43] },
  90: { D: 105, t: 58, l1: 54, b45: [20, 25], b87: [46, 49] },
  110: { D: 125, t: 76, l1: 58, b45: [17, 24], b87: [57, 61] },
  125: { D: 143, t: 82, l1: 64, b45: [28, 34], b87: [65, 71] },
  160: { D: 181, t: 90, l1: 73, b45: [36, 46], b87: [83, 96] },
};
// тройники: [z1 вниз по потоку, z2 отвод, z3 вверх по потоку]
// (у 110/50 45° в каталоге z1 = 17, но это не сходится с длиной 152 = 58 + z1 + 94 — взят 0)
const TEE87 = { '32/32': [19, 21, 21], '40/40': [23, 25, 25], '50/40': [23, 30, 25], '50/50': [28, 30, 30], '75/50': [27, 43, 31],
  '75/75': [40, 43, 43], '90/50': [26, 50, 31], '90/75': [39, 51, 44], '90/90': [56, 70, 51], '110/50': [28, 60, 34],
  '110/75': [40, 60, 46], '110/110': [57, 64, 64], '125/110': [58, 70, 64], '125/125': [65, 71, 71], '160/110': [66, 87, 64], '160/160': [83, 91, 91] };
const TEE45 = { '32/32': [9, 40, 40], '40/40': [10, 50, 50], '50/40': [5, 57, 55], '50/50': [12, 62, 62], '75/50': [1, 79, 74],
  '75/75': [18, 92, 92], '90/50': [9, 90, 82], '90/75': [9, 103, 100], '90/90': [20, 110, 110], '110/50': [0, 104, 94],
  '110/75': [1, 120, 115], '110/110': [25, 135, 135], '125/110': [18, 144, 142], '125/125': [28, 152, 152], '160/110': [1, 228, 158], '160/160': [36, 194, 194] };

/** Размеры раструбной трубы и отводов; для диаметра не из каталога — по пропорции. */
export function htSize(d) {
  return HT[d] || { D: d * 1.1 + 6, t: 45 + d * 0.28, l1: 34 + d * 0.23, b45: [d * 0.22, d * 0.22 + 5], b87: [d * 0.52, d * 0.52 + 4] };
}
const tee87 = (m, b) => TEE87[`${m}/${b}`] || [b / 2 + 3, m / 2 + 6, b / 2 + 7];
const tee45 = (m, b) => TEE45[`${m}/${b}`] || [m * 0.2, m * 0.7 + b * 0.5, m * 0.35 + b * 0.85];

/** Раструб: дно на расстоянии s от p, t — глубина; валик под резиновое кольцо у устья. */
export function socket(p, dir, s, t, d) {
  const r = d / 2, { D } = htSize(d), wall = r + (D / 2 - r) * 0.5, top = D / 2;
  const at = (f) => s + t * f;
  return [
    cone(p, dir, s - 5, s + 2, r, wall), cone(p, dir, s + 2, at(0.62), wall),
    cone(p, dir, at(0.62), at(0.7), wall, top), cone(p, dir, at(0.7), at(0.87), top),
    cone(p, dir, at(0.87), at(0.93), top, wall + 0.8), cone(p, dir, at(0.93), s + t, wall + 0.8),
  ];
}

/** Открытый раструб для прибора: отверстие и резиновое кольцо. */
function openMouth(p, dir, s, t, d) {
  return { cut: [cone(p, dir, s, s + t + 1, d / 2 + 0.6)],
    seal: { name: 'Кольцо уплотнительное', look: 'rubber', add: [cone(p, dir, s + t * 0.72, s + t * 0.85, d / 2 + 1.2)],
      cut: [cone(p, dir, s + t * 0.7, s + t * 0.87, d / 2 - 1.8)] } };
}

/** Одно изделие HT: центр c и плечи { dir, d, z, up, open }; up — раструб, иначе гладкий конец. */
function htBody(c, arms, sc, name, bendT) {
  const body = { name, look: 'ht', add: [], cut: [] }, extra = [];
  const max = Math.max(...arms.map((a) => a.d));
  if (arms.length === 2 && bendT) {
    body.add.push(...bend(c, arms[0].dir, arms[1].dir, bendT, max / 2));
    for (const a of arms) if (a.z > bendT + 0.1) body.add.push(cone(c, a.dir, bendT, a.z, a.d / 2));
  } else {
    if (!(arms.length === 2 && dot3(arms[0].dir, arms[1].dir) < -0.99)) body.add.push(ball(c, max / 2));
    for (const a of arms) body.add.push(cone(c, a.dir, 0, a.z, a.d / 2));
  }
  for (const a of arms) {
    const t = htSize(a.d).l1 * sc;               // гладкий конец входит в раструб целиком
    if (a.up) body.add.push(...socket(c, a.dir, a.z, t, a.d));
    else body.add.push(cone(c, a.dir, a.z - 1, a.z + t, a.d / 2 - 0.3)); // гладкий конец уходит в раструб трубы
    if (a.open) { const m = openMouth(c, a.dir, a.z, t, a.d); body.cut.push(...m.cut); extra.push(m.seal); }
  }
  return [body, ...extra];
}

/**
 * Узел канализации. arms: [{ dir, d, up, open }]; up — выше по течению (там раструб).
 * Возвращает z — где у каждого плеча кончается фитинг (дно раструба или уступ гладкого конца) — и тела.
 */
function sewerJoint(p, arms, sc, name) {
  // изделие — по большему Ø; на плечо меньшего Ø ставится переход
  const main = arms.length > 2 ? mainPair(arms) : null, max = Math.max(...arms.map((a) => a.d));
  const turn = arms.length === 2 && dot3(arms[0].dir, arms[1].dir) > -0.99;
  const thin = arms.map((a) => a.d < max && (turn || !!main?.includes(a)));
  const j = sewerBody(p, arms.map((a, i) => (thin[i] ? { ...a, d: max, open: false } : a)), sc, name);
  const z = [...j.z], bodies = [...j.bodies];
  arms.forEach((a, i) => {
    if (!thin[i]) return;
    const l = htSize(max).l1 * sc, s = z[i] + l, t = htSize(a.d).l1 * sc, m = a.open ? openMouth(p, a.dir, s + 24 * sc, t, a.d) : null;
    z[i] = s + 24 * sc;
    bodies.push({ name: `Переход ${max}→${a.d}`, look: 'ht', cut: m?.cut || [], add: [
      cone(p, a.dir, s - l, s, max / 2 - 0.3), cone(p, a.dir, s, s + 18 * sc, max / 2, a.d / 2), cone(p, a.dir, s + 18 * sc, z[i], a.d / 2),
      ...(a.up ? socket(p, a.dir, z[i], t, a.d) : [cone(p, a.dir, z[i] - 1, z[i] + t, a.d / 2 - 0.3)])] }, ...(m ? [m.seal] : []));
  });
  return { z, bodies };
}

/** Соосная пара плеч — магистраль; первым идёт плечо вниз по течению. */
function mainPair(arms) {
  for (const strict of [true, false]) for (const a of arms) for (const b of arms) if (a !== b && dot3(a.dir, b.dir) < -0.99 && !(strict && a.up)) return [a, b];
  return null;
}

function sewerBody(p, arms, sc, name) {
  const vert = (a) => Math.abs(a.dir.z) > 0.99, horiz = (a) => Math.abs(a.dir.z) < 0.15;
  const S = Math.SQRT1_2;
  const b45 = (d) => htSize(d).b45.map((v) => v * sc), l1 = (d) => htSize(d).l1 * sc;
  if (arms.length === 1) {
    const [a] = arms;
    return { z: [0], bodies: [{ name, look: 'ht', add: [cone(p, a.dir, -4, 6, htSize(a.d).D / 2), cone(p, a.dir, 6, 34 * sc, a.d / 2 + 3)] }] };
  }
  if (arms.length === 2) {
    const [a, b] = arms, c = dot3(a.dir, b.dir), max = Math.max(a.d, b.d);
    if (c < -0.99) { // переход
      const big = a.d >= b.d ? a : b, small = big === a ? b : a;
      const z = arms.map((q) => (q === small ? 24 : 6) * sc);
      return { z, bodies: [{ name, look: 'ht', add: [cone(p, big.dir, 0, z[arms.indexOf(big)], big.d / 2),
        cone(p, small.dir, 0, 18 * sc, big.d / 2, small.d / 2), cone(p, small.dir, 18 * sc, 24 * sc, small.d / 2),
        ...arms.flatMap((q, i) => (q.up ? socket(p, q.dir, z[i], l1(q.d), q.d) : [cone(p, q.dir, z[i] - 1, z[i] + l1(q.d), q.d / 2 - 0.3)]))] }] };
    }
    const down = arms.find((q) => !q.up), up = arms.find((q) => q !== down);
    // с вертикали на горизонталь и горизонтальный поворот — два отвода по 45°; с горизонтали вниз — один 87°
    if (down && Math.abs(c) < 0.15 && !vert(down)) {
      const [z1, z2] = b45(max), k = (z1 + l1(max) + z2) * S;
      const p1 = add(p, down.dir, k), p2 = add(p, up.dir, k), diag = norm(add(p2, p1, -1));
      const one = (at, out, link, upArm) => htBody(at, [out, link].map((q, i) => ({ ...q, d: max, z: (i === 0) === upArm ? z2 : z1, up: (i === 0) === upArm })),
        sc, 'Отвод 45°', Math.min(z1, z2));
      return { z: arms.map((q) => k + (q === up ? z2 : z1)),
        bodies: [...one(p1, down, { dir: diag }, false), ...one(p2, up, { dir: neg(diag) }, true)] };
    }
    const turn = Math.PI - Math.acos(Math.max(-1, Math.min(1, c)));
    const [z1, z2] = (turn > Math.PI / 3 ? htSize(max).b87 : htSize(max).b45).map((v) => v * sc);
    const zs = arms.map((q) => (q.up ? z2 : z1));
    return { z: zs, bodies: htBody(p, arms.map((q, i) => ({ ...q, d: max, z: zs[i] })), sc, name, Math.min(z1, z2)) };
  }
  // тройники и крестовины: ищем магистраль
  const main = mainPair(arms);
  const rest = arms.filter((a) => !main?.includes(a));
  const m = main ? Math.max(main[0].d, main[1].d) : Math.max(...arms.map((a) => a.d));
  const br = Math.max(...rest.map((a) => a.d));
  // вертикальный подвод в горизонтальную магистраль — косой тройник 45° и отвод 45°
  if (main && rest.length === 1 && !main[0].up && horiz(main[0]) && vert(rest[0]) && rest[0].dir.z > 0 && br <= m) {
    const [down, upm] = main, [v] = rest;
    const [t1, t2, t3] = tee45(m, br).map((q) => q * sc), [z1, z2] = b45(br), k = (t2 + l1(br) + z1) * S;
    const pt = add(p, down.dir, k), pb = add(p, v.dir, k), diag = norm(add(pb, pt, -1));
    const z = arms.map((q) => (q === down ? k + t1 : q === upm ? t3 - k : k + z2));
    return { z, bodies: [
      ...htBody(pt, [{ ...down, d: m, z: t1 }, { ...upm, d: m, z: t3 }, { dir: diag, d: br, z: t2, up: true }], sc, name),
      ...htBody(pb, [{ dir: neg(diag), d: br, z: z1 }, { ...v, z: z2 }], sc, 'Отвод 45°', Math.min(z1, z2))] };
  }
  const [t1, t2, t3] = tee87(m, Math.min(br, m)).map((q) => q * sc);
  const z = arms.map((a) => (main?.includes(a) ? (a.up ? t3 : t1) : t2));
  return { z, bodies: htBody(p, arms.map((a, i) => ({ ...a, d: main?.includes(a) ? m : a.d, z: z[i] })), sc, name) };
}

/** Сколько места по высоте занимают фитинги подъёма Ø d; main — Ø магистрали, если внизу тройник (0 — отвод). */
export function riserSpace(main, d) {
  const { b45: [z1, z2], b87, l1 } = htSize(d);
  return ((main ? tee45(main, d)[1] : z2) + l1 + z1) * Math.SQRT1_2 + z2 + l1 + b87[0]; // внизу 2 × 45°, наверху 87°
}

// ---------- водопровод ----------
/** PP-R: D — наружный Ø корпуса, L — от центра до торца, depth — глубина раструба. */
export const pprSize = (d) => ({ D: d * 1.4, L: d / 2 + 9 + d * 0.35, depth: 11 + d * 0.175 });
// медь под пайку: глубина раструба по Ø трубы
const CUP = { 12: 8.6, 15: 10.6, 18: 12.6, 22: 15.4, 28: 18.4, 35: 23, 42: 27 };
const cup = (d) => CUP[d] || d * 0.65;
const slide = (d) => 2.6 + d * 0.777;              // надвижная гильза PEX: 15 мм у Ø16, 22 мм у Ø25
const isStraight = (arms) => arms.length === 2 && dot3(arms[0].dir, arms[1].dir) < -0.99;

/** Плечо с латунным сердечником: press — стальная гильза обжата, axial — латунная надвинута. */
const coreArm = (p, a, L, S) => [cone(p, a.dir, 0, L - S + 1, a.d * 0.31 + 1 + a.d * 0.06), cone(p, a.dir, L - S - 4, L - S, a.d / 2 + 2.8)];

/**
 * Виды соединений. look — материал корпуса; length — от центра до торца; reach — на сколько длиннее плечо
 * меньшего диаметра; arm — форма плеча; extra — детали на трубе у плеча; hub — форма середины; R — радиус корпуса.
 */
const FAMILY = {
  ppr: {
    look: 'ppr', R: (d) => pprSize(d).D / 2, plate: (d) => Math.max(17, pprSize(d).D / 2 + 1),
    length: (d, arms) => (isStraight(arms) ? pprSize(d).depth + 2 : pprSize(d).L), depth: (d) => pprSize(d).depth, reach: () => 19,
    hub: (p, arms, d) => (isStraight(arms) ? [] : [ball(p, pprSize(d).D / 2)]),
    arm(p, a, L, body) {
      const R = pprSize(body).D / 2, r = pprSize(a.d).D / 2, out = [cone(p, a.dir, 0, L, R)];
      let end = L;
      if (a.d < body) { out.push(cone(p, a.dir, L, L + 5, R, r), cone(p, a.dir, L + 5, L + 19, r)); end = L + 19; }
      // утолщение у торца и валик сварки
      out.push(cone(p, a.dir, end - 5, end - 4, r, r + 1.2), cone(p, a.dir, end - 4, end - 1, r + 1.2), cone(p, a.dir, end - 1, end, r + 1.2, r + 0.4),
        ring(p, a.dir, end + 0.4, a.d / 2 + 0.7, 1.5));
      return out;
    },
    extra: () => [],
  },
  press: {
    look: 'brass', R: (d) => d * 0.7, plate: () => 13, length: (d) => d / 2 + 28, depth: () => 24, reach: () => 0,
    hub: (p, arms, d) => [ball(p, (d * 0.62 + 1) * 1.12)],
    arm: (p, a, L) => [cone(p, a.dir, 0, L - 20, a.d * 0.62 + 1), cone(p, a.dir, L - 25, L - 21, a.d / 2 + 2.8)],
    extra: (p, a, L) => [{ name: 'Гильза пресс-фитинга', look: 'steel',
      add: [cone(p, a.dir, L - 22, L, a.d / 2 + 1.6), ...[17, 6].map((o) => ring(p, a.dir, L - o, a.d / 2 + 1.5, 0.9))] }],
  },
  axial: {
    look: 'brass', R: (d) => d * 0.68, plate: () => 13, length: (d) => d / 2 + 11 + slide(d), depth: (d) => slide(d) + 2, reach: () => 0,
    hub: (p, arms, d) => [ball(p, d * 0.48)],
    arm: (p, a, L) => coreArm(p, a, L, slide(a.d)),
    extra(p, a, L) {
      const S = slide(a.d), r = a.d / 2 + 2.6;
      return [{ name: 'Гильза надвижная', look: 'bronze', add: [cone(p, a.dir, L - S + 0.4, L - S + 1.6, r - 1, r), cone(p, a.dir, L - S + 1.6, L - 1.2, r), cone(p, a.dir, L - 1.2, L, r, r - 1),
        ring(p, a.dir, L - S / 2, r - 0.3, 0.8)] }];
    },
  },
  solder: {
    look: 'copper', R: (d) => d / 2 + 1.4, plate: (d) => Math.max(13, d / 2 + 3), depth: cup,
    // плавный отвод радиусом 0,7 Ø; у тройника — прямая врезка
    length(d, arms) {
      if (isStraight(arms)) return cup(d) + 2;
      const half = arms.length === 2 ? Math.acos(Math.max(-1, Math.min(1, dot3(arms[0].dir, arms[1].dir)))) / 2 : Math.PI / 4;
      return d * 0.7 / Math.tan(half) + 1 + cup(d);
    },
    reach: (d) => 4 + cup(d),
    hub(p, arms, d, L) {
      const r = d / 2 + 0.6;
      if (isStraight(arms)) return [];
      return arms.length === 2 ? bend(p, arms[0].dir, arms[1].dir, L - cup(d) - 1, r) : [ball(p, r)];
    },
    arm(p, a, L, body, bent) {
      const R = body / 2 + 1.4, r = a.d / 2 + 1.4, s = L - cup(body), out = [cone(p, a.dir, bent ? s - 1.2 : 0, s, R - 0.8), cone(p, a.dir, s - 0.2, s + 1, R - 0.8, R)];
      if (a.d === body) return [...out, cone(p, a.dir, s + 1, L, R)];
      return [...out, cone(p, a.dir, s + 1, L, R), cone(p, a.dir, L, L + 4, R, r), cone(p, a.dir, L + 4, L + 4 + cup(a.d), r)];
    },
    extra: (p, a, L) => [{ name: 'Паяный шов', look: 'solder', add: [cone(p, a.dir, L - 0.2, L + 1.6, a.d / 2 + 1.3, a.d / 2 + 0.2)] }],
  },
};

// внутренняя резьба: название, радиус отверстия, размер шестигранника под ключ
const THREADS = [[20, '½″', 9.3, 29], [25, '¾″', 12.1, 36], [32, '1″', 15.2, 43], [40, '1¼″', 19.5, 52], [50, '1½″', 22.4, 58], [Infinity, '2″', 28.3, 72]];

const threadLength = (F) => (F === FAMILY.ppr ? 26 : 12) + 16;

/** Муфта с внутренней резьбой на торце плеча; face — до поверхности стены: резьба кончается ровно на ней. */
function threadEnd(p, dir, s, d, F, face) {
  const [, size, bore, af] = THREADS.find(([max]) => d <= max), R = af / 2 + 3.5, D = F.R(d) * 2;
  if (face && face < s + threadLength(F)) {
    const r = Math.max(F.plate(d), bore + 3.5);
    return [{ name: 'Вывод с резьбой', look: F.look, add: [cone(p, dir, 0, face - 4, r)], cut: [cone(p, dir, Math.min(4, face / 3), face + 1, bore)] },
      { name: `Резьба ${size} внутренняя`, look: 'brass', add: [cone(p, dir, face - 6, face, bore + 3)], cut: [cone(p, dir, face - 7, face + 1, bore)] }];
  }
  const stub = face ? face - threadLength(F) - s : 0;
  if (stub > 0.5) return [{ name: `Труба Ø${d}`, look: F === FAMILY.solder ? 'copper' : 'system', add: [cone(p, dir, s - 2, s + stub + 2, d / 2)] }, ...threadEnd(p, dir, s + stub, d, F)];
  const plastic = F === FAMILY.ppr, n = 16, b = s + (plastic ? 26 : 12);
  return [
    { name: plastic ? 'Муфта комбинированная' : 'Муфта с внутренней резьбой', look: plastic ? 'ppr' : 'brass', cut: [cone(p, dir, b - (plastic ? 6 : 3), b + 1, bore)], add: plastic
      ? [cone(p, dir, s, s + 10, D / 2), cone(p, dir, s + 10, s + 15, D / 2, R), cone(p, dir, s + 15, b, R)]
      : [cone(p, dir, s - 2, s, D / 2), cone(p, dir, s, s + 7, D / 2, af / 2 - 1), cone(p, dir, s + 7, b, af / 2 - 1)] },
    { name: `Резьба ${size} внутренняя`, look: 'brass', add: [hex(p, dir, b, b + n - 3, af), cone(p, dir, b + n - 3, b + n, af / 2 - 1)],
      cut: [cone(p, dir, b - 1, b + n + 1, bore)] },
  ];
}

/** Водорозетка: угольник с резьбой ½″ и пластиной с двумя ушками под саморезы. */
function wallPlate(p, arm, n, F, L, face) {
  const R = F.plate(arm.d), front = face ? face - 4 : Math.max(20, R + 3), back = -R - 3, side = norm(cross(arm.dir, n)), plate = add(p, n, back + 2);
  const wide = Math.max(25, R + 8), ears = [1, -1].map((k) => add(p, side, wide * k));
  return [
    { name: 'Водорозетка', look: F === FAMILY.ppr ? 'ppr' : 'brass', add: [
      cone(p, n, back + 2, front, R), ball(p, R * 0.98), ...F.arm(p, arm, L, arm.d),
      box(plate, side, arm.dir, 2 * wide, 22, 4), ...ears.map((e) => cone(e, n, back, back + 4, 11))],
    cut: [cone(p, n, 4, front + 1, 9.3), ...ears.map((e) => cone(e, n, back - 1, back + 5, 2.8))] },
    { name: 'Резьба ½″ внутренняя', look: 'brass', add: [cone(p, n, front - 2, front + 4, 13.5)], cut: [cone(p, n, front - 3, front + 5, 9.3)] },
    ...F.extra(p, arm, L),
  ];
}

const plateReach = (F, d) => Math.max(20, F.plate(d) + 3) + 4;
/** От оси водорозетки до её торца. */
export const plateFront = (kind, d) => plateReach(FAMILY[kind], d);
/** От центра до торца уголка 90°. */
export const elbowLength = (kind, d) => FAMILY[kind].length(d, [{ dir: { x: 1, y: 0, z: 0 } }, { dir: { x: 0, y: 1, z: 0 } }]);

function waterJoint(p, arms, sc, name, F) {
  const pipes = arms.filter((a) => !a.open), open = arms.find((a) => a.open);
  const max = Math.max(...arms.map((a) => a.d));
  if (open && pipes.length === 1 && Math.abs(dot3(pipes[0].dir, open.dir)) < 0.1 && Math.abs(pipes[0].dir.z) > 0.9) {
    const L = Math.max(F.length(max, arms), F.plate(max) + F.depth(max)) * sc;
    return { z: arms.map((a) => (a.open ? 0 : L)), bodies: wallPlate(p, pipes[0], open.dir, F, L, open.face) };
  }
  if (arms.length === 1) { // заглушка
    const a = arms[0], R = F.R(max), t = F.depth(max);
    return { z: [0], bodies: [{ name, look: F.look, add: [cone(p, a.dir, -4, F === FAMILY.press || F === FAMILY.axial ? 2 : t, R), cone(p, a.dir, -7, -4, R - 3, R)] }, ...F.extra(p, a, t)] };
  }
  const L = F.length(max, arms) * sc;
  const z = arms.map((a) => L + (a.d < max ? F.reach(a.d) : 0));
  const threads = arms.map((a, i) => (a.open ? threadEnd(p, a.dir, z[i], a.d, F, a.face) : []));
  // до поверхности стены ближе, чем длина муфты: резьба прямо в корпусе фитинга, как у водорозетки
  const inBody = (a) => a.open && a.face && a.face < z[arms.indexOf(a)] + threadLength(F);
  const full = arms.filter((a) => !inBody(a));
  const body = { name, look: F.look, cut: [], add: [...F.hub(p, arms, max, L), ...full.flatMap((a) => F.arm(p, a, L, max, arms.length === 2 && !isStraight(arms)))] };
  return { z, bodies: [body, ...full.flatMap((a) => F.extra(p, a, z[arms.indexOf(a)])), ...threads.flat()] };
}

/** Узел: kind — 'sewer' или вид соединения из FAMILY; sc < 1 — изделие не помещается и показано уменьшенным. */
export const joint = (kind, p, arms, sc, name) => (kind === 'sewer' ? sewerJoint(p, arms, sc, name) : waterJoint(p, arms, sc, name, FAMILY[kind]));

/** Цветные метки на медной трубе — чтобы отличать ХВС от ГВС. */
export function marks(a, dir, len, d) {
  if (len < 60) return [];
  const n = Math.max(1, Math.round(len / 700));
  return Array.from({ length: n }, (_, i) => len * (i + 0.5) / n).map((s) => ({ name: 'Метка системы', look: 'system', add: [cone(a, dir, s - 12, s + 12, d / 2 + 0.6)] }));
}

/** Поворот самой трубы (металлопластик гнут без фитинга). */
export const pipeBend = (p, d1, d2, T, d) => bend(p, d1, d2, T, d / 2);

export const MANIFOLD = { pitch: 50, start: 70, outlet: 40, half: 25 };

/**
 * Коллектор 3/4″ с регулирующими кранами и выходами 3/4″ «евроконус» через 50 мм.
 * p — точка подвода подачи, u — вдоль стены, n — от стены, out — куда смотрят выходы, lane — от стены до оси.
 */
export function manifold(p, u, n, out, count, lane, name) {
  const { pitch, start, half } = MANIFOLD;
  const top = neg(out), s0 = start, s1 = start + Math.max(count, 1) * pitch;
  const bodies = [{ name, look: 'brass', cut: [], add: [cone(p, u, s0, s1, 16)] },
    { name: 'Накидная гайка подачи', look: 'brass', add: [hex(p, u, s0 - 16, s0, 37), cone(p, u, s0 - 22, s0 - 16, 14)] },
    { name: 'Заглушка коллектора', look: 'brass', add: [hex(p, u, s1, s1 + 7, 32), hex(p, u, s1 + 7, s1 + 15, 17)] }];
  for (let i = 0; i < count; i++) {
    const c = add(p, u, s0 + half + i * pitch);
    bodies[0].add.push(ball(c, 20), cone(c, out, 0, 26, 12.5), cone(c, top, 0, 24, 11));
    bodies.push({ name: 'Гайка «евроконус» 3/4″', look: 'brass', add: [hex(c, out, 26, 42, 30), cone(c, out, 42, 45, 13, 10)] },
      { name: 'Ручка крана', look: 'system', add: [cone(c, top, 24, 28, 13, 15), cone(c, top, 28, 42, 15), cone(c, top, 42, 46, 15, 12)] });
  }
  const up = out;
  for (const s of [s0 + 2, s1 - 2]) { // кронштейны до стены
    const c = add(p, u, s);
    bodies.push({ name: 'Кронштейн', look: 'steel', add: [cone(c, u, -5, 5, 19), box(add(c, n, -lane / 2), n, up, lane, 20, 4), box(add(c, n, -lane + 1.5), up, u, 60, 24, 3)] });
  }
  return bodies;
}

/** Гильза в стене — отрезок трубы большего диаметра. */
export function sleeve(a, dir, len, d, name) {
  return { name, look: 'steel', add: [cone(a, dir, 0, len, d / 2 + Math.max(5, d * 0.12))], cut: [cone(a, dir, -1, len + 1, d / 2 + Math.max(3, d * 0.06))] };
}

/** Отрезок трубы от a вдоль dir; socketAt — раструб на дальнем конце. */
export function pipe(a, dir, len, d, name, withSocket, look = 'system') {
  const t = withSocket ? htSize(d).t : 0;
  return { name, look, add: [cone(a, dir, 0, len - t + (withSocket ? 1 : 0), d / 2), ...(withSocket ? socket(a, dir, len - t, t, d) : [])] };
}
