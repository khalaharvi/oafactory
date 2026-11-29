// The dashboard page. Plain HTML, CSS and JavaScript with no build step and no dependencies.
// Receipts carry text an agent wrote (titles, reasons), so the script only ever sets
// textContent and never parses data as HTML.

export const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>OAFactory dashboard</title>
<link rel="stylesheet" href="/app.css">
</head>
<body>
<header>
  <div>
    <h1>OAFactory</h1>
    <p class="sub">Read-only view of your Ledger. Every decision is made with the CLI.</p>
  </div>
  <div class="status"><span id="updated">Loading…</span> <button id="refresh" type="button">Refresh</button></div>
</header>
<main>
  <section aria-labelledby="h-totals"><h2 id="h-totals">All repositories</h2><div id="totals" class="tiles"></div></section>
  <section aria-labelledby="h-repos"><h2 id="h-repos">Repositories</h2><div id="repos" class="cards"></div></section>
  <section aria-labelledby="h-active"><h2 id="h-active">Runs in progress</h2><div id="active"></div></section>
  <section aria-labelledby="h-receipts">
    <h2 id="h-receipts">Receipts</h2>
    <div class="filters">
      <label>Repository <select id="f-repo"><option value="">All</option></select></label>
      <label>Decision <select id="f-decision"><option value="">All</option><option>merge</option><option>would_merge</option><option>escalate</option><option>abandon</option></select></label>
      <label>Search <input id="f-text" type="search" placeholder="id, work order, reason"></label>
    </div>
    <div class="split">
      <div id="receipts" class="table-wrap"></div>
      <aside id="detail" class="detail" hidden></aside>
    </div>
  </section>
