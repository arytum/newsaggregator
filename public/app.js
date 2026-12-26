(() => {
  'use strict';
  const HOUR = 3600000, DAY = 24 * HOUR;
  const TINTS = ['#B9C7D6', '#D6C7B9', '#BFD6C4', '#C9C3E0', '#E0C3CF', '#C3D9E0', '#E0DAC3'];
  const $ = (id) => document.getElementById(id);
  const main = $('main');

  const store = {
    get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  };

  let data = null, byId = new Map(), clusterById = new Map();
  let range = store.get('range', 'day');
  let query = '';
  const PAGE = 12; // stories shown at first, and added each time you near the bottom
  let limit = PAGE;
  let watch = store.get('watch', null);
  let saved = store.get('saved', {});

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : '#');
  const tint = (s) => TINTS[[...String(s)].reduce((a, c) => a + c.charCodeAt(0), 0) % TINTS.length];
  function ago(ts) {
    const m = Math.max(0, Math.round((Date.now() - ts) / 60000));
    if (m < 1) return 'just now';
    if (m < 60) return m + 'm ago';
    if (m < 48 * 60) return Math.round(m / 60) + 'h ago';
    return Math.round(m / 1440) + 'd ago';
  }
  const view = () => (location.hash.replace(/^#/, '') || 'today');
  const topicName = (id) => (data.topics.find((t) => t.id === id) || {}).name || id;
  const since = () => Date.now() - (range === 'day' ? DAY : 7 * DAY);

  function watchRe(term) {
    return new RegExp('(^|[^a-z0-9])' + term.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'), 'i');
  }
  function watchHits() {
    const terms = watch.filter((t) => t.trim()).map((t) => ({ t, re: watchRe(t) }));
    const out = [];
    for (const it of data.items) {
      const hay = it.title + ' ' + it.desc + ' ' + it.source;
      const hit = terms.find((x) => x.re.test(hay));
      if (hit) out.push({ it, term: hit.t, inTitle: hit.re.test(it.title) });
    }
    // Headline matches first; a passing mention in the blurb ranks lower.
    out.sort((x, y) => y.inTitle - x.inTitle);
    return out;
  }
  // Clusters active in the chosen window, with a lead picked from what is recent.
  function clusters() {
    const s = since();
    const out = [];
    for (const c of data.clusters) {
      const its = c.items.map((id) => byId.get(id)).filter((x) => x && x.ts >= s).sort((a, b) => b.ts - a.ts);
      const n = new Set(its.map((x) => x.source)).size;
      if (n < 2) continue;
      const lead = its.find((x) => x.img && its[0].ts - x.ts < 18 * HOUR) || its[0];
      out.push({ id: c.id, n, last: its[0].ts, lead });
    }
    return out.sort((a, b) => b.n - a.n || b.last - a.last);
  }

  // ---------- pieces ----------
  function media(it, cls) {
    const ph = `<div class="ph" style="background:${tint(it.source)}"><span>${esc(it.source)}</span></div>`;
    return `<a class="media ${cls || ''}" href="${esc(safeUrl(it.link))}" target="_blank" rel="noopener noreferrer" tabindex="-1" aria-hidden="true">${it.img ? `<img src="${esc(it.img)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-src-name="${esc(it.source)}">` : ph}</a>`;
  }
  function also(it) {
    const c = it.cluster && clusterById.get(it.cluster);
    if (!c) return '';
    const seen = new Set([it.source]);
    const links = [];
    for (const id of c.items) {
      const o = byId.get(id);
      if (!o || seen.has(o.source)) continue;
      seen.add(o.source);
      links.push(`<a href="${esc(safeUrl(o.link))}" target="_blank" rel="noopener noreferrer" title="${esc(o.title)}">${esc(o.source)}</a>`);
    }
    return links.length ? `<div class="also">Also: ${links.join(', ')}</div>` : '';
  }
  function saveBtn(it) {
    const on = !!saved[it.id];
    return `<button class="save" data-save="${esc(it.id)}" aria-pressed="${on}">${on ? 'Saved' : 'Save'}</button>`;
  }
  function tagFor(it, o) {
    if (o.tag) return o.tag;
    const c = it.cluster && clusterById.get(it.cluster);
    const t = topicName(o.topic && it.topics.includes(o.topic) ? o.topic : it.topics[0]).toUpperCase();
    return c ? `${t} · ${c.n} SOURCES` : t;
  }
  function card(it, o = {}) {
    return `<article class="card ${o.cls || ''}">
      ${o.noMedia ? '' : media(it)}
      <div class="body">
        <div class="tag">${esc(tagFor(it, o))}</div>
        <h3><a href="${esc(safeUrl(it.link))}" target="_blank" rel="noopener noreferrer">${esc(it.title)}</a></h3>
        ${o.desc && it.desc ? `<p class="desc">${esc(it.desc)}</p>` : ''}
        <div class="meta">${esc(it.source)} · ${ago(it.ts)}${it.paid ? ' · <span class="paid">Subscriber</span>' : ''}</div>
        ${also(it)}
        ${saveBtn(it)}
      </div>
    </article>`;
  }
  const grid = (items, o) => `<div class="grid">${items.map((it) => card(it, o)).join('')}</div>`;
  const empty = (msg) => `<p class="empty">${esc(msg)}</p>`;
  function head(title, extra = '') {
    return `<header class="head"><h1>${esc(title)}</h1>${extra}</header>`;
  }
  function rangeToggle() {
    const b = (id, label) => `<button data-range="${id}" aria-pressed="${range === id}">${label}</button>`;
    return `<div class="seg" role="group" aria-label="Time range">${b('day', 'Today')}${b('week', 'This week')}</div>`;
  }
  function paperBlock(full) {
    const p = data.paper.pick;
    if (!p) return full ? empty('No paper picked yet. The journal feeds may be unavailable right now.') : '';
    const when = p.published || (p.ts ? new Date(p.ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '');
    const meta = [p.source, p.authors, when].filter(Boolean).map(esc).join(' · ');
    const cov = (p.coverage || []).map((c) => `<li><a href="${esc(safeUrl(c.link))}" target="_blank" rel="noopener noreferrer">${esc(c.source)}</a>${c.title ? ': ' + esc(c.title) : ''}</li>`).join('');
    const why = p.standIn
      ? '<div>Stand-in from the journal feeds. Claude chooses and explains the real pick each Sunday.</div>'
      : (p.why || []).map((w) => `<div>${esc(w)}</div>`).join('');
    const part = (label, text) => (text ? `<div class="part"><div class="eyebrow dim">${label}</div><p>${esc(text)}</p></div>` : '');
    return `<section class="paper">
      <div class="paper-main">
        <div class="eyebrow">PAPER OF THE WEEK${p.field ? ' · ' + esc(p.field).toUpperCase() : ''}</div>
        <h2>${esc(p.title)}</h2>
        <div class="paper-meta">${meta}</div>
        ${p.summary ? `<p>${esc(p.summary)}</p>` : ''}
        <div class="row">
          <a class="btn light" href="${esc(safeUrl(p.link))}" target="_blank" rel="noopener noreferrer">Read the paper</a>
          ${full ? '' : `<a class="btn ghost" href="#paper">${p.standIn ? 'Shortlist and past picks' : 'Full explainer'}</a>`}
        </div>
      </div>
      <div class="paper-why">
        <div class="eyebrow dim">WHY THIS ONE</div>
        ${why}
        ${cov ? `<div class="eyebrow dim">COVERAGE</div><ul>${cov}</ul>` : ''}
      </div>
      ${full && !p.standIn ? `<div class="paper-full">${part('BACKGROUND', p.background)}${part('WHAT THEY DID', p.methods)}${part('WHAT THEY FOUND', p.findings)}${part('WHY IT MATTERS', p.matters)}${part('CAVEATS', p.caveats)}${part('WORDS TO KNOW', (p.terms || []).join(' '))}</div>` : ''}
    </section>`;
  }
  function paperRow(p, label) {
    return `<li class="prow"><div class="tag">${esc(label || p.source)}</div><a href="${esc(safeUrl(p.link))}" target="_blank" rel="noopener noreferrer">${esc(p.title)}</a><div class="meta">${esc(p.source)}${p.coverage && p.coverage.length ? ' · covered by ' + esc(p.coverage.map((c) => c.source).join(', ')) : ''}</div></li>`;
  }

  // ---------- views ----------
  function vToday() {
    const used = new Set();
    const take = (it) => { used.add(it.id); const c = it.cluster && clusterById.get(it.cluster); if (c) c.items.forEach((i) => used.add(i)); return it; };
    const s = since();
    let leads = clusters().map((c) => c.lead);
    const fill = data.items.filter((x) => x.topics.includes('top') && x.img && x.ts >= s && !x.cluster);
    leads = leads.concat(fill).slice(0, 3).map(take);
    let h = head(range === 'day' ? 'Today' : 'This week', rangeToggle());
    if (leads.length) {
      h += `<section class="lead-grid">${card(leads[0], { cls: 'lead', desc: true, tag: leads[0].cluster ? `TOP STORY · COVERED BY ${clusterById.get(leads[0].cluster).n} SOURCES` : 'TOP STORY' })}
        <div class="lead-side">${leads.slice(1).map((it) => card(it)).join('')}</div></section>`;
    }
    const hits = watchHits().filter((x) => !used.has(x.it.id)).slice(0, 6);
    if (hits.length) {
      h += `<section><div class="sec"><h2>Watchlist</h2><a href="#watchlist">See all</a></div><div class="grid">${hits.map((x) => card(take(x.it), { noMedia: true, cls: 'pin', tag: x.term })).join('')}</div></section>`;
    }
    h += paperBlock(false);
    for (const t of data.topics.filter((t) => t.id !== 'top')) {
      const pool = data.items.filter((x) => x.topics.includes(t.id) && !used.has(x.id));
      const pick = [];
      const seenCluster = new Set();
      for (const x of [...pool.filter((x) => x.cluster && x.ts >= s), ...pool.filter((x) => x.img), ...pool]) {
        if (pick.length >= 4) break;
        if (pick.includes(x) || (x.cluster && seenCluster.has(x.cluster))) continue;
        if (x.cluster) seenCluster.add(x.cluster);
        pick.push(x);
      }
      if (!pick.length) continue;
      pick.forEach(take);
      h += `<section><div class="sec"><h2>${esc(t.name)}</h2><a href="#${esc(t.id)}">See all</a></div>${grid(pick, { topic: t.id })}</section>`;
    }
    return h;
  }
  function vBig() {
    const cs = clusters();
    let h = head('Big News', rangeToggle()) + `<p class="lede">Stories ranked by how many of your sources are covering them.</p>`;
    if (!cs.length) return h + empty('Nothing has been picked up by several sources in this window yet.');
    return h + `<div class="grid wide">${cs.map((c) => card(c.lead, { desc: true })).join('')}</div>`;
  }
  function vWatch() {
    const chips = watch.map((t, i) => `<span class="chip">${esc(t)}<button data-unwatch="${i}" aria-label="Remove ${esc(t)}">×</button></span>`).join('');
    const hits = watchHits();
    return head('Watchlist') + `<p class="lede">Anything matching these words is pinned here and on the Today page.</p>
      <div class="chips">${chips}</div>
      <form class="add" id="addWatch"><label class="sr" for="w">Add a name or phrase</label><input id="w" placeholder="Add a name or phrase" autocomplete="off"><button class="btn dark">Add</button></form>
      ${hits.length ? `<div class="grid">${hits.slice(0, limit).map((x) => card(x.it, { tag: x.term })).join('')}</div>${more(hits.length)}` : empty('No matches in the last week.')}`;
  }
  const more = (n) => (n > limit ? `<div class="sentinel" data-more aria-hidden="true"></div>` : '');
  function vTopic(id) {
    const items = data.items.filter((x) => x.topics.includes(id));
    return head(topicName(id)) + (items.length ? grid(items.slice(0, limit), { topic: id }) + more(items.length) : empty('No stories from these sources right now.'));
  }
  function vPaper() {
    const p = data.paper;
    let h = head('Paper of the Week') + paperBlock(true);
    if (p.runnersUp.length) h += `<section><div class="sec"><h2>This week's shortlist</h2></div><ul class="plist">${p.runnersUp.map((x) => paperRow(x)).join('')}</ul></section>`;
    if (p.past.length) h += `<section><div class="sec"><h2>Past picks</h2></div><ul class="plist">${p.past.map((x) => paperRow(x, x.week)).join('')}</ul></section>`;
    return h;
  }
  function vSaved() {
    const items = Object.values(saved).sort((a, b) => b.savedAt - a.savedAt);
    return head('Saved') + (items.length ? grid(items) : empty('Stories you save will stay here, on this browser.'));
  }
  function vSearch() {
    const q = query.toLowerCase();
    const inTitle = (x) => (x.title + ' ' + x.source).toLowerCase().includes(q);
    const items = data.items.filter((x) => inTitle(x) || x.desc.toLowerCase().includes(q)).sort((x, y) => inTitle(y) - inTitle(x));
    return head(`Results for “${query}”`) + (items.length ? grid(items.slice(0, limit)) + more(items.length) : empty('No stories match.'));
  }

  // ---------- render ----------
  function renderNav() {
    const dayAgo = Date.now() - DAY;
    const count = (id) => data.items.filter((x) => x.topics.includes(id) && x.ts >= dayAgo).length;
    const rows = [
      ['today', 'Today', ''],
      ['big', 'Big News', data.clusters.filter((c) => c.last >= dayAgo).length || ''],
      ['watchlist', 'Watchlist', watchHits().filter((x) => x.it.ts >= dayAgo).length],
      ...data.topics.map((t) => [t.id, t.name, count(t.id)]),
      ['paper', 'Paper of the Week', ''],
      ['saved', 'Saved', Object.keys(saved).length],
    ];
    const cur = query ? '' : view();
    $('nav').innerHTML = rows.map(([id, label, n]) => `<a href="#${id}" ${cur === id ? 'aria-current="page"' : ''}><span>${esc(label)}</span><span class="n">${n || ''}</span></a>`).join('');
    // On phones the sections are a sideways strip: keep the current one in view.
    const nav = $('nav'), on = nav.querySelector('[aria-current]');
    if (on && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = on.offsetLeft - nav.offsetLeft - (nav.clientWidth - on.offsetWidth) / 2;
    const bad = data.status.filter((s) => !s.ok);
    $('fresh').innerHTML = `Updated ${ago(data.generatedAt)}` + (bad.length ? `<br><span title="${esc([...new Set(bad.map((b) => b.source))].join(', '))}">${new Set(bad.map((b) => b.source)).size} source(s) unavailable</span>` : '');
  }
  function render() {
    if (!data) return;
    const v = view();
    let html;
    if (query) html = vSearch();
    else if (v === 'today') html = vToday();
    else if (v === 'big') html = vBig();
    else if (v === 'watchlist') html = vWatch();
    else if (v === 'paper') html = vPaper();
    else if (v === 'saved') html = vSaved();
    else if (data.topics.some((t) => t.id === v)) html = vTopic(v);
    else html = vToday();
    main.innerHTML = html;
    renderNav();
    const end = main.querySelector('[data-more]');
    if (end) grow.observe(end);
  }
  // Load the next batch when the end of the list comes near the screen.
  const grow = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    grow.disconnect();
    limit += PAGE;
    render();
  }, { rootMargin: '600px' });

  async function load() {
    try {
      const res = await fetch('data/news.json', { cache: 'no-store' });
      if (!res.ok) throw new Error(res.status);
      const d = await res.json();
      if (data && d.generatedAt === data.generatedAt) { renderNav(); return; }
      data = d;
      byId = new Map(d.items.map((x) => [x.id, x]));
      clusterById = new Map(d.clusters.map((c) => [c.id, c]));
      if (!watch) watch = d.defaultWatchlist.slice();
      render();
    } catch (e) {
      if (!data) main.innerHTML = head('Aryan\'s News') + empty('Feeds are still loading. This page will fill in within a minute.');
    }
  }

  // ---------- events ----------
  document.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.save) {
      const id = t.dataset.save;
      if (saved[id]) delete saved[id];
      else { const it = byId.get(id); if (it) saved[id] = { ...it, cluster: undefined, savedAt: Date.now() }; }
      store.set('saved', saved);
      if (view() === 'saved' && !query) render();
      else { const on = !!saved[id]; t.setAttribute('aria-pressed', on); t.textContent = on ? 'Saved' : 'Save'; renderNav(); }
    } else if (t.dataset.range) {
      range = t.dataset.range; store.set('range', range); render();
    } else if (t.dataset.unwatch) {
      watch.splice(+t.dataset.unwatch, 1); store.set('watch', watch); render();
    }
  });
  document.addEventListener('submit', (e) => {
    if (e.target.id !== 'addWatch') return;
    e.preventDefault();
    const v = $('w').value.trim();
    if (v && !watch.some((x) => x.toLowerCase() === v.toLowerCase())) { watch.push(v); store.set('watch', watch); }
    render();
    $('w').focus();
  });
  // Broken or blocked images fall back to a tinted block with the source name.
  document.addEventListener('error', (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !img.dataset.srcName) return;
    const ph = document.createElement('div');
    ph.className = 'ph';
    ph.style.background = tint(img.dataset.srcName);
    const s = document.createElement('span');
    s.textContent = img.dataset.srcName;
    ph.appendChild(s);
    img.replaceWith(ph);
  }, true);
  $('q').addEventListener('input', (e) => { query = e.target.value.trim(); limit = PAGE; render(); });
  window.addEventListener('hashchange', () => { limit = PAGE; query = ''; $('q').value = ''; render(); window.scrollTo(0, 0); });

  $('date').textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  load();
  setInterval(load, 3 * 60 * 1000);
})();
