import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computePlan, classifyNode, sizeFitting } from '../js/planner.js';
import { newProject, makeSource, makeFixture, makeOutlet } from '../js/model.js';
import { demoProject } from './demo.js';

globalThis.structuredClone ??= (o) => JSON.parse(JSON.stringify(o));


// Ключи графа сторон: узел — «x:y#сектор», ребро — «x:y|x:y#L/R» или «pass:…». Помощники по оси стены:
const hAt = (r, base) => [...r.heights].find(([k]) => k.startsWith(`${base}#`))?.[1];
const baseEdges = (r) => [...r.edges].filter((id) => !id.startsWith('pass:')).map((id) => id.split('#')[0]);
const hasEdge = (r, base) => baseEdges(r).includes(base);

const X = { x: 1, y: 0, z: 0 }, NX = { x: -1, y: 0, z: 0 }, Y = { x: 0, y: 1, z: 0 }, Z = { x: 0, y: 0, z: 1 };

test('классификация узлов', () => {
  assert.equal(classifyNode([X, NX], false), null);
  assert.equal(classifyNode([X, Y], false).name, 'Уголок 90°');
  assert.deepEqual([classifyNode([X, Y], true).name, classifyNode([X, Y], true).qty], ['Отвод 45°', 2]); // горизонтальный поворот канализации
  assert.equal(classifyNode([X, Z], true).qty, 2);                                     // с вертикали на горизонталь
  assert.equal(classifyNode([X, { x: 0, y: 0, z: -1 }], true).name, 'Отвод 87°');      // с горизонтали вниз
  assert.equal(classifyNode([X, NX, Y], false).kind, 'tee');
  assert.equal(classifyNode([X, NX, Z], true).name, 'Тройник 45° (косой)');
  assert.equal(classifyNode([X, NX, Y], true).name, 'Тройник 87°');            // горизонтальное ответвление
  assert.equal(classifyNode([X, NX, Z], false).name, 'Тройник 90°');          // водопровод не меняется
  assert.equal(classifyNode([X, Y, Z], false).kind, 'tee3d');
  assert.equal(classifyNode([X, NX, Y, { x: 0, y: -1, z: 0 }], false).kind, 'cross');
});

test('L-образная трасса: уголок в углу, водорозетка у прибора', () => {
  const p = newProject();
  p.walls.push({ id: 'a', x1: 0, y1: 0, x2: 2000, y2: 0 }, { id: 'b', x1: 2000, y1: 0, x2: 2000, y2: 2000 });
  p.points.push(makeSource('cold', 0, 0, 0, 1));
  p.points.push(makeFixture('washbasin', 2000, 1000, -1, 0));
  const r = computePlan(p).systems.cold;
  assert.equal(r.horizLen, 3000);
  assert.deepEqual(r.fittings.map((f) => f.name).sort(), ['Уголок 90° Ø20', 'Уголок 90° Ø20', 'Уголок 90° Ø20']);
  // ввод (вертикаль 0, т.к. высота 300 = высота трассы) → выход из стены; угол; прибор → подъём
  assert.equal(r.vertLen, 250);
  assert.deepEqual(r.runs.map((x) => x.len).sort(), [1000, 2000]);
});

test('прибор посреди прямой трассы даёт тройник с перпендикулярным отводом', () => {
  const p = newProject();
  p.walls.push({ id: 'a', x1: 0, y1: 0, x2: 4000, y2: 0 });
  p.points.push(makeSource('cold', 0, 0, 0, 1));
  p.points.push(makeFixture('toilet', 1500, 0, 0, 1));
  p.points.push(makeFixture('washer', 3000, 0, 0, 1));
  const r = computePlan(p).systems.cold;
  const tee = r.fittings.find((f) => f.kind === 'tee');
  assert.ok(tee && /Унитаз/.test(tee.note));
});

test('канализация: уклон и предупреждение о низком сливе', () => {
  const p = newProject();
  p.walls.push({ id: 'a', x1: 0, y1: 0, x2: 6000, y2: 0 });
  p.points.push(makeOutlet(0, 0, 0, 1, 100));
  p.points.push(makeFixture('bath', 5000, 0, 0, 1)); // 100 + 3% * 5000 = 250 > 150
  const plan = computePlan(p);
  assert.equal(Math.round(hAt(plan.systems.sewer, '5000:0')), 250);
  assert.ok(plan.warnings.some((w) => /Ванна/.test(w)));
});

