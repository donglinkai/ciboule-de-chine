(function () {
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  const toastEl = document.getElementById('toast');
  const scheme = document.body.dataset.scheme || 'cn';
  const colors = {
    up: scheme === 'cn' ? '#f14c4c' : '#4ec9b0',
    down: scheme === 'cn' ? '#4ec9b0' : '#f14c4c',
    line: '#4ea3f0',
    avg: '#e5c07b',
    ma5: '#e5c07b',
    ma10: '#c678dd',
    ma20: '#61afef',
    grid: 'rgba(128,128,128,0.22)',
    muted: 'rgba(145,145,145,0.95)',
  };

  let toastTimer = null;
  let dragIndex = -1;
  let currentChart = 'trend';
  let chartData = null;
  let chartLoading = false;
  let hoverIndex = -1;
  let chipPeriod = '1y';

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function num(value) {
    return Number(value) || 0;
  }

  function showToast(message, undo) {
    toastEl.innerHTML = '<span>' + esc(message) + '</span>' +
      (undo ? '<button data-action="undo">撤销</button>' : '');
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.add('hidden');
    }, 5000);
  }

  function setChartStale(stale, source) {
    const el = document.getElementById('chart-stale');
    if (!el) { return; }
    const fallback = !!source && source !== '东方财富';
    const show = !!stale || fallback;
    el.classList.toggle('hidden', !show);
    if (show) {
      el.textContent = stale
        ? '缓存数据' + (source ? ' · ' + source : '')
        : '数据来源：' + source;
    }
  }

  function renderList(message) {
    const previousInput = document.getElementById('add-input');
    const preservedKeyword = previousInput ? previousInput.value : '';
    const rows = message.rows || [];
    const validRows = rows.filter(function (row) { return !row.failed; });
    const average = validRows.length
      ? validRows.reduce(function (sum, row) { return sum + num(row.changePercentValue); }, 0) / validRows.length
      : 0;
    const averageClass = average >= 0 ? 'up' : 'down';
    const averageText = (average >= 0 ? '+' : '') + average.toFixed(2) + '%';
    const body = rows.length
      ? rows.map(function (row, index) {
          const failed = !!row.failed;
          const cls = row.up ? 'up' : 'down';
          const changeCls = failed ? 'muted' : cls + (Math.abs(num(row.changePercentValue)) >= 3 ? ' strong' : '');
          const bar = Math.min(100, Math.abs(num(row.changePercentValue)) / 5 * 100).toFixed(1);
          const marketType = row.marketType || 'cn';
          const arrow = failed ? '' : (row.up ? '▲ ' : '▼ ');
          return '<tr draggable="true" class="quote-row' + (failed ? ' row-failed' : '') +
            '" data-index="' + row.index + '" data-key="' + esc(row.key) + '">' +
            '<td class="rank-col"><span class="drag-dot" aria-hidden="true">⠿</span>' +
            '<span class="rank">' + String(index + 1).padStart(2, '0') + '</span></td>' +
            '<td class="name-col"><div class="stock-name">' + esc(row.name) +
            (row.stale ? ' <span class="stale-tag">缓存</span>' : '') + '</div>' +
            '<div class="stock-sub"><span class="code">' + esc(row.code) + '</span>' +
            '<span class="market market-' + esc(marketType) + '">' + esc(row.market) + '</span>' +
            (failed ? '<span class="fail-tag">失败</span>' : '') + '</div></td>' +
            '<td class="num price-col">' + esc(row.price) + '</td>' +
            '<td class="num change-col ' + changeCls + '">' + esc(row.change) + '</td>' +
            '<td class="num"><span class="change-pill ' + changeCls +
            '" style="--bar:' + bar + '%">' + arrow + esc(row.changePercent) + '</span></td>' +
            '<td class="num action-col"><button class="row-action pin" data-action="pin" data-key="' + esc(row.key) +
            '" title="置顶自选" aria-label="置顶 ' + esc(row.name) + '">↑</button>' +
            '<button class="row-action remove" data-action="remove" data-key="' + esc(row.key) +
            '" title="移除自选" aria-label="移除 ' + esc(row.name) + '">✕</button></td>' +
            '</tr>';
        }).join('')
      : '<tr><td colspan="6" class="empty"><div class="empty-state">' +
        '<div class="empty-icon" aria-hidden="true">＋</div>' +
        '<div class="empty-title">还没有自选股</div>' +
        '<div class="empty-hint">输入代码 / 名称 / 拼音，回车添加第一只</div>' +
        '</div></td></tr>';

    app.innerHTML =
      '<div class="list-head"><div class="list-title"><h2>自选股</h2>' +
      '<span class="count-badge">' + rows.length + '</span></div>' +
      '<div class="toolbar"><button class="ghost" data-action="refresh" title="刷新行情">' +
      '<span aria-hidden="true">↻</span> 刷新</button></div></div>' +
      '<div class="add-row"><div class="input-wrap"><span class="search-icon" aria-hidden="true">⌕</span>' +
      '<input id="add-input" placeholder="输入代码 / 名称 / 拼音，回车添加..." autocomplete="off" aria-label="添加自选股">' +
      '</div><button data-action="add">添加</button></div>' +
      '<div class="list-shell"><table class="quote-table"><thead><tr>' +
      '<th class="rank-col"></th><th>名称 / 代码</th><th class="num">现价</th>' +
      '<th class="num">涨跌额</th><th class="num">涨跌幅</th><th class="num action-col"></th>' +
      '</tr></thead><tbody>' + body + '</tbody></table></div>' +
      '<div class="list-foot"><span class="foot-dot" aria-hidden="true"></span>' +
      '<span>共 ' + rows.length + ' 只</span><span class="foot-sep">·</span>' +
      '<span class="' + averageClass + '">平均 ' + averageText + '</span><span class="foot-sep">·</span>' +
      '<span>更新于 ' + new Date(message.updatedAt).toLocaleTimeString('zh-CN') + '</span>' +
      '<span class="foot-sep">·</span><span>行情延迟约 15 分钟</span></div>';

    const input = document.getElementById('add-input');
    if (input) {
      input.value = preservedKeyword;
      if (!rows.length || message.focusInput) {
        input.focus();
      }
    }
  }

  function renderDetail(message) {
    const groups = (message.groups || []).map(function (group) {
      const cells = (group.fields || []).map(function (field) {
        return '<div class="field"><span class="label">' + esc(field.label) +
          '</span><span class="value">' + esc(field.value) + '</span></div>';
      }).join('');
      return '<section class="group"><h3>' + esc(group.title) + '</h3><div class="grid">' + cells + '</div></section>';
    }).join('');

    let sideHtml = '';
    const book = message.orderBook;
    if (book) {
      const values = book.bids.concat(book.asks).map(function (level) { return num(level.volume); });
      const maxVolume = Math.max.apply(null, [1].concat(values));
      const renderLevel = function (label, level, side) {
        const width = Math.round(num(level.volume) / maxVolume * 100);
        return '<div class="book-row ' + side + '"><span class="book-label">' + esc(label) + '</span>' +
          '<span class="book-price">' + esc(level.price) + '</span>' +
          '<span class="book-volume"><span class="book-bar" style="width:' + width + '%"></span>' +
          '<span class="book-vol-text">' + esc(level.volume) + '</span></span></div>';
      };
      const asks = book.asks.slice().reverse().map(function (level, index) {
        return renderLevel('卖' + (5 - index), level, 'ask');
      }).join('');
      const bids = book.bids.map(function (level, index) {
        return renderLevel('买' + (index + 1), level, 'bid');
      }).join('');
      sideHtml = '<section class="group"><h3>五档盘口 <span class="book-time">' + esc(book.updatedAt) +
        '</span></h3><div class="order-book">' + asks + '<div class="book-divider"></div>' + bids + '</div></section>';
    }

    app.innerHTML =
      '<div class="detail-nav"><button class="ghost" data-action="back">← 返回自选</button>' +
      '<div class="toolbar">' +
      '<button class="ghost" data-action="toggleWatch">' + (message.watched ? '★ 已自选' : '☆ 加入自选') + '</button>' +
      '<button class="ghost" data-action="refresh">↻ 刷新</button></div></div>' +
      '<div class="detail-head"><div class="detail-title">' +
      '<span class="name">' + esc(message.name) + '</span>' +
      '<span class="code">' + esc(message.code) + '</span>' +
      '<span class="market">' + esc(message.market) + '</span></div>' +
      '<div class="price">' + esc(message.price) + '</div>' +
      '<div class="change ' + (message.up ? 'up' : 'down') + '">' +
      esc(message.change) + ' (' + esc(message.changePercent) + ')</div>' +
      '<div class="meta">更新 ' + esc(message.updatedAt) + ' · ' + esc(message.source) +
      ' · 行情延迟约 15 分钟' + (message.stale ? ' · 缓存数据' : '') + '</div></div>' +
      groups +
      '<div class="detail-main"><section class="chart-panel">' +
      '<div class="chart-tabs">' +
      '<button class="chart-tab active" data-action="chart" data-chart="trend">分时</button>' +
      '<button class="chart-tab" data-action="chart" data-chart="day">日K</button>' +
      '<button class="chart-tab" data-action="chart" data-chart="week">周K</button>' +
      '<button class="chart-tab" data-action="chart" data-chart="month">月K</button>' +
      '<button class="chart-tab" data-action="chart" data-chart="chip">筹码</button>' +
      '<button class="ghost chart-reload" data-action="reloadChart" title="刷新图表">↻</button>' +
      '</div><div id="chip-ranges" class="chip-ranges hidden">' +
      '<span class="chip-ranges-label">区间</span>' +
      '<button class="chip-range" data-action="chipRange" data-period="1m">近1月</button>' +
      '<button class="chip-range" data-action="chipRange" data-period="3m">近3月</button>' +
      '<button class="chip-range" data-action="chipRange" data-period="6m">近6月</button>' +
      '<button class="chip-range active" data-action="chipRange" data-period="1y">近1年</button>' +
      '<button class="chip-range" data-action="chipRange" data-period="10y">近10年</button>' +
      '</div><div class="chart-wrap"><canvas id="chart-canvas"></canvas>' +
      '<div id="chart-tooltip" class="chart-tooltip hidden"></div>' +
      '<div id="chart-stale" class="chart-stale hidden">缓存数据</div>' +
      '<div id="chart-loading" class="chart-loading">正在加载图表…</div></div></section>' +
      '<aside class="side-panel">' + sideHtml + '</aside></div>';

    currentChart = 'trend';
    chartData = null;
    hoverIndex = -1;
    chipPeriod = '1y';
    requestChart('trend');
  }

  function updateChipRanges() {
    const box = document.getElementById('chip-ranges');
    if (box) {
      box.classList.toggle('hidden', currentChart !== 'chip');
    }
    document.querySelectorAll('.chip-range').forEach(function (button) {
      button.classList.toggle('active', button.dataset.period === chipPeriod);
    });
  }

  function renderError(message) {
    app.innerHTML = '<div class="error-box"><p>' + esc(message.message) + '</p>' +
      '<button class="ghost" data-action="back">← 返回自选</button></div>';
  }

  function requestChart(chart, force) {
    currentChart = chart;
    chartLoading = true;
    chartData = null;
    hoverIndex = -1;
    const loading = document.getElementById('chart-loading');
    if (loading) {
      loading.textContent = '正在加载图表…';
      loading.classList.remove('hidden');
    }
    document.querySelectorAll('.chart-tab').forEach(function (tab) {
      tab.classList.toggle('active', tab.dataset.chart === chart);
    });
    updateChipRanges();
    setChartStale(false);
    vscode.postMessage({ type: 'chart', chart: chart, force: !!force, period: chipPeriod });
  }

  function setupCanvas(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(280, rect.width);
    const h = Math.max(240, rect.height);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx: ctx, w: w, h: h };
  }

  function drawCrosshair(ctx, x, y, left, right, top, bottom) {
    if (hoverIndex < 0) {
      return;
    }
    ctx.save();
    ctx.strokeStyle = colors.muted;
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(right, y); ctx.stroke();
    ctx.restore();
  }

  function drawTrend(canvas, data) {
    const canvasBox = setupCanvas(canvas);
    const ctx = canvasBox.ctx;
    const w = canvasBox.w;
    const h = canvasBox.h;
    const left = 54;
    const right = 56;
    const top = 10;
    const volH = 52;
    const timeH = 20;
    const plotBottom = h - volH - timeH - 16;
    const plotW = w - left - right;
    const plotH = plotBottom - top;
    const points = data.points || [];
    const pre = num(data.preClose);
    if (points.length < 2 || pre <= 0) {
      return;
    }

    let maxDev = pre * 0.006;
    points.forEach(function (point) {
      maxDev = Math.max(maxDev, Math.abs(num(point.price) - pre));
    });
    maxDev *= 1.08;
    const hi = pre + maxDev;
    const lo = pre - maxDev;
    const xOf = function (i) { return left + i / (points.length - 1) * plotW; };
    const yOf = function (price) { return top + (hi - price) / (hi - lo) * plotH; };

    ctx.font = '10px sans-serif';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const yy = top + plotH * i / 4;
      ctx.strokeStyle = colors.grid;
      ctx.beginPath(); ctx.moveTo(left, yy); ctx.lineTo(w - right, yy); ctx.stroke();
      const price = hi - (hi - lo) * i / 4;
      const pct = (price - pre) / pre * 100;
      ctx.fillStyle = colors.muted;
      ctx.textAlign = 'right';
      ctx.fillText(price.toFixed(2), left - 6, yy + 3);
      ctx.textAlign = 'left';
      ctx.fillText((pct >= 0 ? '+' : '') + pct.toFixed(2) + '%', w - right + 6, yy + 3);
    }

    ctx.save();
    ctx.strokeStyle = colors.grid;
    ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(left, yOf(pre)); ctx.lineTo(w - right, yOf(pre)); ctx.stroke();
    ctx.restore();

    const gradient = ctx.createLinearGradient(0, top, 0, plotBottom);
    gradient.addColorStop(0, 'rgba(78,163,240,0.20)');
    gradient.addColorStop(1, 'rgba(78,163,240,0.01)');
    ctx.beginPath();
    ctx.moveTo(xOf(0), plotBottom);
    points.forEach(function (point, i) { ctx.lineTo(xOf(i), yOf(num(point.price))); });
    ctx.lineTo(xOf(points.length - 1), plotBottom);
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.fill();

    ctx.beginPath();
    points.forEach(function (point, i) {
      if (i === 0) { ctx.moveTo(xOf(i), yOf(num(point.price))); }
      else { ctx.lineTo(xOf(i), yOf(num(point.price))); }
    });
    ctx.strokeStyle = colors.line;
    ctx.lineWidth = 1.6;
    ctx.stroke();

    ctx.beginPath();
    points.forEach(function (point, i) {
      if (num(point.avg) <= 0) { return; }
      if (i === 0) { ctx.moveTo(xOf(i), yOf(num(point.avg))); }
      else { ctx.lineTo(xOf(i), yOf(num(point.avg))); }
    });
    ctx.strokeStyle = colors.avg;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    const volTop = plotBottom + 14;
    const maxVol = Math.max.apply(null, points.map(function (point) { return num(point.volume); }).concat([1]));
    points.forEach(function (point, i) {
      const barH = num(point.volume) / maxVol * volH;
      const prev = i > 0 ? num(points[i - 1].price) : pre;
      ctx.fillStyle = num(point.price) >= prev ? colors.up : colors.down;
      ctx.globalAlpha = 0.65;
      ctx.fillRect(xOf(i) - 0.8, volTop + volH - barH, 1.6, barH);
    });
    ctx.globalAlpha = 1;

    ctx.fillStyle = colors.muted;
    ctx.textAlign = 'center';
    [0, Math.floor(points.length / 3), Math.floor(points.length * 2 / 3), points.length - 1].forEach(function (i) {
      const point = points[i];
      if (point) {
        ctx.fillText(point.time, xOf(i), h - 4);
      }
    });

    if (hoverIndex >= 0 && hoverIndex < points.length) {
      const point = points[hoverIndex];
      drawCrosshair(ctx, xOf(hoverIndex), yOf(num(point.price)), left, w - right, top, volTop + volH);
    }
  }

  function drawKline(canvas, data) {
    const canvasBox = setupCanvas(canvas);
    const ctx = canvasBox.ctx;
    const w = canvasBox.w;
    const h = canvasBox.h;
    const left = 54;
    const right = 12;
    const top = 10;
    const volH = 52;
    const timeH = 20;
    const plotBottom = h - volH - timeH - 16;
    const plotW = w - left - right;
    const plotH = plotBottom - top;
    const items = data || [];
    if (items.length === 0) {
      return;
    }

    let hi = -Infinity;
    let lo = Infinity;
    items.forEach(function (item) {
      hi = Math.max(hi, num(item.high));
      lo = Math.min(lo, num(item.low));
    });
    const pad = (hi - lo) * 0.06 || 1;
    hi += pad;
    lo -= pad;
    const xOf = function (i) { return left + (i + 0.5) / items.length * plotW; };
    const yOf = function (price) { return top + (hi - price) / (hi - lo) * plotH; };

    ctx.font = '10px sans-serif';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const yy = top + plotH * i / 4;
      ctx.strokeStyle = colors.grid;
      ctx.beginPath(); ctx.moveTo(left, yy); ctx.lineTo(w - right, yy); ctx.stroke();
      ctx.fillStyle = colors.muted;
      ctx.textAlign = 'right';
      ctx.fillText((hi - (hi - lo) * i / 4).toFixed(2), left - 6, yy + 3);
    }

    const barWidth = Math.max(1.6, Math.min(9, plotW / items.length * 0.62));
    items.forEach(function (item, i) {
      const up = num(item.close) >= num(item.open);
      ctx.strokeStyle = up ? colors.up : colors.down;
      ctx.fillStyle = up ? colors.up : colors.down;
      ctx.beginPath();
      ctx.moveTo(xOf(i), yOf(num(item.high)));
      ctx.lineTo(xOf(i), yOf(num(item.low)));
      ctx.stroke();
      const y1 = yOf(Math.max(num(item.open), num(item.close)));
      const y2 = yOf(Math.min(num(item.open), num(item.close)));
      ctx.fillRect(xOf(i) - barWidth / 2, y1, barWidth, Math.max(1, y2 - y1));
    });

    const ma = function (period, color) {
      ctx.beginPath();
      let started = false;
      for (let i = period - 1; i < items.length; i++) {
        let sum = 0;
        for (let j = i - period + 1; j <= i; j++) { sum += num(items[j].close); }
        const value = sum / period;
        if (!started) { ctx.moveTo(xOf(i), yOf(value)); started = true; }
        else { ctx.lineTo(xOf(i), yOf(value)); }
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.stroke();
    };
    ma(5, colors.ma5);
    ma(10, colors.ma10);
    ma(20, colors.ma20);

    const volTop = plotBottom + 14;
    const maxVol = Math.max.apply(null, items.map(function (item) { return num(item.volume); }).concat([1]));
    items.forEach(function (item, i) {
      const barH = num(item.volume) / maxVol * volH;
      ctx.fillStyle = num(item.close) >= num(item.open) ? colors.up : colors.down;
      ctx.globalAlpha = 0.6;
      ctx.fillRect(xOf(i) - barWidth / 2, volTop + volH - barH, barWidth, barH);
    });
    ctx.globalAlpha = 1;

    ctx.fillStyle = colors.muted;
    ctx.textAlign = 'center';
    [0, Math.floor(items.length / 2), items.length - 1].forEach(function (i) {
      if (items[i]) {
        ctx.fillText(items[i].date.slice(5), xOf(i), h - 4);
      }
    });

    if (hoverIndex >= 0 && hoverIndex < items.length) {
      const item = items[hoverIndex];
      drawCrosshair(ctx, xOf(hoverIndex), yOf(num(item.close)), left, w - right, top, volTop + volH);
    }
  }

  function drawChip(canvas, data) {
    const canvasBox = setupCanvas(canvas);
    const ctx = canvasBox.ctx;
    const w = canvasBox.w;
    const h = canvasBox.h;
    const left = 58;
    const right = 18;
    const top = 30;
    const bottom = 30;
    const plotW = Math.max(1, w - left - right);
    const plotH = Math.max(1, h - top - bottom);
    const points = (data.points || []).filter(function (point) { return num(point.ratio) > 0; });
    if (points.length === 0) { return; }

    const minPrice = num(points[0].price);
    const maxPrice = num(points[points.length - 1].price);
    const priceSpan = maxPrice - minPrice || 1;
    const maxRatio = Math.max.apply(null, points.map(function (point) { return num(point.ratio); })) * 1.08 || 0.01;
    const xOf = function (ratio) { return left + num(ratio) / maxRatio * plotW; };
    const yOf = function (price) { return top + (maxPrice - num(price)) / priceSpan * plotH; };

    ctx.font = '10px sans-serif';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const gx = left + plotW * i / 4;
      ctx.strokeStyle = colors.grid;
      ctx.beginPath(); ctx.moveTo(gx, top); ctx.lineTo(gx, top + plotH); ctx.stroke();
      ctx.fillStyle = colors.muted;
      ctx.textAlign = 'center';
      ctx.fillText((maxRatio * i / 4 * 100).toFixed(0) + '%', gx, h - 12);

      const gy = top + plotH * i / 4;
      ctx.strokeStyle = colors.grid;
      ctx.beginPath(); ctx.moveTo(left, gy); ctx.lineTo(w - right, gy); ctx.stroke();
      ctx.fillStyle = colors.muted;
      ctx.textAlign = 'right';
      ctx.fillText((maxPrice - priceSpan * i / 4).toFixed(2), left - 6, gy + 3);
    }

    const rowH = Math.max(1.2, plotH / points.length * 0.86);
    points.forEach(function (point) {
      const y = yOf(point.price) - rowH / 2;
      ctx.fillStyle = point.profit ? colors.up : colors.down;
      ctx.globalAlpha = 0.82;
      ctx.fillRect(left, y, Math.max(1, xOf(point.ratio) - left), rowH);
    });
    ctx.globalAlpha = 1;

    const marker = function (price, color, label) {
      const value = num(price);
      if (value < minPrice || value > maxPrice) { return; }
      const y = yOf(value);
      ctx.save();
      ctx.strokeStyle = color;
      ctx.setLineDash([4, 3]);
      ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(w - right, y); ctx.stroke();
      ctx.restore();
      ctx.fillStyle = color;
      ctx.textAlign = 'left';
      ctx.fillText(label, left + 4, y - 3);
    };
    marker(data.currentPrice, colors.muted, '现价 ' + num(data.currentPrice).toFixed(2));
    marker(data.avgCost, colors.line, '平均成本 ' + num(data.avgCost).toFixed(2));

    const periodLabels = { '1m': '近1月', '3m': '近3月', '6m': '近6月', '1y': '近1年', '10y': '近10年' };
    ctx.fillStyle = colors.muted;
    ctx.textAlign = 'left';
    ctx.fillText((periodLabels[chipPeriod] || '近1年') + ' · 获利 ' + num(data.profitRatio).toFixed(1) + '%  ·  90%成本 ' +
      num(data.range90 && data.range90.low).toFixed(2) + '~' + num(data.range90 && data.range90.high).toFixed(2) +
      '  ·  集中度 ' + num(data.range90 && data.range90.concentration).toFixed(1) + '%', left, 16);
  }

  function drawChart() {
    const canvas = document.getElementById('chart-canvas');
    const loading = document.getElementById('chart-loading');
    if (!canvas) {
      return;
    }
    if (chartLoading || !chartData) {
      if (loading) { loading.classList.remove('hidden'); }
      return;
    }
    if (loading) { loading.classList.add('hidden'); }
    if (currentChart === 'trend') {
      drawTrend(canvas, chartData);
    } else if (currentChart === 'chip') {
      drawChip(canvas, chartData);
    } else {
      drawKline(canvas, chartData);
    }
  }

  function updateTooltip(event) {
    const tooltip = document.getElementById('chart-tooltip');
    const canvas = document.getElementById('chart-canvas');
    if (!tooltip || !canvas || !chartData || chartLoading || hoverIndex < 0) {
      if (tooltip) { tooltip.classList.add('hidden'); }
      return;
    }
    const items = currentChart === 'trend' || currentChart === 'chip' ? chartData.points : chartData;
    const item = items && items[hoverIndex];
    if (!item) {
      tooltip.classList.add('hidden');
      return;
    }
    let html;
    if (currentChart === 'chip') {
      html = '<div>成本 <b>' + esc(num(item.price).toFixed(2)) + '</b> 元</div>' +
        '<div>占比 <b>' + (num(item.ratio) * 100).toFixed(2) + '%</b></div>' +
        '<div class="' + (item.profit ? 'up' : 'down') + '">' + (item.profit ? '获利筹码' : '套牢筹码') + '</div>';
    } else if (currentChart === 'trend') {
      const change = num(item.price) - num(chartData.preClose);
      const pct = chartData.preClose ? change / num(chartData.preClose) * 100 : 0;
      html = '<div>' + esc(item.time) + '</div><div>价格 <b>' + esc(item.price.toFixed(2)) + '</b></div>' +
        '<div>涨跌 <b class="' + (change >= 0 ? 'up' : 'down') + '">' + (change >= 0 ? '+' : '') +
        esc(change.toFixed(2)) + ' (' + (pct >= 0 ? '+' : '') + esc(pct.toFixed(2)) + '%)</b></div>' +
        '<div>均价 ' + esc(num(item.avg).toFixed(2)) + '</div><div>量 ' + esc(item.volume) + '</div>';
    } else {
      html = '<div>' + esc(item.date) + '</div><div>开 ' + esc(num(item.open).toFixed(2)) +
        ' 高 ' + esc(num(item.high).toFixed(2)) + '</div><div>低 ' + esc(num(item.low).toFixed(2)) +
        ' 收 ' + esc(num(item.close).toFixed(2)) + '</div><div>涨跌 <b class="' +
        (num(item.changePercent) >= 0 ? 'up' : 'down') + '">' + esc(num(item.changePercent).toFixed(2)) +
        '%</b></div><div>量 ' + esc(item.volume) + '</div>';
    }
    tooltip.innerHTML = html;
    tooltip.classList.remove('hidden');
    const rect = canvas.getBoundingClientRect();
    let left = event.clientX - rect.left + 14;
    if (left + 170 > rect.width) { left = event.clientX - rect.left - 178; }
    tooltip.style.left = Math.max(4, left) + 'px';
    tooltip.style.top = Math.max(4, event.clientY - rect.top - 10) + 'px';
  }

  app.addEventListener('click', function (event) {
    const button = event.target.closest('button[data-action]');
    if (button) {
      const action = button.dataset.action;
      if (action === 'add') {
        const input = document.getElementById('add-input');
        const keyword = input ? input.value.trim() : '';
        if (keyword) {
          vscode.postMessage({ type: 'add', keyword: keyword });
          input.value = '';
        }
      } else if (action === 'remove') {
        vscode.postMessage({ type: 'remove', key: button.dataset.key });
      } else if (action === 'chart') {
        if (button.dataset.chart !== currentChart || !chartData) {
          requestChart(button.dataset.chart);
        }
      } else if (action === 'chipRange') {
        if (button.dataset.period !== chipPeriod) {
          chipPeriod = button.dataset.period;
          updateChipRanges();
          requestChart('chip');
        }
      } else if (action === 'reloadChart') {
        requestChart(currentChart, true);
      } else {
        vscode.postMessage({ type: action });
      }
      return;
    }
    const row = event.target.closest('tr[data-key]');
    if (row) {
      vscode.postMessage({ type: 'open', key: row.dataset.key });
    }
  });

  app.addEventListener('keydown', function (event) {
    if (event.key === 'Enter' && event.target.id === 'add-input') {
      const keyword = event.target.value.trim();
      if (keyword) {
        vscode.postMessage({ type: 'add', keyword: keyword });
        event.target.value = '';
      }
    }
  });

  app.addEventListener('mousemove', function (event) {
    const canvas = event.target.closest('#chart-canvas');
    if (!canvas || !chartData || chartLoading) {
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const items = currentChart === 'trend' || currentChart === 'chip' ? chartData.points : chartData;
    if (!items || !items.length) {
      return;
    }
    let index;
    if (currentChart === 'chip') {
      const top = 30;
      const bottom = 30;
      const plotH = Math.max(1, rect.height - top - bottom);
      const ratioY = Math.max(0, Math.min(1, (event.clientY - rect.top - top) / plotH));
      index = Math.round(ratioY * (items.length - 1));
    } else {
      const left = 54;
      const right = currentChart === 'trend' ? 56 : 12;
      const plotW = Math.max(1, rect.width - left - right);
      const ratioX = Math.max(0, Math.min(1, (event.clientX - rect.left - left) / plotW));
      index = Math.round(ratioX * (items.length - 1));
    }
    if (index !== hoverIndex) {
      hoverIndex = index;
      drawChart();
    }
    updateTooltip(event);
  });

  app.addEventListener('mouseleave', function (event) {
    if (event.target.closest && event.target.closest('#chart-canvas')) {
      hoverIndex = -1;
      drawChart();
      const tooltip = document.getElementById('chart-tooltip');
      if (tooltip) { tooltip.classList.add('hidden'); }
    }
  });

  app.addEventListener('dragstart', function (event) {
    const row = event.target.closest('tr[data-index]');
    if (!row) { return; }
    dragIndex = Number(row.dataset.index);
    row.classList.add('dragging');
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', String(dragIndex));
  });

  app.addEventListener('dragend', function (event) {
    const row = event.target.closest('tr[data-index]');
    if (row) { row.classList.remove('dragging'); }
  });

  app.addEventListener('dragover', function (event) {
    if (event.target.closest('tr[data-index]')) { event.preventDefault(); }
  });

  app.addEventListener('drop', function (event) {
    const row = event.target.closest('tr[data-index]');
    if (!row) { return; }
    event.preventDefault();
    const from = dragIndex >= 0 ? dragIndex : Number(event.dataTransfer.getData('text/plain'));
    const to = Number(row.dataset.index);
    dragIndex = -1;
    if (isFinite(from) && isFinite(to) && from !== to) {
      vscode.postMessage({ type: 'reorder', from: from, to: to });
    }
  });

  toastEl.addEventListener('click', function (event) {
    const button = event.target.closest('button[data-action]');
    if (button) { vscode.postMessage({ type: button.dataset.action }); }
  });

  window.addEventListener('message', function (event) {
    const message = event.data;
    if (message.type === 'render') {
      if (message.view === 'list') {
        renderList(message);
      } else {
        renderDetail(message);
      }
    } else if (message.type === 'error') {
      renderError(message);
    } else if (message.type === 'toast') {
      showToast(message.message, message.undo);
    } else if (message.type === 'chartData') {
      if (message.chart === currentChart) {
        chartData = message.data;
        chartLoading = false;
        hoverIndex = -1;
        setChartStale(!!message.stale, message.data && message.data.source);
        drawChart();
      }
    } else if (message.type === 'chartError') {
      if (message.chart === currentChart) {
        chartLoading = false;
        chartData = null;
        setChartStale(false);
        const loading = document.getElementById('chart-loading');
        if (loading) {
          loading.textContent = message.message || '图表加载失败';
          loading.classList.remove('hidden');
        }
      }
    }
  });

  window.addEventListener('resize', drawChart);
  vscode.postMessage({ type: 'ready' });
})();