</main>
<script src="/app.js"></script>
</body>
</html>
`;

export const DASHBOARD_CSS = `:root {
  --bg: #f7f7f5; --panel: #ffffff; --text: #1d1d1b; --muted: #66665f; --line: #e3e2dc;
  --accent: #2f5bd3; --ok: #1f7a4d; --warn: #9a6200; --bad: #b3261e; --chip: #eef0f6;
  font: 15px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root { --bg: #151514; --panel: #1f1f1d; --text: #ecebe6; --muted: #a3a29b; --line: #34332f;
    --accent: #8aa7ff; --ok: #5cc28f; --warn: #e0a84a; --bad: #ff8a80; --chip: #2a2c35; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); overflow-wrap: anywhere; }
header { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; flex-wrap: wrap;
  padding: 20px 24px 12px; border-bottom: 1px solid var(--line); background: var(--panel); }
h1 { margin: 0; font-size: 22px; }
h2 { font-size: 16px; margin: 28px 0 10px; }
h3 { font-size: 15px; margin: 0 0 8px; }
.sub, .muted { color: var(--muted); margin: 2px 0 0; }
main { padding: 0 24px 40px; max-width: 1400px; margin: 0 auto; }
button, select, input { font: inherit; color: inherit; background: var(--panel); border: 1px solid var(--line); border-radius: 6px; padding: 4px 10px; }
button { cursor: pointer; }
.tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(150px, 100%), 1fr)); gap: 10px; }
.tile { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 12px; }
.tile .v { font-size: 22px; font-weight: 600; font-variant-numeric: tabular-nums; }
.tile .k { color: var(--muted); font-size: 13px; }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(380px, 100%), 1fr)); gap: 12px; }
.card { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 14px; overflow-x: auto; }
.chip { display: inline-block; padding: 1px 8px; border-radius: 999px; background: var(--chip); font-size: 12px; margin-right: 4px; }
.chip.ok { color: var(--ok); } .chip.warn { color: var(--warn); } .chip.bad { color: var(--bad); }
table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); white-space: nowrap; }
th { color: var(--muted); font-weight: 500; font-size: 13px; }
td.wrap { white-space: normal; min-width: 220px; }
.table-wrap { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; overflow-x: auto; }
tbody tr.click { cursor: pointer; }
tbody tr.click:hover, tbody tr.sel { background: var(--chip); }
.filters { display: flex; gap: 12px; flex-wrap: wrap; margin-bottom: 10px; }
.filters label { display: flex; gap: 6px; align-items: center; color: var(--muted); font-size: 13px; }
.split { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
.split.open { grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr); }
.detail { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 14px; align-self: start; position: sticky; top: 12px; max-height: calc(100vh - 24px); overflow: auto; }
pre { white-space: pre-wrap; font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; margin: 0; }
code { font: 13px ui-monospace, SFMono-Regular, Menlo, monospace; background: var(--chip); padding: 1px 6px; border-radius: 4px; }
.detail-head { display: flex; justify-content: space-between; gap: 8px; align-items: center; }
.cmds { margin: 10px 0 0; padding: 0; list-style: none; }
.cmds li { margin: 4px 0; color: var(--muted); font-size: 13px; }
a { color: var(--accent); }
.empty { color: var(--muted); padding: 12px; }
@media (max-width: 900px) { .split.open { grid-template-columns: minmax(0, 1fr); } .detail { position: static; max-height: none; } }
@media (max-width: 480px) { header, main { padding-left: 16px; padding-right: 16px; } .filters label { flex: 1 1 100%; } .filters select, .filters input { flex: 1; min-width: 0; } }
`;

export const DASHBOARD_JS = `'use strict';
(function () {
  var state = { data: null, selected: null };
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
  function money(n) { return n == null ? 'n/a' : '$' + (n < 1 ? n.toFixed(3) : n.toFixed(2)); }
  function pct(n) { return n == null ? 'n/a' : Math.round(n * 100) + '%'; }
  function when(iso) { if (!iso) return ''; var d = new Date(iso); return isNaN(d) ? iso : d.toLocaleString(); }
  var DECISION = { merge: ['merged by the factory', 'ok'], would_merge: ['would merge', 'ok'], escalate: ['to a person', 'warn'], abandon: ['abandoned', 'bad'] };
  var OUTCOME = { held: 'ok', reverted: 'bad', failed: 'bad', closed: 'warn', merge_refused: 'warn' };
  function chip(text, tone) { return el('span', { class: 'chip ' + (tone || ''), text: text }); }

  // Only github.com links are built, and only from a repository name of the expected shape.
  function changeLink(r) {
    if (r.change == null) return document.createTextNode('');
    var label = '#' + r.change;
    if (r.host === 'github' && /^[A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+$/.test(r.repo)) {
      var a = el('a', { text: label, target: '_blank', rel: 'noopener noreferrer' });
      a.href = 'https://github.com/' + r.repo + '/pull/' + Number(r.change);
      a.addEventListener('click', function (e) { e.stopPropagation(); });
      return a;
    }
    return document.createTextNode(label);
  }

  function tile(k, v) { return el('div', { class: 'tile' }, [el('div', { class: 'v', text: v }), el('div', { class: 'k', text: k })]); }

  function renderTotals(t) {
    clear($('totals')).append(
      tile('work orders', String(t.work_orders)), tile('runs', String(t.runs)), tile('accepted and held', String(t.accepted)),
      tile('first-attempt accept rate', pct(t.first_attempt_accept_rate)), tile('total spent', money(t.cost_usd)),
      tile('cost per accepted change', money(t.cost_per_accepted_change)), tile('escalations per accepted', t.escalations_per_accepted_change == null ? 'n/a' : t.escalations_per_accepted_change.toFixed(1)));
  }

  function renderRepos(repos) {
    var box = clear($('repos'));
    if (!repos.length) { box.append(el('p', { class: 'empty', text: 'Nothing in the Ledger yet. Run a work order or the demo to see it here.' })); return; }
    repos.forEach(function (r) {
      var rows = r.scoreboard.by_tier.map(function (t) {
        return el('tr', null, [el('td', { text: 'Tier ' + t.tier }), el('td', { text: String(t.would_merge) }), el('td', { text: String(t.merged) }),
          el('td', { text: String(t.held) }), el('td', { text: String(t.reverted) }), el('td', { text: pct(t.agreement) })]);
      });
      var standing = r.standing.length ? r.standing.map(function (t) { return chip('Tier ' + t + ' earned', 'ok'); }) : [chip('no standing: a person merges everything', '')];
      var last = r.history.length ? r.history[r.history.length - 1] : null;
      box.append(el('div', { class: 'card' }, [
        el('h3', { text: r.repo }),
        el('p', null, standing.concat(r.watching ? [chip(r.watching + ' waiting on the Watcher', 'warn')] : [])),
        el('table', null, [el('thead', null, [el('tr', null, ['Tier', 'would merge', 'merged', 'held', 'reverted', 'agreement'].map(function (h) { return el('th', { text: h }); }))]), el('tbody', null, rows)]),
        last ? el('p', { class: 'muted', text: 'Last standing change: Tier ' + last.tier + (last.standing ? ' gained' : ' lost') + ' on ' + when(last.at) + ' (' + last.reason + ')' }) : null,
        el('ul', { class: 'cmds' }, [
          el('li', null, ['Promotion progress: ', el('code', { text: 'oafactory standing' })]),
          el('li', null, ['Settle merged changes: ', el('code', { text: 'oafactory watch' })]),
          el('li', { text: 'Run these in a checkout of ' + r.repo + '.' })]),
      ]));
    });
  }

  function renderActive(runs) {
    var box = clear($('active'));
    if (!runs.length) { box.append(el('p', { class: 'empty', text: 'No run is in progress.' })); return; }
    box.append(el('div', { class: 'table-wrap' }, [el('table', null, [
      el('thead', null, [el('tr', null, ['Run', 'Repository', 'State', 'Change', 'Started', 'Spent'].map(function (h) { return el('th', { text: h }); }))]),
      el('tbody', null, runs.map(function (r) {
        return el('tr', null, [el('td', { text: r.id }), el('td', { text: r.repo }), el('td', { text: r.state }), el('td', { text: r.change == null ? '' : '#' + r.change }),
          el('td', { text: when(r.started_at) }), el('td', { text: money(r.cost_usd) + ' of ' + money(r.budget_usd) })]);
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

  function renderReceipts() {
    var box = clear($('receipts')), list = filtered();
    if (!list.length) { box.append(el('p', { class: 'empty', text: 'No receipts match.' })); return; }
    box.append(el('table', null, [
      el('thead', null, [el('tr', null, ['Issued', 'Repository', 'Change', 'Tier', 'Decision', 'Spent', 'Outcome', 'Reason'].map(function (h) { return el('th', { text: h }); }))]),
      el('tbody', null, list.map(function (r) {
        var d = DECISION[r.decision] || [r.decision, ''];
        var o = r.outcome ? chip(r.outcome.result + (r.outcome.flaky.length ? ' (flaky: ' + r.outcome.flaky.join(', ') + ')' : ''), OUTCOME[r.outcome.result])
          : (r.decision === 'merge' || r.decision === 'would_merge' ? chip('watching or not merged yet', '') : document.createTextNode(''));
        var tr = el('tr', { class: 'click' + (state.selected === r.id ? ' sel' : ''), tabindex: '0', onclick: function () { select(r.id); } }, [
          el('td', { text: when(r.issued_at) }), el('td', { text: r.repo }), el('td', null, [changeLink(r)]), el('td', { text: String(r.tier) }),
          el('td', null, [chip(d[0], d[1]), r.audit ? chip('audit', 'warn') : null]),
          el('td', { text: money(r.cost_usd) }), el('td', null, [o]), el('td', { class: 'wrap', text: r.reason })]);
        tr.addEventListener('keydown', function (e) { if (e.key === 'Enter') select(r.id); });
        return tr;
      }))]));
  }

  function select(id) {
    state.selected = id;
    renderReceipts();
    var panel = $('detail');
    panel.hidden = false;
    panel.parentElement.classList.add('open');
    clear(panel).append(el('p', { class: 'muted', text: 'Loading ' + id + '…' }));
    fetch('/api/receipts/' + encodeURIComponent(id)).then(function (r) { return r.json(); }).then(function (d) {
      if (state.selected !== id) return;
      clear(panel).append(
        el('div', { class: 'detail-head' }, [
          el('h3', { text: id }), el('button', { type: 'button', text: 'Close', onclick: function () { state.selected = null; panel.hidden = true; panel.parentElement.classList.remove('open'); renderReceipts(); } })]),
        el('p', null, [d.signed ? chip('signed', 'ok') : chip('unsigned', '')]),
        el('pre', { text: d.text || d.error || '' }),
        el('ul', { class: 'cmds' }, [
          el('li', null, ['Full receipt: ', el('code', { text: 'oafactory ledger show ' + id })]),
          el('li', null, ['Same explanation: ', el('code', { text: 'oafactory explain ' + id })])]));
    }).catch(function (e) { clear(panel).append(el('p', { text: 'Could not load the receipt: ' + e })); });
  }

  function renderRepoFilter(repos) {
    var sel = $('f-repo'), keep = sel.value;
    clear(sel).append(el('option', { value: '', text: 'All' }));
    repos.forEach(function (r) { sel.append(el('option', { value: r.repo, text: r.repo })); });
    sel.value = keep;
  }

  function load() {
    return fetch('/api/data').then(function (r) { if (!r.ok) throw new Error(r.status + ' ' + r.statusText); return r.json(); }).then(function (d) {
      state.data = d;
      $('updated').textContent = 'Updated ' + when(d.generated_at);
      renderTotals(d.totals); renderRepos(d.repos); renderActive(d.active); renderRepoFilter(d.repos); renderReceipts();
    }).catch(function (e) { $('updated').textContent = 'Could not read the Ledger: ' + e.message; });
  }

  ['f-repo', 'f-decision'].forEach(function (id) { $(id).addEventListener('change', renderReceipts); });
  $('f-text').addEventListener('input', renderReceipts);
  $('refresh').addEventListener('click', load);
  load();
  setInterval(function () { if (!document.hidden) load(); }, 15000);
})();
`;