test('демо-проект считается целиком', () => {
  const plan = computePlan(demoProject());
  for (const s of ['cold', 'hot', 'sewer']) assert.ok(plan.systems[s].horizLen > 0, s);
  const sewer = plan.bom.find((b) => b.sys === 'sewer');
  assert.deepEqual(sewer.pipes.map((p) => p.d), [110, 50]);
});

const line = (...fixtures) => {
  const p = newProject();
  p.walls.push({ id: 'a', x1: 0, y1: 0, x2: 6000, y2: 0 });
  p.points.push(makeOutlet(0, 0, 0, 1, 100));
  for (const [k, x] of fixtures) p.points.push(makeFixture(k, x, 0, 0, 1));
  return computePlan(p).systems.sewer;
};
const edgeAt = (r, x) => [...r.edges].filter((id) => !id.startsWith('pass:')).find((id) => { const [a, b] = id.split('#')[0].split('|').map((k) => +k.split(':')[0]); return Math.min(a, b) <= x && x < Math.max(a, b); });

test('Ø110 от унитаза до стояка, дальше — общий Ø', () => {
  const r = line(['toilet', 1500], ['washbasin', 3000]);
  assert.equal(r.edgeDiam.get(edgeAt(r, 500)), 110);
  assert.equal(r.edgeDiam.get(edgeAt(r, 2000)), 50);
  const tee = r.fittings.find((f) => f.kind === 'tee');
  assert.equal(tee.name, 'Тройник 45° (косой) Ø110');
  assert.deepEqual(tee.reducers, ['Переход 110→50']);
  assert.equal(r.connections.find((c) => c.point.name === 'Унитаз').d, 110);
});

test('раковина между стояком и унитазом — тройник 110×50', () => {
  const r = line(['washbasin', 1500], ['toilet', 3000]);
  assert.equal(r.edgeDiam.get(edgeAt(r, 2000)), 110);
  assert.equal(r.edgeDiam.get(edgeAt(r, 500)), 110);
  assert.equal(r.fittings.find((f) => f.kind === 'tee').name, 'Тройник 45° (косой) Ø110×50');
});

test('старый проект без drainDiameter: унитаз получает 110', async () => {
  const { normalizeProject } = await import('../js/model.js');
  const p = normalizeProject({ points: [{ id: 'x', type: 'fixture', preset: 'toilet', name: 'Унитаз' },
    { id: 'y', type: 'fixture', preset: 'washbasin', name: 'Раковина' }] });
  assert.equal(p.points[0].drainDiameter, 110);
  assert.equal(p.points[1].drainDiameter, 0);
});

test('sizeFitting: уголок разных диаметров = уголок по большему + переход', () => {
  assert.deepEqual(sizeFitting({ kind: 'elbow', name: 'Отвод 87°' }, [110, 50]),
    { name: 'Отвод 87° Ø110', reducers: ['Переход 110→50'] });
});

test('уклон по диаметрам: Ø110 — 2%, Ø50 — 3% по умолчанию, можно переопределить', () => {
  const p = newProject();
  p.walls.push({ id: 'a', x1: 0, y1: 0, x2: 6000, y2: 0 });
  p.points.push(makeOutlet(0, 0, 0, 1, 100));
  p.points.push(makeFixture('toilet', 1000, 0, 0, 1));
  p.points.push(makeFixture('washbasin', 3000, 0, 0, 1));
  let h = computePlan(p).systems.sewer.heights;
  assert.equal(Math.round(hAt({ heights: h }, '1000:0')), 120);  // 100 + 2% × 1000
  assert.equal(Math.round(hAt({ heights: h }, '3000:0')), 180);  // 120 + 3% × 2000
  p.settings.sewerSlopes = { 110: 1.5, 50: 2.5 };
  h = computePlan(p).systems.sewer.heights;
  assert.equal(Math.round(hAt({ heights: h }, '1000:0')), 115);
  assert.equal(Math.round(hAt({ heights: h }, '3000:0')), 165);
});

test('старый общий уклон переносится на основной диаметр', async () => {
  const { normalizeProject, slopeFor } = await import('../js/model.js');
  const p = normalizeProject({ settings: { sewerSlope: 2.5, sewerDiameter: 50 } });
  assert.equal(slopeFor(p.settings, 50), 2.5);
  assert.equal(slopeFor(p.settings, 110), 2);
  assert.equal(p.settings.sewerSlope, undefined);
});

