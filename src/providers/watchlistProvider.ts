import * as vscode from 'vscode';
import { formatNumber, StockQuote, WatchItem } from '../models/stock';
import { getQuotes } from '../services/stockApi';
import { WatchlistService } from '../services/watchlistService';

export class WatchTreeItem extends vscode.TreeItem {
  constructor(
    public readonly watchKey = '',
    public readonly sortIndex = -1,
    item?: WatchItem,
    quote?: StockQuote | Error
  ) {
    super(
      item?.name || (quote && !(quote instanceof Error) ? quote.name : undefined) || item?.displayCode || '还没有自选股，点击 + 添加',
      vscode.TreeItemCollapsibleState.None
    );

    if (!item) {
      this.iconPath = new vscode.ThemeIcon('info');
      this.contextValue = 'empty';
      return;
    }

    this.contextValue = 'watchlistItem';
    this.command = {
      command: 'stockViewer.openWatchlist',
      title: '打开行情',
      arguments: [this.watchKey],
    };

    if (quote instanceof Error || !quote) {
      this.description = `${item.displayCode}  行情获取失败`;
      this.iconPath = new vscode.ThemeIcon('warning');
      this.tooltip = quote instanceof Error ? quote.message : '正在加载行情';
      return;
    }

    const digits = quote.price < 10 ? 3 : 2;
    const sign = quote.changePercent >= 0 ? '+' : '';
    this.description = `${item.displayCode}  ${formatNumber(quote.price, digits)}  ${sign}${formatNumber(quote.changePercent)}%`;
    this.iconPath = new vscode.ThemeIcon(quote.changePercent >= 0 ? 'arrow-up' : 'arrow-down');

    const tooltip = new vscode.MarkdownString();
    tooltip.appendMarkdown(`**${quote.name}** \`${quote.displayCode}\`\n\n`);
    tooltip.appendMarkdown(`现价：${formatNumber(quote.price, digits)}\n\n`);
    tooltip.appendMarkdown(`涨跌：${sign}${formatNumber(quote.change)} (${sign}${formatNumber(quote.changePercent)}%)\n\n`);
    tooltip.appendMarkdown(`更新：${new Date(quote.updatedAt).toLocaleTimeString('zh-CN')}`);
    this.tooltip = tooltip;
  }
}

export class WatchlistProvider
  implements vscode.TreeDataProvider<WatchTreeItem>, vscode.TreeDragAndDropController<WatchTreeItem>, vscode.Disposable
{
  readonly dragMimeTypes = ['application/vnd.stock-viewer.watch'];
  readonly dropMimeTypes = ['application/vnd.stock-viewer.watch'];

  private readonly emitter = new vscode.EventEmitter<WatchTreeItem | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private quotes = new Map<string, StockQuote | Error>();

  constructor(private readonly watchlist: WatchlistService) {
    this.watchlist.onDidChange(() => this.emitter.fire(undefined));
  }

  getTreeItem(element: WatchTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(): WatchTreeItem[] {
    const items = this.watchlist.getItems();
    if (items.length === 0) {
      return [new WatchTreeItem()];
    }
    return items.map((item, index) => new WatchTreeItem(item.key, index, item, this.quotes.get(item.key)));
  }

  async refresh(force = true): Promise<void> {
    const items = this.watchlist.getItems();
    if (items.length === 0) {
      this.quotes.clear();
      this.emitter.fire(undefined);
      return;
    }
    this.quotes = await getQuotes([...items], force);
    this.emitter.fire(undefined);
  }

  getAverageChange(): number {
    const values = [...this.quotes.values()].filter((value): value is StockQuote => !(value instanceof Error));
    if (values.length === 0) {
      return 0;
    }
    return values.reduce((sum, quote) => sum + quote.changePercent, 0) / values.length;
  }

  handleDrag(source: readonly WatchTreeItem[], dataTransfer: vscode.DataTransfer): void {
    const indexes = source.filter((item) => item.sortIndex >= 0).map((item) => item.sortIndex);
    if (indexes.length > 0) {
      dataTransfer.set(this.dragMimeTypes[0], new vscode.DataTransferItem(indexes));
    }
  }

  async handleDrop(target: WatchTreeItem | undefined, dataTransfer: vscode.DataTransfer): Promise<void> {
    const transfer = dataTransfer.get(this.dropMimeTypes[0]);
    if (!transfer) {
      return;
    }
    const indexes = await transfer.value as number[];
    if (!indexes?.length) {
      return;
    }
    let to = target && target.sortIndex >= 0 ? target.sortIndex : this.watchlist.getItems().length - 1;
    for (const from of indexes) {
      await this.watchlist.move(from, to);
      to += from < to ? 1 : 0;
    }
  }

  dispose(): void {
    this.emitter.dispose();
  }
}
