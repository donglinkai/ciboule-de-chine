import * as vscode from 'vscode';
import {
  formatCompact,
  formatNumber,
  marketLabel,
  parseStockCode,
  StockQuote,
  WatchItem,
} from '../models/stock';
import { ChartPeriod, getKlines, getTrends, TrendData } from '../services/chartService';
import { ChipPeriod, getChipDistribution } from '../services/chipService';
import { searchStocks } from '../services/searchService';
import { getOrderBook, getQuote, getQuotes } from '../services/stockApi';
import { WatchlistService } from '../services/watchlistService';

type ViewState = 'list' | 'detail';

function getNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let result = '';
  for (let i = 0; i < 32; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

export class StockPanelProvider implements vscode.Disposable {
  private panel?: vscode.WebviewPanel;
  private view: ViewState = 'list';
  private currentKey?: string;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly watchlist: WatchlistService,
    private readonly onRemoved: (removed: { item: WatchItem; index: number }) => void
  ) {
    this.disposables.push(
      this.watchlist.onDidChange(() => {
        if (this.panel?.visible) {
          void this.render();
        }
      })
    );
  }

  show(view: ViewState = 'list', key?: string): void {
    this.view = view;
    this.currentKey = typeof key === 'string' ? key : undefined;
    if (this.view === 'detail' && !this.currentKey) {
      this.view = 'list';
    }

    if (!this.panel) {
      this.panel = vscode.window.createWebviewPanel(
        'stockViewer.panel',
        '自选股',
        vscode.ViewColumn.Active,
        {
          enableScripts: true,
          retainContextWhenHidden: true,
          localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
        }
      );
      this.panel.webview.html = this.getHtml();
      this.panel.onDidDispose(() => {
        this.panel = undefined;
      }, undefined, this.disposables);
      this.panel.webview.onDidReceiveMessage(
        (message) => void this.handleMessage(message),
        undefined,
        this.disposables
      );
    }

    this.panel.title = this.view === 'list' ? '自选股' : (this.currentKey || '股票行情');
    this.panel.reveal(this.panel.viewColumn, true);
    void this.render();
  }

  async refresh(force = false): Promise<void> {
    await this.render(force);
  }

  private async render(force = false): Promise<void> {
    if (!this.panel) {
      return;
    }

    if (this.view === 'list') {
      const items = this.watchlist.getItems();
      const quotes = items.length
        ? await getQuotes([...items], force)
        : new Map<string, StockQuote | Error>();
      const rows = items.map((item, index) => {
        const quote = quotes.get(item.key);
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
      return;
    }

    if (!this.currentKey) {
      this.post({ type: 'error', message: '未选择股票' });
      return;
    }

    const stock = this.watchlist.getItems().find((item) => item.key === this.currentKey)
      ?? parseStockCode(this.currentKey);
    if (!stock) {
      this.post({ type: 'error', message: '无法识别该股票代码' });
      return;
    }

    try {
      const [quote, orderBook] = await Promise.all([
        getQuote(stock, force),
        getOrderBook(stock, force),
      ]);
      const sign = quote.change >= 0 ? '+' : '';
      const digits = quote.price < 10 ? 3 : 2;
      const priceText = (value: number): string => value ? formatNumber(value, digits) : '--';
      const ratioText = (value: number): string => value ? formatNumber(value) : '--';
      this.post({
        type: 'render',
        view: 'detail',
        name: quote.name,
        code: quote.displayCode,
        market: marketLabel(quote.market),
        price: formatNumber(quote.price, digits),
        change: `${sign}${formatNumber(quote.change)}`,
        changePercent: `${sign}${formatNumber(quote.changePercent)}%`,
        up: quote.changePercent >= 0,
        stale: !!quote.stale,
        source: quote.source,
        updatedAt: new Date(quote.updatedAt).toLocaleTimeString('zh-CN'),
        watched: this.watchlist.has(quote.key),
        groups: [
          {
            title: '价格',
            fields: [
              { label: '今开', value: formatNumber(quote.open, digits) },
              { label: '昨收', value: formatNumber(quote.prevClose, digits) },
              { label: '最高', value: formatNumber(quote.high, digits) },
              { label: '最低', value: formatNumber(quote.low, digits) },
              { label: '均价', value: priceText(quote.avgPrice) },
              { label: '涨停', value: priceText(quote.limitUp) },
              { label: '跌停', value: priceText(quote.limitDown) },
              { label: '振幅', value: ratioText(quote.amplitude) + '%' },
            ],
          },
          {
            title: '成交',
            fields: [
              { label: '成交量', value: `${formatCompact(quote.volume)}手` },
              { label: '成交额', value: formatCompact(quote.amount) },
              { label: '外盘', value: `${formatCompact(quote.outer)}手` },
              { label: '内盘', value: `${formatCompact(quote.inner)}手` },
              { label: '量比', value: ratioText(quote.volumeRatio) },
              { label: '换手率', value: ratioText(quote.turnover) + '%' },
            ],
          },
          {
            title: '市值与估值',
            fields: [
              { label: '总市值', value: formatCompact(quote.marketCap) },
              { label: '流通市值', value: formatCompact(quote.floatMarketCap) },
              { label: '总股本', value: `${formatCompact(quote.totalShares)}股` },
              { label: '流通股', value: `${formatCompact(quote.floatShares)}股` },
              { label: 'PE(TTM)', value: ratioText(quote.pe) },
              { label: 'PE(静)', value: ratioText(quote.peStatic) },
              { label: 'PB', value: ratioText(quote.pb) },
            ],
          },
        ],
        orderBook: orderBook ? {
          bids: orderBook.bids.map((level) => ({ price: formatNumber(level.price, digits), volume: String(level.volume) })),
          asks: orderBook.asks.map((level) => ({ price: formatNumber(level.price, digits), volume: String(level.volume) })),
          updatedAt: new Date(orderBook.updatedAt).toLocaleTimeString('zh-CN'),
        } : undefined,
      });
    } catch (error) {
      this.post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
    }
  }

  private async handleMessage(message: any): Promise<void> {
    switch (message?.type) {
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
        this.post({ type: 'toast', message: added ? `已添加 ${target.name}` : `${target.name} 已在自选中` });
        await this.render();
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
        await this.render();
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
      case 'open': {
        this.show('detail', String(message.key));
        break;
      }
      case 'back': {
        this.show('list');
        break;
      }
      case 'toggleWatch': {
        if (!this.currentKey) {
          return;
        }
        if (this.watchlist.has(this.currentKey)) {
          const removed = await this.watchlist.remove(this.currentKey);
          if (removed) {
            this.onRemoved(removed);
          }
        } else {
          const stock = parseStockCode(this.currentKey);
          if (stock) {
            await this.watchlist.add(stock);
          }
        }
        await this.render();
        break;
      }
      case 'refresh': {
        await vscode.commands.executeCommand('stockViewer.refreshWatchlist');
        break;
      }
      case 'chart': {
        const chart = String(message.chart || 'trend') as ChartPeriod;
        if (chart !== 'trend' && chart !== 'day' && chart !== 'week' && chart !== 'month' && chart !== 'chip') {
          return;
        }
        if (!this.currentKey) {
          return;
        }
        const stock = this.watchlist.getItems().find((item) => item.key === this.currentKey)
          ?? parseStockCode(this.currentKey);
        if (!stock) {
          this.post({ type: 'chartError', chart, message: '无法识别该股票代码' });
          return;
        }
        try {
          let data: unknown;
          let stale = false;
          if (chart === 'chip') {
            if (stock.market !== 'cn') {
              this.post({ type: 'chartError', chart, message: '筹码分布目前仅支持 A 股' });
              return;
            }
            const requestedPeriod = String(message.period || '');
            const validPeriods: ChipPeriod[] = ['1m', '3m', '6m', '1y', '10y'];
            const period: ChipPeriod = validPeriods.includes(requestedPeriod as ChipPeriod)
              ? requestedPeriod as ChipPeriod : '1y';
            const quote = await getQuote(stock, false);
            const chip = await getChipDistribution(stock, quote.price, quote.floatShares, period, !!message.force);
            data = chip;
            stale = !!chip.stale;
          } else if (chart === 'trend') {
            const trend = await getTrends(stock, !!message.force);
            data = trend;
            stale = !!(trend as TrendData | undefined)?.stale;
          } else {
            data = await getKlines(stock, chart, !!message.force);
          }
          if (!data || (Array.isArray(data) && data.length === 0)) {
            this.post({ type: 'chartError', chart, message: '暂无图表数据' });
          } else {
            this.post({ type: 'chartData', chart, data, stale });
          }
        } catch (error) {
          this.post({
            type: 'chartError',
            chart,
            message: error instanceof Error ? error.message : String(error),
          });
        }
        break;
      }
    }
  }

  private post(message: unknown): void {
    void this.panel?.webview.postMessage(message);
  }

  private getHtml(): string {
    const webview = this.panel!.webview;
    const css = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'panel.css'));
    const js = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'panel.js'));
    const nonce = getNonce();
    const scheme = vscode.workspace.getConfiguration('ciboule').get<string>('colorScheme', 'cn');

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src ${webview.cspSource} 'nonce-${nonce}';">
  <link rel="stylesheet" href="${css}">
  <title>Stock Viewer</title>
</head>
<body data-scheme="${scheme}">
  <div id="app"></div>
  <div id="toast" class="toast hidden"></div>
  <script nonce="${nonce}" src="${js}"></script>
</body>
</html>`;
  }

  dispose(): void {
    this.panel?.dispose();
    while (this.disposables.length) {
      this.disposables.pop()?.dispose();
    }
  }
}
