// The dashboard page. Plain HTML, CSS and JavaScript with no build step and no dependencies.
// It follows the docs site's visual system (apps/web/app/globals.css): the same palette,
// type families, tables, command blocks and receipt paper.
// Receipts carry text an agent wrote (titles, reasons), so the script only ever sets
// textContent and never parses data as HTML.

export const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>OAFactory dashboard</title>
<link rel="stylesheet" href="/app.css">
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="site-header">
  <div class="wrap">
    <p class="brand">
      <svg class="mark" width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
        <path class="mark-body" d="M3 21V10l6 4V10l6 4V4h6v17Z"/>
        <path class="mark-teeth" d="M8 21v-3M13 21v-3M18 21v-3"/>
      </svg>
      OAFactory <span class="badge">dashboard</span>
    </p>
    <div class="status" role="status" aria-live="polite">
      <span id="updated" class="muted">Reading the Ledger…</span>
      <button id="refresh" class="btn" type="button">Refresh</button>
    </div>
  </div>
</header>
<main id="main" class="wrap">
  <div class="intro">
    <h1>The factory at a glance</h1>
    <p class="lede">What has run, what it cost, and what still needs a person. This page only reads your Ledger; every decision is made with the CLI.</p>
  </div>
  <div id="problem" class="problem" role="alert" hidden></div>

  <section aria-labelledby="h-totals">
    <h2 id="h-totals">Across all repositories</h2>
    <dl id="totals" class="figures"></dl>
  </section>

  <section aria-labelledby="h-repos">
    <h2 id="h-repos">Repositories</h2>
    <div id="repos" class="repos"></div>
  </section>

  <section aria-labelledby="h-active">
    <h2 id="h-active">Runs in progress</h2>
    <div id="active"></div>
  </section>

  <section aria-labelledby="h-receipts">
    <h2 id="h-receipts">Receipts</h2>
    <p class="section-lede">Newest first. Select one to read it in plain words.</p>
    <div class="filters">
      <label>Repository <select id="f-repo"><option value="">All</option></select></label>
      <label>Decision <select id="f-decision"><option value="">All</option><option value="merge">Merged by the factory</option><option value="would_merge">Would merge</option><option value="escalate">Sent to a person</option><option value="abandon">Abandoned</option></select></label>
      <label class="grow">Search <input id="f-text" type="search" placeholder="Receipt, work order or reason" autocomplete="off"></label>
    </div>
    <div id="split" class="split">
      <div id="receipts" class="table-wrap"></div>
      <aside id="detail" class="detail" aria-label="Receipt" hidden></aside>
    </div>
  </section>

  <section aria-labelledby="h-evals">
    <h2 id="h-evals">Evals</h2>
    <p class="section-lede">Runs of <code>oafactory eval</code>: the factory on a fixed set of tasks, several trials each. Passing every trial is what earns trust.</p>
    <div id="evals"></div>
  </section>
</main>
<footer class="site-footer">
  <div class="wrap"><p class="muted">Served from this machine on 127.0.0.1. Refreshes every 15 seconds while the page is open.</p></div>
</footer>
<script src="/app.js"></script>
</body>
</html>
`;

export const DASHBOARD_CSS = `:root {
  --bg: #faf7f2; --bg-2: #f2ede4; --paper: #fffdf8; --ink: #1c1917; --muted: #655c51; --line: #e2d9cb;
  --accent: #a84a08; --accent-ink: #fffdf8; --ok: #2d6a3a; --warn: #8a6100; --stop: #a3332a; --code-bg: #1f1b18; --code-ink: #f1eadf;
  --sans: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --serif: "Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif;
  --mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root { --bg: #151210; --bg-2: #1c1815; --paper: #211d19; --ink: #f1eadf; --muted: #a99f92; --line: #352e27;
    --accent: #f0a45c; --accent-ink: #1c1206; --ok: #7cc48a; --warn: #e0b659; --stop: #ef8a80; --code-bg: #0e0c0b; --code-ink: #f1eadf;
    color-scheme: dark; }
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; scrollbar-color: var(--line) transparent; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 16px/1.6 var(--sans); }
::selection { background: color-mix(in srgb, var(--accent) 28%, transparent); color: var(--ink); }
a { color: var(--accent); text-underline-offset: 3px; text-decoration-thickness: 1px; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 2px; }
h1, h2, h3 { line-height: 1.15; margin: 0; text-wrap: balance; }
h1, h2 { font-family: var(--serif); font-weight: 600; letter-spacing: -0.015em; }
p { margin: 0; }
code { font-family: var(--mono); font-size: 0.9em; }
.wrap { width: 100%; max-width: 1240px; margin: 0 auto; padding: 0 20px; }
.muted { color: var(--muted); }
.skip { position: absolute; left: -9999px; }
.skip:focus { left: 12px; top: 12px; background: var(--paper); padding: 8px 12px; z-index: 20; }

