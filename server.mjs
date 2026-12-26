// Serves the site and the news. Locally it refreshes the feeds every 10
// minutes; on Vercel it builds the news when the page asks for it.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from './scripts/fetch.mjs';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const PORT = Number(process.env.PORT) || 4321;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' };

// On Vercel there is no disk to write to and no long-running process, so the
// news is built when asked for and Vercel's cache holds it for 5 minutes.
const HOSTED = !!process.env.VERCEL;
const MAX_AGE = 5 * 60 * 1000;
let latest = null, pending = null;
function refresh() {
  if (!pending) {
    pending = build({ write: !HOSTED, timeout: HOSTED ? 8000 : 20000 })
      .then((d) => {
        latest = d;
        console.log(new Date().toLocaleTimeString(), `refreshed: ${d.items.length} stories, ${d.status.filter((s) => !s.ok).length} feeds failed`);
        return d;
      })
      .finally(() => { pending = null; });
  }
  return pending;
}
async function news() {
  if (latest && Date.now() - latest.generatedAt < MAX_AGE) return latest;
  if (latest) { refresh().catch(() => {}); return latest; } // serve what we have, update behind it
  return refresh();
}

http.createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/data/news.json') {
      try {
        const body = JSON.stringify(await news());
        res.writeHead(200, { 'content-type': TYPES['.json'], 'cache-control': HOSTED ? 'public, max-age=0, s-maxage=300, stale-while-revalidate=3600' : 'no-cache' });
        res.end(body);
      } catch (e) {
        res.writeHead(500, { 'content-type': TYPES['.json'], 'cache-control': 'no-store' });
        res.end(JSON.stringify({ error: String(e.message || e) }));
      }
      return;
    }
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

if (!HOSTED) {
  refresh().catch((e) => console.error('refresh failed:', e.message));
  setInterval(() => refresh().catch((e) => console.error('refresh failed:', e.message)), 10 * 60 * 1000);
}