test('развертка: по стороне стены — прибор и трубы только на своей стороне', async () => {
  const { elevationData } = await import('../js/elevation.js');
  const p = demoProject();
  const data = elevationData(p, computePlan(p));
  const wall1 = data.filter((d) => d.index === 1);
  assert.equal(wall1.length, 1);                          // наружная стена — только внутренняя сторона
  const d = wall1[0];
  const sink = d.points.find((x) => x.p.name === 'Мойка');
  assert.equal(Math.round(sink.u), 5000);                 // смотрим из помещения: слева направо = вдоль X
  assert.ok(d.risers.some((r) => r.point.name === 'Мойка' && r.sys === 'hot' && r.vertical === 150));
  assert.ok(d.pipes.some((x) => x.sys === 'sewer' && x.h2 !== x.h1)); // канализация с уклоном
  // перегородка санузла (стена 5, x=2000): приборы со стороны санузла, трубы на кухню — снаружи санузла
  const wall5 = data.filter((x) => x.index === 5);
  const inside = wall5.find((x) => x.points.some((q) => q.p.name === 'Раковина'));
  assert.ok(inside && inside.points.every((q) => q.p.nx === -1));
});

test('ГВС на своей высоте: трасса и вертикальные отводы считаются от неё', async () => {
  const { normalizeProject } = await import('../js/model.js');
  const p = newProject();
  p.settings.waterRouteHeight = 300;
  p.settings.hotRouteHeight = 450;
  p.walls.push({ id: 'a', x1: 0, y1: 0, x2: 3000, y2: 0 });
  p.points.push(makeSource('cold', 0, 0, 0, 1), makeSource('hot', 500, 0, 0, 1));
  p.points.push(makeFixture('washbasin', 2000, 0, 0, 1)); // выход 550
  const plan = computePlan(p);
  assert.equal(plan.systems.cold.connections.find((c) => c.point.name === 'Раковина').vertical, 250);
  assert.equal(plan.systems.hot.connections.find((c) => c.point.name === 'Раковина').vertical, 100);
  assert.equal(hAt(plan.systems.hot, '2000:0'), 450);
  // старый проект без настройки: ГВС на 100 мм выше ХВС
  assert.equal(normalizeProject({ settings: { waterRouteHeight: 250 } }).settings.hotRouteHeight, 350);
});

// Квадратная комната 4×4 м: ввод в углу (0,0), прибор в противоположном углу — два равных пути.
const square = () => {
  const p = newProject();
  const W = (id, x1, y1, x2, y2) => p.walls.push({ id, x1, y1, x2, y2 });
  W('t', 0, 0, 4000, 0); W('r', 4000, 0, 4000, 4000); W('b', 4000, 4000, 0, 4000); W('l', 0, 4000, 0, 0);
  p.points.push(makeSource('cold', 0, 0, 1, 0));
  p.points.push(makeFixture('toilet', 4000, 3000, -1, 0));
  return p;
};
const usesWall = (plan, sys, y) => baseEdges(plan.systems[sys]).some((id) => id.split('|').every((k) => +k.split(':')[1] === y));

test('ручная правка: запрет участка уводит трассу на другую сторону', () => {
  const p = square();
  const auto = computePlan(p);
  assert.ok(usesWall(auto, 'cold', 0)); // по умолчанию — по верхней стене
  p.routes.push({ id: 'b1', kind: 'block', sys: 'all', x1: 1000, y1: 0, x2: 2000, y2: 0 });
  const plan = computePlan(p);
  assert.ok(!usesWall(plan, 'cold', 0) || !hasEdge(plan.systems.cold, '1000:0|2000:0'));
  assert.ok(usesWall(plan, 'cold', 4000));
  assert.deepEqual(plan.warnings.filter((w) => !/Канализация/.test(w)), []);
});

test('ручная правка: прибор подключается через ручной участок', () => {
  const p = square();
  p.routes.push({ id: 'm1', kind: 'manual', sys: 'cold', x1: 0, y1: 4000, x2: 4000, y2: 4000, nx: 0, ny: -1 });
  const cold = computePlan(p).systems.cold;
  assert.ok(hasEdge(cold, '0:4000|4000:4000'));
  assert.ok(!usesWall({ systems: { cold } }, 'cold', 0));          // верхняя стена больше не нужна
  assert.ok(!cold.fittings.some((f) => f.kind === 'cap'));
});

