import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computePlan } from '../js/planner.js';
import { makeCollector } from '../js/model.js';
import { demoProject } from './demo.js';
import { buildScene, clashes } from '../js/scene3d.js';
import { MATERIALS, convertDiameter } from '../js/materials.js';
import { deepSystems } from '../js/inwall.js';

const scene = (edit = () => {}) => { const p = demoProject(); edit(p); const r = computePlan(p); return { p, r, s: buildScene(p, r) }; };
const water = (s) => s.systems.filter((x) => x.sys !== 'sewer');
const names = (r) => Object.fromEntries(r.waterFittings);

test('в стене: торцы всех водорозеток в плоскости стены — для любого материала', () => {
  for (const m of Object.keys(MATERIALS)) {
    const { s } = scene((p) => Object.assign(p.settings, { waterMaterial: m, waterDiameter: convertDiameter(20, 'ppr', m) }));
    // раковина и стиральная машина стоят на стене x = 2000 (толщина 120), смотрят влево: поверхность x = 1940
    const faces = water(s).flatMap((x) => x.bodies).filter((b) => b.name === 'Резьба ½″ внутренняя').map((b) => b.add[0].b)
      .filter((q) => q.y < -700 && q.y > -2000 && q.x > 1000);
    assert.equal(faces.length, 3, m);
    for (const q of faces) assert.ok(Math.abs(q.x - 1940) < 0.01, `${m}: ${q.x}`);
  }
});

test('в стене: трубы воды не выходят за поверхность', () => {
  const { s } = scene();
  for (const b of water(s).flatMap((x) => x.bodies).filter((q) => /^Труба/.test(q.name))) for (const q of [b.add[0].a, b.add[0].b]) {
    const inside = q.y > -100 || q.x < 100 || Math.abs(q.x - 2000) < 60 || Math.abs(q.y + 2500) < 60;
    assert.ok(inside, `${b.name}: ${Math.round(q.x)}; ${Math.round(q.y)}`);
  }
});

test('в стене: в дальнем слое верхняя магистраль, при коллекторе — обе', () => {
  const { p, r } = scene();
  assert.deepEqual([...deepSystems(p.settings, r.systems)], ['hot']);
  const c = scene((q) => q.points.push(makeCollector('cold', 1500, 0, 0, 1)));
  assert.deepEqual([...deepSystems(c.p.settings, c.r.systems)], ['cold', 'hot']);
});

test('в стене: гильз нет, на каждый выход из глубины — лишний уголок', () => {
  const inWall = names(scene().r), open = names(scene((p) => { p.settings.waterInWall = false; }).r);
  assert.ok(!Object.keys(inWall).some((n) => n.startsWith('Гильза')));
  assert.equal(inWall['Уголок 90° Ø20'] - open['Уголок 90° Ø20'], 3); // ГВС: раковина, ванна, мойка
});

test('тонкая стена — замечание', () => {
  assert.ok(scene((p) => { p.walls[4].thickness = 60; }).s.issues.some((t) => t.startsWith('стена 5 (60 мм)')));
});

// коллекторы ХВС и ГВС рядом на одной стене, вводы вплотную к ним
const neighbours = (mat, cold = 1610, hot = 1760) => scene((p) => {
  Object.assign(p.settings, { waterMaterial: mat, waterDiameter: convertDiameter(20, 'ppr', mat), branchMaterial: mat, branchDiameter: convertDiameter(16, 'mlcp', mat) });
  const [c, h] = p.points.filter((q) => q.type === 'source');
  Object.assign(c, { x: 0, y: cold, nx: 1, ny: 0 });
  Object.assign(h, { x: 0, y: hot + 10, nx: 1, ny: 0 });
  p.points.push(makeCollector('cold', 0, cold, 1, 0, 500), makeCollector('hot', 0, hot, 1, 0, 560));
});

test('в стене: у соседних коллекторов трубы не проходят друг сквозь друга', () => {
  for (const m of Object.keys(MATERIALS)) for (const at of [[1610, 1760], [1760, 1610]]) {
    const { s } = neighbours(m, ...at);
    assert.deepEqual(s.issues.filter((t) => /пересекаются|накладывается|не помещается/.test(t)), [], `${m} ${at}`);
  }
});

test('в стене: опуски от коллектора — в ближнем слое, горизонтали — в дальнем; гребёнки не накладываются', () => {
  const { s } = neighbours('copper');
  const pipes = water(s).flatMap((x) => x.bodies).filter((b) => /^Труба/.test(b.name)).map((b) => b.add[0]);
  const drops = pipes.filter((q) => Math.abs(q.a.z - q.b.z) > 50 && q.a.x < 100), runs = pipes.filter((q) => Math.abs(q.a.y - q.b.y) > 100 && q.a.x < 100);
  assert.ok(drops.length > 8 && runs.length > 8);
  assert.ok(Math.min(...drops.map((q) => q.a.x)) - Math.max(...runs.map((q) => q.a.x)) > 16); // зазор больше Ø15
  const span = (n) => { const a = water(s).flatMap((x) => x.bodies).find((b) => b.name.startsWith(n)).add[0]; return [a.a.y, a.b.y].sort((x, y) => x - y); };
  assert.ok(span('Коллектор ГВС')[1] < span('Коллектор ХВС')[0]);
});

test('пересечение труб разных ниток — замечание', () => {
  const p = (x, y, z) => ({ x, y, z });
  const a = { a: p(0, 0, 0), b: p(1000, 0, 0), d: 20, group: 'cold|0', label: 'ХВС' }, b = { a: p(500, -500, 0), b: p(500, 500, 0), d: 20, group: 'hot|0', label: 'ГВС' };
  assert.deepEqual(clashes([a, b]), ['пересекаются трубы: ХВС и ГВС']);
  assert.deepEqual(clashes([a, { ...b, a: a.b, b: p(1000, 500, 0), group: 'cold|0' }]), []); // сходятся в фитинге
  assert.deepEqual(clashes([a, { ...b, a: p(500, -500, 25), b: p(500, 500, 25) }]), []);
});