/* header and footer, as on the docs site */
.site-header { position: sticky; top: 0; z-index: 10; background: color-mix(in srgb, var(--bg) 88%, transparent); backdrop-filter: blur(8px); border-bottom: 1px solid var(--line); }
.site-header .wrap { display: flex; align-items: center; justify-content: space-between; gap: 12px 16px; min-height: 58px; flex-wrap: wrap; padding-top: 8px; padding-bottom: 8px; }
.brand { display: inline-flex; align-items: center; gap: 8px; font-weight: 700; letter-spacing: -0.01em; }
.mark path { fill: none; stroke-width: 1.8; stroke-linejoin: round; stroke-linecap: round; }
.mark-body { stroke: currentColor; }
.mark-teeth { stroke: var(--accent); }
.badge { font: 500 0.68rem/1 var(--mono); color: var(--muted); border: 1px solid var(--line); border-radius: 999px; padding: 4px 8px; margin-left: 4px; }
.status { display: flex; align-items: center; gap: 12px; font-size: 0.88rem; }
.btn { display: inline-flex; align-items: center; min-height: 36px; padding: 0 14px; border: 1px solid var(--line); border-radius: 8px; font: 600 0.9rem/1 var(--sans); color: var(--ink); background: var(--paper); cursor: pointer; }
.btn:hover { border-color: var(--accent); }
.btn:active { transform: translateY(1px); }
.btn[aria-busy="true"] { color: var(--muted); cursor: progress; }
.site-footer { border-top: 1px solid var(--line); padding: 28px 0 40px; font-size: 0.88rem; margin-top: 72px; }

/* page */
.intro { padding: 48px 0 8px; }
.intro h1 { font-size: clamp(1.9rem, 4vw, 2.6rem); }
.lede { font-size: 1.1rem; color: var(--muted); margin-top: 0.8rem; max-width: 44rem; }
section { margin-top: 56px; }
section > h2 { font-size: 1.55rem; padding-top: 1.4rem; border-top: 1px solid var(--line); }
.section-lede { color: var(--muted); margin-top: 0.5rem; }
section > h2 + * { margin-top: 1.1rem; }
section > .section-lede + * { margin-top: 1.1rem; }
.problem { margin-top: 24px; overflow-wrap: anywhere; border: 1px solid color-mix(in srgb, var(--stop) 55%, var(--line)); background: color-mix(in srgb, var(--stop) 8%, var(--paper)); color: var(--ink); border-radius: 10px; padding: 12px 16px; }
.empty { color: var(--muted); padding: 18px 16px; }

/* figures: one strip, hairline-divided, numbers in tabular figures */
.figures { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(160px, 100%), 1fr)); margin: 1.1rem 0 0; border: 1px solid var(--line); border-radius: 12px; background: var(--paper); overflow: hidden; }
.figures div { display: flex; flex-direction: column; justify-content: space-between; gap: 6px; padding: 16px 18px; border-right: 1px solid var(--line); border-bottom: 1px solid var(--line); margin: 0 -1px -1px 0; }
.figures dt { font-size: 0.82rem; color: var(--muted); }
.figures dd { margin: 0; font: 600 1.5rem/1.2 var(--sans); font-variant-numeric: tabular-nums; letter-spacing: -0.01em; }
.figures dd.na { color: var(--muted); font-weight: 500; }

/* repositories */
.repos { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(420px, 100%), 1fr)); gap: 14px; }
.repo { background: var(--paper); border: 1px solid var(--line); border-radius: 12px; padding: 20px; min-width: 0; }
.repo h3 { font: 600 1.05rem/1.3 var(--mono); letter-spacing: -0.01em; overflow-wrap: anywhere; }
.repo .tags { display: flex; flex-wrap: wrap; gap: 6px; margin: 10px 0 16px; }
.repo .note { font-size: 0.88rem; color: var(--muted); margin-top: 12px; }
.repo .control { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--line); }
.repo .control h4 { font-size: 0.82rem; font-weight: 600; color: var(--muted); margin: 0 0 8px; }
.repo .control .events { list-style: none; margin: 10px 0 0; padding: 0; font-size: 0.86rem; color: var(--muted); }
.repo .control .events li { padding: 2px 0; overflow-wrap: anywhere; }
.repo .control .note { margin: 0 0 10px; }
.repo .control .table-wrap + .note, .repo .control .events + .note { margin-top: 10px; }
.repo .control td.record { white-space: normal; overflow-wrap: anywhere; min-width: 12rem; }

