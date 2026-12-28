// Ошибки, найденные при ревью ветки fusion-360.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computePlan } from '../js/planner.js';
import { demoProject, newProject, normalizeProject, makeSource, makeOutlet, makeFixture, makeCollector } from '../js/model.js';
import { MATERIALS, convertDiameter, sectionSizes } from '../js/materials.js';
import { buildScene, resultText } from '../js/scene3d.js';
import { joint } from '../js/fittings3d.js';

const build = (edit = () => {}) => { const p = demoProject(); edit(p); const r = computePlan(p); return { p, r, s: buildScene(p, r) }; };
const named = (p, name) => p.points.find((q) => q.name === name);
const threads = (s, sys) => s.systems.find((x) => x.sys === sys).bodies.filter((b) => /^Резьба/.test(b.name));
const bom = (r, sys) => Object.fromEntries(r.bom.find((b) => b.sys === sys).fittings);
const V = (x, y, z) => ({ x, y, z });

test('вывод воды на высоте магистрали не пропадает из модели', () => {
  const all = build().s;
  for (const name of ['Раковина в туалете', 'Раковина в ванной', 'Ванна', 'Мойка']) for (const h of [300, 400]) for (const inWall of [true, false]) {
    const { s } = build((p) => { named(p, name).waterHeight = h; p.settings.waterInWall = inWall; });
    for (const sys of ['cold', 'hot']) assert.equal(threads(s, sys).length, threads(all, sys).length, `${name} ${h} ${sys} в стене: ${inWall}`);
    assert.ok(!s.issues.some((t) => /не попал на трубу/.test(t)));
  }
});

test('у стояка в спецификации только его тройник, без лишних отводов', () => {
  const { r } = build(), { x, y } = r.graph.nodes.get(r.graph.terminalNode.get(r.systems.sewer.connections.find((c) => c.point.type === 'outlet').point.id));
  assert.equal(r.systems.sewer.fittings.find((f) => f.x === x && f.y === y), undefined);
  assert.equal(bom(r, 'sewer')['Подключение к стояку (тройник стояка) Ø110'], 1);
});

test('стояк посреди трассы: трубы с двух сторон — крестовина стояка', () => {
  const p = newProject();
  p.walls.push({ id: 'a', x1: 0, y1: 0, x2: 4000, y2: 0 });
  p.points.push(makeOutlet(2000, 0, 0, 1, 100), makeFixture('washbasin', 500, 0, 0, 1), makeFixture('washbasin', 3500, 0, 0, 1));
  const names = bom(computePlan(p), 'sewer');
  assert.equal(names['Подключение к стояку (крестовина стояка) Ø50'], 1);
  assert.ok(!Object.keys(names).some((n) => /^Тройник/.test(n)));
});

test('подводка PEX насквозь через стену — один отрезок и две гильзы, а не шесть', () => {
  const p = newProject();
  Object.assign(p.settings, { branchMaterial: 'pex', branchDiameter: 16 });
  p.walls.push({ id: 'a', x1: 0, y1: 0, x2: 4000, y2: 0, thickness: 120, allowPipes: true }, { id: 'b', x1: 2000, y1: -2000, x2: 2000, y2: 2000, thickness: 120, allowPipes: true });
  p.points.push(makeSource('cold', 300, 0, 0, 1), makeCollector('cold', 600, 0, 0, 1), Object.assign(makeFixture('toilet', 3500, 0, 0, 1), { drain: false }));
  const r = computePlan(p), cold = r.systems.cold, own = cold.runs.filter((x) => x.strand);
  assert.ok(cold.fittings.some((f) => f.strand && f.kind === 'pass'));
  assert.equal(own.length, 1);
  const cuts = [...own, ...cold.verticals.filter((v) => v.strand)].length, joints = Math.max(0, Math.ceil(own[0].len / 2500) - 1);
  assert.equal(bom(r, 'cold')['Гильза надвижная Ø16'], 2 * (cuts + joints) - 1); // один конец — в евроконусе
});

test('участку воды предлагаются диаметры выбранного материала', () => {
  for (const [m, { sizes }] of Object.entries(MATERIALS)) assert.deepEqual(sectionSizes({ waterMaterial: m }, 'cold'), Object.keys(sizes).map(Number));
  assert.ok(sectionSizes({ waterMaterial: 'copper' }, 'sewer').includes(110));
});

