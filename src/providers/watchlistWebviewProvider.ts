import * as vscode from 'vscode';
import { formatNumber, marketLabel, StockQuote, WatchItem } from '../models/stock';
import { searchStocks } from '../services/searchService';
import { getQuotes } from '../services/stockApi';
import { WatchlistService } from '../services/watchlistService';

function getNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let result = '';
  for (let i = 0; i < 32; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

function averageFor(
  items: readonly { key: string }[],
  quotes: ReadonlyMap<string, StockQuote | Error>
): number {
  const values = items
    .map((item) => quotes.get(item.key))
    .filter((value): value is StockQuote => !!value && !(value instanceof Error));
  if (values.length === 0) {
    return 0;
  }
  return values.reduce((sum, quote) => sum + quote.changePercent, 0) / values.length;
}

export class WatchlistWebviewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private view?: vscode.WebviewView;
  private quotes = new Map<string, StockQuote | Error>();
  private readonly disposables: vscode.Disposable[] = [];
  private viewDisposables: vscode.Disposable[] = [];
  private ready = false;
  private pendingMessage?: unknown;
  private refreshing = false;
  private refreshAgain = false;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly watchlist: WatchlistService,
    private readonly onRemoved: (removed: { item: WatchItem; index: number }) => void
  ) {
    this.disposables.push(this.watchlist.onDidChange(() => {
      this.updateTitle();
      void this.refresh(false);
    }));
  }

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.viewDisposables.forEach((item) => item.dispose());
    this.viewDisposables = [];
    this.view = webviewView;
    this.ready = false;
    this.pendingMessage = undefined;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
    };

    this.viewDisposables.push(
      webviewView.webview.onDidReceiveMessage((message) => void this.handleMessage(message)),
      webviewView.onDidChangeVisibility(() => {
        if (webviewView.visible) {
          void this.refresh(false);
        }
      })
    );

    webviewView.webview.html = this.getHtml(webviewView.webview);
    this.updateTitle();
  }

  async refresh(force = false): Promise<void> {
    if (this.refreshing) {
      this.refreshAgain = this.refreshAgain || force;
      return;
    }
    this.refreshing = true;
    try {
      do {
        this.refreshAgain = false;
        await this.doRefresh(force);
        force = false;
      } while (this.refreshAgain);
    } finally {
      this.refreshing = false;
    }
  }

  private async doRefresh(force: boolean): Promise<void> {
    const items = this.watchlist.getItems();
    this.updateTitle();
    this.postRows(items);

    if (items.length === 0) {
      this.quotes.clear();
      return;
    }

    try {
      this.quotes = await getQuotes([...items], force);
    } catch {
      this.quotes = new Map();
    }
    this.updateTitle();
    this.postRows(items);
  }

  private postRows(items: readonly WatchItem[]): void {
    if (!this.view) {
      return;
    }
    const rows = items.map((item, index) => {
      const quote = this.quotes.get(item.key);
      const valid = quote && !(quote instanceof Error) ? quote : undefined;
      return {
        key: item.key,
        index,
        name: item.name || valid?.name || item.displayCode,
        code: item.displayCode,
        market: marketLabel(item.market),
        marketType: item.market,
        changePercentValue: valid?.changePercent ?? 0,
        price: valid ? formatNumber(valid.price, valid.price < 10 ? 3 : 2) : '--',
        change: valid ? `${valid.change >= 0 ? '+' : ''}${formatNumber(valid.change)}` : '--',
        changePercent: valid ? `${valid.changePercent >= 0 ? '+' : ''}${formatNumber(valid.changePercent)}%` : '--',
        up: valid ? valid.changePercent >= 0 : false,
        stale: valid?.stale ?? false,
        failed: quote instanceof Error,
      };
    });
    this.post({ type: 'render', view: 'list', rows, updatedAt: Date.now() });
  }

  getAverageChange(): number {
    return averageFor(this.watchlist.getItems(), this.quotes);
  }

  private updateTitle(): void {
    if (!this.view) {
      return;
    }
    const count = this.watchlist.getItems().length;
    this.view.title = `自选股 (${count})`;
  }

  private post(message: unknown): void {
    if (!this.view || !this.ready) {
      this.pendingMessage = message;
      return;
    }
    void this.view.webview.postMessage(message).then(undefined, () => undefined);
  }

  private async handleMessage(message: any): Promise<void> {
    switch (message?.type) {
      case 'ready': {
        this.ready = true;
        const pending = this.pendingMessage;
        this.pendingMessage = undefined;
        if (pending !== undefined) {
          this.post(pending);
        } else {
          await this.refresh(false);
        }
        break;
      }
      case 'add': {
        const keyword = String(message.keyword || '').trim();
        if (!keyword) {
          return;
        }
        const results = await searchStocks(keyword);
        const target = results[0];
        if (!target) {
          this.post({ type: 'toast', message: '未找到相关股票' });
          return;
        }
        const added = await this.watchlist.add(target, target.name);
        this.post({
          type: 'toast',
          message: added ? `已添加 ${target.name}` : `${target.name} 已在自选中`,
        });
        await this.refresh(false);
        break;
      }
      case 'remove': {
        const removed = await this.watchlist.remove(String(message.key || ''));
        if (removed) {
          this.onRemoved(removed);
          this.post({
            type: 'toast',
            message: `已移除 ${removed.item.name || removed.item.code}`,
            undo: true,
          });
        }
        await this.refresh(false);
        break;
      }
      case 'pin': {
        await vscode.commands.executeCommand('stockViewer.pinToTop', String(message.key || ''));
        break;
      }
      case 'undo': {
        await vscode.commands.executeCommand('stockViewer.undoRemove');
        break;
      }
      case 'reorder': {
        await this.watchlist.move(Number(message.from), Number(message.to));
        break;
      }
      case 'refresh': {
        await vscode.commands.executeCommand('stockViewer.refreshWatchlist');
        break;
      }
      case 'open': {
        await vscode.commands.executeCommand('stockViewer.openWatchlist', String(message.key || ''));
        break;
      }
    }
  }

  private getHtml(webview: vscode.Webview): string {
    const css = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'panel.css'));
    const js = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'sidebar.js'));
    const nonce = getNonce();
    const scheme = vscode.workspace.getConfiguration('ciboule').get<string>('colorScheme', 'cn');

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src ${webview.cspSource} 'nonce-${nonce}';">
  <link rel="stylesheet" href="${css}">
  <title>自选股</title>
</head>
<body data-view="sidebar" data-scheme="${scheme}">
  <div id="app">
    <div class="empty-state">
      <div class="empty-title">正在加载自选股…</div>
    </div>
  </div>
  <div id="toast" class="toast hidden"></div>
  <script nonce="${nonce}" src="${js}"></script>
</body>
</html>`;
  }

  dispose(): void {
    while (this.disposables.length) {
      this.disposables.pop()?.dispose();
    }
    this.viewDisposables.forEach((item) => item.dispose());
    this.viewDisposables = [];
  }
}
