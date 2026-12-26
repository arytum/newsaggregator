// Hosted version of the feed refresh (Vercel). The site asks for
// /data/news.json, which vercel.json routes here. Vercel's cache keeps each
// result for 5 minutes and rebuilds in the background, so the page stays fast
// and the news stays current with no timer or AI involved.
import { build } from '../scripts/fetch.mjs';

export default async function handler(req, res) {
  try {
    const data = await build({ write: false, timeout: 8000 });
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'public, max-age=0, s-maxage=300, stale-while-revalidate=3600');
    res.status(200).send(JSON.stringify(data));
  } catch (e) {
    res.setHeader('cache-control', 'no-store');
    res.status(500).json({ error: String(e.message || e) });
  }
}