test('переход канализации 110→50 есть и в спецификации, и в модели', () => {
  const { r, s } = build(), count = (n) => s.systems.find((x) => x.sys === 'sewer').bodies.filter((b) => b.name === n).length;
  assert.equal(bom(r, 'sewer')['Переход 110→50'], count('Переход 110→50'));
  const arms = [{ dir: V(1, 0, 0), d: 110 }, { dir: V(-1, 0, 0), d: 50, up: true }, { dir: V(0, 1, 0), d: 110, up: true, open: true }];
  const same = joint('sewer', V(0, 0, 0), arms.map((a) => ({ ...a, d: 110 })), 1, 'Тройник');
  const j = joint('sewer', V(0, 0, 0), arms, 1, 'Тройник');
  assert.ok(j.z[1] > same.z[1] + 50);        // труба Ø50 начинается за переходом
  assert.deepEqual([j.z[0], j.z[2]], [same.z[0], same.z[2]]);
});

const across = (t, mat = 'ppr') => {
  const p = newProject();
  Object.assign(p.settings, { waterMaterial: mat, waterDiameter: convertDiameter(20, 'ppr', mat) });
  [[0, 0, 4000, 0, 200], [4000, 0, 4000, 3000, 200], [4000, 3000, 0, 3000, 200], [0, 3000, 0, 0, 200], [2000, 0, 2000, 3000, t]]
    .forEach(([x1, y1, x2, y2, thickness], i) => p.walls.push({ id: `w${i}`, x1, y1, x2, y2, thickness, allowPipes: true }));
  p.points.push(makeSource('cold', 2000, 1300, -1, 0), makeSource('hot', 2000, 1000, -1, 0, 400), Object.assign(makeFixture('washbasin', 2000, 2000, 1, 0), { drain: false }));
  return { p, s: buildScene(p, computePlan(p)) };
};

test('труба в стене проходит на другую сторону перегородки любой толщины', () => {
  for (const m of Object.keys(MATERIALS)) for (const t of [100, 120, 150, 160, 200]) {
    const { s } = across(t, m), water = s.systems.flatMap((x) => x.bodies);
    if (s.issues.some((q) => /тоньше, чем нужно/.test(q))) { assert.ok(t < 120, `${m}, ${t} мм`); continue; } // дальний слой глубже самой стены
    assert.deepEqual(s.issues, [], `${m}, ${t} мм`);
    assert.ok(!water.some((b) => /180°|уменьшен/.test(b.name)), `${m}, ${t} мм`);
    // водорозетки — в плоскости дальней поверхности
    const faces = water.filter((b) => /^Резьба/.test(b.name)).map((b) => b.add.at(-1).b.x).filter((x) => x > 2000);
    assert.equal(faces.length, 2);
    for (const x of faces) assert.ok(Math.abs(x - (2000 + t / 2)) < 0.01, `${m}, ${t} мм: ${x}`);
  }
});

test('вывод на высоте трассы и ввод — заподлицо со стеной', () => {
  for (const m of Object.keys(MATERIALS)) for (const h of [300, 400, 550]) {
    const { s } = build((p) => { Object.assign(p.settings, { waterMaterial: m, waterDiameter: convertDiameter(20, 'ppr', m) }); named(p, 'Мойка').waterHeight = h; });
    // внутренние поверхности: левая стена x = 50, перегородка кухни y = −50, средняя y = −1850, нижняя y = −3400 (Y вверх)
    for (const b of s.systems.filter((x) => x.sys !== 'sewer').flatMap((x) => x.bodies).filter((q) => /^Резьба/.test(q.name))) {
      const e = b.add.at(-1).b, off = Math.min(...[e.x - 50, e.y + 50, e.y + 1850, e.y + 3400].map(Math.abs));
      assert.ok(off < 0.01, `${m} ${h}: ${JSON.stringify(e)}`);
    }
  }
});

test('стена без толщины — 100 мм и в плане, и в модели', () => {
  for (const thickness of [0, '', undefined, -5]) {
    const { s } = build((p) => { p.walls[4].thickness = thickness; });
    assert.equal(s.walls[4].t, 100);
  }
});

test('сообщение о модели говорит, что Fusion собрал не всё', () => {
  assert.equal(resultText({ updated: true, failed: 0 }, []), 'Модель в Fusion 360 обновлена.');
  assert.match(resultText({ updated: true, failed: 2 }, []), /не смог собрать часть деталей \(2\)/);
  assert.match(resultText({ updated: false, failed: 1 }, ['а', 'б', 'в', 'г']), /новом документе.*\(1\).*Проверьте: а; б; в и ещё 1\./);
});

test('старый проект остаётся с открытой прокладкой, новый — в стене', () => {
  const old = newProject();
  delete old.settings.waterInWall;
  assert.equal(normalizeProject(old).settings.waterInWall, false);
  assert.equal(normalizeProject(newProject()).settings.waterInWall, true);
});