/* status labels: dot and word, colour carries meaning, never colour alone */
.tag { display: inline-flex; align-items: center; gap: 6px; font-size: 0.8rem; line-height: 1.4; padding: 2px 9px 2px 8px; border-radius: 999px; border: 1px solid var(--line); color: var(--ink); white-space: nowrap; }
.tag::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: var(--muted); flex: none; }
.tag.ok::before { background: var(--ok); }
.tag.warn::before { background: var(--warn); }
.tag.stop::before { background: var(--stop); }
.tag.ok { border-color: color-mix(in srgb, var(--ok) 40%, var(--line)); }
.tag.warn { border-color: color-mix(in srgb, var(--warn) 45%, var(--line)); }
.tag.stop { border-color: color-mix(in srgb, var(--stop) 45%, var(--line)); }

/* tables, as in the docs */
.table-wrap { overflow-x: auto; border: 1px solid var(--line); border-radius: 10px; background: var(--paper); }
table { border-collapse: collapse; width: 100%; font-size: 0.92rem; font-variant-numeric: tabular-nums; }
th, td { text-align: left; padding: 10px 14px; border-bottom: 1px solid var(--line); vertical-align: top; white-space: nowrap; }
th { background: var(--bg-2); font-size: 0.74rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); font-weight: 600; white-space: nowrap; }
tr:last-child td { border-bottom: 0; }
td.num, th.num { text-align: right; }
td.nowrap { white-space: nowrap; }
td.reason { min-width: 18rem; white-space: normal; overflow-wrap: anywhere; color: var(--muted); }
td.mono { font-family: var(--mono); font-size: 0.84rem; }
.repo .table-wrap { background: transparent; }
tbody tr.pick { cursor: pointer; }
tbody tr.pick:hover td { background: color-mix(in srgb, var(--accent) 5%, transparent); }
tbody tr.pick[aria-selected="true"] td { background: color-mix(in srgb, var(--accent) 10%, transparent); }
tbody tr.pick[aria-selected="true"] td:first-child { box-shadow: inset 2px 0 0 var(--accent); }
tbody tr.pick:focus-visible { outline-offset: -2px; }

/* commands, as on the home page */
.cmds { margin-top: 14px; background: var(--code-bg); color: var(--code-ink); border-radius: 10px; padding: 12px 16px; font: 0.84rem/1.75 var(--mono); overflow-x: auto; }
.cmds div { white-space: nowrap; }
.cmds .prompt { color: #f0a45c; margin-right: 8px; user-select: none; }
.cmds .comment { color: #9b9085; }

/* filters */
.filters { display: flex; gap: 12px 16px; flex-wrap: wrap; align-items: flex-end; margin-bottom: 14px; }
.filters label { display: grid; gap: 4px; font-size: 0.8rem; color: var(--muted); }
.filters label.grow { flex: 1 1 16rem; }
select, input { font: 0.92rem/1.2 var(--sans); color: var(--ink); background: var(--paper); border: 1px solid var(--line); border-radius: 8px; min-height: 36px; padding: 6px 10px; width: 100%; }
select:hover, input:hover { border-color: color-mix(in srgb, var(--accent) 50%, var(--line)); }
input::placeholder { color: var(--muted); }

/* receipt detail, on the docs site's receipt paper */
.split { display: grid; grid-template-columns: minmax(0, 1fr); gap: 20px; align-items: start; }
.split.open { grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr); }
.detail { position: sticky; top: 74px; max-height: calc(100vh - 90px); overflow: auto; }
.detail-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 12px; }
.detail-head h3 { font: 600 0.95rem/1.3 var(--mono); }
.paper { background: var(--paper); color: var(--ink); font: 0.8rem/1.6 var(--mono); padding: 20px 20px 32px; border: 1px solid var(--line); box-shadow: 0 18px 40px -24px rgba(40, 25, 5, 0.45);
  --notch: radial-gradient(circle at 6px 100%, transparent 5px, #000 5.5px); -webkit-mask: var(--notch) 0 100% / 12px 100% repeat-x; mask: var(--notch) 0 100% / 12px 100% repeat-x; }
.paper .tags { display: flex; gap: 6px; margin-bottom: 12px; font-family: var(--sans); }
.paper pre { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; margin: 0; }

/* who ran it, the review, and the transcript */
.facts { margin: 16px 0 0; display: grid; gap: 10px; font-size: 0.9rem; }
.facts dt { font-size: 0.78rem; color: var(--muted); }
.facts dd { margin: 2px 0 0; }
.facts ul { margin: 6px 0 0; padding-left: 1.1rem; color: var(--ink); }
.facts li + li { margin-top: 4px; }
.transcript { margin-top: 14px; background: var(--code-bg); color: var(--code-ink); border-radius: 10px; padding: 14px 16px; font: 0.78rem/1.6 var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; max-height: 60vh; overflow: auto; }
.detail .actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 14px; }

/* evals */
.eval-runs { display: grid; gap: 12px; }
.eval { background: var(--paper); border: 1px solid var(--line); border-radius: 12px; padding: 16px 18px; }
.eval-head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px 16px; flex-wrap: wrap; }
.eval-head h3 { font: 600 1rem/1.3 var(--sans); }
.eval .tags { display: flex; flex-wrap: wrap; gap: 6px; margin: 10px 0 12px; }
.eval .table-wrap { background: transparent; }
.eval ul.failed { margin: 12px 0 0; padding-left: 1.1rem; font-size: 0.88rem; color: var(--muted); }
.eval ul.failed li + li { margin-top: 4px; }
.eval ul.failed code { overflow-wrap: anywhere; }

