// System metrics panel: one Chart.js line chart per column plus stat tiles and meters.
// Every metric keeps its own rolling history. The chart shows ONE metric at a time:
// CPU by default, and clicking any tile or meter switches the chart to that metric.
// Fed by WS `metrics` every ~2s. Charts update with animation disabled to avoid jank
// and re-theme on the window 'themechange' event.
import { el, html, formatBytes, formatRate, formatDuration, pct } from './util.js';
import { chartColors } from './theme.js';
import { getPref, setPref } from './prefs.js';

const MAX_POINTS = 60;
const DEFAULT_SERIES = 'cpu';

// unit: 'pct' (0–100 axis), 'rate' (bytes/s), 'num' (plain number, auto axis).
// lines: one dataset per entry; the second line is drawn dashed in the accent-2 colour.
function seriesDef(key) {
  if (key === 'cpu') return { label: 'CPU', unit: 'pct', lines: ['CPU %'] };
  if (key === 'mem') return { label: 'Memory', unit: 'pct', lines: ['Memory %'] };
  if (key === 'swap') return { label: 'Swap', unit: 'pct', lines: ['Swap %'] };
  if (key === 'load') return { label: 'Load average', unit: 'num', lines: ['1 min', '5 min'] };
  if (key === 'net') return { label: 'Network', unit: 'rate', lines: ['RX', 'TX'] };
  if (key === 'pids') return { label: 'Processes', unit: 'num', lines: ['PIDs'] };
  if (key.startsWith('disk:')) return { label: `Disk ${key.slice(5)}`, unit: 'pct', lines: ['Used %'] };
  return null;
}

function fmtValue(unit, v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
  if (unit === 'pct') return `${Number(v).toFixed(1)}%`;
  if (unit === 'rate') return formatRate(v);
  return Number(v).toFixed(2).replace(/\.00$/, '');
}

function datasetStyle(i, c) {
  return i === 0
    ? { borderColor: c.accent, backgroundColor: `rgba(${c.accentRgb}, 0.12)`, fill: true, borderDash: [] }
    : { borderColor: c.accent2, backgroundColor: `rgba(${c.accent2Rgb}, 0.06)`, fill: true, borderDash: [5, 3] };
}

function yScale(unit, c) {
  const base = {
    grid: { color: c.line },
    border: { display: false },
    ticks: { color: c.textDim, font: { family: c.font, size: 10 }, maxTicksLimit: 5 },
  };
  if (unit === 'pct') {
    return { ...base, min: 0, max: 100, ticks: { ...base.ticks, stepSize: 25, callback: (v) => `${v}%` } };
  }
  if (unit === 'rate') return { ...base, beginAtZero: true, ticks: { ...base.ticks, callback: (v) => formatRate(v) } };
  return { ...base, beginAtZero: true };
}

function makeChart(canvas) {
  const ChartJs = window.Chart;
  if (!ChartJs) return null;
  const c = chartColors();
  return new ChartJs(canvas.getContext('2d'), {
    type: 'line',
    data: { labels: [], datasets: [] },
    options: {
      animation: false,
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      scales: { x: { display: false }, y: yScale('pct', c) },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: c.panel,
          titleColor: c.text,
          bodyColor: c.text,
          borderColor: c.accent,
          borderWidth: 1,
          bodyFont: { family: c.font },
          titleFont: { family: c.font },
        },
      },
    },
  });
}

// A clickable tile. `series` is null for values that can't be graphed (cores, uptime).
function stat(k, v, series, selected) {
  if (!series) return html`<div class="stat"><div class="v" title="${v}">${v}</div><div class="k">${k}</div></div>`;
  return html`<button type="button" class="stat stat-btn ${selected ? 'active' : ''}" data-series="${series}" aria-pressed="${selected ? 'true' : 'false'}" title="Show ${k} graph"><div class="v">${v}</div><div class="k">${k}</div></button>`;
}

function meter(label, used, total, series, selected, extra = '') {
  const p = pct(used, total);
  return html`<button type="button" class="meter meter-btn ${p >= 90 ? 'high' : ''} ${selected ? 'active' : ''}" data-series="${series}" aria-pressed="${selected ? 'true' : 'false'}" title="Show ${label} graph">
    <div class="meter-top"><span>${label}</span><span class="mono">${formatBytes(used)} / ${formatBytes(total)} · ${p.toFixed(0)}%${extra}</span></div>
    <div class="bar" role="progressbar" aria-label="${label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(p)}"><div class="fill" data-pct="${p.toFixed(1)}"></div></div>
  </button>`;
}

