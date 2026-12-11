import * as vscode from 'vscode';
import { marketLabel, parseStockCode, SearchResult, WatchItem } from './models/stock';
import { StockPanelProvider } from './providers/stockPanelProvider';
import { WatchlistWebviewProvider } from './providers/watchlistWebviewProvider';
import { searchStocks } from './services/searchService';
import { WatchlistService } from './services/watchlistService';

interface StockQuickPickItem extends vscode.QuickPickItem {
  result?: SearchResult;
}

let refreshTimer: NodeJS.Timeout | undefined;
let lastRemoved: { item: WatchItem; index: number } | undefined;
let refreshing = false;

export function activate(context: vscode.ExtensionContext): void {
  const watchlist = new WatchlistService(context);
  const sidebar = new WatchlistWebviewProvider(context, watchlist, (removed) => {
    lastRemoved = removed;
  });
  const sidebarRegistration = vscode.window.registerWebviewViewProvider('stockViewer.watchlist', sidebar, {
    webviewOptions: { retainContextWhenHidden: true },
  });
  const panel = new StockPanelProvider(context, watchlist, (removed) => {
    lastRemoved = removed;
  });

  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  statusBar.command = 'stockViewer.openWatchlist';
  context.subscriptions.push(watchlist, sidebar, sidebarRegistration, panel, statusBar);

  function updateStatusBar(): void {
    const config = vscode.workspace.getConfiguration('ciboule');
    const count = watchlist.getItems().length;
    if (!config.get<boolean>('showStatusBar', true) || count === 0) {
      statusBar.hide();
      return;
    }
    const average = sidebar.getAverageChange();
    const sign = average >= 0 ? '+' : '';
    const scheme = config.get<string>('colorScheme', 'cn');
    const upColor = scheme === 'cn' ? 'charts.red' : 'charts.green';
    const downColor = scheme === 'cn' ? 'charts.green' : 'charts.red';
    const arrow = average >= 0 ? '$(arrow-up)' : '$(arrow-down)';
    statusBar.text = `${arrow} 自选 ${count} · 平均 ${sign}${average.toFixed(2)}%`;
    statusBar.color = new vscode.ThemeColor(average >= 0 ? upColor : downColor);
    statusBar.backgroundColor = Math.abs(average) >= 2
      ? new vscode.ThemeColor(average >= 0 ? 'statusBarItem.prominentBackground' : 'statusBarItem.errorBackground')
      : undefined;
    statusBar.show();
  }

  async function refreshAll(force = true, panelForce = false): Promise<void> {
    if (refreshing) {
      return;
    }
    refreshing = true;
    try {
      await sidebar.refresh(force);
      await panel.refresh(panelForce);
      updateStatusBar();
    } finally {
      refreshing = false;
    }
  }

  async function undoRemove(): Promise<void> {
    if (!lastRemoved) {
      void vscode.window.showInformationMessage('没有可撤销的删除');
      return;
    }
    const removed = lastRemoved;
    lastRemoved = undefined;
    await watchlist.insert(removed.item, removed.index);
    void vscode.window.showInformationMessage(`已恢复 ${removed.item.name || removed.item.code}`);
  }

  function register(name: string, callback: (...args: any[]) => unknown): void {
    context.subscriptions.push(vscode.commands.registerCommand(name, callback));
  }

  async function openSearchQuickPick(): Promise<void> {
    const quickPick = vscode.window.createQuickPick<StockQuickPickItem>();
    quickPick.placeholder = '输入代码 / 名称 / 拼音首字母（如 gzmt），回车添加并打开行情';
    quickPick.matchOnDescription = true;
    let debounce: NodeJS.Timeout | undefined;
    let disposed = false;

    quickPick.onDidChangeValue((value) => {
      if (debounce) {
        clearTimeout(debounce);
      }
      debounce = setTimeout(async () => {
        const term = value.trim();
        if (!term) {
          quickPick.items = [];
          return;
        }
        const results = await searchStocks(term);
        if (disposed) {
          return;
        }
        const items = results.map((result) => ({
          label: result.name,
          description: `${result.displayCode}  ${marketLabel(result.market)}`,
          detail: result.pinyin ? `拼音：${result.pinyin}` : undefined,
          result,
        }));
        quickPick.items = items;
        if (items.length > 0) {
          quickPick.activeItems = [items[0]];
        }
      }, 300);
    });

    quickPick.onDidAccept(async () => {
      const typed = quickPick.value.trim();
      let result = quickPick.selectedItems[0]?.result ?? quickPick.activeItems[0]?.result;
      if (!result) {
        const key = parseStockCode(typed);
        if (key) {
          result = { ...key, name: key.displayCode, pinyin: '' };
        }
      }
      if (!result) {
        void vscode.window.showWarningMessage(
          typed ? `未找到「${typed}」，请稍候重试或直接输入股票代码` : '请输入股票代码或名称'
        );
        return;
      }
      quickPick.hide();
      const added = await watchlist.add(result, result.name);
      if (added) {
        void vscode.window.showInformationMessage(`已加入自选：${result.name}`);
      }
      await sidebar.refresh(false);
      panel.show('detail', result.key);
      updateStatusBar();
    });

    quickPick.onDidHide(() => {
      disposed = true;
      if (debounce) {
        clearTimeout(debounce);
      }
      quickPick.dispose();
    });
    quickPick.show();
  }

  register('stockViewer.search', () => openSearchQuickPick());
  register('stockViewer.addWatch', () => openSearchQuickPick());

  register('stockViewer.openWatchlist', (key?: string) => {
    if (typeof key === 'string' && key) {
      panel.show('detail', key);
    } else {
      panel.show('list');
    }
  });

  register('stockViewer.querySelected', () => {
    const editor = vscode.window.activeTextEditor;
    const text = editor?.document.getText(editor.selection).trim() || '';
    const key = parseStockCode(text);
    if (!key) {
      void vscode.window.showWarningMessage('请先选中有效的股票代码（如 600519 / 00700 / AAPL）');
      return;
    }
    panel.show('detail', key.key);
  });

  register('stockViewer.addSelected', async () => {
    const editor = vscode.window.activeTextEditor;
    const text = editor?.document.getText(editor.selection).trim() || '';
    const key = parseStockCode(text);
    if (!key) {
      void vscode.window.showWarningMessage('请先选中有效的股票代码（如 600519 / 00700 / AAPL）');
      return;
    }
    const added = await watchlist.add(key);
    void vscode.window.showInformationMessage(
      added ? `已加入自选：${key.displayCode}` : `${key.displayCode} 已在自选中`
    );
    updateStatusBar();
  });

  register('stockViewer.refreshWatchlist', async () => {
    await refreshAll(true, true);
  });

  register('stockViewer.removeFromWatchlist', async (arg?: string | { watchKey?: string }) => {
    const key = typeof arg === 'string' ? arg : arg?.watchKey;
    if (!key) {
      return;
    }
    const removed = await watchlist.remove(key);
    if (!removed) {
      return;
    }
    lastRemoved = removed;
    const answer = await vscode.window.showInformationMessage(
      `已移除 ${removed.item.name || removed.item.code}`,
      '撤销'
    );
    if (answer === '撤销') {
      await undoRemove();
    }
  });

  register('stockViewer.pinToTop', async (arg?: string | { watchKey?: string }) => {
    const key = typeof arg === 'string' ? arg : arg?.watchKey;
    if (key) {
      await watchlist.pinToTop(key);
    }
  });

  register('stockViewer.undoRemove', async () => {
    await undoRemove();
  });

  function restartTimer(): void {
    if (refreshTimer) {
      clearInterval(refreshTimer);
    }
    const seconds = Math.max(
      15,
      vscode.workspace.getConfiguration('ciboule').get<number>('refreshInterval', 60)
    );
    refreshTimer = setInterval(() => {
      void refreshAll();
    }, seconds * 1000);
  }

  context.subscriptions.push(watchlist.onDidChange(() => updateStatusBar()));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration('ciboule')) {
      restartTimer();
      updateStatusBar();
    }
  }));
  context.subscriptions.push({
    dispose: () => {
      if (refreshTimer) {
        clearInterval(refreshTimer);
        refreshTimer = undefined;
      }
    },
  });

  restartTimer();
  void refreshAll(false);
}

export function deactivate(): void {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = undefined;
  }
}
