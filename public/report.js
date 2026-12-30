import { renderMarkdown } from './markdown.js';

const params = new URLSearchParams(window.location.search);
const reportId = params.get('id');

const els = {
  rerunBtn: document.getElementById('rerunBtn'),
  exportCsvBtn: document.getElementById('exportCsvBtn'),
  copyMarkdownBtn: document.getElementById('copyMarkdownBtn'),
  printReportBtn: document.getElementById('printReportBtn'),
  reportStatusPill: document.getElementById('reportStatusPill'),
  reportMetaText: document.getElementById('reportMetaText'),
  reportBadges: document.getElementById('reportBadges'),
  reportTitle: document.getElementById('reportTitle'),
  reportSubtitle: document.getElementById('reportSubtitle'),
  reportQueryText: document.getElementById('reportQueryText'),
  reportErrorBanner: document.getElementById('reportErrorBanner'),
  reportTracePanel: document.getElementById('reportTracePanel'),
  reportTraceHeader: document.getElementById('reportTraceHeader'),
  traceIndicator: document.getElementById('traceIndicator'),
  traceSummary: document.getElementById('traceSummary'),
  traceSteps: document.getElementById('traceSteps'),
  kpiSection: document.getElementById('kpiSection'),
  mapSection: document.getElementById('mapSection'),
  mapLegend: document.getElementById('mapLegend'),
  resetMapBtn: document.getElementById('resetMapBtn'),
  trafficMap: document.getElementById('trafficMap'),
  chartsSection: document.getElementById('chartsSection'),
  chartsGrid: document.getElementById('chartsGrid'),
  summaryTableSection: document.getElementById('summaryTableSection'),
  narrativeSection: document.getElementById('narrativeSection'),
  narrativeContent: document.getElementById('narrativeContent'),
};

let currentReport = null;
let leafletMap = null;
let mapBounds = null;
let chartInstances = [];
let activeAbortController = null;
const stepsMap = new Map();
let totalToolDurationMs = 0;

const CHART_PALETTE = [
  '#df1b12',
  '#1e3a5f',
  '#147a4c',
  '#d97706',
  '#4f46e5',
  '#64748b',
  '#0891b2',
];

