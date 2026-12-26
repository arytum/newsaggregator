// Local server: serves the site and refreshes the feeds every 10 minutes.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from './scripts/fetch.mjs';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const PORT = Number(process.env.PORT) || 4321;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' };

let running = false;
async function refresh() {
  if (running) return;
  running = true;
  try {
    const d = await build();
    console.log(new Date().toLocaleTimeString(), `refreshed: ${d.items.length} stories, ${d.status.filter((s) => !s.ok).length} feeds failed`);
  } catch (e) {
    console.error('refresh failed:', e.message);
  } finally { running = false; }
}

http.createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.join(PUBLIC, path.normalize(p));
    if (!file.startsWith(PUBLIC)) { res.writeHead(403).end(); return; }
    const body = await fs.readFile(file);
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
  }
}).listen(PORT, () => console.log(`News running at http://localhost:${PORT}`));

refresh();
setInterval(refresh, 10 * 60 * 1000);
