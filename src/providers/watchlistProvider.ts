import * as vscode from 'vscode';
import { formatNumber, Market, marketLabel, StockQuote, WatchItem } from '../models/stock';
import { getQuotes } from '../services/stockApi';
import { WatchlistService } from '../services/watchlistService';

type WatchIcons = Record<Market, vscode.Uri> & {
  up: vscode.Uri;
  down: vscode.Uri;
  stale: vscode.Uri;
};

function createIcons(extensionUri: vscode.Uri): WatchIcons {
  const icon = (name: string): vscode.Uri => vscode.Uri.joinPath(extensionUri, 'images', name);
  return {
    cn: icon('icon-market-cn.svg'),
    hk: icon('icon-market-hk.svg'),
    us: icon('icon-market-us.svg'),
    up: icon('icon-up.svg'),
    down: icon('icon-down.svg'),
    stale: icon('icon-stale.svg'),
  };
}

function averageFor(items: readonly WatchItem[], quotes: ReadonlyMap<string, StockQuote | Error>): number {
  const values = items
    .map((item) => quotes.get(item.key))
    .filter((value): value is StockQuote => !!value && !(value instanceof Error));
  if (values.length === 0) {
    return 0;
  }
  return values.reduce((sum, quote) => sum + quote.changePercent, 0) / values.length;
}

export class WatchTreeItem extends vscode.TreeItem {
  constructor(
    public readonly watchKey = '',
    public readonly sortIndex = -1,
    item?: WatchItem,
    quote?: StockQuote | Error,
    icons?: WatchIcons
  ) {
    const validQuote = quote && !(quote instanceof Error) ? quote : undefined;
    const arrow = validQuote ? (validQuote.stale ? '◌' : validQuote.changePercent >= 0 ? '▲' : '▼') : '';
    const baseLabel = item?.name || validQuote?.name || item?.displayCode || '还没有自选股，点击 + 添加';
    super(baseLabel, vscode.TreeItemCollapsibleState.None);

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
      this.description = `${marketLabel(item.market)} · ${item.displayCode}  行情获取失败`;
      this.iconPath = new vscode.ThemeIcon('warning');
      this.tooltip = quote instanceof Error ? quote.message : '正在加载行情';
      return;
    }

    const digits = quote.price < 10 ? 3 : 2;
    const sign = quote.changePercent >= 0 ? '+' : '';
    const stale = !!quote.stale;
    const percentText = `${sign}${formatNumber(quote.changePercent)}%`;
    const labelText = `${baseLabel}  ${arrow} ${percentText}`;
    this.label = {
      label: labelText,
      highlights: [[baseLabel.length + 2 + arrow.length + 1, labelText.length]],
    };
    this.description = `${marketLabel(item.market)} · ${item.displayCode}  ${formatNumber(quote.price, digits)}${stale ? ' ·缓存' : ''}`;
    this.iconPath = stale
      ? (icons?.stale ?? new vscode.ThemeIcon('history'))
      : quote.changePercent >= 0
        ? (icons?.up ?? new vscode.ThemeIcon('arrow-up'))
        : (icons?.down ?? new vscode.ThemeIcon('arrow-down'));

    const tooltip = new vscode.MarkdownString();
    tooltip.appendMarkdown(`**${quote.name}** \`${quote.displayCode}\` · ${marketLabel(quote.market)}\n\n`);
    tooltip.appendMarkdown(`现价：${formatNumber(quote.price, digits)}\n\n`);
    tooltip.appendMarkdown(`涨跌：${sign}${formatNumber(quote.change)} (${sign}${formatNumber(quote.changePercent)}%)\n\n`);
    tooltip.appendMarkdown(`数据源：${quote.source}\n\n`);
    tooltip.appendMarkdown(`更新：${new Date(quote.updatedAt).toLocaleTimeString('zh-CN')}${stale ? '（上次成功获取的缓存）' : ''}`);
    this.tooltip = tooltip;
  }
}