const PROPORTION_PALETTE = [
  '#2563eb',
  '#147a4c',
  '#d97706',
  '#df1b12',
  '#64748b',
  '#0d9488',
];

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function formatDateTime(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('zh-TW', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function showError(msg) {
  if (!msg) {
    els.reportErrorBanner.classList.add('hidden');
    els.reportErrorBanner.textContent = '';
    return;
  }
  els.reportErrorBanner.textContent = msg;
  els.reportErrorBanner.classList.remove('hidden');
}

function setStatusPill(text, cls) {
  els.reportStatusPill.textContent = text;
  els.reportStatusPill.className = `report-meta-pill ${cls || ''}`;
}

function resetTraceUI() {
  stepsMap.clear();
  totalToolDurationMs = 0;
  els.traceSteps.innerHTML = '';
  els.reportTracePanel.classList.add('open');
  els.reportTraceHeader.setAttribute('aria-expanded', 'true');
  els.traceIndicator.className = 'trace-spinner';
  els.traceIndicator.textContent = '';
  els.traceSummary.textContent = '正在連線 TomTom 雙 MCP Server 並規劃查詢...';
}

function addTraceStep(evt) {
  const stepEl = document.createElement('div');
  stepEl.className = 'trace-step';

  const argsPretty = JSON.stringify(evt.args || {}, null, 2);
  const sqlBlock = evt.args?.sql_queries
    ? `<details class="trace-details" open>
         <summary>自動生成的 DuckDB SQL 查詢</summary>
         <pre class="trace-code">${escapeHtml(JSON.stringify(evt.args.sql_queries, null, 2))}</pre>
       </details>`
    : '';

  stepEl.innerHTML = `
    <div class="trace-step-top">
      <span class="trace-tool-name">${escapeHtml(evt.name)}</span>
      <span class="trace-step-meta">
        <span class="trace-badge running" data-role="badge">執行中</span>
        <span class="trace-duration" data-role="duration"></span>
      </span>
    </div>
    ${sqlBlock}
    <details class="trace-details">
      <summary>完整輸入參數</summary>
      <pre class="trace-code">${escapeHtml(argsPretty)}</pre>
    </details>
    <div data-role="output"></div>
  `;

  els.traceSteps.appendChild(stepEl);
  stepsMap.set(evt.id, stepEl);
  els.traceSummary.textContent = `正在呼叫 ${evt.name}...`;
}

function finishTraceStep(evt) {
  let stepEl = stepsMap.get(evt.id);
  if (!stepEl) {
    addTraceStep(evt);
    stepEl = stepsMap.get(evt.id);
  }

  totalToolDurationMs += evt.durationMs || 0;

  const badge = stepEl.querySelector('[data-role="badge"]');
  badge.textContent = evt.ok ? '成功' : '失敗';
  badge.className = `trace-badge ${evt.ok ? 'ok' : 'err'}`;

  const durationEl = stepEl.querySelector('[data-role="duration"]');
  durationEl.textContent = `${evt.durationMs ?? 0} ms`;

  const outputSlot = stepEl.querySelector('[data-role="output"]');
  const previewText = evt.data
    ? JSON.stringify(evt.data, null, 2).slice(0, 2400)
    : (evt.preview || '').slice(0, 2400);

  outputSlot.innerHTML = `
    <details class="trace-details">
      <summary>MCP 回傳資料預覽</summary>
      <pre class="trace-code">${escapeHtml(previewText || '（無回傳內容）')}</pre>
    </details>
  `;
}

function finalizeTraceBanner(toolCount) {
  els.traceIndicator.className = 'trace-check';
  els.traceIndicator.textContent = '✓';

  if (toolCount > 0) {
    const sec = (totalToolDurationMs / 1000).toFixed(2);
    els.traceSummary.textContent = `已完成 ${toolCount} 項 TomTom MCP 工具查詢 · 耗時 ${sec}s（點擊展開檢視 SQL 與原始回應）`;
  } else {
    els.traceSummary.textContent = '已完成分析';
  }
  els.reportTracePanel.classList.remove('open');
  els.reportTraceHeader.setAttribute('aria-expanded', 'false');
}

// ---------- Visual Renderers ----------

function renderKpis(kpis) {
  if (!Array.isArray(kpis) || kpis.length === 0) {
    els.kpiSection.classList.add('hidden');
    return;
  }

  els.kpiSection.classList.remove('hidden');
  els.kpiSection.innerHTML = kpis
    .slice(0, 6)
    .map((kpi) => {
      const tone = ['good', 'warn', 'danger', 'neutral'].includes(kpi.tone)
        ? kpi.tone
        : 'neutral';
      return `
        <div class="kpi-card tone-${tone}">
          <div class="kpi-label">${escapeHtml(kpi.label)}</div>
          <div class="kpi-value-row">
            <span class="kpi-value">${escapeHtml(kpi.value)}</span>
            ${kpi.unit ? `<span class="kpi-unit">${escapeHtml(kpi.unit)}</span>` : ''}
          </div>
          ${kpi.delta ? `<div class="kpi-delta">${escapeHtml(kpi.delta)}</div>` : ''}
        </div>
      `;
    })
    .join('');
}

function markerColor(category, severity) {
  if (category === 'incident') return '#df1b12';
  if (category === 'junction') return '#2563eb';
  if (category === 'place') return '#17181a';
  if (severity === 'high') return '#df1b12';
  if (severity === 'moderate') return '#d97706';
  if (severity === 'low') return '#147a4c';
  return '#1e3a5f';
}

function categoryLabel(category) {
  const map = {
    flow: '即時車流',
    incident: '交通事件',
    junction: '監控路口',
    place: '地標位置',
  };
  return map[category] || '監測點';
}

function renderMap(mapData) {
  const markers = Array.isArray(mapData?.markers) ? mapData.markers : [];
  const polylines = Array.isArray(mapData?.polylines) ? mapData.polylines : [];
  const polygons = Array.isArray(mapData?.polygons) ? mapData.polygons : [];

  const hasAnyFeature =
    markers.length > 0 ||
    polylines.length > 0 ||
    polygons.length > 0 ||
    (Array.isArray(mapData?.center) && mapData.center.length === 2);

  if (!hasAnyFeature || typeof window.L === 'undefined') {
    els.mapSection.classList.add('hidden');
    return;
  }

  els.mapSection.classList.remove('hidden');

  if (leafletMap) {
    leafletMap.remove();
    leafletMap = null;
  }

  const defaultCenter =
    Array.isArray(mapData.center) && mapData.center.length === 2
      ? mapData.center
      : [25.0375, 121.5637];
  const defaultZoom = typeof mapData.zoom === 'number' ? mapData.zoom : 14;

  leafletMap = window.L.map('trafficMap', {
    zoomControl: true,
    scrollWheelZoom: true,
    preferCanvas: true,
  }).setView(defaultCenter, defaultZoom);

  window.L.tileLayer('/api/tiles/map/{z}/{x}/{y}', {
    attribution: '&copy; TomTom Maps &amp; Traffic Analytics MCP',
    maxZoom: 19,
  }).addTo(leafletMap);

  window.L.tileLayer('/api/tiles/traffic/{z}/{x}/{y}', {
    opacity: 0.78,
    maxZoom: 19,
  }).addTo(leafletMap);

  const boundsPoints = [];
  const legendCategories = new Set();

  // Polygons (Bounding boxes / Area analytics zones)
  for (const poly of polygons) {
    if (!Array.isArray(poly.coordinates) || poly.coordinates.length < 3) continue;
    const validCoords = poly.coordinates.filter(
      (c) => Array.isArray(c) && c.length === 2 && Number.isFinite(c[0]) && Number.isFinite(c[1])
    );
    if (validCoords.length < 3) continue;

    const color = poly.color || '#2563eb';
    const layer = window.L.polygon(validCoords, {
      color,
      weight: 2,
      fillColor: color,
      fillOpacity: 0.12,
      dashArray: '5, 5',
    }).addTo(leafletMap);

    layer.bindPopup(
      `<div class="map-popup">
        <div class="map-popup-tag">監測範圍</div>
        <div class="map-popup-title">${escapeHtml(poly.name || '分析區域')}</div>
      </div>`
    );

    validCoords.forEach((c) => boundsPoints.push(c));
  }

  // Polylines (Planned routes / corridors)
  for (const line of polylines) {
    if (!Array.isArray(line.coordinates) || line.coordinates.length < 2) continue;
    const validCoords = line.coordinates.filter(
      (c) => Array.isArray(c) && c.length === 2 && Number.isFinite(c[0]) && Number.isFinite(c[1])
    );
    if (validCoords.length < 2) continue;

    const color = line.color || '#df1b12';
    const layer = window.L.polyline(validCoords, {
      color,
      weight: 5,
      opacity: 0.85,
    }).addTo(leafletMap);

    layer.bindPopup(
      `<div class="map-popup">
        <div class="map-popup-tag">行車路線</div>
        <div class="map-popup-title">${escapeHtml(line.name || '規劃路線')}</div>
      </div>`
    );

    validCoords.forEach((c) => boundsPoints.push(c));
  }

  // Markers (Flow points, incidents, junctions, places)
  for (const m of markers) {
    if (!Number.isFinite(m.lat) || !Number.isFinite(m.lng)) continue;
    const color = markerColor(m.category, m.severity);
    legendCategories.add(m.category || 'flow');

    const icon = window.L.divIcon({
      className: 'custom-map-pin-wrap',
      html: `<span class="custom-map-pin" style="background:${color}"></span>`,
      iconSize: [18, 18],
      iconAnchor: [9, 9],
      popupAnchor: [0, -10],
    });

    const markerLayer = window.L.marker([m.lat, m.lng], { icon }).addTo(leafletMap);
    markerLayer.bindPopup(
      `<div class="map-popup">
        <div class="map-popup-tag" style="color:${color}">${escapeHtml(categoryLabel(m.category))}</div>
        <div class="map-popup-title">${escapeHtml(m.title || '監測點')}</div>
        ${m.detail ? `<div class="map-popup-detail">${escapeHtml(m.detail)}</div>` : ''}
      </div>`
    );

    boundsPoints.push([m.lat, m.lng]);
  }

  // Legend
  const legendItems = [];
  if (legendCategories.has('flow')) {
    legendItems.push(`<span class="legend-item"><i style="background:#d97706"></i>即時車流</span>`);
  }
  if (legendCategories.has('incident')) {
    legendItems.push(`<span class="legend-item"><i style="background:#df1b12"></i>交通事件</span>`);
  }
  if (legendCategories.has('junction')) {
    legendItems.push(`<span class="legend-item"><i style="background:#2563eb"></i>監控路口</span>`);
  }
  if (legendCategories.has('place')) {
    legendItems.push(`<span class="legend-item"><i style="background:#17181a"></i>地標</span>`);
  }
  if (polylines.length > 0) {
    legendItems.push(`<span class="legend-item"><i style="background:#df1b12"></i>路線</span>`);
  }
  els.mapLegend.innerHTML = legendItems.join('');

  if (boundsPoints.length >= 2) {
    mapBounds = window.L.latLngBounds(boundsPoints);
    leafletMap.fitBounds(mapBounds, { padding: [44, 44], maxZoom: 16 });
  } else if (boundsPoints.length === 1) {
    mapBounds = null;
    leafletMap.setView(boundsPoints[0], defaultZoom);
  }

  setTimeout(() => {
    leafletMap?.invalidateSize();
  }, 120);
}

function destroyCharts() {
  for (const instance of chartInstances) {
    try {
      instance.destroy();
    } catch {
      // ignore
    }
  }
  chartInstances = [];
}

function renderBadges(badges) {
  if (!els.reportBadges) return;
  if (!Array.isArray(badges) || badges.length === 0) {
    els.reportBadges.classList.add('hidden');
    els.reportBadges.innerHTML = '';
    return;
  }
  els.reportBadges.classList.remove('hidden');
  els.reportBadges.innerHTML = badges
    .slice(0, 6)
    .map((b) => `<span class="report-badge-pill">${escapeHtml(b)}</span>`)
    .join('');
}

function pickComparisonBarColors(datasets) {
  const count = datasets.length;
  if (count === 1) return ['#df1b12'];
  if (count === 2) {
    const secondLabel = String(datasets[1]?.label || '');
    const isPositiveSecond = /改善|通車後|穩定|優化|暢通/.test(secondLabel);
    return ['#64748b', isPositiveSecond ? '#147a4c' : '#df1b12'];
  }
  return ['#df1b12', '#d97706', '#147a4c', '#2563eb', '#64748b', '#0d9488'];
}

function formatNumericVal(v) {
  const num = Number(v);
  if (!Number.isFinite(num)) return String(v ?? '—');
  return Number.isInteger(num) ? String(num) : num.toFixed(1);
}

function renderStackedComparisonCard(chartSpec, idx) {
  const labels = Array.isArray(chartSpec.labels) ? chartSpec.labels : [];
  const datasets = Array.isArray(chartSpec.datasets) ? chartSpec.datasets : [];
  if (labels.length === 0 || datasets.length === 0) return null;

  const unit = chartSpec.unit ? ` ${chartSpec.unit}` : '';
  const colors = pickComparisonBarColors(datasets);

  // Compute global max across all datasets for proportional bar scaling
  let maxVal = 0;
  for (const ds of datasets) {
    for (const v of ds.data || []) {
      const n = Number(v);
      if (Number.isFinite(n) && n > maxVal) maxVal = n;
    }
  }
  if (maxVal <= 0) maxVal = 1;

  const rowsHtml = labels
    .map((label, rowIdx) => {
      const vals = datasets.map((ds) => Number(ds.data?.[rowIdx]));
      const readout =
        vals.length >= 2
          ? `${vals.map(formatNumericVal).join(' → ')}${unit}`
          : `${formatNumericVal(vals[0])}${unit}`;

      const barsHtml = datasets
        .map((ds, dsIdx) => {
          const val = Number(ds.data?.[rowIdx]);
          const pct = Number.isFinite(val) && val > 0 ? Math.max(2, (val / maxVal) * 100) : 0;
          const color = colors[dsIdx % colors.length];
          return `
            <div class="exec-bar-track" title="${escapeHtml(`${ds.label || ''}: ${formatNumericVal(val)}${unit}`)}">
              <div class="exec-bar-fill" style="width:${pct.toFixed(1)}%;background:${color};"></div>
            </div>
          `;
        })
        .join('');

      return `
        <div class="exec-bar-row">
          <div class="exec-bar-head">
            <span class="exec-bar-label">${escapeHtml(label)}</span>
            <span class="exec-bar-values">${escapeHtml(readout)}</span>
          </div>
          <div class="exec-bar-stack">${barsHtml}</div>
        </div>
      `;
    })
    .join('');

  const legendHtml =
    datasets.length > 1
      ? `<div class="exec-legend">
          ${datasets
            .map(
              (ds, dsIdx) => `
              <span class="exec-legend-item">
                <i class="exec-legend-swatch" style="background:${colors[dsIdx % colors.length]};"></i>
                <span>${escapeHtml(ds.label || `系列 ${dsIdx + 1}`)}</span>
              </span>
            `
            )
            .join('')}
        </div>`
      : '';

  const card = document.createElement('div');
  card.className = 'chart-card';
  card.innerHTML = `
    <div class="chart-card-head">
      <h3>${escapeHtml(chartSpec.title || `數據對比圖表 ${idx + 1}`)}</h3>
      ${chartSpec.subtitle ? `<p>${escapeHtml(chartSpec.subtitle)}</p>` : ''}
    </div>
    <div class="exec-bar-list">${rowsHtml}</div>
    ${legendHtml}
  `;
  return card;
}

function renderProportionCards(chartSpec, idx) {
  const groups = Array.isArray(chartSpec.groups) ? chartSpec.groups : [];
  if (groups.length === 0) return null;

  const groupsHtml = groups
    .map((group) => {
      const items = Array.isArray(group.items) ? group.items : [];
      const total = items.reduce((acc, it) => acc + (Number(it.pct) > 0 ? Number(it.pct) : 0), 0) || 100;

      const segsHtml = items
        .map((it, i) => {
          const pct = Math.max(0, Number(it.pct) || 0);
          const widthPct = (pct / total) * 100;
          const color = PROPORTION_PALETTE[i % PROPORTION_PALETTE.length];
          return `<div class="proportion-seg" style="width:${widthPct.toFixed(2)}%;background:${color};" title="${escapeHtml(`${it.label || ''}: ${pct.toFixed(1)}%`)}"></div>`;
        })
        .join('');

      const listHtml = items
        .map((it, i) => {
          const pct = Number(it.pct);
          const pctText = Number.isFinite(pct) ? `${pct.toFixed(1)}%` : String(it.pct ?? '—');
          const color = PROPORTION_PALETTE[i % PROPORTION_PALETTE.length];
          return `
            <div class="proportion-row">
              <span class="proportion-row-left">
                <i class="proportion-dot" style="background:${color};"></i>
                <span>${escapeHtml(it.label || '')}</span>
              </span>
              <span class="proportion-pct">${escapeHtml(pctText)}</span>
            </div>
          `;
        })
        .join('');

      return `
        <div class="proportion-card">
          <div class="proportion-card-title">${escapeHtml(group.title || '結構分佈')}</div>
          <div class="proportion-pill-bar">${segsHtml}</div>
          <div class="proportion-list">${listHtml}</div>
        </div>
      `;
    })
    .join('');

  const insightHtml =
    chartSpec.insightTitle || chartSpec.insightText
      ? `<div class="insight-callout">
          ${chartSpec.insightTitle ? `<div class="insight-callout-title">${escapeHtml(chartSpec.insightTitle)}</div>` : ''}
          ${chartSpec.insightText ? `<div class="insight-callout-text">${escapeHtml(chartSpec.insightText)}</div>` : ''}
        </div>`
      : '';

  const card = document.createElement('div');
  card.className = 'chart-card chart-card-wide';
  card.innerHTML = `
    <div class="chart-card-head">
      <h3>${escapeHtml(chartSpec.title || `結構比例分析 ${idx + 1}`)}</h3>
      ${chartSpec.subtitle ? `<p>${escapeHtml(chartSpec.subtitle)}</p>` : ''}
    </div>
    <div class="proportion-grid ${groups.length === 1 ? 'single' : ''}">${groupsHtml}</div>
    ${insightHtml}
  `;
  return card;
}

function renderCharts(charts) {
  destroyCharts();

  if (!Array.isArray(charts) || charts.length === 0) {
    els.chartsSection.classList.add('hidden');
    return;
  }

  els.chartsGrid.innerHTML = '';
  let renderedCount = 0;

  charts.forEach((chartSpec, idx) => {
    if (!chartSpec || typeof chartSpec !== 'object') return;

    // 1. Gongguan Executive Proportion / O-D Breakdown Cards
    if (chartSpec.type === 'proportionCards' && Array.isArray(chartSpec.groups) && chartSpec.groups.length > 0) {
      const card = renderProportionCards(chartSpec, idx);
      if (card) {
        els.chartsGrid.appendChild(card);
        renderedCount++;
      }
      return;
    }

    const labels = Array.isArray(chartSpec.labels) ? chartSpec.labels : [];
    const datasets = Array.isArray(chartSpec.datasets) ? chartSpec.datasets : [];
    if (labels.length === 0 || datasets.length === 0) return;

    // 2. Gongguan Executive Horizontal Comparison Bars (stackedComparison, bar, horizontalBar)
    const useExecutiveBars =
      chartSpec.type === 'stackedComparison' ||
      ((chartSpec.type === 'bar' || chartSpec.type === 'horizontalBar') && labels.length <= 12);

    if (useExecutiveBars) {
      const card = renderStackedComparisonCard(chartSpec, idx);
      if (card) {
        els.chartsGrid.appendChild(card);
        renderedCount++;
      }
      return;
    }

    // 3. Chart.js fallback (line, doughnut, or large series)
    if (typeof window.Chart === 'undefined') return;

    const card = document.createElement('div');
    card.className = 'chart-card';
    card.innerHTML = `
      <div class="chart-card-head">
        <h3>${escapeHtml(chartSpec.title || `統計圖表 ${idx + 1}`)}</h3>
        ${chartSpec.subtitle ? `<p>${escapeHtml(chartSpec.subtitle)}</p>` : ''}
      </div>
      <div class="chart-canvas-wrap">
        <canvas id="chartCanvas_${idx}"></canvas>
      </div>
    `;
    els.chartsGrid.appendChild(card);
    renderedCount++;

    const canvas = card.querySelector('canvas');
    const isHorizontal = chartSpec.type === 'horizontalBar';
    const isDoughnut = chartSpec.type === 'doughnut';
    const isLine = chartSpec.type === 'line';
    const chartType = isHorizontal ? 'bar' : isDoughnut ? 'doughnut' : isLine ? 'line' : 'bar';

    const styledDatasets = datasets.map((ds, dsIdx) => {
      const baseColor = CHART_PALETTE[dsIdx % CHART_PALETTE.length];
      if (isDoughnut) {
        return {
          label: ds.label || '',
          data: ds.data || [],
          backgroundColor: labels.map((_, i) => CHART_PALETTE[i % CHART_PALETTE.length]),
          borderColor: '#ffffff',
          borderWidth: 2,
        };
      }
      if (isLine) {
        return {
          label: ds.label || '',
          data: ds.data || [],
          borderColor: baseColor,
          backgroundColor: `${baseColor}1f`,
          fill: true,
          tension: 0.3,
          pointRadius: 3.5,
          borderWidth: 2.2,
        };
      }
      return {
        label: ds.label || '',
        data: ds.data || [],
        backgroundColor: baseColor,
        borderColor: baseColor,
        borderWidth: 1,
        borderRadius: 6,
        maxBarThickness: 42,
      };
    });

    const instance = new window.Chart(canvas, {
      type: chartType,
      data: {
        labels,
        datasets: styledDatasets,
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        indexAxis: isHorizontal ? 'y' : 'x',
        plugins: {
          legend: {
            display: isDoughnut || datasets.length > 1,
            position: isDoughnut ? 'right' : 'top',
            labels: {
              font: { family: "'Inter', 'Noto Sans TC', sans-serif", size: 12 },
              color: '#5a616d',
              boxWidth: 12,
              padding: 14,
            },
          },
          tooltip: {
            backgroundColor: '#17181a',
            titleFont: { family: "'Inter', 'Noto Sans TC', sans-serif", size: 12.5 },
            bodyFont: { family: "'Inter', 'Noto Sans TC', sans-serif", size: 12.5 },
            padding: 10,
            cornerRadius: 8,
          },
        },
        scales: isDoughnut
          ? undefined
          : {
              x: {
                grid: { color: 'rgba(23, 24, 26, 0.05)' },
                ticks: { color: '#5a616d', font: { size: 12 } },
                beginAtZero: isHorizontal,
              },
              y: {
                grid: { color: 'rgba(23, 24, 26, 0.05)' },
                ticks: { color: '#5a616d', font: { size: 12 } },
                beginAtZero: !isHorizontal,
              },
            },
      },
    });

    chartInstances.push(instance);
  });

  if (renderedCount === 0) {
    els.chartsSection.classList.add('hidden');
    return;
  }

  els.chartsSection.classList.remove('hidden');
  els.chartsGrid.className = renderedCount === 1 ? 'charts-grid single' : 'charts-grid';
}

function renderSummaryTable(summaryTable) {
  if (
    !els.summaryTableSection ||
    !summaryTable ||
    !Array.isArray(summaryTable.columns) ||
    summaryTable.columns.length === 0 ||
    !Array.isArray(summaryTable.rows) ||
    summaryTable.rows.length === 0
  ) {
    els.summaryTableSection?.classList.add('hidden');
    return;
  }

  const headerHtml = summaryTable.columns
    .map((col) => `<th>${escapeHtml(col)}</th>`)
    .join('');

  const bodyHtml = summaryTable.rows
    .map((row) => {
      const cells = Array.isArray(row?.cells) ? row.cells : Array.isArray(row) ? row : [];
      const deltaCol = typeof row?.deltaCol === 'number' ? row.deltaCol : -1;
      const deltaTone = row?.deltaTone === 'good' ? 'delta-good' : row?.deltaTone === 'danger' ? 'delta-danger' : '';

      const tds = summaryTable.columns
        .map((_, colIdx) => {
          const val = cells[colIdx] ?? '—';
          const cls = colIdx === deltaCol && deltaTone ? ` class="${deltaTone}"` : '';
          return `<td${cls}>${escapeHtml(val)}</td>`;
        })
        .join('');
      return `<tr>${tds}</tr>`;
    })
    .join('');

  els.summaryTableSection.innerHTML = `
    <div class="exec-table-head">
      <h2>${escapeHtml(summaryTable.title || '完整數據統計對比表')}</h2>
      ${summaryTable.note ? `<span class="exec-table-note">${escapeHtml(summaryTable.note)}</span>` : ''}
    </div>
    <div class="exec-table-scroll">
      <table class="exec-table">
        <thead><tr>${headerHtml}</tr></thead>
        <tbody>${bodyHtml}</tbody>
      </table>
    </div>
    ${summaryTable.footnote ? `<div class="table-footnote">${escapeHtml(summaryTable.footnote)}</div>` : ''}
  `;
  els.summaryTableSection.classList.remove('hidden');
}

function renderCompletedReport(report) {
  currentReport = report;
  const viz = report.visualization || {};

  document.title = `${viz.title || '交通分析報告'} — TomTom Traffic AI`;
  renderBadges(viz.badges);
  els.reportTitle.textContent = viz.title || '交通分析報告';
  els.reportSubtitle.textContent = viz.subtitle || '由 Gemini 與 TomTom 雙 MCP Server 自動分析生成';
  els.reportQueryText.textContent = report.query || '';

  const toolCount = report.toolHistory?.length || 0;
  setStatusPill('分析完成', 'ok');
  els.reportMetaText.textContent = [
    report.model || 'gemini-3-flash-preview',
    `${toolCount} 次 MCP 查詢`,
    formatDateTime(report.completedAt || report.createdAt),
  ]
    .filter(Boolean)
    .join(' · ');

  // Populate saved trace if not already rendered live
  if (stepsMap.size === 0 && Array.isArray(report.toolHistory)) {
    els.traceSteps.innerHTML = '';
    totalToolDurationMs = 0;
    for (const item of report.toolHistory) {
      addTraceStep(item);
      finishTraceStep(item);
    }
  }
  finalizeTraceBanner(toolCount);

  // Render visual layers (Gongguan Executive Report flow)
  renderKpis(viz.kpis);
  renderMap(viz.map);
  renderCharts(viz.charts);
  renderSummaryTable(viz.summaryTable);

  // Render narrative markdown
  els.narrativeContent.innerHTML = renderMarkdown(report.reportMarkdown || '');
  els.narrativeSection.classList.remove('hidden');
  els.exportCsvBtn?.classList.remove('hidden');
  els.copyMarkdownBtn.classList.remove('hidden');
  els.printReportBtn.classList.remove('hidden');
}

function saveReportLocally(report) {
  if (!report || !report.id) return;
  try {
    localStorage.setItem(`tomtom_report_data_${report.id}`, JSON.stringify(report));
    const list = JSON.parse(localStorage.getItem('tomtom_saved_reports') || '[]');
    const summary = {
      id: report.id,
      query: report.query,
      title: report.visualization?.title || report.query,
      model: report.model,
      status: report.status,
      createdAt: report.createdAt,
      toolCount: report.toolHistory?.length || 0,
      hasMap: Boolean(
        report.visualization?.map &&
          ((report.visualization.map.markers?.length || 0) > 0 ||
            (report.visualization.map.polylines?.length || 0) > 0 ||
            (report.visualization.map.polygons?.length || 0) > 0)
      ),
      chartCount: report.visualization?.charts?.length || 0,
    };
    const filtered = list.filter((item) => item.id !== report.id);
    filtered.unshift(summary);
    localStorage.setItem('tomtom_saved_reports', JSON.stringify(filtered.slice(0, 15)));
  } catch {
    // ignore storage quota errors
  }
}

async function runReportStreaming(id) {
  showError('');
  resetTraceUI();
  setStatusPill('即時分析中', 'running');
  els.reportBadges?.classList.add('hidden');
  els.kpiSection.classList.add('hidden');
  els.mapSection.classList.add('hidden');
  els.chartsSection.classList.add('hidden');
  els.summaryTableSection?.classList.add('hidden');
  els.narrativeSection.classList.add('hidden');
  els.copyMarkdownBtn.classList.add('hidden');
  els.printReportBtn.classList.add('hidden');
  els.rerunBtn.disabled = true;

  activeAbortController?.abort();
  const controller = new AbortController();
  activeAbortController = controller;

  const geminiApiKey =
    localStorage.getItem('gemini_api_key') || sessionStorage.getItem('gemini_api_key') || undefined;
  const tomtomApiKey = localStorage.getItem('tomtom_api_key') || undefined;
  const tomtomMovePortalKey = localStorage.getItem('tomtom_move_portal_key') || undefined;
  const model =
    localStorage.getItem('gemini_model') ||
    sessionStorage.getItem('gemini_model') ||
    currentReport?.model ||
    undefined;

  let finalAnswer = null;
  let completedFromEvent = null;

  try {
    const res = await fetch(`/api/reports/${encodeURIComponent(id)}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        geminiApiKey,
        tomtomApiKey,
        tomtomMovePortalKey,
        model,
        query: currentReport?.query,
      }),
      signal: controller.signal,
    });

    if (!res.ok || !res.body) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split('\n\n');
      buffer = chunks.pop() || '';

      for (const chunk of chunks) {
        const dataLine = chunk.split('\n').find((l) => l.startsWith('data: '));
        if (!dataLine) continue;

        let evt;
        try {
          evt = JSON.parse(dataLine.slice(6));
        } catch {
          continue;
        }

        if (evt.type === 'status') {
          els.traceSummary.textContent = evt.message;
        } else if (evt.type === 'tool_start') {
          addTraceStep(evt);
        } else if (evt.type === 'tool_end') {
          finishTraceStep(evt);
        } else if (evt.type === 'answer') {
          finalAnswer = evt;
        } else if (evt.type === 'done' && evt.report) {
          completedFromEvent = evt.report;
        } else if (evt.type === 'error') {
          throw new Error(evt.message || '分析失敗');
        }
      }
    }

    if (completedFromEvent) {
      saveReportLocally(completedFromEvent);
      renderCompletedReport(completedFromEvent);
    } else {
      const savedRes = await fetch(`/api/reports/${encodeURIComponent(id)}`);
      const savedData = await savedRes.json().catch(() => ({}));
      if (savedData.ok && savedData.report) {
        saveReportLocally(savedData.report);
        renderCompletedReport(savedData.report);
      } else if (finalAnswer) {
        const fallbackReport = {
          ...currentReport,
          id,
          status: 'completed',
          reportMarkdown: finalAnswer.text,
          visualization: finalAnswer.visualization,
          model: finalAnswer.model,
          completedAt: new Date().toISOString(),
        };
        saveReportLocally(fallbackReport);
        renderCompletedReport(fallbackReport);
      }
    }
  } catch (err) {
    if (err.name !== 'AbortError') {
      setStatusPill('分析失敗', 'err');
      els.traceIndicator.className = 'status-dot error';
      els.traceSummary.textContent = '分析中斷';
      showError(err.message || '無法完成交通分析，請稍後重試。');
    }
  } finally {
    els.rerunBtn.disabled = false;
    activeAbortController = null;
  }
}

async function init() {
  try {
    const authRes = await fetch('/api/auth/me', { credentials: 'same-origin' });
    const authData = await authRes.json().catch(() => ({}));
    if (!authRes.ok || !authData.authenticated) {
      const nextUrl = `${window.location.pathname}${window.location.search}`;
      window.location.replace(`/login.html?next=${encodeURIComponent(nextUrl)}`);
      return;
    }
  } catch {
    window.location.replace('/login.html');
    return;
  }

  if (!reportId) {
    setStatusPill('缺少報告編號', 'err');
    els.reportTitle.textContent = '找不到指定的分析報告';
    showError('網址缺少報告編號參數，請返回查詢首頁重新輸入查詢。');
    els.reportTracePanel.classList.add('hidden');
    return;
  }

  // Try server first, then fall back to localStorage cache (for stateless Vercel instances)
  let report = null;
  try {
    const res = await fetch(`/api/reports/${encodeURIComponent(reportId)}`, {
      credentials: 'same-origin',
    });
    if (res.status === 401) {
      const nextUrl = `${window.location.pathname}${window.location.search}`;
      window.location.replace(`/login.html?next=${encodeURIComponent(nextUrl)}`);
      return;
    }
    const data = await res.json();
    if (res.ok && data.ok && data.report) {
      report = data.report;
    }
  } catch {
    // ignore and check local cache
  }

  if (!report) {
    try {
      const cached = localStorage.getItem(`tomtom_report_data_${reportId}`);
      if (cached) {
        report = JSON.parse(cached);
      } else {
        const pending = localStorage.getItem(`tomtom_report_pending_${reportId}`);
        if (pending) {
          const p = JSON.parse(pending);
          report = {
            id: reportId,
            query: p.query,
            model: p.model,
            status: 'pending',
            createdAt: new Date().toISOString(),
          };
        }
      }
    } catch {
      // ignore
    }
  }

  if (!report) {
    setStatusPill('載入失敗', 'err');
    els.reportTitle.textContent = '無法載入分析報告';
    showError('找不到此分析報告，請返回查詢首頁重新輸入查詢。');
    els.reportTracePanel.classList.add('hidden');
    return;
  }

  currentReport = report;
  els.reportQueryText.textContent = currentReport.query;
  els.reportTitle.textContent = currentReport.visualization?.title || '正在執行交通分析...';

  if (currentReport.status === 'completed' && currentReport.reportMarkdown) {
    renderCompletedReport(currentReport);
  } else {
    await runReportStreaming(reportId);
  }
}

// Event Listeners
els.reportTraceHeader.addEventListener('click', () => {
  const isOpen = els.reportTracePanel.classList.toggle('open');
  els.reportTraceHeader.setAttribute('aria-expanded', String(isOpen));
});

els.resetMapBtn.addEventListener('click', () => {
  if (leafletMap && mapBounds) {
    leafletMap.fitBounds(mapBounds, { padding: [44, 44], maxZoom: 16 });
  }
});

els.rerunBtn.addEventListener('click', () => {
  if (reportId) {
    runReportStreaming(reportId);
  }
});

els.exportCsvBtn?.addEventListener('click', () => {
  if (!currentReport) return;
  const viz = currentReport.visualization || {};
  const rows = [['分類', '項目名稱', '數值/座標', '單位/類別', '備註說明']];

  for (const k of viz.kpis || []) {
    rows.push(['KPI', k.label || '', k.value ?? '', k.unit || '', k.delta || '']);
  }
  for (const m of viz.map?.markers || []) {
    rows.push([
      'GIS 標記',
      m.title || '',
      `${m.lat ?? ''}, ${m.lng ?? ''}`,
      m.category || '',
      m.detail || '',
    ]);
  }
  for (const chart of viz.charts || []) {
    if (chart.type === 'proportionCards' && Array.isArray(chart.groups)) {
      for (const group of chart.groups) {
        for (const item of group.items || []) {
          rows.push([
            `比例分析:${chart.title || ''}`,
            `${group.title || ''} - ${item.label || ''}`,
            item.pct ?? '',
            '%',
            '',
          ]);
        }
      }
      continue;
    }
    const labels = chart.labels || [];
    for (const ds of chart.datasets || []) {
      labels.forEach((lbl, idx) => {
        rows.push([
          `圖表:${chart.title || ''}`,
          lbl,
          ds.data?.[idx] ?? '',
          ds.label || chart.unit || '',
          '',
        ]);
      });
    }
  }
  if (viz.summaryTable && Array.isArray(viz.summaryTable.rows)) {
    const cols = viz.summaryTable.columns || [];
    for (const row of viz.summaryTable.rows) {
      const cells = Array.isArray(row?.cells) ? row.cells : Array.isArray(row) ? row : [];
      rows.push([
        `統計表:${viz.summaryTable.title || ''}`,
        cells[0] ?? '',
        cells.slice(1).join(' | '),
        cols.slice(1).join(' | '),
        '',
      ]);
    }
  }

  const csv =
    '\uFEFF' +
    rows
      .map((r) => r.map((v) => `"${String(v ?? '').replaceAll('"', '""')}"`).join(','))
      .join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `tomtom-report-${currentReport.id || 'export'}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

els.copyMarkdownBtn.addEventListener('click', async () => {
  if (!currentReport?.reportMarkdown) return;
  try {
    await navigator.clipboard.writeText(currentReport.reportMarkdown);
    els.copyMarkdownBtn.querySelector('span').textContent = '已複製';
    setTimeout(() => {
      els.copyMarkdownBtn.querySelector('span').textContent = '複製報告';
    }, 1600);
  } catch {
    // ignore
  }
});

els.printReportBtn.addEventListener('click', async () => {
  const labelSpan = els.printReportBtn.querySelector('span');
  if (typeof window.html2canvas === 'undefined' || !window.jspdf?.jsPDF) {
    window.print();
    return;
  }

  const targetEl = document.querySelector('.report-container');
  if (!targetEl) return;

  const originalText = labelSpan.textContent;
  els.printReportBtn.disabled = true;
  labelSpan.textContent = '生成 PDF 中...';

  // Temporarily hide interactive-only chrome during capture
  const hideEls = [els.reportTracePanel, els.resetMapBtn].filter(Boolean);
  const prevDisplays = hideEls.map((el) => el.style.display);
  hideEls.forEach((el) => {
    el.style.display = 'none';
  });

  try {
    // Allow map & layout to settle before rasterizing
    leafletMap?.invalidateSize();
    await new Promise((r) => setTimeout(r, 180));

    const canvas = await window.html2canvas(targetEl, {
      scale: 2,
      useCORS: true,
      allowTaint: false,
      backgroundColor: '#f9f8f6',
      logging: false,
      windowWidth: Math.max(targetEl.scrollWidth, 1080),
    });

    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
      compress: true,
    });

    const pageW = pdf.internal.pageSize.getWidth();
    const pageH = pdf.internal.pageSize.getHeight();
    const margin = 10;
    const contentW = pageW - margin * 2;
    const contentH = pageH - margin * 2;

    const imgW = canvas.width;
    const imgH = canvas.height;
    const pxPerMm = imgW / contentW;
    const sliceHeightPx = Math.floor(contentH * pxPerMm);

    let offsetY = 0;
    let pageIndex = 0;

    while (offsetY < imgH) {
      const currentSliceH = Math.min(sliceHeightPx, imgH - offsetY);
      const pageCanvas = document.createElement('canvas');
      pageCanvas.width = imgW;
      pageCanvas.height = currentSliceH;

      const ctx = pageCanvas.getContext('2d');
      ctx.fillStyle = '#f9f8f6';
      ctx.fillRect(0, 0, imgW, currentSliceH);
      ctx.drawImage(canvas, 0, offsetY, imgW, currentSliceH, 0, 0, imgW, currentSliceH);

      const imgData = pageCanvas.toDataURL('image/jpeg', 0.94);
      const renderedH = currentSliceH / pxPerMm;

      if (pageIndex > 0) {
        pdf.addPage();
      }
      pdf.addImage(imgData, 'JPEG', margin, margin, contentW, renderedH, undefined, 'FAST');

      offsetY += currentSliceH;
      pageIndex++;
    }

    const safeTitle = (currentReport?.visualization?.title || `tomtom-report-${reportId || 'export'}`)
      .replace(/[\\/:*?"<>|]/g, '_')
      .slice(0, 60);
    pdf.save(`${safeTitle}.pdf`);
  } catch (err) {
    console.error('[PDF Export] Failed, falling back to print:', err);
    window.print();
  } finally {
    hideEls.forEach((el, i) => {
      el.style.display = prevDisplays[i];
    });
    els.printReportBtn.disabled = false;
    labelSpan.textContent = originalText;
  }
});

init();
