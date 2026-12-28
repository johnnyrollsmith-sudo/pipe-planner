import { test } from 'node:test';
import assert from 'node:assert/strict';
import { convertDiameter, fittingName, MATERIALS } from '../js/materials.js';
import { computePlan } from '../js/planner.js';
import { normalizeProject, makeCollector } from '../js/model.js';
import { demoProject } from './demo.js';
import { buildScene } from '../js/scene3d.js';
import { joint } from '../js/fittings3d.js';

const plan = (settings, collector) => {
  const p = demoProject();
  Object.assign(p.settings, settings);
  if (collector) p.points.push(makeCollector('cold', 1500, 0, 0, 1));
  return { p, r: computePlan(p) };
};
const group = (r, mat) => r.waterGroups.find((g) => g.mat === mat);
const count = (g, name) => Object.fromEntries(g.fittings)[name] || 0;

test('диаметр подбирается по внутреннему сечению', () => {
  assert.equal(convertDiameter(20, 'ppr', 'copper'), 15);
  assert.equal(convertDiameter(32, 'ppr', 'copper'), 22);
  assert.equal(convertDiameter(15, 'copper', 'ppr'), 20);
  assert.equal(convertDiameter(20, 'ppr', 'mlcp'), 16);
});

test('старый проект: магистраль PP-R, подводки — металлопластик', () => {
  const { settings } = normalizeProject({ settings: { waterDiameter: 25 } });
  assert.deepEqual([settings.waterMaterial, settings.branchMaterial, settings.waterDiameter], ['ppr', 'mlcp', 25]);
});

test('названия фитингов по материалу', () => {
  assert.equal(fittingName('ppr', 'Уголок 90° Ø20'), 'Уголок 90° Ø20');
  assert.equal(fittingName('copper', 'Уголок 90° Ø15'), 'Уголок 90° под пайку Ø15');
  assert.equal(fittingName('copper', 'Тройник 90° Ø22×15'), 'Тройник 90° под пайку Ø22×15');
  assert.equal(fittingName('copper', 'Переход 22→15'), 'Переход под пайку 22→15');
  assert.equal(fittingName('mlcp', 'Водорозетка (настенный уголок) Ø16'), 'Водорозетка пресс (настенный уголок) Ø16');
  assert.equal(fittingName('copper', 'Подключение к вводу (муфта комбинированная) Ø15'), 'Подключение к вводу (муфта пайка × внутренняя резьба) Ø15');
  assert.equal(fittingName('copper', 'Гильза (проход через стену) Ø15'), 'Гильза (проход через стену) Ø15');
});

test('медь: длины те же, что у PP-R, фитинги под пайку, предупреждений нет', () => {
  const cu = plan({ waterMaterial: 'copper', waterDiameter: 15 }).r, pp = plan({}).r;
  const len = (r) => r.waterPipes.reduce((s, p) => s + p.horiz, 0); // отрезки между слоями в стене зависят от фитингов
  assert.equal(len(cu), len(pp));
  assert.deepEqual(cu.waterGroups.map((g) => g.mat), ['copper']);
  assert.ok(cu.waterFittings.every(([n]) => !/комбинированн/i.test(n)));
  assert.ok(count(group(cu, 'copper'), 'Уголок 90° под пайку Ø15') > 0);
  assert.equal(cu.warnings.length, pp.warnings.length);
});

test('одинаковый Ø у разных материалов не складывается', () => {
  const { r } = plan({ waterMaterial: 'pex', waterDiameter: 16, branchMaterial: 'mlcp', branchDiameter: 16 }, true);
  assert.deepEqual(r.waterPipes.map((p) => `${p.mat}${p.d}`).sort(), ['mlcp16', 'pex16']);
  assert.equal(count(group(r, 'mlcp'), 'Евроконус для металлопластика Ø16'), 6);
});

test('PEX: надвижная гильза на каждый конец отрезка, кроме евроконуса', () => {
  const { r } = plan({ branchMaterial: 'pex', branchDiameter: 16, waterPipeLength: 0 }, true);
  const g = group(r, 'pex');
  assert.equal(count(g, 'Гильза надвижная Ø16'), 2 * g.pipes[0].cuts.length - 6);
});

test('диаметр не из сортамента — предупреждение', () => {
  assert.ok(plan({ waterMaterial: 'copper', waterDiameter: 20 }).r.warnings.some((w) => w.includes('Ø20 не выпускается')));
});

test('3D: у меди медные трубы с цветными метками и паяные швы', () => {
  const { p, r } = plan({ waterMaterial: 'copper', waterDiameter: 15 });
  const { bodies } = buildScene(p, r).systems[0], names = new Set(bodies.map((b) => b.name));
  assert.ok(names.has('Паяный шов') && names.has('Метка системы'));
  assert.ok(bodies.filter((b) => /^Труба/.test(b.name)).every((b) => b.look === 'copper'));
});

test('3D: все виды соединений строятся для всего сортамента', () => {
  const V = (x, y, z) => ({ x, y, z }), arm = (dir, d) => ({ dir, d, up: true });
  const finite = (o) => (typeof o === 'number' ? Number.isFinite(o) : !o || typeof o !== 'object' || Object.values(o).every(finite));
  for (const m of Object.values(MATERIALS)) for (const d of Object.keys(m.sizes).map(Number)) {
    for (const arms of [[arm(V(1, 0, 0), d)], [arm(V(1, 0, 0), d), arm(V(0, 1, 0), d)], [arm(V(1, 0, 0), d), arm(V(-1, 0, 0), d), arm(V(0, 0, 1), d)],
      [arm(V(0, 0, -1), d), { ...arm(V(0, -1, 0), d), open: true }], [arm(V(1, 0, 0), d), { ...arm(V(0, -1, 0), d), open: true }]]) {
      const j = joint(m.joint, V(0, 0, 0), arms, 1, 'x');
      assert.ok(finite(j) && j.z.every((z) => z >= 0) && j.bodies.length, `${m.title} Ø${d}`);
    }
  }
});