test('ручная правка: тупиковый ручной участок получает заглушку', () => {
  const p = square();
  p.points[1].y = 500; // прибор у верхнего угла — ручной участок внизу в стороне от пути
  p.routes.push({ id: 'm1', kind: 'manual', sys: 'cold', x1: 0, y1: 4000, x2: 1000, y2: 4000, nx: 0, ny: -1 });
  const plan = computePlan(p);
  const cold = plan.systems.cold;
  assert.ok(hasEdge(cold, '0:4000|1000:4000'));
  assert.ok(usesWall(plan, 'cold', 0));                            // прибор — по короткому пути сверху
  assert.ok(cold.fittings.some((f) => f.kind === 'cap' && f.x === 1000 && f.y === 4000));
  assert.ok(plan.warnings.some((w) => /тупиковый/.test(w)));
});

test('ручная правка вне стены — предупреждение, не учитывается', () => {
  const p = square();
  p.routes.push({ id: 'x', kind: 'manual', sys: 'cold', x1: 1000, y1: 1000, x2: 2000, y2: 1000 });
  assert.ok(computePlan(p).warnings.some((w) => /не лежит на стене/.test(w)));
});

// Две комнаты 0..4000 × 0..3000, перегородка x=2000 от y=0 до y=2000 (свободный торец, проём ниже).
const twoRooms = (passPenalty) => {
  const p = newProject();
  p.settings.passPenalty = passPenalty;
  const W = (id, x1, y1, x2, y2) => p.walls.push({ id, x1, y1, x2, y2, thickness: 120 });
  W('t', 0, 0, 4000, 0); W('r', 4000, 0, 4000, 3000); W('b', 4000, 3000, 0, 3000); W('l', 0, 3000, 0, 0);
  W('m', 2000, 0, 2000, 2000);
  p.points.push(makeSource('cold', 2000, 500, -1, 0));          // левая сторона перегородки
  p.points.push(makeFixture('washer', 2000, 500, 1, 0));        // та же точка, правая сторона
  p.points[1].drain = false;
  return p;
};
const kinds = (r) => r.fittings.map((f) => f.kind);

test('стороны стен: прибор за стеной — проход сквозь стену (гильза)', () => {
  const p = twoRooms(1500);
  p.settings.waterInWall = false;                                 // открытая прокладка: нужна гильза
  const plan = computePlan(p);
  const cold = plan.systems.cold;
  assert.equal(kinds(cold).filter((k) => k === 'pass').length, 1);
  assert.ok(cold.fittings.find((f) => f.kind === 'pass').name.startsWith('Гильза'));
  assert.equal(Math.round(cold.horizLen), 120);                  // только толщина стены
  assert.ok(plan.graph.exteriorBlocked);
});

test('стороны стен: при дорогом проходе трасса огибает свободный торец перегородки', () => {
  const cold = computePlan(twoRooms(100000)).systems.cold;
  assert.ok(!kinds(cold).includes('pass'));
  assert.ok(kinds(cold).includes('uturn'));
  assert.equal(Math.round(cold.horizLen), 3000);                 // 1500 вниз до торца и 1500 обратно
});

test('стороны стен: трасса не выходит на улицу (внешнюю сторону наружных стен)', () => {
  const p = twoRooms(100000);
  p.walls.find((w) => w.id === 'm').y2 = 3000;                   // перегородка глухая — обойти нельзя
  const plan = computePlan(p);
  const cold = plan.systems.cold;
  // единственный путь — сквозь перегородку; по наружным стенам снаружи обойти нельзя
  assert.equal(kinds(cold).filter((k) => k === 'pass').length, 1);
  assert.equal(Math.round(cold.horizLen), 120);
});

test('стороны стен: прибор с другой стороны той же стены не подключается «по оси»', () => {
  const at = (penalty) => { const p = twoRooms(penalty); p.points[1].y = 1500; return computePlan(p).systems.cold; };
  // по оси было бы 1000 мм. Дешёвый проход: сквозь стену + 1000 вдоль правой стороны
  const cheap = at(500);
  assert.equal(kinds(cheap).filter((k) => k === 'pass').length, 1);
  assert.equal(Math.round(cheap.horizLen), 1120);
  // проход дороже обхода торца (2000 мм + поворот) — огибаем торец
  const wrap = at(1500);
  assert.ok(!kinds(wrap).includes('pass') && kinds(wrap).includes('uturn'));
  assert.equal(Math.round(wrap.horizLen), 2000);
});

