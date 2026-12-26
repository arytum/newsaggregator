// Fetches every feed in config.json, groups the same story across outlets,
// picks a Paper of the Week, and writes public/data/news.json.
// No AI involved: ranking is by how many distinct sources cover a story.
import { XMLParser } from 'fast-xml-parser';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public/data/news.json');
const DAY = 86400000;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  textNodeName: '#text',
  cdataPropName: '#cdata',
  processEntities: false, // feed text is decoded by decode() below
  isArray: (name) => ['item', 'entry', 'link', 'media:content', 'media:thumbnail', 'enclosure'].includes(name),
});

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', mdash: '—', ndash: '–', hellip: '…' };
function decode(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
}
function text(v) {
  if (v == null) return '';
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  if (Array.isArray(v)) return text(v[0]);
  return text(v['#cdata'] ?? v['#text'] ?? '');
}
function clean(v, max = 0) {
  let s = decode(decode(text(v)).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
  if (max && s.length > max) s = s.slice(0, max).replace(/\s+\S*$/, '') + '…';
  return s;
}
function httpUrl(u) {
  try {
    const x = new URL(decode(String(u).trim()));
    return x.protocol === 'http:' || x.protocol === 'https:' ? x.href : '';
  } catch { return ''; }
}
function canonical(u) {
  try {
    const x = new URL(u);
    for (const k of [...x.searchParams.keys()]) if (/^(utm_|at_|ref$|cmp|smid|mod$|source$)/i.test(k)) x.searchParams.delete(k);
    x.hash = '';
    return x.href;
  } catch { return u; }
}
const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);

