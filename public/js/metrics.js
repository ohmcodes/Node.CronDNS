// System metrics panel: Chart.js line charts (CPU % / memory %) + meters and stats.
// Fed by WS `metrics` every ~2s. Charts update with animation disabled to avoid jank
// and re-theme on the window 'themechange' event.
import { el, html, formatBytes, formatRate, formatDuration, pct } from './util.js';
import { chartColors } from './theme.js';

const MAX_POINTS = 60;

function makeChart(canvas) {
  const ChartJs = window.Chart;
  if (!ChartJs) return null;
  const c = chartColors();
  return new ChartJs(canvas.getContext('2d'), {
    type: 'line',
    data: {
      labels: [],
      datasets: [
        {
          label: 'CPU %', data: [], borderColor: c.accent, backgroundColor: `rgba(${c.accentRgb}, 0.12)`,
          fill: true, borderWidth: 2, pointRadius: 0, tension: 0.3,
        },
        {
          label: 'Memory %', data: [], borderColor: c.accent2, backgroundColor: `rgba(${c.accent2Rgb}, 0.06)`,
          fill: true, borderWidth: 2, pointRadius: 0, tension: 0.3, borderDash: [5, 3],
        },
      ],
    },
    options: {
      animation: false,
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      scales: {
        x: { display: false },
        y: {
          min: 0, max: 100,
          ticks: { color: c.textDim, font: { family: c.font, size: 10 }, stepSize: 25, callback: (v) => `${v}%` },
          grid: { color: c.line },
          border: { display: false },
        },
      },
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
          callbacks: { label: (ctx) => `${ctx.dataset.label}: ${Number(ctx.parsed.y).toFixed(1)}` },
        },
      },
    },
  });
}

function rethemeChart(chart) {
  if (!chart) return;
  const c = chartColors();
  const [cpu, mem] = chart.data.datasets;
  cpu.borderColor = c.accent;
  cpu.backgroundColor = `rgba(${c.accentRgb}, 0.12)`;
  mem.borderColor = c.accent2;
  mem.backgroundColor = `rgba(${c.accent2Rgb}, 0.06)`;
  const y = chart.options.scales.y;
  y.ticks.color = c.textDim;
  y.grid.color = c.line;
  Object.assign(chart.options.plugins.tooltip, {
    backgroundColor: c.panel, titleColor: c.text, bodyColor: c.text, borderColor: c.accent,
  });
  chart.update('none');
}

function meter(label, used, total, extra = '') {
  const p = pct(used, total);
  return html`<div class="meter ${p >= 90 ? 'high' : ''}">
    <div class="meter-top"><span>${label}</span><span class="mono">${formatBytes(used)} / ${formatBytes(total)} · ${p.toFixed(0)}%${extra}</span></div>
    <div class="bar" role="progressbar" aria-label="${label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(p)}"><div class="fill" data-pct="${p.toFixed(1)}"></div></div>
  </div>`;
}

function stat(k, v) {
  return html`<div class="stat"><div class="v" title="${v}">${v}</div><div class="k">${k}</div></div>`;
}

class Column {
  constructor(title) {
    this.title = title;
    this.root = el('section', { class: 'metrics-col', 'aria-label': `${title} metrics` });
    this.root.innerHTML = html`
      <h3><span>${title}</span><small data-role="sub"></small></h3>
      <div class="legend" aria-hidden="true"><span><i class="l1"></i>CPU %</span><span><i class="l2"></i>Memory %</span></div>
      <div class="chart-box"><canvas role="img" aria-label="${title} CPU and memory usage over time"></canvas></div>
      <div class="big-stats" data-role="stats"></div>
      <div class="form-grid" data-role="meters"></div>`;
    this.sub = this.root.querySelector('[data-role="sub"]');
    this.stats = this.root.querySelector('[data-role="stats"]');
    this.meters = this.root.querySelector('[data-role="meters"]');
    this.canvas = this.root.querySelector('canvas');
    this.chart = null;
  }

  mount() { this.chart = makeChart(this.canvas); }

  push(at, cpu, mem) {
    if (!this.chart) return;
    const d = this.chart.data;
    d.labels.push(new Date(at || Date.now()).toLocaleTimeString());
    d.datasets[0].data.push(Number.isFinite(cpu) ? +cpu.toFixed(2) : null);
    d.datasets[1].data.push(Number.isFinite(mem) ? +mem.toFixed(2) : null);
    while (d.labels.length > MAX_POINTS) {
      d.labels.shift();
      d.datasets.forEach((ds) => ds.data.shift());
    }
    this.chart.update('none');
  }

  setStats(items) { this.stats.innerHTML = items.map(([k, v]) => stat(k, v)).join(''); }

  setMeters(markup) {
    this.meters.innerHTML = markup;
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
    const hostMemPct = pct(h.memUsed, h.memTotal);
    const hc = cols.host;
    hc.sub.textContent = [h.hostname, h.os].filter(Boolean).join(' · ');
    hc.push(m.at, Number(h.cpuPct), hostMemPct);
    hc.setStats([
      ['CPU', `${Number(h.cpuPct || 0).toFixed(1)}%`],
      ['Cores', h.cores ?? '—'],
      ['Load', Array.isArray(h.load) ? h.load.map((x) => Number(x).toFixed(2)).join(' ') : '—'],
      ['Uptime', formatDuration(h.uptimeSec)],
      ['Net RX', formatRate(h.netRxSec)],
      ['Net TX', formatRate(h.netTxSec)],
    ]);
    let hm = meter('Memory', h.memUsed, h.memTotal);
    if (h.swapTotal) hm += meter('Swap', h.swapUsed, h.swapTotal);
    (h.disks || []).forEach((d) => { hm += meter(`Disk ${d.mount}`, d.used, d.size); });
    hc.setMeters(hm);

    if (m.container && cols.container) {
      const c = m.container;
      const limit = c.memLimit || h.memTotal;
      const cc = cols.container;
      cc.sub.textContent = m.inDocker ? 'docker' : '';
      cc.push(m.at, Number(c.cpuPct), pct(c.memUsed, limit));
      cc.setStats([
        ['CPU', `${Number(c.cpuPct || 0).toFixed(1)}%`],
        ['PIDs', c.pids ?? '—'],
        ['Net RX', formatRate(c.netRxSec)],
        ['Net TX', formatRate(c.netTxSec)],
      ]);
      cc.setMeters(meter('Memory', c.memUsed, limit, c.memLimit ? '' : ' (host limit)'));
    }
  }

  window.addEventListener('themechange', () => Object.values(cols).forEach((c) => rethemeChart(c.chart)));

  return { update };
}