// Санузел 3000×2000: ввод и коллектор ХВС у верхней стены, три прибора.
const collectorRoom = () => {
  const p = newProject();
  const W = (id, x1, y1, x2, y2) => p.walls.push({ id, x1, y1, x2, y2, thickness: 120 });
  W('t', 0, 0, 3000, 0); W('r', 3000, 0, 3000, 2000); W('b', 3000, 2000, 0, 2000); W('l', 0, 2000, 0, 0);
  p.points.push(makeSource('cold', 200, 0, 0, 1));
  p.points.push(makeFixture('toilet', 0, 1000, 1, 0));
  p.points.push(makeFixture('washbasin', 1500, 2000, 0, -1));
  p.points.push(makeFixture('washer', 3000, 1000, -1, 0));
  for (const f of p.points.slice(1)) { f.hot = false; f.drain = false; }
  return p;
};

test('коллектор: к каждому прибору своя труба, без тройников', async () => {
  const { makeCollector } = await import('../js/model.js');
  const p = collectorRoom();
  const tee = computePlan(p).systems.cold;
  assert.ok(tee.fittings.some((f) => f.kind === 'tee'));          // без коллектора — тройники

  p.points.push(makeCollector('cold', 1000, 0, 0, 1, 500));
  const plan = computePlan(p);
  const cold = plan.systems.cold;
  assert.equal(cold.branches.length, 3);
  assert.ok(!cold.fittings.some((f) => f.kind === 'tee'));
  assert.equal(cold.branches.find((b) => b.point.name === 'Унитаз').collector.name, 'Коллектор ХВС');
  // подводка к раковине: 1000 по верхней стене + 2000 вниз + 1500 по нижней = 4500 + вертикали 200 + 250
  const sink = cold.branches.find((b) => b.point.name === 'Раковина');
  assert.equal(Math.round(sink.len), 4500 + 200 + 250);
  const bom = plan.bom.find((b) => b.sys === 'cold');
  assert.deepEqual(bom.pipes.map((x) => x.d), [20, 16]);           // подача Ø20 и подводки Ø16
  const names = Object.fromEntries(bom.fittings);
  assert.equal(names['Коллектор ХВС на 3 выхода'], 1);
  assert.equal(names['Евроконус для металлопластика Ø16'], 3);
  assert.deepEqual(plan.warnings.filter((w) => !/Канализация|Горячая/.test(w)), []);
});

test('коллектор: прибор идёт к ближайшему из двух коллекторов; без ввода — предупреждение', async () => {
  const { makeCollector } = await import('../js/model.js');
  const p = collectorRoom();
  p.points.shift(); // убираем ввод
  p.points.push(makeCollector('cold', 500, 0, 0, 1), makeCollector('cold', 2500, 0, 0, 1));
  p.points[4].name = 'Коллектор 2';
  const plan = computePlan(p);
  const cold = plan.systems.cold;
  assert.equal(cold.branches.find((b) => b.point.name === 'Унитаз').collector.name, 'Коллектор ХВС');
  assert.equal(cold.branches.find((b) => b.point.name === 'Стир. машина').collector.name, 'Коллектор 2');
  assert.ok(plan.warnings.some((w) => /коллектор не подключён к подаче/.test(w)));
});

test('канализация: вертикаль → горизонталь двумя отводами 45°, вода — по-прежнему уголок 90°', () => {
  const p = newProject();
  p.walls.push({ id: 'a', x1: 0, y1: 0, x2: 3000, y2: 0 });
  p.points.push(makeOutlet(0, 0, 0, 1, 100), makeSource('cold', 0, 0, 0, 1));
  p.points.push(makeFixture('washbasin', 2000, 0, 0, 1)); // в конце трассы, слив и вода выше трубы
  p.points[2].hot = false;
  const plan = computePlan(p);
  const sewer = plan.systems.sewer;
  const end = sewer.fittings.find((f) => f.x === 2000);
  assert.equal(end.name, 'Отвод 45° Ø50');
  assert.equal(end.qty, 2);
  const names = Object.fromEntries(plan.bom.find((b) => b.sys === 'sewer').fittings);
  assert.equal(names['Отвод 45° Ø50'], 4);                       // 2 × 45° под прибором и 2 × 45° у стояка (горизонтальный поворот)
  assert.equal(names['Отвод 87° выхода к прибору Ø50'], 1);      // наверху подъёма, с горизонтали вниз: один 87°
  assert.ok(!Object.keys(names).some((n) => n.startsWith('Отвод 87° Ø')));
  const turn = sewer.fittings.find((f) => f.x === 0);
  assert.deepEqual([turn.name, turn.qty], ['Отвод 45° Ø50', 2]);
  assert.match(turn.note, /горизонтальный поворот/);
  assert.equal(plan.systems.cold.fittings.find((f) => f.x === 2000).name, 'Уголок 90° Ø20');
});

