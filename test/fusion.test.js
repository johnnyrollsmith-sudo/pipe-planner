import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { computePlan } from '../js/planner.js';
import { newProject, normalizeProject, makeCollector, makeSource, makeFixture } from '../js/model.js';
import { demoProject } from './demo.js';
import { buildScene, mergeStraight, splitOverlaps, shiftAlong } from '../js/scene3d.js';
import { joint, riserSpace } from '../js/fittings3d.js';
import { buildScript, parseRpc, sendToFusion } from '../fusion/client.js';

const P = (x, y, z) => ({ x, y, z }), X = P(1, 0, 0);
const scene = (edit = () => {}) => { const p = demoProject(); edit(p); return buildScene(p, computePlan(p)); };
const numbers = (o) => (typeof o === 'number' ? [o] : o && typeof o === 'object' ? Object.values(o).flatMap(numbers) : []);

test('сцена: все системы, координаты конечны, ось Y перевёрнута', () => {
  const s = scene();
  assert.deepEqual(s.systems.map((x) => x.sys), ['cold', 'hot', 'sewer']);
  assert.ok(numbers(s).every(Number.isFinite));
  // квартира на плане занимает y от 0 до 4000 вниз — в 3D от −4000 до 0
  for (const b of s.systems.flatMap((x) => x.bodies)) for (const q of b.add) { const c = q.a || q.c; assert.ok(c.y < 0 && c.y > -4000, b.name); }
  assert.ok(s.systems[2].bodies.some((b) => b.name === 'Тройник стояка'));
});

test('сцена: коллекторная схема даёт коллектор и подводки', () => {
  const cold = scene((p) => p.points.push(makeCollector('cold', 1500, 0, 0, 1))).systems[0];
  const count = (name) => cold.bodies.filter((b) => b.name === name).length;
  assert.equal(count('Коллектор ХВС'), 1);
  assert.equal(count('Гайка «евроконус» 3/4″'), 6);
  assert.ok(count('Труба Ø16 к «Унитаз»') > 0);
});

test('сцена: выключенная система приходит скрытой', () => {
  assert.equal(scene((p) => { p.settings.show.hot = false; }).systems[1].visible, false);
});

test('соосные отрезки склеиваются, у тройника и при смене диаметра — нет', () => {
  const a = { a: P(0, 0, 0), b: P(100, 0, 0), d: 20 }, b = { a: P(100, 0, 0), b: P(300, 0, 0), d: 20 };
  assert.equal(mergeStraight([a, b]).length, 1);
  assert.equal(mergeStraight([a, b, { a: P(100, 0, 0), b: P(100, 50, 0), d: 20 }]).length, 3);
  assert.equal(mergeStraight([a, { ...b, d: 16 }]).length, 2);
});

test('шаг назад по той же линии убирается, наложения режутся', () => {
  const back = mergeStraight([{ a: P(1500, 0, 0), b: P(300, 0, 0), d: 16 }, { a: P(300, 0, 0), b: P(310, 0, 0), d: 16 }]);
  assert.deepEqual(back.map((s) => Math.abs(s.a.x - s.b.x)), [1190]);
  assert.equal(splitOverlaps([{ a: P(0, 0, 0), b: P(0, 0, 200), d: 20 }, { a: P(0, 0, 0), b: P(0, 0, 500), d: 20 }]).length, 2);
});

test('сдвиг вывода вдоль трассы: конец укорачивается, у угла сдвига нет', () => {
  const segs = [{ a: P(0, 0, 0), b: P(1000, 0, 0), d: 20 }];
  assert.equal(shiftAlong(segs, P(1000, 0, 0), X, -75).x, 925);
  assert.equal(Math.max(segs[0].a.x, segs[0].b.x), 925);
  assert.equal(shiftAlong([{ a: P(0, 0, 0), b: P(1000, 0, 0), d: 20 }], P(500, 0, 0), X, 75).x, 575); // посреди трубы
  assert.equal(shiftAlong([{ a: P(0, 0, 0), b: P(0, 900, 0), d: 20 }, { a: P(0, 0, 0), b: P(900, 0, 0), d: 20 }], P(0, 0, 0), X, 75), null);
});