class Column {
  constructor(title) {
    this.title = title;
    this.prefKey = `metrics.${title.toLowerCase()}`;
    this.selected = getPref(this.prefKey, DEFAULT_SERIES);
    this.labels = [];
    this.history = {}; // series key -> array of line arrays
    this.root = el('section', { class: 'metrics-col', 'aria-label': `${title} metrics` });
    this.root.innerHTML = html`
      <h3><span>${title}</span><small data-role="sub"></small></h3>
      <div class="chart-head">
        <div class="legend" data-role="legend" aria-live="polite"></div>
        <span class="chart-hint">Click a tile to graph it</span>
      </div>
      <div class="chart-box"><canvas role="img" aria-label="${title} usage over time"></canvas></div>
      <div class="big-stats" data-role="stats"></div>
      <div class="form-grid" data-role="meters"></div>`;
    this.sub = this.root.querySelector('[data-role="sub"]');
    this.legend = this.root.querySelector('[data-role="legend"]');
    this.stats = this.root.querySelector('[data-role="stats"]');
    this.meters = this.root.querySelector('[data-role="meters"]');
    this.canvas = this.root.querySelector('canvas');
    this.chart = null;
    this.root.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-series]');
      if (btn && this.root.contains(btn)) this.select(btn.dataset.series);
    });
  }

  mount() {
    this.chart = makeChart(this.canvas);
    this.render();
  }

  // Record one sample for every metric. `values` maps series key -> array of line values.
  push(at, values) {
    this.labels.push(new Date(at || Date.now()).toLocaleTimeString());
    const n = this.labels.length;
    for (const [key, vals] of Object.entries(values)) {
      if (!this.history[key]) {
        // A metric that appears later (e.g. a new disk) is back-filled with gaps.
        this.history[key] = vals.map(() => Array(n - 1).fill(null));
      }
      vals.forEach((v, i) => this.history[key][i].push(Number.isFinite(v) ? +Number(v).toFixed(2) : null));
    }
    // Metrics that vanished this tick get a gap so all series stay aligned.
    for (const [key, lines] of Object.entries(this.history)) {
      if (!values[key]) lines.forEach((l) => l.push(null));
    }
    if (this.labels.length > MAX_POINTS) {
      this.labels.shift();
      Object.values(this.history).forEach((lines) => lines.forEach((l) => l.shift()));
    }
    if (!this.history[this.selected]) this.selected = seriesDef(this.selected) ? this.selected : DEFAULT_SERIES;
    this.render();
  }

  select(key) {
    if (!seriesDef(key) || key === this.selected) return;
    this.selected = key;
    setPref(this.prefKey, key);
    this.root.querySelectorAll('[data-series]').forEach((b) => {
      const on = b.dataset.series === key;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    this.render(true);
  }

  render(rebuild = false) {
    const def = seriesDef(this.selected);
    const lines = this.history[this.selected] || [];
    this.legend.innerHTML = def.lines
      .map((name, i) => html`<span><i class="l${i + 1}"></i>${def.label}${def.lines.length > 1 ? ` · ${name}` : ''}</span>`)
      .join('');
    this.canvas.setAttribute('aria-label', `${this.title} ${def.label} over time`);
    if (!this.chart) return;
    const c = chartColors();
    const d = this.chart.data;
    d.labels = this.labels.slice();
    if (rebuild || d.datasets.length !== def.lines.length) {
      d.datasets = def.lines.map((name, i) => ({
        label: name, data: [], borderWidth: 2, pointRadius: 0, tension: 0.3, ...datasetStyle(i, c),
      }));
      this.chart.options.scales.y = yScale(def.unit, c);
      this.chart.options.plugins.tooltip.callbacks = {
        label: (ctx) => `${ctx.dataset.label}: ${fmtValue(def.unit, ctx.parsed.y)}`,
      };
    }
    d.datasets.forEach((ds, i) => { ds.data = (lines[i] || []).slice(); });
    this.chart.update('none');
  }

  retheme() {
    if (!this.chart) return;
    const c = chartColors();
    const def = seriesDef(this.selected);
    this.chart.data.datasets.forEach((ds, i) => Object.assign(ds, datasetStyle(i, c)));
    this.chart.options.scales.y = yScale(def.unit, c);
    Object.assign(this.chart.options.plugins.tooltip, {
      backgroundColor: c.panel, titleColor: c.text, bodyColor: c.text, borderColor: c.accent,
    });
    this.chart.update('none');
  }

  // items: [label, value, seriesKey|null]
  setStats(items) {
    this.stats.innerHTML = items.map(([k, v, s]) => stat(k, v, s, s === this.selected)).join('');
  }

  // items: [label, used, total, seriesKey, extra?]
  setMeters(items) {
    this.meters.innerHTML = items.map(([l, u, t, s, x]) => meter(l, u, t, s, s === this.selected, x)).join('');
    // Widths via CSSOM (CSP-safe; no inline style attributes).
    this.meters.querySelectorAll('.fill[data-pct]').forEach((f) => { f.style.width = `${f.dataset.pct}%`; });
  }

  destroy() { if (this.chart) this.chart.destroy(); this.chart = null; }
}

export function createMetricsPanel(root) {
  let mode = null; // 'split' | 'system'
  let cols = {};

  root.innerHTML = '<div class="metrics-grid"><p class="dim">Waiting for metrics…</p></div>';
  const grid = root.querySelector('.metrics-grid');

  if (!window.Chart) {
    console.warn('Chart.js not loaded (/vendor/chart.umd.js) — charts disabled.');
  }

  function build(nextMode) {
    Object.values(cols).forEach((c) => c.destroy());
    grid.innerHTML = '';
    cols = nextMode === 'split'
      ? { container: new Column('Container'), host: new Column('Host') }
      : { host: new Column('System') };
    Object.values(cols).forEach((c) => { grid.append(c.root); c.mount(); });
    mode = nextMode;
  }

  function update(m) {
    if (!m || !m.host) return;
    const nextMode = m.container ? 'split' : 'system';
    if (nextMode !== mode) build(nextMode);

    const h = m.host;
    const hc = cols.host;
    const load = Array.isArray(h.load) ? h.load.map(Number) : [];
    const disks = h.disks || [];
    hc.sub.textContent = [h.hostname, h.os].filter(Boolean).join(' · ');

    const hostValues = {
      cpu: [Number(h.cpuPct)],
      mem: [pct(h.memUsed, h.memTotal)],
      load: [load[0], load[1]],
      net: [Number(h.netRxSec), Number(h.netTxSec)],
    };
    if (h.swapTotal) hostValues.swap = [pct(h.swapUsed, h.swapTotal)];
    disks.forEach((d) => { hostValues[`disk:${d.mount}`] = [pct(d.used, d.size)]; });
    hc.push(m.at, hostValues);

    hc.setStats([
      ['CPU', `${Number(h.cpuPct || 0).toFixed(1)}%`, 'cpu'],
      ['Cores', h.cores ?? '—', null],
      ['Load', load.length ? load.map((x) => x.toFixed(2)).join(' ') : '—', 'load'],
      ['Uptime', formatDuration(h.uptimeSec), null],
      ['Net RX', formatRate(h.netRxSec), 'net'],
      ['Net TX', formatRate(h.netTxSec), 'net'],
    ]);
    const hm = [['Memory', h.memUsed, h.memTotal, 'mem']];
    if (h.swapTotal) hm.push(['Swap', h.swapUsed, h.swapTotal, 'swap']);
    disks.forEach((d) => hm.push([`Disk ${d.mount}`, d.used, d.size, `disk:${d.mount}`]));
    hc.setMeters(hm);

    if (m.container && cols.container) {
      const c = m.container;
      const limit = c.memLimit || h.memTotal;
      const cc = cols.container;
      cc.sub.textContent = m.inDocker ? 'docker' : '';
      cc.push(m.at, {
        cpu: [Number(c.cpuPct)],
        mem: [pct(c.memUsed, limit)],
        net: [Number(c.netRxSec), Number(c.netTxSec)],
        pids: [Number(c.pids)],
      });
      cc.setStats([
        ['CPU', `${Number(c.cpuPct || 0).toFixed(1)}%`, 'cpu'],
        ['PIDs', c.pids ?? '—', 'pids'],
        ['Net RX', formatRate(c.netRxSec), 'net'],
        ['Net TX', formatRate(c.netTxSec), 'net'],
      ]);
      cc.setMeters([['Memory', c.memUsed, limit, 'mem', c.memLimit ? '' : ' (host limit)']]);
    }
  }

  window.addEventListener('themechange', () => Object.values(cols).forEach((c) => c.retheme()));

  return { update };
}
