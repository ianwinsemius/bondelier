/* Bondelier — US Treasury yield curve visualiser. No build step; ECharts from CDN. */
(() => {
  'use strict';

  // ---------- constants ----------
  const MAT = { '1M': 1 / 12, '1.5M': 1.5 / 12, '2M': 2 / 12, '3M': 0.25, '4M': 4 / 12, '6M': 0.5,
    '1Y': 1, '2Y': 2, '3Y': 3, '5Y': 5, '7Y': 7, '10Y': 10, '20Y': 20, '30Y': 30 };
  const DAY = 86400000;
  const RANGES = ['1M', '3M', '6M', 'YTD', '1Y', '2Y', '5Y', '10Y', '20Y', 'Max'];
  const DEFAULT_SERIES = ['10Y-2Y'];
  const DEFAULT_RANGE = '10Y';
  const MAX_SERIES = 8;
  const IND_ORDER = ['EFFR', 'SOFR', 'REAL10', 'BE10', 'BE5Y5Y', 'TP10'];
  // Fixed colour slots for curve comparisons (colour follows the entity).
  const CMP = {
    '1W': { label: '1 week earlier', slot: 3, back: d => d - 7 * DAY },
    '1M': { label: '1 month earlier', slot: 2, back: d => addMonths(d, -1) },
    '1Y': { label: '1 year earlier', slot: 7, back: d => addMonths(d, -12) },
    custom: { label: 'Custom', slot: 5 },
  };

  // ---------- state ----------
  let T = null;          // treasury json
  let F = null;          // indicators json
  let MS = [];           // treasury dates as epoch ms
  let COL = {};          // tenor -> column index
  let X_MIN = 0, X_MAX = 0;
  let REC = [];          // [[startMs, endMs], ...]
  const charts = {};
  const state = {
    series: [],          // [{key, slot}]
    range: DEFAULT_RANGE,
    zoom: { start: 0, end: 100 },
    rec: true,
    curveIdx: 0,
    cmp: { '1W': false, '1M': true, '1Y': true, custom: false },
    cmpCustom: null,
    axis: 'even',
    frames: [],
    frame: 0,
    playing: false,
    timer: null,
  };

  // ---------- helpers ----------
  const $ = s => document.querySelector(s);
  const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const slotColor = s => css(`--series-${s}`);
  const isoToMs = iso => Date.parse(iso + 'T00:00:00Z');
  const msToIso = ms => new Date(ms).toISOString().slice(0, 10);
  const fmtDate = (ms, opts) => new Date(ms).toLocaleDateString('en-US',
    Object.assign({ timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' }, opts || {}));
  function addMonths(ms, n) {
    const d = new Date(ms);
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + n);
    const dim = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, dim));
    return d.getTime();
  }
  // Last index with MS[i] <= t (or 0).
  function idxOnOrBefore(t, arr = MS) {
    let lo = 0, hi = arr.length - 1, ans = 0;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (arr[m] <= t) { ans = m; lo = m + 1; } else hi = m - 1;
    }
    return ans;
  }
  function idxOnOrAfter(t) {
    const i = idxOnOrBefore(t);
    return MS[i] >= t ? i : Math.min(i + 1, MS.length - 1);
  }
  const val = (i, tenor) => T.values[i][COL[tenor]];
  const signed = (v, d = 0) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d);
  const bp = v => signed(v * 100, 0) + ' bp';
  const pct = v => v.toFixed(2) + '%';

  function parseKey(key) {
    const [a, b] = key.split('-');
    return { a, b: b || null };
  }
  function keyLabel(key) {
    const { a, b } = parseKey(key);
    return b ? `${a} − ${b}` : `${a} yield`;
  }
  function valueAt(i, key) {
    const { a, b } = parseKey(key);
    const va = val(i, a);
    if (va == null) return null;
    if (!b) return va;
    const vb = val(i, b);
    return vb == null ? null : +(va - vb).toFixed(4);
  }
  // Latest value at or before index i that is non-null (walk back a few days for missing tenors).
  function valueNear(i, key) {
    for (let k = i; k >= Math.max(0, i - 5); k--) {
      const v = valueAt(k, key);
      if (v != null) return v;
    }
    return null;
  }

  function baseText() {
    return { color: css('--text-secondary'), fontFamily: getComputedStyle(document.body).fontFamily, fontSize: 12 };
  }
  function tooltipStyle() {
    return {
      backgroundColor: css('--surface-1'),
      borderColor: css('--border'),
      borderWidth: 1,
      padding: [8, 10],
      textStyle: { color: css('--text-primary'), fontSize: 12 },
      extraCssText: 'box-shadow: 0 4px 16px rgba(0,0,0,.12); border-radius: 8px;',
    };
  }
  const marker = c => `<span style="display:inline-block;width:10px;height:3px;border-radius:2px;background:${c};vertical-align:middle;margin-right:6px"></span>`;

  // ---------- URL state ----------
  function readHash() {
    const h = new URLSearchParams(location.hash.slice(1));
    const s = h.get('s');
    const keys = (s ? s.split(',') : DEFAULT_SERIES).filter(validKey).slice(0, MAX_SERIES);
    state.series = [];
    (keys.length ? keys : DEFAULT_SERIES).forEach(addSeriesKey);
    if (RANGES.includes(h.get('r'))) state.range = h.get('r');
    if (h.get('d')) state.curveIdx = idxOnOrBefore(isoToMs(h.get('d')));
    if (['even', 'log', 'linear'].includes(h.get('x'))) state.axis = h.get('x');
    state.hashPlay = h.get('pf') && h.get('pt')
      ? { from: h.get('pf'), to: h.get('pt'), step: h.get('ps') || 'day', auto: h.get('play') === '1' }
      : null;
  }
  let hashTimer = null;
  function writeHash() {
    clearTimeout(hashTimer);
    hashTimer = setTimeout(() => {
      const h = new URLSearchParams();
      h.set('s', state.series.map(s => s.key).join(','));
      if (state.range !== 'custom') h.set('r', state.range);
      h.set('d', T.dates[state.curveIdx]);
      if (state.axis !== 'even') h.set('x', state.axis);
      if (state.frames.length) {
        h.set('pf', $('#play-from').value);
        h.set('pt', $('#play-to').value);
        h.set('ps', $('#play-step').value);
      }
      history.replaceState(null, '', '#' + h.toString().replace(/%2C/g, ','));
    }, 250);
  }
  function validKey(k) {
    const { a, b } = parseKey(k);
    return a in COL && (b == null || (b in COL && b !== a));
  }

  // ---------- load ----------
  async function load() {
    const [t, f] = await Promise.all([
      fetch('data/treasury.json', { cache: 'no-cache' }).then(r => r.json()),
      fetch('data/indicators.json', { cache: 'no-cache' }).then(r => r.json()).catch(() => ({ series: {} })),
    ]);
    T = t; F = f;
    MS = T.dates.map(isoToMs);
    T.tenors.forEach((k, i) => { COL[k] = i; });
    X_MIN = MS[0];
    X_MAX = MS[MS.length - 1];
    state.curveIdx = MS.length - 1;
    REC = recessionPeriods();
  }

  function recessionPeriods() {
    const periods = (F.recessions && F.recessions.periods) || [];
    return periods.map(([a, b]) => [isoToMs(a), isoToMs(b) + DAY]).filter(p => p[1] >= X_MIN);
  }

  // ---------- KPI tiles ----------
  function renderKpis() {
    const last = MS.length - 1;
    const i1m = idxOnOrBefore(addMonths(MS[last], -1));
    const i1y = idxOnOrBefore(addMonths(MS[last], -12));
    const tiles = [];

    const s = valueNear(last, '10Y-2Y');
    const streak = inversionStreak('10Y-2Y');
    tiles.push(`
      <div class="kpi hero">
        <div class="label">2s10s spread (10Y − 2Y)</div>
        <div class="value">${bp(s)}</div>
        <div class="delta">${bp(s - valueNear(i1m, '10Y-2Y'))} vs 1 month ago · ${bp(s - valueNear(i1y, '10Y-2Y'))} vs 1 year ago</div>
        <div class="status">${streak}</div>
      </div>`);

    const s3 = valueNear(last, '10Y-3M');
    tiles.push(kpi('3m10y spread', bp(s3), `${bp(s3 - valueNear(i1m, '10Y-3M'))} 1M`));
    for (const t of ['2Y', '10Y', '30Y']) {
      const v = valueNear(last, t);
      tiles.push(kpi(`${t} yield`, pct(v), `${bp(v - valueNear(i1m, t))} 1M`));
    }
    const ff = F.series && F.series.EFFR;
    if (ff && ff.values.length) {
      const v = ff.values[ff.values.length - 1];
      const j = idxOnOrBefore(addMonths(isoToMs(ff.dates[ff.dates.length - 1]), -1), ff.dates.map(isoToMs));
      tiles.push(kpi('Fed funds (effective)', pct(v), `${bp(v - ff.values[j])} 1M`));
    }
    $('#kpis').innerHTML = tiles.join('');
  }
  function kpi(label, value, delta) {
    return `<div class="kpi"><div class="label">${label}</div><div class="value">${value}</div><div class="delta">${delta}</div></div>`;
  }
  function inversionStreak(key) {
    let i = MS.length - 1;
    while (i > 0 && valueAt(i, key) == null) i--;
    const neg = valueAt(i, key) < 0;
    let j = i;
    while (j > 0) {
      const v = valueAt(j - 1, key);
      if (v != null && (v < 0) !== neg) break;
      j--;
    }
    const since = MS[j];
    const days = Math.round((MS[i] - since) / DAY);
    // Length of the previous regime, ignoring brief (<= 10 trading-day) flips back.
    let k = j - 1, run = 0, start = j - 1;
    while (k > 0) {
      const v = valueAt(k - 1, key);
      if (v != null) {
        if ((v < 0) === neg) { if (++run > 10) break; }
        else { run = 0; start = k - 1; }
      }
      k--;
    }
    const prevDays = j > 0 ? Math.round((MS[j - 1] - MS[start]) / DAY) : 0;
    const icon = neg
      ? '<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2 1 21h22L12 2zm1 15h-2v-2h2v2zm0-4h-2V9h2v4z"/></svg>'
      : '<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>';
    return neg
      ? `${icon} Inverted since ${fmtDate(since)} (${days.toLocaleString()} days)`
      : `${icon} Positive since ${fmtDate(since)}${prevDays ? ` · ended a ${prevDays.toLocaleString()}-day inversion` : ''}`;
  }

  // ---------- history chart ----------
  function addSeriesKey(key) {
    if (state.series.some(s => s.key === key) || state.series.length >= MAX_SERIES) return false;
    const used = new Set(state.series.map(s => s.slot));
    let slot = 1;
    while (used.has(slot)) slot++;
    state.series.push({ key, slot });
    return true;
  }
  const allSpreads = () => state.series.length > 0 && state.series.every(s => parseKey(s.key).b);

  function seriesData(key, scale) {
    const out = [];
    for (let i = 0; i < MS.length; i++) {
      const v = valueAt(i, key);
      if (v != null) out.push([MS[i], +(v * scale).toFixed(2)]);
    }
    return out;
  }

  function recMarkArea() {
    if (!state.rec || !REC.length) return undefined;
    return {
      silent: true,
      itemStyle: { color: css('--rec') },
      data: REC.map(([a, b]) => [{ xAxis: a }, { xAxis: b }]),
    };
  }

  function renderHistory() {
    const bpMode = allSpreads();
    const scale = bpMode ? 100 : 1;
    const unit = bpMode ? ' bp' : '%';
    const fmtV = (v, isSpread) => {
      if (v == null) return '—';
      if (bpMode) return signed(v, 0) + ' bp';
      return isSpread ? `${signed(v, 2)}% <span style="opacity:.6">(${signed(v * 100, 0)} bp)</span>` : v.toFixed(2) + '%';
    };
    const anySpread = state.series.some(s => parseKey(s.key).b);
    const fewLabels = state.series.length <= 4;

    const series = state.series.map((s, n) => ({
      id: s.key,
      name: keyLabel(s.key),
      type: 'line',
      data: seriesData(s.key, scale),
      showSymbol: false,
      sampling: 'lttb',
      lineStyle: { width: 2, color: slotColor(s.slot) },
      itemStyle: { color: slotColor(s.slot) },
      emphasis: { disabled: true },
      endLabel: fewLabels ? { show: true, formatter: p => keyLabel(s.key), color: css('--text-secondary'), fontSize: 12 } : undefined,
      markArea: n === 0 ? recMarkArea() : undefined,
      markLine: n === 0 && anySpread ? {
        silent: true, symbol: 'none', label: { show: false },
        lineStyle: { color: css('--text-secondary'), type: 'solid', width: 1, opacity: 0.6 },
        data: [{ yAxis: 0 }],
      } : undefined,
    }));

    const opt = {
      animation: false,
      textStyle: baseText(),
      grid: { left: 8, right: fewLabels ? 80 : 20, top: 16, bottom: 64, containLabel: true },
      tooltip: Object.assign(tooltipStyle(), {
        trigger: 'axis',
        axisPointer: { type: 'line', lineStyle: { color: css('--axis') } },
        formatter: ps => {
          if (!ps.length) return '';
          let h = `<div style="font-weight:600;margin-bottom:4px">${fmtDate(ps[0].value[0], { weekday: 'short' })}</div>`;
          ps.forEach(p => {
            const s = state.series.find(x => x.key === p.seriesId);
            h += `<div>${marker(p.color)}${p.seriesName}: <b>${fmtV(p.value[1], s && parseKey(s.key).b)}</b></div>`;
          });
          return h;
        },
      }),
      xAxis: {
        type: 'time', min: X_MIN, max: X_MAX,
        axisLine: { lineStyle: { color: css('--axis') } },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { color: css('--text-secondary'), hideOverlap: true },
      },
      yAxis: {
        type: 'value', scale: true,
        axisLabel: { color: css('--text-secondary'), formatter: v => (bpMode ? v.toFixed(0) : v.toFixed(v % 1 ? 1 : 0)) + unit },
        splitLine: { lineStyle: { color: css('--grid') } },
      },
      dataZoom: [
        { type: 'inside', start: state.zoom.start, end: state.zoom.end, zoomOnMouseWheel: 'ctrl', moveOnMouseMove: true },
        {
          type: 'slider', start: state.zoom.start, end: state.zoom.end, height: 26, bottom: 12,
          borderColor: css('--border'), backgroundColor: css('--surface-2'),
          fillerColor: 'rgba(37,125,224,0.12)',
          dataBackground: { lineStyle: { color: css('--axis') }, areaStyle: { color: css('--grid') } },
          selectedDataBackground: { lineStyle: { color: css('--series-1') }, areaStyle: { color: 'rgba(37,125,224,0.10)' } },
          handleStyle: { color: css('--surface-1'), borderColor: css('--axis') },
          moveHandleStyle: { color: css('--axis') },
          textStyle: { color: css('--text-secondary') },
          labelFormatter: v => fmtDate(v),
          brushSelect: false,
        },
      ],
      series,
    };
    charts.history.setOption(opt, { notMerge: true });

    const note = bpMode ? 'All series are spreads, so values are in basis points (1 bp = 0.01%).' : 'Values in percent; spreads also shown in basis points in the tooltip.';
    $('#history-note').textContent = `${note} Shaded bands are NBER recessions. Click any date to load its yield curve below. Hold Ctrl/⌘ and scroll to zoom.`;
    renderChips();
  }

  function renderChips() {
    const wrap = $('#series-chips');
    wrap.innerHTML = '';
    state.series.forEach(s => {
      const el = document.createElement('span');
      el.className = 'chip';
      el.innerHTML = `<span class="sw" style="background:${slotColor(s.slot)}"></span>${keyLabel(s.key)}`;
      if (state.series.length > 1) {
        const b = document.createElement('button');
        b.type = 'button';
        b.setAttribute('aria-label', `Remove ${keyLabel(s.key)}`);
        b.textContent = '×';
        b.onclick = () => {
          state.series = state.series.filter(x => x.key !== s.key);
          renderHistory(); writeHash();
        };
        el.appendChild(b);
      }
      wrap.appendChild(el);
    });
  }

  function rangeToZoom(r) {
    const end = X_MAX;
    let start;
    switch (r) {
      case '1M': start = addMonths(end, -1); break;
      case '3M': start = addMonths(end, -3); break;
      case '6M': start = addMonths(end, -6); break;
      case 'YTD': start = Date.UTC(new Date(end).getUTCFullYear(), 0, 1); break;
      case '1Y': start = addMonths(end, -12); break;
      case '2Y': start = addMonths(end, -24); break;
      case '5Y': start = addMonths(end, -60); break;
      case '10Y': start = addMonths(end, -120); break;
      case '20Y': start = addMonths(end, -240); break;
      default: start = X_MIN;
    }
    return { start: Math.max(0, (start - X_MIN) / (X_MAX - X_MIN) * 100), end: 100 };
  }

  function renderRangeButtons() {
    const wrap = $('#range-buttons');
    wrap.innerHTML = RANGES.map(r => `<button type="button" data-r="${r}" class="${r === state.range ? 'on' : ''}">${r}</button>`).join('');
    wrap.onclick = e => {
      const r = e.target.dataset && e.target.dataset.r;
      if (!r) return;
      setRange(r);
    };
  }
  let applyingRange = false;
  function setRange(r) {
    state.range = r;
    state.zoom = rangeToZoom(r);
    applyingRange = true;
    charts.history.dispatchAction({ type: 'dataZoom', start: state.zoom.start, end: state.zoom.end });
    applyingRange = false;
    syncIndicatorZoom();
    [...document.querySelectorAll('#range-buttons button')].forEach(b => b.classList.toggle('on', b.dataset.r === r));
    writeHash();
  }

  function onHistoryZoom() {
    const dz = charts.history.getOption().dataZoom[0];
    state.zoom = { start: dz.start, end: dz.end };
    if (!applyingRange) {
      state.range = 'custom';
      [...document.querySelectorAll('#range-buttons button')].forEach(b => b.classList.remove('on'));
      writeHash();
    }
    syncIndicatorZoom();
  }

  function setupAdder() {
    const opts = T.tenors.map(t => `<option value="${t}">${t}</option>`).join('');
    $('#add-a').innerHTML = opts;
    $('#add-b').innerHTML = opts;
    $('#add-a').value = '30Y';
    $('#add-b').value = '10Y';
    const sync = () => {
      const sp = $('#add-kind').value === 'spread';
      $('#add-b').hidden = !sp;
      $('#add-minus').hidden = !sp;
    };
    $('#add-kind').onchange = sync;
    sync();
    $('#series-adder').onsubmit = e => {
      e.preventDefault();
      const a = $('#add-a').value, b = $('#add-b').value;
      const key = $('#add-kind').value === 'spread' ? `${a}-${b}` : a;
      if (!validKey(key)) return;
      if (state.series.length >= MAX_SERIES) { alert(`Up to ${MAX_SERIES} series at once — remove one first.`); return; }
      addSeriesKey(key);
      renderHistory(); writeHash();
    };
    $('#presets').onchange = e => {
      const v = e.target.value;
      if (!v) return;
      state.series = [];
      v.split(',').forEach(addSeriesKey);
      e.target.value = '';
      renderHistory(); writeHash();
    };
    $('#show-rec').onchange = e => {
      state.rec = e.target.checked;
      renderHistory(); renderIndicators();
    };
  }

  // ---------- yield curve ----------
  let lastAxis = null;
  const xFor = tenor => state.axis === 'log' ? Math.log10(MAT[tenor]) : MAT[tenor];

  function curveData(i) {
    return T.tenors.map(t => {
      const v = val(i, t);
      if (state.axis === 'even') return v;
      return v == null ? null : [xFor(t), v];
    }).filter(v => state.axis === 'even' || v != null);
  }

  function cmpIndices() {
    const out = [];
    const cur = MS[state.curveIdx];
    for (const k of ['1Y', '1M', '1W']) {
      if (!state.cmp[k]) continue;
      const t = CMP[k].back(cur);
      if (t < X_MIN) continue;
      out.push({ k, idx: idxOnOrBefore(t), slot: CMP[k].slot, label: CMP[k].label });
    }
    if (state.cmp.custom && state.cmpCustom != null) {
      out.push({ k: 'custom', idx: state.cmpCustom, slot: CMP.custom.slot, label: fmtDate(MS[state.cmpCustom]) });
    }
    return out;
  }

  function renderCurve(animMs) {
    const i = state.curveIdx;
    const series = [];
    const text = css('--text-secondary');

    // Trail of previous frames while playing / scrubbing.
    const inFrames = state.frames.length && state.frames[state.frame] === i;
    if ($('#play-trail').checked && inFrames) {
      const N = 10;
      for (let k = 1; k <= N; k++) {
        const f = state.frame - k;
        series.push({
          id: `trail-${k}`, type: 'line', silent: true, showSymbol: false, connectNulls: true,
          data: f >= 0 ? curveData(state.frames[f]) : [],
          lineStyle: { width: 1.5, color: slotColor(1), opacity: 0.38 * (1 - (k - 1) / N) },
          z: 1, tooltip: { show: false },
        });
      }
    }
    if (inFrames && state.frame > 0) {
      const f0 = state.frames[0];
      series.push({
        id: 'start', name: `Start (${fmtDate(MS[f0])})`, type: 'line', showSymbol: false, connectNulls: true,
        data: curveData(f0), z: 2,
        lineStyle: { width: 1.5, type: 'dashed', color: text },
        itemStyle: { color: text },
      });
    }
    if (!inFrames || !state.playing) {
      cmpIndices().forEach(c => {
        series.push({
          id: `cmp-${c.k}`, name: `${c.label} (${fmtDate(MS[c.idx])})`, type: 'line', connectNulls: true,
          data: curveData(c.idx), z: 3, symbol: 'circle', symbolSize: 5, showSymbol: true,
          lineStyle: { width: 1.5, color: slotColor(c.slot) },
          itemStyle: { color: slotColor(c.slot), borderColor: css('--surface-1'), borderWidth: 1 },
        });
      });
    }
    series.push({
      id: 'main', name: fmtDate(MS[i]), type: 'line', connectNulls: true,
      data: curveData(i), z: 5, symbol: 'circle', symbolSize: 8, showSymbol: true,
      lineStyle: { width: 2.5, color: slotColor(1) },
      itemStyle: { color: slotColor(1), borderColor: css('--surface-1'), borderWidth: 2 },
    });

    // y-range: stable during playback (covers all frames), otherwise fit visible curves.
    let lo = Infinity, hi = -Infinity;
    const scan = idx => T.values[idx].forEach(v => { if (v != null) { lo = Math.min(lo, v); hi = Math.max(hi, v); } });
    if (inFrames) state.frames.forEach(scan);
    series.forEach(s => (s.data || []).forEach(d => {
      const v = Array.isArray(d) ? d[1] : d;
      if (v != null) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    }));
    const pad = Math.max(0.15, (hi - lo) * 0.08);
    const yStep = hi - lo > 3 ? 1 : 0.5;
    const yMin = Math.floor((lo - pad) / yStep) * yStep;
    const yMax = Math.ceil((hi + pad) / yStep) * yStep;

    const s210 = valueNear(i, '10Y-2Y');
    const s310 = valueNear(i, '10Y-3M');
    const sub = [s210 != null ? `2s10s ${bp(s210)}` : null, s310 != null ? `3m10y ${bp(s310)}` : null].filter(Boolean).join('   ·   ');

    const labelTenors = state.axis === 'log'
      ? ['1M', '3M', '6M', '1Y', '2Y', '3Y', '5Y', '7Y', '10Y', '20Y', '30Y']
      : ['1Y', '2Y', '3Y', '5Y', '7Y', '10Y', '20Y', '30Y'];
    const tenorAt = x => {
      let best = null, bd = Infinity;
      for (const t of T.tenors) { const d = Math.abs(xFor(t) - x); if (d < bd) { bd = d; best = t; } }
      return best;
    };

    const xAxis = state.axis === 'even'
      ? { type: 'category', data: T.tenors, boundaryGap: false }
      : {
        type: 'value',
        min: state.axis === 'log' ? Math.log10(1 / 12) - 0.03 : 0,
        max: state.axis === 'log' ? Math.log10(30) + 0.03 : 30.5,
        axisLabel: { customValues: labelTenors.map(xFor), formatter: v => tenorAt(v) },
        axisTick: { customValues: labelTenors.map(xFor) },
        splitLine: { show: false },
      };
    Object.assign(xAxis, {
      name: 'Maturity', nameLocation: 'middle', nameGap: 28, nameTextStyle: { color: text },
      axisLine: { lineStyle: { color: css('--axis') } },
    });
    xAxis.axisLabel = Object.assign({ color: text }, xAxis.axisLabel || {});
    xAxis.axisTick = Object.assign({ show: state.axis !== 'even' }, xAxis.axisTick || {});

    const anim = animMs != null ? animMs : 350;
    const opt = {
      animation: true,
      animationDurationUpdate: anim,
      animationEasingUpdate: animMs != null ? 'linear' : 'cubicOut',
      textStyle: baseText(),
      title: {
        text: fmtDate(MS[i], { weekday: 'short' }),
        subtext: sub,
        left: 4, top: 0,
        textStyle: { color: css('--text-primary'), fontSize: 18, fontWeight: 600 },
        subtextStyle: { color: text, fontSize: 13 },
      },
      legend: {
        top: 4, right: 4, icon: 'roundRect', itemWidth: 12, itemHeight: 3,
        textStyle: { color: text, fontSize: 12 },
        data: series.filter(s => s.name).map(s => s.name),
      },
      grid: { left: 8, right: 16, top: 64, bottom: 36, containLabel: true },
      tooltip: Object.assign(tooltipStyle(), {
        trigger: 'axis',
        axisPointer: { type: 'line', lineStyle: { color: css('--axis') } },
        formatter: ps => {
          ps = ps.filter(p => p.seriesName && !String(p.seriesId).startsWith('trail'));
          if (!ps.length) return '';
          const head = state.axis === 'even' ? ps[0].name : tenorAt(ps[0].value[0]);
          let h = `<div style="font-weight:600;margin-bottom:4px">${head} Treasury</div>`;
          const main = ps.find(p => p.seriesId === 'main');
          const mv = main ? (Array.isArray(main.value) ? main.value[1] : main.value) : null;
          ps.slice().reverse().forEach(p => {
            const v = Array.isArray(p.value) ? p.value[1] : p.value;
            if (v == null) return;
            const d = p.seriesId !== 'main' && mv != null ? ` <span style="opacity:.65">(${signed((mv - v) * 100)} bp since)</span>` : '';
            h += `<div>${marker(p.color)}${p.seriesName}: <b>${v.toFixed(2)}%</b>${d}</div>`;
          });
          return h;
        },
      }),
      xAxis,
      yAxis: {
        type: 'value', min: yMin, max: yMax, interval: yStep,
        axisLine: { show: false },
        axisLabel: { color: text, formatter: v => v.toFixed(v % 1 ? 2 : 0) + '%' },
        splitLine: { lineStyle: { color: css('--grid') } },
      },
      series,
    };
    const axisChanged = lastAxis !== state.axis;
    lastAxis = state.axis;
    charts.curve.setOption(opt, axisChanged ? { notMerge: true } : { replaceMerge: ['series'] });

    $('#curve-date').value = T.dates[i];
    renderChanges();
  }

  function renderChanges() {
    const i = state.curveIdx;
    const cur = MS[i];
    const cols = [
      ['1D', Math.max(0, i - 1)],
      ['1W', idxOnOrBefore(cur - 7 * DAY)],
      ['1M', idxOnOrBefore(addMonths(cur, -1))],
      ['YTD', idxOnOrBefore(Date.UTC(new Date(cur).getUTCFullYear(), 0, 1) - DAY)],
      ['1Y', idxOnOrBefore(addMonths(cur, -12))],
    ];
    const rows = T.tenors.filter(t => val(i, t) != null).map(t => ({ label: t, key: t, isYield: true }));
    rows.push({ label: '2s10s', key: '10Y-2Y' }, { label: '3m10y', key: '10Y-3M' }, { label: '5s30s', key: '30Y-5Y' });

    const diffs = rows.map(r => cols.map(([, j]) => {
      const a = valueAt(i, r.key), b = valueAt(j, r.key);
      return a == null || b == null || j === i ? null : (a - b) * 100;
    }));
    const colMax = cols.map((_, c) => Math.max(10, ...diffs.map(d => Math.abs(d[c] || 0))));

    let h = '<thead><tr><th scope="col">Tenor</th><th scope="col">Level</th>' + cols.map(c => `<th scope="col">${c[0]}</th>`).join('') + '</tr></thead><tbody>';
    rows.forEach((r, ri) => {
      const v = valueAt(i, r.key);
      const lvl = v == null ? '—' : r.isYield ? v.toFixed(2) + '%' : signed(v * 100);
      const sepStyle = r.label === '2s10s' ? ' style="border-top:8px solid transparent"' : '';
      h += `<tr${sepStyle}><td class="tenor">${r.label}</td><td>${lvl}</td>`;
      diffs[ri].forEach((d, c) => {
        if (d == null) { h += '<td class="empty">—</td>'; return; }
        const intensity = Math.round(Math.min(1, Math.abs(d) / colMax[c]) * 50);
        const col = d > 0 ? 'var(--up)' : 'var(--down)';
        const bg = Math.abs(d) < 0.5 ? 'var(--surface-2)' : `color-mix(in srgb, ${col} ${intensity}%, var(--surface-1))`;
        h += `<td style="background:${bg}">${signed(d)}</td>`;
      });
      h += '</tr>';
    });
    $('#changes-table').innerHTML = h + '</tbody>';
    $('#changes-date').textContent = `to ${fmtDate(cur)}`;
  }

  // ---------- playback ----------
  function buildFrames() {
    const from = isoToMs($('#play-from').value);
    const to = isoToMs($('#play-to').value);
    const step = $('#play-step').value;
    if (!(from <= to)) { state.frames = []; return; }
    const a = idxOnOrAfter(from), b = idxOnOrBefore(to);
    const frames = [];
    const bucket = ms => {
      const d = new Date(ms);
      if (step === 'month') return d.getUTCFullYear() * 12 + d.getUTCMonth();
      if (step === 'week') return Math.floor((ms / DAY + 3) / 7); // Monday-based weeks
      return ms;
    };
    for (let k = a; k <= b; k++) {
      // keep last trading day of each bucket, plus the very first day
      if (k === a || k === b || bucket(MS[k]) !== bucket(MS[k + 1])) frames.push(k);
    }
    state.frames = [...new Set(frames)];
    const sc = $('#scrub');
    sc.max = Math.max(0, state.frames.length - 1);
    const pos = state.frames.indexOf(state.curveIdx);
    state.frame = pos >= 0 ? pos : 0;
    sc.value = state.frame;
    updateFrameLabel();
  }
  function updateFrameLabel() {
    $('#frame-label').textContent = state.frames.length ? `${state.frame + 1} / ${state.frames.length}` : 'no dates';
  }
  const frameMs = () => 260 / parseFloat($('#play-speed').value);

  function showFrame(f, animate) {
    state.frame = f;
    state.curveIdx = state.frames[f];
    $('#scrub').value = f;
    updateFrameLabel();
    renderCurve(animate ? frameMs() * 0.9 : 120);
  }
  function play() {
    if (!state.frames.length) buildFrames();
    if (!state.frames.length) return;
    if (state.frame >= state.frames.length - 1) state.frame = 0;
    state.playing = true;
    setPlayUi();
    showFrame(state.frame, false);
    const tick = () => {
      if (!state.playing) return;
      if (state.frame >= state.frames.length - 1) { pause(); return; }
      showFrame(state.frame + 1, true);
      state.timer = setTimeout(tick, frameMs());
    };
    state.timer = setTimeout(tick, frameMs() * 2);
  }
  function pause() {
    state.playing = false;
    clearTimeout(state.timer);
    setPlayUi();
    renderCurve();
    writeHash();
  }
  function setPlayUi() {
    $('#play-label').textContent = state.playing ? 'Pause' : 'Play';
    $('#play-btn').setAttribute('aria-label', state.playing ? 'Pause' : 'Play');
    $('#play-icon').setAttribute('d', state.playing ? 'M6 4h4v16H6zM14 4h4v16h-4z' : 'M7 4v16l13-8z');
  }

  function setPlayPeriod(fromMs, toMs, step) {
    $('#play-from').value = msToIso(Math.max(X_MIN, fromMs));
    $('#play-to').value = msToIso(Math.min(X_MAX, toMs));
    $('#play-step').value = step;
    if (state.playing) pause();
    buildFrames();
  }

  function setupCurveControls() {
    const di = $('#curve-date');
    di.min = T.dates[0]; di.max = T.dates[T.dates.length - 1];
    ['#play-from', '#play-to', '#cmp-custom'].forEach(s => { $(s).min = di.min; $(s).max = di.max; });

    di.onchange = () => {
      if (!di.value) return;
      if (state.playing) pause();
      state.curveIdx = idxOnOrBefore(isoToMs(di.value));
      const pos = state.frames.indexOf(state.curveIdx);
      if (pos >= 0) { state.frame = pos; $('#scrub').value = pos; updateFrameLabel(); }
      renderCurve(); writeHash();
    };
    document.querySelectorAll('[data-cmp]').forEach(cb => {
      cb.onchange = () => { state.cmp[cb.dataset.cmp] = cb.checked; renderCurve(); };
    });
    const cc = $('#cmp-custom');
    cc.value = '2022-12-30';
    state.cmpCustom = idxOnOrBefore(isoToMs(cc.value));
    $('#cmp-custom-on').onchange = e => { state.cmp.custom = e.target.checked; renderCurve(); };
    cc.onchange = () => {
      if (!cc.value) return;
      state.cmpCustom = idxOnOrBefore(isoToMs(cc.value));
      state.cmp.custom = true; $('#cmp-custom-on').checked = true;
      renderCurve();
    };

    document.querySelectorAll('#axis-mode button').forEach(b => {
      b.classList.toggle('on', b.dataset.mode === state.axis);
      b.onclick = () => {
        state.axis = b.dataset.mode;
        document.querySelectorAll('#axis-mode button').forEach(x => x.classList.toggle('on', x === b));
        renderCurve(); writeHash();
      };
    });

    // Default playback period: previous calendar month.
    const last = new Date(X_MAX);
    const pmStart = Date.UTC(last.getUTCFullYear(), last.getUTCMonth() - 1, 1);
    const pmEnd = Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), 0);
    $('#play-from').value = state.hashPlay ? state.hashPlay.from : msToIso(pmStart);
    $('#play-to').value = state.hashPlay ? state.hashPlay.to : msToIso(pmEnd);
    if (state.hashPlay && ['day', 'week', 'month'].includes(state.hashPlay.step)) $('#play-step').value = state.hashPlay.step;
    buildFrames();

    $('#play-btn').onclick = () => (state.playing ? pause() : play());
    ['#play-from', '#play-to', '#play-step'].forEach(s => { $(s).onchange = () => { if (state.playing) pause(); buildFrames(); writeHash(); }; });
    $('#play-trail').onchange = () => renderCurve();
    $('#scrub').oninput = e => {
      if (!state.frames.length) return;
      if (state.playing) { state.playing = false; clearTimeout(state.timer); setPlayUi(); }
      showFrame(+e.target.value, false);
      writeHash();
    };
    $('#play-presets').onchange = e => {
      const v = e.target.value;
      e.target.value = '';
      if (!v) return;
      if (v === 'lastmonth') setPlayPeriod(pmStart, pmEnd, 'day');
      if (v === '3m') setPlayPeriod(addMonths(X_MAX, -3), X_MAX, 'day');
      if (v === '1y') setPlayPeriod(addMonths(X_MAX, -12), X_MAX, 'week');
      if (v === '5y') setPlayPeriod(addMonths(X_MAX, -60), X_MAX, 'month');
      if (v === '2022') setPlayPeriod(Date.UTC(2021, 11, 1), Date.UTC(2023, 9, 31), 'week');
      if (v === '2007') setPlayPeriod(Date.UTC(2007, 0, 1), Date.UTC(2009, 11, 31), 'week');
      play();
    };

    // Keyboard: space toggles play, arrows step frames when the curve card is focused/hovered.
    document.addEventListener('keydown', e => {
      if (!$('#curve').matches(':hover') && !$('#curve').contains(document.activeElement)) return;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName) && document.activeElement.type !== 'range') return;
      if (e.key === ' ') { e.preventDefault(); state.playing ? pause() : play(); }
      if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && state.frames.length) {
        e.preventDefault();
        const f = Math.max(0, Math.min(state.frames.length - 1, state.frame + (e.key === 'ArrowRight' ? 1 : -1)));
        if (state.playing) { state.playing = false; clearTimeout(state.timer); setPlayUi(); }
        showFrame(f, false);
      }
    });
  }

  // ---------- indicators ----------
  function setupIndicators() {
    const grid = $('#ind-grid');
    grid.innerHTML = '';
    IND_ORDER.filter(id => F.series && F.series[id] && F.series[id].values.length).forEach(id => {
      const s = F.series[id];
      const el = document.createElement('div');
      el.className = 'ind';
      const n = s.values.length;
      const lastMs = isoToMs(s.dates[n - 1]);
      const j = idxOnOrBefore(addMonths(lastMs, -1), s.dates.map(isoToMs));
      const d1m = (s.values[n - 1] - s.values[j]) * 100;
      el.innerHTML = `
        <div class="ind-top"><div class="ind-title">${s.label}</div><div class="ind-val">${s.values[n - 1].toFixed(2)}%</div></div>
        <div class="ind-sub"><span>${s.desc}</span><span style="white-space:nowrap">${signed(d1m)} bp 1M</span></div>
        <div class="chart chart-sm" id="ind-${id}" role="img" aria-label="${s.label} over time"></div>
        <div class="ind-sub"><span>As of ${fmtDate(lastMs)}</span><span>${isoToMs(s.dates[0]) > X_MIN + 365 * DAY ? 'History from ' + s.dates[0].slice(0, 4) : ''} <a href="${s.source.url}" target="_blank" rel="noopener">${s.source.name}</a></span></div>`;
      grid.appendChild(el);
      charts['ind-' + id] = echarts.init(el.querySelector('.chart'), null, { renderer: 'canvas' });
    });
  }
  function renderIndicators() {
    IND_ORDER.forEach(id => {
      const c = charts['ind-' + id];
      if (!c) return;
      const s = F.series[id];
      const data = s.dates.map((d, k) => [isoToMs(d), s.values[k]]);
      c.setOption({
        animation: false,
        textStyle: baseText(),
        grid: { left: 4, right: 8, top: 10, bottom: 4, containLabel: true },
        tooltip: Object.assign(tooltipStyle(), {
          trigger: 'axis',
          axisPointer: { type: 'line', lineStyle: { color: css('--axis') } },
          formatter: ps => ps.length ? `<b>${fmtDate(ps[0].value[0])}</b><br>${s.label}: <b>${ps[0].value[1].toFixed(2)}%</b>` : '',
        }),
        xAxis: {
          type: 'time', min: X_MIN, max: X_MAX,
          axisLine: { lineStyle: { color: css('--axis') } }, axisTick: { show: false },
          axisLabel: { color: css('--text-secondary'), fontSize: 11, hideOverlap: true },
          splitLine: { show: false },
        },
        yAxis: {
          type: 'value', scale: true, splitNumber: 3,
          axisLabel: { color: css('--text-secondary'), fontSize: 11, formatter: v => v + '%' },
          splitLine: { lineStyle: { color: css('--grid') } },
        },
        dataZoom: [{ type: 'inside', start: state.zoom.start, end: state.zoom.end, disabled: true }],
        series: [{
          type: 'line', data, showSymbol: false, sampling: 'lttb', emphasis: { disabled: true },
          step: id === 'EFFR' ? 'end' : undefined,
          lineStyle: { width: 2, color: slotColor(1) }, itemStyle: { color: slotColor(1) },
          markArea: recMarkArea(),
        }],
      }, { notMerge: true });
    });
  }
  let indRaf = null;
  function syncIndicatorZoom() {
    cancelAnimationFrame(indRaf);
    indRaf = requestAnimationFrame(() => {
      IND_ORDER.forEach(id => {
        const c = charts['ind-' + id];
        if (c) c.setOption({ dataZoom: [{ start: state.zoom.start, end: state.zoom.end }] });
      });
    });
  }

  // ---------- theme ----------
  function setupTheme() {
    $('#theme-toggle').onclick = () => {
      const cur = document.documentElement.getAttribute('data-theme')
        || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
      const next = cur === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('bondelier-theme', next);
      renderAll();
    };
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', renderAll);
  }
  function renderAll() {
    renderKpis();
    renderHistory();
    renderCurve();
    renderIndicators();
  }

  // ---------- boot ----------
  async function boot() {
    try {
      await load();
    } catch (e) {
      $('#asof').textContent = 'Could not load data';
      console.error(e);
      return;
    }
    readHash();
    state.zoom = rangeToZoom(state.range);

    $('#asof').textContent = `Data through ${fmtDate(X_MAX, { weekday: 'short' })}`;
    $('#data-updated').textContent = `Last refreshed ${new Date(T.updated).toLocaleString()}.`;

    charts.history = echarts.init($('#history-chart'));
    charts.curve = echarts.init($('#curve-chart'));
    charts.history.on('datazoom', onHistoryZoom);
    // Click on the history chart jumps the curve view to that date.
    charts.history.getZr().on('click', e => {
      const p = charts.history.convertFromPixel({ gridIndex: 0 }, [e.offsetX, e.offsetY]);
      if (!p || !charts.history.containPixel({ gridIndex: 0 }, [e.offsetX, e.offsetY])) return;
      if (state.playing) pause();
      state.curveIdx = idxOnOrBefore(p[0]);
      renderCurve(); writeHash();
    });

    renderRangeButtons();
    setupAdder();
    setupCurveControls();
    setupIndicators();
    setupTheme();
    renderAll();
    if (state.hashPlay && state.hashPlay.auto) play();

    let rt = null;
    window.addEventListener('resize', () => {
      clearTimeout(rt);
      rt = setTimeout(() => Object.values(charts).forEach(c => c.resize()), 120);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
