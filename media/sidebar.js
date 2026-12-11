(function () {
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  const toastEl = document.getElementById('toast');
  let toastTimer = null;
  let dragIndex = -1;
  let renderedOnce = false;

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function num(value) {
    return Number(value) || 0;
  }

  function showToast(message, undo) {
    if (!toastEl) {
      return;
    }
    toastEl.innerHTML = '<span>' + esc(message) + '</span>' +
      (undo ? '<button data-action="undo">撤销</button>' : '');
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.add('hidden');
    }, 5000);
  }

  function renderList(message) {
    const rows = Array.isArray(message.rows) ? message.rows : [];
    const previousInput = document.getElementById('add-input');
    const preservedKeyword = previousInput ? previousInput.value : '';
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
      '<span class="' + averageClass + '">平均 ' + averageText + '</span>' +
      (Number.isFinite(message.updatedAt)
        ? '<span class="foot-sep">·</span><span>更新于 ' +
          new Date(message.updatedAt).toLocaleTimeString('zh-CN') + '</span>'
        : '');

    const input = document.getElementById('add-input');
    if (input) {
      input.value = preservedKeyword;
      if (!renderedOnce && rows.length === 0) {
        input.focus();
      }
    }
    renderedOnce = true;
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
      } else {
        vscode.postMessage({ type: action, key: button.dataset.key });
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

  app.addEventListener('dragstart', function (event) {
    const row = event.target.closest('tr[data-index]');
    if (!row) {
      return;
    }
    dragIndex = Number(row.dataset.index);
    row.classList.add('dragging');
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', String(dragIndex));
  });

  app.addEventListener('dragend', function (event) {
    const row = event.target.closest('tr[data-index]');
    if (row) {
      row.classList.remove('dragging');
    }
  });

  app.addEventListener('dragover', function (event) {
    if (event.target.closest('tr[data-index]')) {
      event.preventDefault();
    }
  });

  app.addEventListener('drop', function (event) {
    const row = event.target.closest('tr[data-index]');
    if (!row) {
      return;
    }
    event.preventDefault();
    const from = dragIndex >= 0 ? dragIndex : Number(event.dataTransfer.getData('text/plain'));
    const to = Number(row.dataset.index);
    dragIndex = -1;
    if (Number.isFinite(from) && Number.isFinite(to) && from !== to) {
      vscode.postMessage({ type: 'reorder', from: from, to: to });
    }
  });

  if (toastEl) {
    toastEl.addEventListener('click', function (event) {
      const button = event.target.closest('button[data-action]');
      if (button) {
        vscode.postMessage({ type: button.dataset.action });
      }
    });
  }

  window.addEventListener('message', function (event) {
    const message = event.data;
    if (!message) {
      return;
    }
    if (message.type === 'render') {
      renderList(message);
    } else if (message.type === 'toast') {
      showToast(message.message, message.undo);
    } else if (message.type === 'error') {
      app.innerHTML = '<div class="error-box"><p>' + esc(message.message) + '</p>' +
        '<button class="ghost" data-action="refresh">重试</button></div>';
    }
  });

  window.addEventListener('error', function (event) {
    const hint = document.createElement('div');
    hint.className = 'empty-hint';
    hint.textContent = event.message || '未知错误';
    app.innerHTML = '<div class="empty-state"><div class="empty-title">侧边栏加载失败</div></div>';
    app.querySelector('.empty-state').appendChild(hint);
  });

  vscode.postMessage({ type: 'ready' });
})();
