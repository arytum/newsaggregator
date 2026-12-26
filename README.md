# Aryan's News

A personal news page. It reads RSS feeds from the sources in `config.json`, groups the same
story across outlets, and shows them in one place. No AI and no API keys: ranking is by how
many distinct sources cover a story.

## Run it

```bash
npm install
npm start
```

Then open http://localhost:4321. Feeds refresh every 10 minutes while the server runs, and
the page picks up new data by itself.

## Change what it shows

- `config.json` → `feeds`: add or remove sources. Each has a `source` name, feed `url`, and `topics`.
- `config.json` → `defaultWatchlist`: starting watchlist. After first load, edit the watchlist
  on the Watchlist page (stored in the browser).
- `config.json` → `paperFeeds`: journals considered for Paper of the Week.

## How things are picked

- **Big News / Top story**: stories whose headlines match across two or more sources, ranked by source count.
- **Paper of the Week**: the one part that uses AI. A scheduled Claude session runs each Sunday,
  chooses the week's most important paper, and adds it with a short explainer to
  `data/paper-picks.json`. Each pick stays up until the next one replaces it. If the newest pick is over 10 days old,
  the site shows a stand-in from the journal feeds.

## Hosting (Vercel)

Vercel serves `public/` as it is. The page asks for `/data/news.json`, which
`vercel.json` routes to `api/news.js`. That function reads the feeds and
returns the same data the local server writes to disk. Vercel caches each
result for 5 minutes and rebuilds in the background, so the news stays current
with no timer, no scheduled job and no AI.