test('канализация: вертикальный подвод в середине трассы — косой тройник 45° + отвод 45°', () => {
  const p = newProject();
  p.walls.push({ id: 'a', x1: 0, y1: 0, x2: 4000, y2: 0 });
  p.points.push(makeOutlet(0, 0, 0, 1, 100));
  p.points.push(makeFixture('toilet', 1500, 0, 0, 1), makeFixture('washbasin', 3000, 0, 0, 1));
  for (const f of p.points.slice(1)) { f.cold = false; f.hot = false; }
  const plan = computePlan(p);
  const tees = plan.systems.sewer.fittings.filter((f) => f.kind === 'tee');
  assert.equal(tees.length, 1);
  assert.equal(tees[0].name, 'Тройник 45° (косой) Ø110');        // на линии к стояку 110, дальше 50
  assert.deepEqual(tees[0].extras, ['Отвод 45° Ø110']);           // отвод — по диаметру подвода унитаза
  const names = Object.fromEntries(plan.bom.find((b) => b.sys === 'sewer').fittings);
  assert.equal(names['Тройник 45° (косой) Ø110'], 1);
  assert.equal(names['Отвод 45° Ø110'], 3);                       // 1 к косому тройнику + 2 на повороте у стояка
  assert.equal(names['Переход 110→50'], 1);
  assert.ok(!Object.keys(names).some((n) => n.startsWith('Тройник 87°')));
});

test('участок канализации: свой диаметр тянется вниз по течению, свой уклон', () => {
  const p = newProject();
  p.walls.push({ id: 'a', x1: 0, y1: 0, x2: 6000, y2: 0 });
  p.points.push(makeOutlet(0, 0, 0, 1, 100));
  p.points.push(makeFixture('washbasin', 2000, 0, 0, 1), makeFixture('washer', 4000, 0, 0, 1));
  for (const f of p.points.slice(1)) { f.cold = false; f.hot = false; }
  // дальний участок 2000–4000 делаем Ø75 и с уклоном 2%
  p.sections.push({ id: 's1', x1: 2000, y1: 0, x2: 4000, y2: 0, diameter: 75, slope: 2 });
  const plan = computePlan(p);
  const r = plan.systems.sewer;
  assert.equal(r.edgeDiam.get(edgeAt(r, 3000)), 75);
  assert.equal(r.edgeDiam.get(edgeAt(r, 1000)), 75);               // вниз по течению не сужается
  assert.equal(Math.round(hAt(r, '4000:0') - hAt(r, '2000:0')), 40); // 2% × 2000
  assert.equal(Math.round(hAt(r, '2000:0')), 140);                  // ближний участок стал Ø75 → 2% по норме
  assert.ok(r.fittings.some((f) => f.name === 'Тройник 45° (косой) Ø75×50'));
  assert.deepEqual(plan.warnings.filter((w) => /Канализация/.test(w)), []);

  // уменьшение ниже требуемого — предупреждение
  p.sections[0] = { id: 's1', x1: 0, y1: 0, x2: 2000, y2: 0, diameter: 40 };
  assert.ok(computePlan(p).warnings.some((w) => /задан Ø40, а приборам выше по течению нужен Ø50/.test(w)));
  // участок не на трассе — предупреждение
  p.sections[0] = { id: 's1', x1: 0, y1: 500, x2: 2000, y2: 500, diameter: 110 };
  assert.ok(computePlan(p).warnings.some((w) => /больше не на трассе/.test(w)));
});

