// Передача сцены в Fusion 360 через его встроенный MCP-сервер (JSON-RPC по HTTP).
import { readFile } from 'node:fs/promises';

const MCP_URL = process.env.FUSION_MCP_URL || 'http://127.0.0.1:27182/mcp';
const TIMEOUT = 180_000;

/** Скрипт для Fusion; сцена вставляется в base64, поэтому остаётся данными и не может стать кодом. */
export async function buildScript(scene) {
  const template = await readFile(new URL('./build.py', import.meta.url), 'utf8');
  return template.replace('__SCENE_BASE64__', Buffer.from(JSON.stringify(scene)).toString('base64'));
}

/** Ответ MCP: обычный JSON или поток SSE. */
export function parseRpc(text, id) {
  const chunks = /^(event|data|id|:)/.test(text)
    ? text.split(/\r?\n\r?\n/).map((ev) => ev.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n')).filter(Boolean)
    : [text];
  const msg = chunks.map((c) => JSON.parse(c)).find((m) => m.id === id);
  if (!msg) throw new Error('Fusion прислал пустой ответ.');
  if (msg.error) throw new Error(msg.error.message || 'Ошибка MCP-сервера Fusion.');
  return msg.result;
}

export async function sendToFusion(scene, url = MCP_URL) {
  let session, id = 0;
  const post = async (method, params, notify = false) => {
    const body = { jsonrpc: '2.0', method, params, ...(notify ? {} : { id: ++id }) };
    let res;
    try {
      res = await fetch(url, { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT),
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(session && { 'Mcp-Session-Id': session }) } });
    } catch (e) {
      if (e.name === 'TimeoutError') throw new Error('Fusion не ответил за 3 минуты.');
      throw Object.assign(new Error('Нет связи с Fusion 360.'), { code: 'offline' });
    }
    session ??= res.headers.get('mcp-session-id');
    const text = await res.text();
    if (!res.ok) throw new Error(`MCP-сервер Fusion ответил ${res.status}: ${text.slice(0, 200)}`);
    return notify ? null : parseRpc(text, id);
  };
  await post('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'pipe-planner', version: '0.1.0' } });
  await post('notifications/initialized', {}, true);
  const result = await post('tools/call', { name: 'fusion_mcp_execute',
    arguments: { featureType: 'script', object: { script: await buildScript(scene) } } });

  const text = (result.content || []).map((c) => c.text || '').join('\n');
  let out;
  try { out = JSON.parse(text); } catch { out = { success: !result.isError, message: text }; }
  if (result.isError || !out.success) throw new Error(out.message || out.error || text || 'Fusion не выполнил построение.');
  return JSON.parse(out.message.trim().split('\n').pop());
}
