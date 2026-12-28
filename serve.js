// Статический сервер (ES-модули не грузятся из file://) и передача модели в Fusion 360
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sendToFusion } from './fusion/client.js';

const root = fileURLToPath(new URL('.', import.meta.url));
const port = Number(process.env.PORT) || 8080;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml' };
const MAX_BODY = 5e6;

async function fusion(req, res) {
  const reply = (code, data) => { res.writeHead(code, { 'Content-Type': types['.json'] }); res.end(JSON.stringify(data)); };
  // только со своей страницы: чужой сайт не должен строить модели в Fusion через этот сервер
  const own = [`127.0.0.1:${port}`, `localhost:${port}`];
  const origin = req.headers.origin;
  if (!own.includes(req.headers.host) || (origin && !own.some((h) => origin === `http://${h}`))
    || !/^application\/json\b/.test(req.headers['content-type'] || '')) return reply(403, { error: 'Запрос отклонён.' });
  try {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > MAX_BODY) return reply(413, { error: 'Слишком большой проект.' });
      chunks.push(c);
    }
    reply(200, await sendToFusion(JSON.parse(Buffer.concat(chunks).toString('utf8'))));
  } catch (e) { reply(502, { error: e.message, code: e.code }); }
}

http.createServer(async (req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (url === '/api/fusion' && req.method === 'POST') return fusion(req, res);
  const file = normalize(join(root, url === '/' ? 'index.html' : url));
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch { res.writeHead(404); res.end('Not found'); }
}).listen(port, '127.0.0.1', () => console.log(`Откройте http://127.0.0.1:${port}`));
