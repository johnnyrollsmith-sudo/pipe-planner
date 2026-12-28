import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computePlan } from '../js/planner.js';
import { demoProject, makeCollector } from '../js/model.js';
import { buildScene } from '../js/scene3d.js';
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