test('участок водопровода: свой диаметр тянется к вводу; тонкий концевой отвод без предупреждения', () => {
  const p = newProject();
  p.walls.push({ id: 'a', x1: 0, y1: 0, x2: 6000, y2: 0 });
  p.points.push(makeSource('cold', 0, 0, 0, 1));
  p.points.push(makeFixture('washbasin', 2000, 0, 0, 1), makeFixture('washer', 4000, 0, 0, 1));
  for (const f of p.points.slice(1)) { f.hot = false; f.drain = false; }
  // дальний участок 2000–4000 — Ø25: ближний к вводу тоже станет 25
  p.sections.push({ id: 'w1', sys: 'cold', x1: 2000, y1: 0, x2: 4000, y2: 0, diameter: 25 });
  let plan = computePlan(p);
  let r = plan.systems.cold;
  assert.equal(r.edgeDiam.get(edgeAt(r, 3000)), 25);
  assert.equal(r.edgeDiam.get(edgeAt(r, 1000)), 25);
  assert.equal(plan.systems.sewer.edges.size, 0);                   // канализацию правка ХВС не трогает
  assert.deepEqual(plan.warnings.filter((w) => /Холодная/.test(w)), []);

  // концевой отвод тоньше общего — нормально; тонкий участок у ввода при толстом дальше — предупреждение
  p.sections[0] = { id: 'w1', sys: 'cold', x1: 2000, y1: 0, x2: 4000, y2: 0, diameter: 16 };
  plan = computePlan(p);
  r = plan.systems.cold;
  assert.equal(r.edgeDiam.get(edgeAt(r, 3000)), 16);
  assert.equal(r.edgeDiam.get(edgeAt(r, 1000)), 20);
  assert.deepEqual(plan.warnings.filter((w) => /Холодная/.test(w)), []);
  p.sections.push({ id: 'w2', sys: 'cold', x1: 0, y1: 0, x2: 2000, y2: 0, diameter: 16 });
  p.sections[0].diameter = 25;
  assert.ok(computePlan(p).warnings.some((w) => /задан Ø16, а трубам дальше от ввода нужен Ø25/.test(w)));
  // ГВС на той же стене не задета
  p.points[1].hot = true;
  p.points.push(makeSource('hot', 0, 0, 0, 1));
  assert.equal(computePlan(p).systems.hot.edgeDiam.get(edgeAt(computePlan(p).systems.hot, 1000)), 20);
});

test('водопровод: выход к прибору по диаметру подходящей трубы', () => {
  const p = newProject();
  p.walls.push({ id: 'a', x1: 0, y1: 0, x2: 6000, y2: 0 });
  p.points.push(makeSource('cold', 0, 0, 0, 1), makeFixture('washer', 3000, 0, 0, 1));
  p.points[1].drain = false;
  p.sections.push({ id: 'w', sys: 'cold', x1: 1000, y1: 0, x2: 3000, y2: 0, diameter: 16 });
  const plan = computePlan(p);
  const names = Object.fromEntries(plan.bom.find((b) => b.sys === 'cold').fittings);
  assert.equal(names['Водорозетка (настенный уголок) Ø16'], 1);
  assert.equal(names['Переход 20→16'], 1);
});

test('смета: трубы ХВС и ГВС одной суммой по диаметрам', () => {
  const plan = computePlan(demoProject());
  const sum = (sys, d) => plan.bom.find((b) => b.sys === sys).pipes.filter((p) => p.d === d).reduce((s, p) => s + p.total, 0);
  const w20 = plan.waterPipes.find((p) => p.d === 20);
  assert.ok(Math.abs(w20.total - sum('cold', 20) - sum('hot', 20)) < 1e-6);
  assert.equal(w20.cuts.length, plan.bom.filter((b) => b.sys !== 'sewer').flatMap((b) => b.pipes).reduce((s, p) => s + p.cuts.length, 0));
  assert.ok(!plan.waterPipes.some((p) => p.d === 50));                 // канализация не попадает
});

test('смета: фитинги ХВС и ГВС одним списком', () => {
  const plan = computePlan(demoProject());
  const total = (list) => list.reduce((s, [, n]) => s + n, 0);
  const sep = plan.bom.filter((b) => b.sys !== 'sewer').map((b) => b.fittings);
  assert.equal(total(plan.waterFittings), total(sep.flat()));
  const names = plan.waterFittings.map(([n]) => n);
  assert.equal(new Set(names).size, names.length);                   // без повторов
  const elbow = (l) => (l.find(([n]) => n === 'Уголок 90° Ø20') || [0, 0])[1];
  assert.equal(elbow(plan.waterFittings), sep.reduce((s, l) => s + elbow(l), 0));
});

test('душ над ванной — только вода, без слива', () => {
  const p = newProject();
  p.walls.push({ id: 'a', x1: 0, y1: 0, x2: 4000, y2: 0 });
  p.points.push(makeOutlet(0, 0, 0, 1, 100), makeSource('cold', 0, 0, 0, 1), makeSource('hot', 0, 0, 0, 1));
  p.points.push(makeFixture('shower_bath', 3000, 0, 0, 1));
  const plan = computePlan(p);
  assert.equal(plan.systems.sewer.edges.size, 0);
  assert.ok(plan.systems.cold.edges.size > 0 && plan.systems.hot.edges.size > 0);
  assert.ok(!plan.warnings.some((w) => /Душ/.test(w)));
});