export class WatchGroupItem extends vscode.TreeItem {
  constructor(
    public readonly market: Market,
    public readonly children: WatchTreeItem[],
    average: number,
    icon?: vscode.Uri
  ) {
    const groupLabel = marketLabel(market);
    super(groupLabel, vscode.TreeItemCollapsibleState.Expanded);
    const sign = average >= 0 ? '+' : '';
    const text = `${groupLabel}  ${sign}${average.toFixed(2)}%`;
    this.label = { label: text, highlights: [[groupLabel.length + 2, text.length]] };
    this.description = `${children.length} 只`;
    this.iconPath = icon ?? new vscode.ThemeIcon(
      market === 'hk' ? 'cloud' : market === 'us' ? 'rocket' : 'globe'
    );
    this.contextValue = 'watchGroup';
    const tooltip = new vscode.MarkdownString();
    tooltip.appendMarkdown(`**${groupLabel}**\n\n`);
    tooltip.appendMarkdown(`${children.length} 只自选股 · 平均涨跌 ${sign}${average.toFixed(2)}%`);
    this.tooltip = tooltip;
  }
}

export type WatchTreeNode = WatchGroupItem | WatchTreeItem;

export class WatchlistProvider
  implements vscode.TreeDataProvider<WatchTreeNode>, vscode.TreeDragAndDropController<WatchTreeNode>, vscode.Disposable
{
  readonly dragMimeTypes = ['application/vnd.stock-viewer.watch'];
  readonly dropMimeTypes = ['application/vnd.stock-viewer.watch'];

  private readonly emitter = new vscode.EventEmitter<WatchTreeNode | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private quotes = new Map<string, StockQuote | Error>();
  private readonly icons: WatchIcons;

  constructor(private readonly watchlist: WatchlistService, extensionUri: vscode.Uri) {
    this.icons = createIcons(extensionUri);
    this.watchlist.onDidChange(() => this.emitter.fire(undefined));
  }

  getTreeItem(element: WatchTreeNode): vscode.TreeItem {
    return element;
  }

  getChildren(element?: WatchTreeNode): WatchTreeNode[] {
    if (element instanceof WatchGroupItem) {
      return element.children;
    }
    if (element) {
      return [];
    }

    const items = this.watchlist.getItems();
    if (items.length === 0) {
      return [new WatchTreeItem()];
    }

    const nodes: WatchTreeNode[] = [];
    for (const market of ['cn', 'hk', 'us'] as Market[]) {
      const entries = items
        .map((item, index) => ({ item, index }))
        .filter(({ item }) => item.market === market);
      if (entries.length === 0) {
        continue;
      }
      const children = entries.map(
        ({ item, index }) => new WatchTreeItem(item.key, index, item, this.quotes.get(item.key), this.icons)
      );
      const average = averageFor(entries.map(({ item }) => item), this.quotes);
      nodes.push(new WatchGroupItem(market, children, average, this.icons[market]));
    }
    return nodes;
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
    return averageFor(this.watchlist.getItems(), this.quotes);
  }

  handleDrag(source: readonly WatchTreeNode[], dataTransfer: vscode.DataTransfer): void {
    const indexes = source
      .filter((item): item is WatchTreeItem => item instanceof WatchTreeItem)
      .filter((item) => item.sortIndex >= 0)
      .map((item) => item.sortIndex);
    if (indexes.length > 0) {
      dataTransfer.set(this.dragMimeTypes[0], new vscode.DataTransferItem(indexes));
    }
  }

  async handleDrop(target: WatchTreeNode | undefined, dataTransfer: vscode.DataTransfer): Promise<void> {
    const transfer = dataTransfer.get(this.dropMimeTypes[0]);
    if (!transfer) {
      return;
    }
    const indexes = await transfer.value as number[];
    if (!indexes?.length) {
      return;
    }

    const items = this.watchlist.getItems();
    let to = items.length - 1;
    if (target instanceof WatchTreeItem && target.sortIndex >= 0) {
      to = target.sortIndex;
    } else if (target instanceof WatchGroupItem) {
      const groupIndexes = items
        .map((item, index) => ({ item, index }))
        .filter(({ item }) => item.market === target.market)
        .map(({ index }) => index);
      if (groupIndexes.length > 0) {
        to = groupIndexes[groupIndexes.length - 1];
      }
    }

    for (const from of indexes) {
      await this.watchlist.move(from, to);
      to += from < to ? 1 : 0;
    }
  }

  dispose(): void {
    this.emitter.dispose();
  }
}
