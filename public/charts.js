function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Pure-SVG stacked pace distribution bars for each topic
export function renderConfusionHeatmapSvg(topics = []) {
  if (topics.length === 0) {
    return '<p class="field-hint">No topics recorded in this session.</p>';
  }
  const rowH = 48;
  const width = 760;
  const labelW = 240;
  const barW = 390;
  const height = topics.length * rowH + 40;

  const rows = topics
    .map((t, idx) => {
      const y = idx * rowH + 28;
      const total = Math.max(1, t.totalPulses);
      const wClear = t.totalPulses > 0 ? (t.clear / total) * barW : 0;
      const wExample = t.totalPulses > 0 ? (t.needExample / total) * barW : 0;
      const wFast = t.totalPulses > 0 ? (t.tooFast / total) * barW : 0;
      const shortTitle = t.title.length > 30 ? `${t.title.slice(0, 29)}…` : t.title;
      const badgeColor =
        t.priority === 'Re-explain' ? '#b91c1c' : t.priority === 'Review' ? '#b45309' : '#0f766e';

      return `
        <g transform="translate(0, ${y})">
          <text x="0" y="16" font-size="12.5" font-weight="700" fill="#131c2e">${t.orderIdx}. ${esc(shortTitle)}</text>
          <text x="0" y="31" font-size="10.5" fill="#52607a">${t.openDoubts} open doubt${t.openDoubts === 1 ? '' : 's'} · ${t.totalPulses} signals</text>

          <rect x="${labelW}" y="6" width="${barW}" height="20" rx="6" fill="#eef2fa"/>
          ${wClear > 0 ? `<rect x="${labelW}" y="6" width="${wClear.toFixed(1)}" height="20" rx="4" fill="#0f766e"/>` : ''}
          ${wExample > 0 ? `<rect x="${(labelW + wClear).toFixed(1)}" y="6" width="${wExample.toFixed(1)}" height="20" fill="#d97706"/>` : ''}
          ${wFast > 0 ? `<rect x="${(labelW + wClear + wExample).toFixed(1)}" y="6" width="${wFast.toFixed(1)}" height="20" rx="4" fill="#dc2626"/>` : ''}

          <text x="${labelW + barW + 14}" y="20" font-size="12" font-weight="800" fill="${badgeColor}">${t.confusionPct}% confused</text>
        </g>
      `;
    })
    .join('');

  return `
    <svg viewBox="0 0 ${width} ${height}" width="100%" style="display:block;max-width:780px;" role="img" aria-label="Topic confusion heatmap">
      <g transform="translate(${labelW}, 0)" font-size="11" font-weight="600" fill="#52607a">
        <rect x="0" y="4" width="10" height="10" rx="2" fill="#0f766e"/>
        <text x="15" y="13">Clear</text>
        <rect x="64" y="4" width="10" height="10" rx="2" fill="#d97706"/>
        <text x="79" y="13">Need Example</text>
        <rect x="175" y="4" width="10" height="10" rx="2" fill="#dc2626"/>
        <text x="190" y="13">Too Fast</text>
      </g>
      ${rows}
    </svg>
  `;
}

// Pure-SVG summary donut for overall class pulse
export function renderPaceDonut(totals = { clear: 0, needExample: 0, tooFast: 0 }) {
  const sum = Number(totals.clear || 0) + Number(totals.needExample || 0) + Number(totals.tooFast || 0);
  if (sum === 0) return '<p class="field-hint">No pace pulses yet.</p>';

  const r = 46;
  const c = 2 * Math.PI * r;
  const parts = [
    { label: 'Clear', val: totals.clear, color: '#0f766e' },
    { label: 'Need Example', val: totals.needExample, color: '#d97706' },
    { label: 'Too Fast', val: totals.tooFast, color: '#dc2626' },
  ];
  let offset = 0;
  const segs = parts
    .map((p) => {
      const len = (p.val / sum) * c;
      const svg = `<circle cx="64" cy="64" r="${r}" fill="none" stroke="${p.color}" stroke-width="18" stroke-dasharray="${len.toFixed(2)} ${c.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 64 64)"/>`;
      offset += len;
      return svg;
    })
    .join('');

  return `
    <div style="display:flex;align-items:center;gap:18px;flex-wrap:wrap;">
      <svg width="128" height="128" viewBox="0 0 128 128" aria-label="Overall pace feedback">
        <circle cx="64" cy="64" r="${r}" fill="none" stroke="#eef2fa" stroke-width="18"/>
        ${segs}
        <text x="64" y="61" text-anchor="middle" font-size="21" font-weight="800" fill="#131c2e">${sum}</text>
        <text x="64" y="76" text-anchor="middle" font-size="9.5" font-weight="700" fill="#52607a">PULSES</text>
      </svg>
      <div style="display:grid;gap:6px;font-size:0.84rem;">
        ${parts
          .map(
            (p) => `
          <div style="display:flex;align-items:center;gap:8px;">
            <span style="width:10px;height:10px;border-radius:3px;background:${p.color};display:inline-block;"></span>
            <strong style="min-width:96px;">${p.label}</strong>
            <span style="color:var(--text-muted);">${p.val} (${Math.round((p.val / sum) * 100)}%)</span>
          </div>
        `
          )
          .join('')}
      </div>
    </div>
  `;
}