const UAS = ['personal-news-reader/0.1', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'];
async function get(url, ms = 20000) {
  let last;
  for (const ua of UAS) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': ua, accept: '*/*' }, signal: AbortSignal.timeout(ms), redirect: 'follow' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.text();
    } catch (e) { last = e; }
  }
  // Some sites reject Node's network stack but accept curl.
  try {
    const { stdout } = await run('curl', ['-sSLf', '-m', String(Math.ceil(ms / 1000)), '-A', UAS[0], url], { maxBuffer: 30 * 1024 * 1024 });
    if (stdout) return stdout;
  } catch {}
  throw last;
}

function pickLink(it) {
  if (typeof it.link === 'string') return it.link;
  const links = it.link || [];
  for (const l of links) if (typeof l === 'string') return l;
  const alt = links.find((l) => l['@rel'] === 'alternate' && l['@href']) || links.find((l) => l['@href'] && l['@rel'] !== 'self' && l['@rel'] !== 'enclosure');
  if (alt) return alt['@href'];
  if (links[0] && links[0]['#text']) return links[0]['#text'];
  const g = text(it.guid);
  return /^https?:/.test(g) ? g : '';
}
function pickImage(it) {
  const cand = [];
  for (const k of ['media:content', 'media:thumbnail', 'enclosure']) {
    for (const m of it[k] || []) {
      const type = m['@type'] || m['@medium'] || '';
      if (m['@url'] && (k !== 'enclosure' || /image/.test(type)) && !/video|audio/.test(type)) cand.push(m['@url']);
    }
  }
  const grp = it['media:group'];
  if (grp) for (const m of [].concat(grp['media:content'] || [], grp['media:thumbnail'] || [])) if (m['@url']) cand.push(m['@url']);
  for (const l of it.link || []) if (l && l['@rel'] === 'enclosure' && /image/.test(l['@type'] || '')) cand.push(l['@href']);
  const html = decode(text(it['content:encoded']) + ' ' + text(it.content) + ' ' + text(it.description) + ' ' + text(it.summary));
  const m = html.match(/<img[^>]+src=["']([^"']+)["']/i);
  if (m) cand.push(m[1]);
  for (const c of cand) { const u = httpUrl(c); if (u && u.startsWith('https:')) return u; }
  return '';
}

function parseFeed(xml) {
  const doc = parser.parse(xml);
  const raw = doc.rss?.channel?.item || doc.feed?.entry || doc['rdf:RDF']?.item || [];
  return raw.map((it) => {
    const date = text(it.pubDate) || text(it.published) || text(it.updated) || text(it['dc:date']) || text(it['prism:publicationDate']);
    const ts = Date.parse(date);
    return {
      title: clean(it.title, 220),
      link: httpUrl(pickLink(it)),
      desc: clean(it.description ?? it.summary ?? it['content:encoded'] ?? it.content, 260),
      img: pickImage(it),
      ts: Number.isFinite(ts) ? ts : 0,
      type: text(it['dc:type']),
      authors: clean(it['dc:creator'], 120),
    };
  }).filter((x) => x.title && x.link);
}

// Anthropic has no RSS feed, so read the article links off its listing pages.
function scrapeAnthropic(html, base) {
  const found = new Map();
  const add = (chunk) => {
    const href = chunk.match(/href="(\/(?:news|research)\/[a-z0-9-]+)"/i);
    const head = chunk.match(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/i) || chunk.match(/<span[^>]*[tT]itle[^>]*>([\s\S]*?)<\/span>/);
    const time = chunk.match(/<time[^>]*>([^<]+)<\/time>/i) || chunk.match(/>([A-Z][a-z]{2} \d{1,2}, \d{4})</);
    if (!href || !head || !time) return;
    const link = new URL(href[1], base).href;
    const ts = Date.parse(time[1] + ' 12:00 UTC');
    if (found.has(link) || !ts) return;
    const sum = chunk.match(/<p[^>]*[sS]ummary[^>]*>([\s\S]*?)<\/p>/);
    const img = chunk.match(/srcSet="(https:[^"\s?]+)/i);
    found.set(link, { title: clean(head[1], 220), link, desc: sum ? clean(sum[1], 260) : '', img: img ? img[1] : '', ts });
  };
  for (const chunk of html.split(/<article\b/i).slice(1)) add(chunk.split(/<\/article>/i)[0]);
  for (const m of html.matchAll(/<a\b[^>]*href="\/(?:news|research)\/[a-z0-9-]+"[^>]*>[\s\S]*?<\/a>/gi)) add(m[0]);
  return [...found.values()];
}

const STOP = new Set('the a an and or but of to in on for with at by from as is are was were be been it its this that these those after before over under into about amid new says say said will would could may might has have had not no more than up out off how why what who when where his her their our your you they them he she we us can just also still even now first last one two year years day week'.split(' '));
function tokens(s) {
  return [...new Set(s.toLowerCase().replace(/[’']s\b/g, '').replace(/[^a-z0-9\s-]/g, ' ').split(/[\s-]+/).filter((w) => w.length > 2 && !STOP.has(w)))];
}

function cluster(items) {
  const parent = items.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const tok = items.map((it) => new Set(tokens(it.title)));
  for (let i = 0; i < items.length; i++) {
    if (tok[i].size < 4) continue;
    for (let j = i + 1; j < items.length; j++) {
      if (tok[j].size < 4 || items[i].source === items[j].source) continue;
      if (Math.abs(items[i].ts - items[j].ts) > 2 * DAY) continue;
      let shared = 0;
      for (const t of tok[i]) if (tok[j].has(t)) shared++;
      if (shared < 3) continue;
      const jac = shared / (tok[i].size + tok[j].size - shared);
      const overlap = shared / Math.min(tok[i].size, tok[j].size);
      if (jac >= 0.4 || (shared >= 4 && overlap >= 0.65)) parent[find(i)] = find(j);
    }
  }
  const groups = new Map();
  items.forEach((it, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(it); });
  const out = [];
  for (const g of groups.values()) {
    const sources = [...new Set(g.map((x) => x.source))];
    if (sources.length < 2) continue;
    g.sort((a, b) => (b.img ? 1 : 0) - (a.img ? 1 : 0) || b.ts - a.ts);
    const id = 'c' + hash(g.map((x) => x.id).sort().join());
    for (const x of g) x.cluster = id;
    out.push({ id, lead: g[0].id, items: g.map((x) => x.id), sources, n: sources.length, first: Math.min(...g.map((x) => x.ts)), last: Math.max(...g.map((x) => x.ts)) });
  }
  return out.sort((a, b) => b.n - a.n || b.last - a.last);
}

function isoWeek(ms) {
  const d = new Date(ms);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const y = d.getUTCFullYear();
  const jan4 = Date.UTC(y, 0, 4);
  const w = 1 + Math.round(((d - jan4) / DAY - 3 + ((new Date(jan4).getUTCDay() + 6) % 7)) / 7);
  return y + '-W' + String(w).padStart(2, '0');
}

// Score each recent paper by how many distinct outlets wrote about it.
function rankPapers(papers, news) {
  const pool = news.filter((n) => n.topics.some((t) => ['science', 'biotech', 'ai'].includes(t)));
  const docs = pool.map((n) => new Set(tokens(n.title + ' ' + n.desc)));
  const df = new Map();
  for (const d of docs) for (const t of d) df.set(t, (df.get(t) || 0) + 1);
  const idf = (t) => Math.log(1 + docs.length / (1 + (df.get(t) || 0)));
  for (const p of papers) {
    const pt = tokens(p.title);
    const total = pt.reduce((s, t) => s + idf(t), 0) || 1;
    const hits = [];
    docs.forEach((d, i) => {
      if (pool[i].link === p.link) return;
      let s = 0, shared = 0;
      for (const t of pt) if (d.has(t)) { s += idf(t); shared++; }
      const sim = s / total;
      if (shared >= 3 && sim >= 0.45) hits.push({ sim, n: pool[i] });
    });
    hits.sort((a, b) => b.sim - a.sim);
    const bySource = new Map();
    for (const h of hits) if (!bySource.has(h.n.source)) bySource.set(h.n.source, h.n);
    p.coverage = [...bySource.values()].slice(0, 5).map((n) => ({ source: n.source, title: n.title, link: n.link }));
    p.score = bySource.size * 10 + p.weight + (hits[0]?.sim || 0);
  }
  return papers.sort((a, b) => b.score - a.score || b.ts - a.ts);
}

// write: save the result to public/data/news.json (local use).
// timeout: per-request limit in ms; the hosted function uses a short one.
export async function build({ write = true, timeout = 20000 } = {}) {
  const cfg = JSON.parse(await fs.readFile(new URL('../config.json', import.meta.url), 'utf8'));
  const now = Date.now();
  const aiRe = new RegExp(cfg.aiPattern, 'i');
  const status = [];

  const load = async (f) => {
    try {
      const body = await get(f.url, timeout);
      const rows = f.scrape === 'anthropic' ? scrapeAnthropic(body, f.url) : parseFeed(body);
      status.push({ source: f.source, url: f.url, ok: true, count: rows.length });
      return rows;
    } catch (e) {
      status.push({ source: f.source, url: f.url, ok: false, error: String(e.message || e) });
      return [];
    }
  };

  const [feedRows, paperRows] = await Promise.all([
    Promise.all(cfg.feeds.map(load)),
    Promise.all(cfg.paperFeeds.map(load)),
  ]);

  const byLink = new Map();
  cfg.feeds.forEach((f, i) => {
    for (const r of feedRows[i].slice(0, 50)) {
      if (f.journal && /\/s4\d{4}-/.test(r.link)) continue; // research papers go to the paper picker
      if (!r.ts) continue;
      if (r.ts > now + 3600000) r.ts = now;
      if (now - r.ts > (f.days || 7) * DAY) continue; // blogs post rarely, so they get longer
      const link = canonical(r.link);
      const key = hash(link);
      const prev = byLink.get(key) || [...byLink.values()].find((x) => x.source === f.source && x.title === r.title);
      if (prev) { for (const t of f.topics) if (!prev.topics.includes(t)) prev.topics.push(t); continue; }
      const topics = [...f.topics];
      if (!topics.includes('ai') && topics.includes('tech') && aiRe.test(r.title)) topics.push('ai');
      byLink.set(key, { id: key, title: r.title, link, desc: r.desc === r.title ? '' : r.desc, img: r.img, ts: r.ts, source: f.source, paid: !!f.paid, topics });
    }
  });
  const items = [...byLink.values()];
  items.sort((a, b) => b.ts - a.ts);

  // Group on the full set so cross-outlet stories are found, then keep only a
  // short list: the biggest shared stories, anything on the default watchlist,
  // and the newest few from each outlet in every section.
  const allClusters = cluster(items);
  const lim = { clusters: 16, perTopic: 24, perSource: 4, ...cfg.limits };
  const clusters = allClusters.slice(0, lim.clusters);
  const keep = new Set(clusters.flatMap((c) => c.items));
  const watchRe = cfg.defaultWatchlist.map((t) => new RegExp('(^|[^a-z0-9])' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
  for (const it of items) if (watchRe.some((re) => re.test(it.title))) keep.add(it.id);
  for (const t of cfg.topics) {
    const perSource = t.perSource || lim.perSource, perTopic = t.perTopic || lim.perTopic;
    const bySource = new Map();
    for (const it of items) if (it.topics.includes(t.id)) {
      if (!bySource.has(it.source)) bySource.set(it.source, []);
      const list = bySource.get(it.source);
      if (list.length < perSource) list.push(it); // items are newest first
    }
    // Take turns between outlets so a busy one cannot crowd out a quiet one.
    const lists = [...bySource.values()];
    let n = 0;
    for (let round = 0; round < perSource && n < perTopic; round++) {
      for (const list of lists.sort((x, y) => (y[round]?.ts || 0) - (x[round]?.ts || 0))) {
        if (list[round] && n < perTopic) { keep.add(list[round].id); n++; }
      }
    }
  }
  const total = items.length;
  const kept = items.filter((it) => keep.has(it.id));
  for (const it of kept) if (it.cluster && !clusters.some((c) => c.id === it.cluster)) delete it.cluster;

  const seenPaper = new Set();
  let papers = [];
  cfg.paperFeeds.forEach((f, i) => {
    for (const r of paperRows[i]) {
      if (f.match && !r.link.includes(f.match)) continue;
      if (/^(correction|erratum|retraction|author correction|publisher correction|in (science|other) journals|editorial)/i.test(r.title)) continue;
      if (r.type && !/research|article|report/i.test(r.type)) continue;
      if (/^(science|cell|nejm|the new england journal)[^a-z]+(volume|ahead)/i.test(r.desc)) r.desc = '';
      if (!r.ts || now - r.ts > 14 * DAY) continue;
      const link = canonical(r.link);
      if (seenPaper.has(link)) continue;
      seenPaper.add(link);
      papers.push({ id: hash(link), title: r.title, link, desc: r.desc, ts: r.ts, source: f.source, weight: f.weight, authors: r.authors });
    }
  });
  papers = rankPapers(papers, items).slice(0, 12); // scored against every story, not just the kept ones

  // Claude's weekly pick wins. Until one exists for this week, show the
  // best-covered paper from the feeds, flagged as a stand-in.
  let picks = [];
  try { picks = JSON.parse(await fs.readFile(new URL('../data/paper-picks.json', import.meta.url), 'utf8')); } catch {}
  const week = isoWeek(now);
  // A pick stays up until the next one replaces it (or it is over 10 days old).
  const fresh = picks[0] && now - Date.parse(picks[0].pickedAt) < 10 * DAY ? picks[0] : null;
  const pick = fresh || (papers[0] ? { ...papers[0], week, standIn: true } : null);

  const data = {
    generatedAt: now,
    topics: cfg.topics,
    defaultWatchlist: cfg.defaultWatchlist,
    items: kept,
    scanned: total,
    clusters,
    paper: { week, pick: pick || null, runnersUp: papers.filter((p) => !pick || p.link !== pick.link).slice(0, 6), past: picks.filter((h) => h !== fresh).slice(0, 52) },
    status,
  };
  if (write) {
    await fs.mkdir(path.dirname(OUT), { recursive: true });
    await fs.writeFile(OUT, JSON.stringify(data));
  }
  return data;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const d = await build();
  const bad = d.status.filter((s) => !s.ok);
  console.log(`${d.items.length} stories kept of ${d.scanned}, ${d.clusters.length} multi-source stories, ${d.status.length - bad.length}/${d.status.length} feeds ok`);
  for (const s of d.status) console.log((s.ok ? `ok   ${String(s.count).padStart(3)}` : `FAIL ${s.error}`).padEnd(22), s.source, s.url);
  console.log('Paper of the week:', d.paper.pick ? `${d.paper.pick.title} (${d.paper.pick.source}${d.paper.pick.standIn ? ', stand-in' : ''})` : 'none');
}
