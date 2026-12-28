import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { computePlan } from '../js/planner.js';
import { demoProject, normalizeProject, makeCollector } from '../js/model.js';
import { buildScene, mergeStraight } from '../js/scene3d.js';
import { buildScript, parseRpc, sendToFusion } from '../fusion/client.js';

const P = (x, y, z) => ({ x, y, z });
const scene = (edit = () => {}) => { const p = demoProject(); edit(p); return buildScene(p, computePlan(p)); };
const numbers = (o) => (typeof o === 'number' ? [o] : o && typeof o === 'object' ? Object.values(o).flatMap(numbers) : []);

test('сцена: все системы, координаты конечны, ось Y перевёрнута', () => {
  const s = scene();
  assert.deepEqual(s.systems.map((x) => x.sys), ['cold', 'hot', 'sewer']);
  assert.ok(numbers(s).every(Number.isFinite));
  // квартира на плане занимает y от 0 до 4000 вниз — в 3D от −4000 до 0
  for (const p of s.systems.flatMap((x) => x.pipes)) assert.ok(p.a.y < 0 && p.a.y > -4000 && p.a.z >= 0);
  assert.equal(s.systems[2].stacks.length, 1);
});

test('сцена: коллекторная схема даёт коллектор и подводки', () => {
  const cold = scene((p) => p.points.push(makeCollector('cold', 1500, 0, 0, 1))).systems[0];
  assert.equal(cold.boxes.length, 1);
  assert.ok(cold.pipes.some((p) => p.name === 'Труба Ø16 к «Унитаз»'));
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