@media (max-width: 960px) { .split.open { grid-template-columns: minmax(0, 1fr); } .detail { position: static; max-height: none; } }
@media (max-width: 560px) {
  .wrap { padding: 0 16px; }
  .intro { padding-top: 32px; }
  section { margin-top: 44px; }
  .badge { display: none; }
  .filters label { flex: 1 1 100%; }
  .repo { padding: 16px; }
}
@media (prefers-reduced-motion: reduce) { .btn:active { transform: none; } }
`;

export const DASHBOARD_JS = `'use strict';
(function () {
  var state = { data: null, selected: null, opened: false };
  var $ = function (id) { return document.getElementById(id); };

  // Build elements from text only: nothing from the Ledger is ever parsed as HTML.
  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      if (k === 'class') node.className = attrs[k];
      else if (k === 'text') node.textContent = attrs[k];
      else if (k === 'onclick') node.addEventListener('click', attrs[k]);
      else node.setAttribute(k, attrs[k]);
    }
    (children || []).forEach(function (c) { if (c != null) node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return node;
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }
  function money(n) { return n == null ? null : '$' + (n !== 0 && n < 1 ? n.toFixed(3) : n.toFixed(2)); }
  function pct(n) { return n == null ? null : Math.round(n * 100) + '%'; }
  function when(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    return isNaN(d) ? iso : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
  var DECISION = { merge: ['Merged by the factory', 'ok'], would_merge: ['Would merge', 'ok'], escalate: ['Sent to a person', 'warn'], abandon: ['Abandoned', 'stop'] };
  var OUTCOME = { held: ['Held', 'ok'], reverted: ['Reverted', 'stop'], failed: ['Failed after merge', 'stop'], closed: ['Closed unmerged', ''], merge_refused: ['Merge refused', 'warn'], rolled_back: ['Rolled back', 'stop'], suspect: ['Suspect', 'warn'], not_delivered: ['Not delivered', ''] };
  function tag(text, tone) { return el('span', { class: 'tag ' + (tone || ''), text: text }); }
  function cmd(command, comment) {
    return el('div', null, [el('span', { class: 'prompt', text: '$' }), command, comment ? el('span', { class: 'comment', text: '  # ' + comment }) : null]);
  }
  function th(text, cls) { return el('th', { scope: 'col', class: cls || '', text: text }); }

  // Only github.com links are built, and only from a repository name of the expected shape.
  function changeLink(r) {
    if (r.change == null) return el('span', { class: 'muted', text: 'none' });
    var label = '#' + r.change;
    if (r.host === 'github' && /^[A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+$/.test(r.repo)) {
      var a = el('a', { text: label, target: '_blank', rel: 'noopener noreferrer' });
      a.href = 'https://github.com/' + r.repo + '/pull/' + Number(r.change);
      a.addEventListener('click', function (e) { e.stopPropagation(); });
      return a;
    }
    return document.createTextNode(label);
  }

  function figure(label, value) {
    return el('div', null, [el('dt', { text: label }), el('dd', { class: value == null ? 'na' : '', text: value == null ? 'n/a' : value })]);
  }

  function renderTotals(t) {
    clear($('totals')).append(
      figure('Work orders', String(t.work_orders)), figure('Runs', String(t.runs)), figure('Accepted and held', String(t.accepted)),
      figure('First-attempt accept rate', pct(t.first_attempt_accept_rate)), figure('Spent', money(t.cost_usd)),
      figure('Cost per accepted change', money(t.cost_per_accepted_change)),
      figure('Escalations per accepted change', t.escalations_per_accepted_change == null ? null : t.escalations_per_accepted_change.toFixed(1)));
  }

  function renderRepos(repos) {
    var box = clear($('repos'));
    if (!repos.length) {
      box.append(el('div', { class: 'table-wrap' }, [el('p', { class: 'empty', text: 'Nothing in the Ledger yet. Run a work order, or oafactory demo, and it appears here.' })]));
      return;
    }
    repos.forEach(function (r) {
      var rows = r.scoreboard.by_tier.map(function (t) {
        return el('tr', null, [el('td', { text: 'Tier ' + t.tier }), el('td', { class: 'num', text: String(t.would_merge) }), el('td', { class: 'num', text: String(t.merged) }),
          el('td', { class: 'num', text: String(t.held) }), el('td', { class: 'num', text: String(t.reverted) }), el('td', { class: 'num', text: pct(t.agreement) || 'n/a' })]);
      });
      var tags = r.standing.length
        ? r.standing.map(function (t) { return tag('Tier ' + t + ' merges on its own', 'ok'); })
        : [tag('Shadow: a person merges everything', '')];
      if (r.watching) tags.push(tag(r.watching + (r.watching === 1 ? ' change waits' : ' changes wait') + ' on the Watcher', 'warn'));
      var c = r.control || { paused: null, sources: [], originations: [], drills: [] };
      // A paused factory merges nothing, whatever standing it has. That goes first.
      if (c.paused) tags.unshift(tag('Paused: merges nothing, raises no work', 'stop'));
      var control = [];
      if (c.paused) control.push(el('p', { class: 'note', text: 'Paused by ' + c.paused.by + ' on ' + when(c.paused.at) + ': ' + c.paused.reason + '.' }));
      if (c.sources.length) control.push(el('div', { class: 'table-wrap' }, [el('table', null, [
        el('thead', null, [el('tr', null, [th('Source'), th('Last record'), th('Raised', 'num'), th('Proposed', 'num')])]),
        el('tbody', null, c.sources.map(function (s) {
          var what = s.action === 'authorize' ? 'authorized by ' + s.by : s.action === 'revoke' ? 'revoked by ' + s.by : 'lapsed';
          return el('tr', null, [el('td', { text: s.source }), el('td', { class: 'record', text: what + ' on ' + when(s.at) + (s.reason ? ': ' + s.reason : '') }),
            el('td', { class: 'num', text: String(s.raised) }), el('td', { class: 'num', text: String(s.proposed) })]);
        }))])]));
      if (c.originations.length) control.push(el('ul', { class: 'events' }, c.originations.map(function (o) {
        var what = o.action === 'raised' ? 'raised work order ' + o.work_order : 'opened a proposal' + (o.issue != null ? ', issue #' + o.issue : '') + (o.reason ? ': ' + o.reason : '');
        return el('li', { text: when(o.at) + '  ' + (o.source ? 'Source ' + o.source : 'The factory') + ' ' + what });
      })));
      if (c.drills.length) control.push(el('p', { class: 'note', text: 'Last rollback: ' + c.drills.map(function (d) {
        var what = d.event === 'drill' ? 'drill worked' : d.event === 'drill_failed' ? 'drill failed' : d.event === 'rollback_requested' ? 'the Watcher rolled back' : 'rollback refused';
        return d.environment + ', ' + what + ' on ' + when(d.at) + (d.by ? ' (' + d.by + ')' : '');
      }).join('; ') + '.' }));
      var last = r.history.length ? r.history[r.history.length - 1] : null;
      box.append(el('article', { class: 'repo' }, [
        el('h3', { text: r.repo }),
        el('div', { class: 'tags' }, tags),
        el('div', { class: 'table-wrap' }, [el('table', null, [
          el('thead', null, [el('tr', null, [th('Tier'), th('Would merge', 'num'), th('Merged', 'num'), th('Held', 'num'), th('Reverted', 'num'), th('Agreement', 'num')])]),
          el('tbody', null, rows)])]),
        last ? el('p', { class: 'note', text: 'Tier ' + last.tier + (last.standing ? ' gained' : ' lost') + ' standing on ' + when(last.at) + ': ' + last.reason + '.' }) : null,
        control.length ? el('div', { class: 'control' }, [el('h4', { text: 'Self-raised work and control' })].concat(control)) : null,
        el('div', { class: 'cmds', 'aria-label': 'Commands to run in a checkout of ' + r.repo }, [
          cmd('oafactory standing', 'promotion progress'), cmd('oafactory watch', 'settle merged changes')]
          .concat(c.paused ? [cmd('oafactory resume --confirm <name>', 'lift the pause')] : [])
          .concat(c.sources.length ? [cmd('oafactory sources', 'which sources may raise work now')] : [])
          .concat(c.drills.length ? [cmd('oafactory drill', 'whether each rollback is recent enough')] : [])),
      ]));
    });
  }

  function renderActive(runs) {
    var box = clear($('active'));
    if (!runs.length) { box.append(el('div', { class: 'table-wrap' }, [el('p', { class: 'empty', text: 'No run is in progress.' })])); return; }
    box.append(el('div', { class: 'table-wrap' }, [el('table', null, [
      el('thead', null, [el('tr', null, [th('Run'), th('Repository'), th('State'), th('Model'), th('Change'), th('Started'), th('Spent', 'num')])]),
      el('tbody', null, runs.map(function (r) {
        return el('tr', null, [el('td', { class: 'mono', text: r.id }), el('td', { text: r.repo }), el('td', null, [tag(r.state, 'warn')]), el('td', { class: 'mono', text: r.runner_model || '' }),
          el('td', { text: r.change == null ? '' : '#' + r.change }), el('td', { class: 'nowrap', text: when(r.started_at) }),
          el('td', { class: 'num nowrap', text: money(r.cost_usd) + ' of ' + money(r.budget_usd) })]);
      }))])]));
  }

  function filtered() {
    var repo = $('f-repo').value, decision = $('f-decision').value, text = $('f-text').value.trim().toLowerCase();
    return state.data.receipts.filter(function (r) {
      if (repo && r.repo !== repo) return false;
      if (decision && r.decision !== decision) return false;
      if (text && (r.id + ' ' + (r.work_order || '') + ' ' + r.reason).toLowerCase().indexOf(text) < 0) return false;
      return true;
    });
  }

  function outcomeOf(r) {
    if (r.outcome) {
      var o = OUTCOME[r.outcome.result] || [r.outcome.result, ''];
      return tag(o[0] + (r.outcome.flaky.length ? ', flaky ' + r.outcome.flaky.join(', ') : ''), o[1]);
    }
    if (r.decision === 'merge' || r.decision === 'would_merge') return el('span', { class: 'muted', text: 'Not settled yet' });
    return el('span', { class: 'muted', text: 'None' });
  }

  function renderReceipts() {
    var box = clear($('receipts')), list = filtered();
    if (!state.data.receipts.length) { box.append(el('p', { class: 'empty', text: 'No receipts yet.' })); return; }
    if (!list.length) { box.append(el('p', { class: 'empty', text: 'No receipt matches these filters.' })); return; }
    box.append(el('table', null, [
      el('thead', null, [el('tr', null, [th('Issued'), th('Repository'), th('Change'), th('Tier', 'num'), th('Decision'), th('Spent', 'num'), th('Afterwards'), th('Reason')])]),
      el('tbody', null, list.map(function (r) {
        var d = DECISION[r.decision] || [r.decision, ''];
        var tr = el('tr', { class: 'pick', tabindex: '0', 'aria-selected': state.selected === r.id ? 'true' : 'false', onclick: function () { select(r.id); } }, [
          el('td', { class: 'nowrap', text: when(r.issued_at) }), el('td', { text: r.repo }), el('td', null, [changeLink(r)]), el('td', { class: 'num', text: String(r.tier) }),
          el('td', { class: 'nowrap' }, [tag(d[0], d[1]), r.audit ? ' ' : null, r.audit ? tag('Audit', 'warn') : null]),
          el('td', { class: 'num', text: money(r.cost_usd) }), el('td', { class: 'nowrap' }, [outcomeOf(r)]), el('td', { class: 'reason', text: r.reason })]);
        tr.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(r.id); } });
        return tr;
      }))]));
  }

  function closeDetail() {
    state.selected = null;
    if (location.hash) history.replaceState(null, '', location.pathname);
    $('detail').hidden = true;
    $('split').classList.remove('open');
    renderReceipts();
  }

  function select(id) {
    state.selected = id;
    history.replaceState(null, '', '#receipt=' + encodeURIComponent(id));
    renderReceipts();
    var panel = $('detail');
    panel.hidden = false;
    $('split').classList.add('open');
    clear(panel).append(el('p', { class: 'muted', text: 'Reading ' + id + '…' }));
    fetch('/api/receipts/' + encodeURIComponent(id)).then(function (r) {
      if (!r.ok) throw new Error(r.status === 404 ? 'this receipt is no longer in the Ledger' : 'the dashboard answered ' + r.status);
      return r.json();
    }).then(function (d) {
      if (state.selected !== id) return;
      clear(panel).append(
        el('div', { class: 'detail-head' }, [el('h3', { text: id }), el('button', { class: 'btn', type: 'button', text: 'Close', onclick: closeDetail })]),
        el('div', { class: 'paper' }, [
          el('div', { class: 'tags' }, [d.signed ? tag('Signed', 'ok') : tag('Unsigned', '')]),
          el('pre', { text: d.text })]),
        facts(d),
        transcriptBlock(id, d.exchanges),
        el('div', { class: 'cmds' }, [cmd('oafactory explain ' + id), cmd('oafactory transcript ' + id), cmd('oafactory ledger show ' + id, 'the full receipt')]));
    }).catch(function (e) {
      if (state.selected === id) clear(panel).append(el('p', { class: 'problem', text: 'Could not read the receipt: ' + e.message + '.' }));
    });
  }

  var VERDICT = { approve: ['Approved', 'ok'], request_changes: ['Changes requested', 'stop'], unknown: ['Could not judge', 'warn'] };

  function facts(d) {
    var review;
    if (d.review) {
      var v = VERDICT[d.review.verdict] || [d.review.verdict, ''];
      review = el('dd', null, [tag(v[0], v[1]), ' by ', el('code', { text: d.review.reviewer_model }),
        d.review.comments.length ? el('ul', null, d.review.comments.map(function (c) { return el('li', { text: c }); })) : null]);
    } else {
      review = el('dd', { class: 'muted', text: 'No review is recorded for this change.' });
    }
    return el('dl', { class: 'facts' }, [
      el('div', null, [el('dt', { text: 'Written by' }), el('dd', null, [d.runner + ' on ', el('code', { text: d.runner_model })])]),
      el('div', null, [el('dt', { text: 'Review' }), review]),
    ]);
  }

  // The transcript holds whatever the agent read, so it loads only when asked for.
  function transcriptBlock(id, exchanges) {
    var box = el('div');
    if (!exchanges) { box.append(el('p', { class: 'muted', text: 'No transcript was recorded for this run.' })); return box; }
    var btn = el('button', { class: 'btn', type: 'button', text: 'Show the transcript (' + exchanges + ' model exchange' + (exchanges === 1 ? '' : 's') + ')' });
    btn.addEventListener('click', function () {
      btn.setAttribute('aria-busy', 'true');
      fetch('/api/transcripts/' + encodeURIComponent(id)).then(function (r) { if (!r.ok) throw new Error('the dashboard answered ' + r.status); return r.json(); })
        .then(function (t) { clear(box).append(el('pre', { class: 'transcript', tabindex: '0', 'aria-label': 'Transcript of ' + id, text: t.text })); })
        .catch(function (e) { clear(box).append(el('p', { class: 'problem', text: 'Could not read the transcript: ' + e.message + '.' })); });
    });
    box.append(el('div', { class: 'actions' }, [btn]));
    return box;
  }

  function renderEvals(runs) {
    var box = clear($('evals'));
    if (!runs.length) {
      box.append(el('div', { class: 'table-wrap' }, [el('p', { class: 'empty', text: 'No eval has been run on this machine yet.' })]),
        el('div', { class: 'cmds' }, [cmd('oafactory eval evals/temperature/suite.yaml --trials 3')]));
      return;
    }
    box.append(el('div', { class: 'eval-runs' }, runs.slice(0, 10).map(function (r) {
      var all = r.tasks.length;
      var tags = [
        tag(r.pass_pow_k + ' of ' + all + ' passed every trial', r.pass_pow_k === all ? 'ok' : 'warn'),
        tag(r.pass_at_k + ' of ' + all + ' passed at least once', r.pass_at_k === all ? 'ok' : 'stop'),
        tag(r.trials_per_task + ' trial' + (r.trials_per_task === 1 ? '' : 's') + ' each', ''),
      ];
      if (r.flips) tags.push(r.flips.length ? tag(r.flips.length + ' changed since the baseline', 'warn') : tag('No change since the baseline', ''));
      var rows = r.tasks.map(function (t) {
        return el('tr', null, [el('td', { class: 'mono', text: t.id }), el('td', { class: 'num', text: t.passes + '/' + t.trials }),
          el('td', null, [t.pass_pow_k ? tag('Every trial', 'ok') : t.pass_at_k ? tag('Sometimes', 'warn') : tag('Never', 'stop')]),
          el('td', { class: 'num', text: money(t.mean_cost_usd) })]);
      });
      var flips = (r.flips || []).map(function (f) { return el('li', null, [el('code', { text: f.id }), f.now ? ' now passes every trial' : ' no longer passes every trial']); });
      var failed = r.failed.slice(0, 8).map(function (f) {
        return el('li', null, [el('code', { text: f.task + ' #' + f.trial }), ': ' + f.failures.join('; ') + (f.runs.length ? ' (' : ''), f.runs.length ? el('code', { text: f.runs[f.runs.length - 1] }) : null, f.runs.length ? ')' : '']);
      });
      return el('article', { class: 'eval' }, [
        el('div', { class: 'eval-head' }, [el('h3', { text: r.suite }), el('span', { class: 'muted', text: when(r.started_at) + ', ' + money(r.cost_usd) })]),
        el('div', { class: 'tags' }, tags),
        el('div', { class: 'table-wrap' }, [el('table', null, [
          el('thead', null, [el('tr', null, [th('Task'), th('Passed', 'num'), th('Result'), th('Mean cost', 'num')])]),
          el('tbody', null, rows)])]),
        flips.length ? el('ul', { class: 'failed' }, flips) : null,
        failed.length ? el('ul', { class: 'failed' }, failed) : null,
      ]);
    })));
  }

  function loadEvals() {
    return fetch('/api/evals').then(function (r) { if (!r.ok) throw new Error('the dashboard answered ' + r.status); return r.json(); })
      .then(renderEvals)
      .catch(function (e) { clear($('evals')).append(el('p', { class: 'problem', text: 'Could not read the eval results: ' + e.message + '.' })); });
  }

  function renderRepoFilter(repos) {
    var sel = $('f-repo'), keep = sel.value;
    clear(sel).append(el('option', { value: '', text: 'All' }));
    repos.forEach(function (r) { sel.append(el('option', { value: r.repo, text: r.repo })); });
    sel.value = keep;
  }

  function load() {
    var btn = $('refresh');
    btn.setAttribute('aria-busy', 'true');
    return fetch('/api/data').then(function (r) {
      if (!r.ok) return r.text().then(function (t) { throw new Error(t || r.status + ' ' + r.statusText); });
      return r.json();
    }).then(function (d) {
      state.data = d;
      $('problem').hidden = true;
      $('updated').textContent = 'Updated ' + when(d.generated_at);
      renderTotals(d.totals); renderRepos(d.repos); renderActive(d.active); renderRepoFilter(d.repos); renderReceipts();
      loadEvals();
      // A link to one receipt (#receipt=<id>) opens it once, on first load.
      var m = /^#receipt=(.+)$/.exec(location.hash);
      if (m && !state.opened) { state.opened = true; select(decodeURIComponent(m[1])); }
    }).catch(function (e) {
      var p = $('problem');
      p.textContent = 'Could not read the Ledger: ' + e.message + '. Check that oafactory dashboard is still running, then refresh.';
      p.hidden = false;
      $('updated').textContent = 'Not updated';
    }).then(function () { btn.removeAttribute('aria-busy'); });
  }

  ['f-repo', 'f-decision'].forEach(function (id) { $(id).addEventListener('change', renderReceipts); });
  $('f-text').addEventListener('input', renderReceipts);
  $('refresh').addEventListener('click', load);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && state.selected) closeDetail(); });
  load();
  setInterval(function () { if (!document.hidden) load(); }, 15000);
})();
`;