test('размеры в свету между параллельными стенами (демо)', async () => {
  const { wallDimensions } = await import('../js/geometry.js');
  const p = demoProject();
  const dims = wallDimensions(p.walls);
  const W = (i) => p.walls[i].id;
  const find = (i, j) => dims.find((d) => (d.wa === W(i) && d.wb === W(j)) || (d.wa === W(j) && d.wb === W(i)));
  assert.equal(find(0, 2).clear, 3800);   // глубина квартиры: 4000 − 100 − 100
  assert.equal(find(3, 1).clear, 5800);   // ширина — измерена в обход перегородки
  assert.equal(find(3, 4).clear, 1840);   // санузел: 2000 − 100 − 60
  assert.equal(find(0, 5).clear, 2340);   // санузел: 2500 − 100 − 60
  assert.ok(!find(0, 1));                 // перпендикулярные — нет
  for (const d of dims) assert.ok(d.clear > 0);
});

test('внешние размерные цепочки (демо)', async () => {
  const { outerChains } = await import('../js/geometry.js');
  const oc = outerChains(demoProject().walls);
  const seg = (s) => { const c = oc.sides.find((x) => x.side === s).coords; return c.slice(1).map((v, i) => v - c[i]); };
  assert.deepEqual(seg('top'), [200, 1840, 120, 1380, 120, 2340, 200]);   // стена, санузел, перегородка, проход, перегородка, кухня, стена
  assert.deepEqual(seg('bottom'), [200, 1840, 120, 3840, 200]);           // перегородка кухни до низа не доходит
  assert.deepEqual(seg('left'), [200, 2340, 120, 1340, 200]);
  assert.deepEqual(seg('right'), [200, 3800, 200]);
  assert.deepEqual(oc.box, { minX: -100, maxX: 6100, minY: -100, maxY: 4100 });
});

test('раскрой труб: хлысты 2500, длинные отрезки — со стыками', async () => {
  const { cutPlan } = await import('../js/planner.js');
  const c = cutPlan([3240, 1200, 1000, 1000, 800, 700, 300], 2500);
  // 3240 = 2500 + 740; дальше 1200+1000+300, 1000+800+700? → 2500 ровно
  assert.equal(c.joints, 1);
  assert.equal(c.used, 8240);
  for (const b of c.bars) assert.ok(b.pieces.reduce((s, x) => s + x, 0) + b.rest === 2500 && b.rest >= 0);
  const all = c.bars.flatMap((b) => b.pieces).sort((a, b) => b - a);
  assert.deepEqual(all, [2500, 1200, 1000, 1000, 800, 740, 700, 300]);
  assert.equal(c.count, 4);                                  // нижняя граница ⌈8240/2500⌉ = 4
  assert.equal(c.waste, 4 * 2500 - 8240);
  assert.equal(cutPlan([100], 0), null);

  const plan = computePlan(demoProject());
  const w = plan.waterPipes.find((p) => p.d === 20);
  assert.equal(w.cutting.stock, 2500);
  assert.ok(w.cutting.count >= Math.ceil(w.cutting.used / 2500));
  // стыки длинных отрезков попали в фитинги
  const j = plan.waterFittings.find(([n]) => n === 'Муфта соединительная (стык труб) Ø20');
  assert.equal(j?.[1], w.cutting.joints);
});

test('пример: всё подключено, размеры комнат как на обмере, трубы в модели не пересекаются', async () => {
  const { demoProject: example } = await import('../js/model.js');
  const { buildScene } = await import('../js/scene3d.js');
  const p = example(), plan = computePlan(p);
  assert.deepEqual(plan.warnings, []);
  assert.equal(plan.systems.cold.connections.filter((c) => c.point.type === 'fixture').length, 6);
  assert.deepEqual(buildScene(p, plan).issues.filter((t) => !/подъём слива/.test(t)), []);
  for (const c of plan.systems.sewer.connections) assert.ok(c.point.type === 'outlet' || c.h >= c.hp, `${c.point.name}: слив ниже трубы`);
  const [left, , kitchen, middle, right] = p.walls;
  assert.deepEqual([right.x1 - left.x1 - 100, middle.y1 - kitchen.y1 - 100, p.walls[1].y1 - middle.y1 - 100], [2080, 1800, 1450]);
});