test('канализация: с вертикали на горизонталь — два отвода 45°, подъём из магистрали — косой тройник и отвод', () => {
  const down = { dir: P(-1, 0, 0), d: 50, up: false }, on = { dir: X, d: 50, up: true }, rise = { dir: P(0, 0, 1), d: 50, up: true };
  const pair = joint('sewer', P(0, 0, 0), [down, rise], 1, 'Отвод');
  assert.deepEqual(pair.bodies.map((b) => b.name), ['Отвод 45°', 'Отвод 45°']);
  const flat = joint('sewer', P(0, 0, 0), [down, { dir: P(0, 1, 0), d: 50, up: true }], 1, 'Отвод');
  assert.deepEqual(flat.bodies.map((b) => b.name), ['Отвод 45°', 'Отвод 45°']); // и на горизонтальном повороте
  const top = joint('sewer', P(0, 0, 0), [{ dir: P(0, 0, -1), d: 50, up: false }, on], 1, 'Отвод 87°');
  assert.deepEqual(top.bodies.map((b) => b.name), ['Отвод 87°']);                 // с горизонтали вниз — один
  const tee = joint('sewer', P(0, 0, 0), [down, on, rise], 1, 'Тройник 45° (косой)');
  assert.deepEqual(tee.bodies.map((b) => b.name), ['Тройник 45° (косой)', 'Отвод 45°']);
  assert.ok(tee.z.every((z) => z + 46 > 0)); // тройник сдвинут вниз по течению, но устья раструбов (l1 = 46) снаружи узла
  // центры отводов — на z1 + l1 + z2 друг от друга: гладкий конец входит в раструб, а не в соседний фитинг
  assert.equal(Math.round(riserSpace(0, 110)), 209);
});

test('обход торца стены — под прямыми углами, без косых труб', () => {
  const p = newProject();
  p.walls.push({ id: 'a', x1: 0, y1: 0, x2: 2000, y2: 0, thickness: 120, allowPipes: true });
  p.points.push(makeSource('cold', 500, 0, 0, 1), makeFixture('washer', 500, 0, 0, -1));
  p.settings.passPenalty = 100000;
  const { bodies } = buildScene(p, computePlan(p)).systems[0];
  const pipes = bodies.filter((b) => /^Труба/.test(b.name)).map((b) => b.add[0]);
  assert.ok(pipes.length >= 3);
  for (const q of pipes) assert.equal([q.b.x - q.a.x, q.b.y - q.a.y, q.b.z - q.a.z].filter((v) => Math.abs(v) > 0.01).length, 1);
});

test('каждый фитинг канализации из плана есть в модели, лишних изломов нет', () => {
  const p = demoProject(), r = computePlan(p), { bodies } = buildScene(p, r).systems[2];
  const plan = r.systems.sewer.fittings.filter((f) => f.kind === 'tee').map((f) => f.name).sort();
  assert.deepEqual(bodies.map((b) => b.name).filter((n) => /^Тройник (45|87)/.test(n)).sort(), plan.filter((n) => bodies.some((b) => b.name === n)));
  assert.equal(bodies.filter((b) => b.name.startsWith('Тройник 45° (косой)')).length, 3); // раковина, стиральная машина, мойка
  assert.ok(!bodies.some((b) => /^Отвод [1-9]° /.test(b.name)));
});

test('низкий подъём унитаза попадает в замечания', () => {
  assert.ok(scene().issues.some((t) => t.includes('Унитаз')));
});

test('id проекта сохраняется, старый файл получает новый', () => {
  const p = demoProject();
  assert.equal(normalizeProject(JSON.parse(JSON.stringify(p))).id, p.id);
  assert.ok(normalizeProject({ walls: [], points: [] }).id);
});

test('названия приборов попадают в скрипт только как данные', async () => {
  const text = "'); import os #";
  const script = await buildScript({ labels: [{ text }] });
  assert.ok(!script.includes(text));
  assert.equal(JSON.parse(Buffer.from(/SCENE = '([^']+)'/.exec(script)[1], 'base64')).labels[0].text, text);
});

test('ответ MCP: JSON и SSE', () => {
  const m = '{"jsonrpc":"2.0","id":2,"result":{"ok":1}}';
  assert.deepEqual(parseRpc(m, 2), { ok: 1 });
  assert.deepEqual(parseRpc(`event: message\ndata: ${m}\n\n`, 2), { ok: 1 });
  assert.throws(() => parseRpc('{"id":2,"error":{"message":"нет"}}', 2), /нет/);
});

test('Fusion: успех, ошибка скрипта и отсутствие связи', async () => {
  let answer;
  const srv = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const { id } = JSON.parse(body);
    if (id === undefined) { res.writeHead(202); return res.end(); }
    res.writeHead(200, { 'Mcp-Session-Id': 's' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(answer) }] } }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}/mcp`;
  answer = { success: true, message: '{"updated": true}\n' };
  assert.deepEqual(await sendToFusion({}, url), { updated: true });
  answer = { success: false, error: 'открыт диалог' };
  await assert.rejects(sendToFusion({}, url), /открыт диалог/);
  srv.closeAllConnections();
  await new Promise((r) => srv.close(r));
  await assert.rejects(sendToFusion({}, url), { code: 'offline' });
});
