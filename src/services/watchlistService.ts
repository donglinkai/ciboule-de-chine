import * as vscode from 'vscode';
import { StockKey, WatchItem } from '../models/stock';
import { getQuote } from './stockApi';

const STORAGE_KEY = 'stockViewer.watchlist';

export class WatchlistService implements vscode.Disposable {
  private items: WatchItem[];
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.items = context.globalState.get<WatchItem[]>(STORAGE_KEY, []);
    context.globalState.setKeysForSync([STORAGE_KEY]);
  }

  getItems(): readonly WatchItem[] {
    return this.items;
  }

  has(key: string): boolean {
    return this.items.some((item) => item.key === key);
  }

  indexOf(key: string): number {
    return this.items.findIndex((item) => item.key === key);
  }

  async add(stock: StockKey, name?: string): Promise<boolean> {
    if (this.has(stock.key)) {
      return false;
    }
    const needsName = !name || name === stock.displayCode;
    this.items.push({ ...stock, name: name || stock.displayCode });
    await this.persist();
    if (needsName) {
      void getQuote(stock).then((quote) => {
        const target = this.items.find((item) => item.key === stock.key);
        if (target && quote.name && quote.name !== target.name) {
          target.name = quote.name;
          void this.persist();
        }
      }).catch(() => undefined);
    }
    return true;
  }

  async remove(key: string): Promise<{ item: WatchItem; index: number } | undefined> {
    const index = this.indexOf(key);
    if (index < 0) {
      return undefined;
    }
    const [item] = this.items.splice(index, 1);
    await this.persist();
    return { item, index };
  }

  async insert(item: WatchItem, index: number): Promise<void> {
    if (this.has(item.key)) {
      return;
    }
    this.items.splice(Math.max(0, Math.min(index, this.items.length)), 0, item);
    await this.persist();
  }

  async move(from: number, to: number): Promise<void> {
    if (from < 0 || from >= this.items.length || to < 0 || to >= this.items.length || from === to) {
      return;
    }
    const [item] = this.items.splice(from, 1);
    this.items.splice(to, 0, item);
    await this.persist();
  }

  async pinToTop(key: string): Promise<void> {
    const index = this.indexOf(key);
    if (index <= 0) {
      return;
    }
    const [item] = this.items.splice(index, 1);
    this.items.unshift(item);
    await this.persist();
  }

  private async persist(): Promise<void> {
    await this.context.globalState.update(STORAGE_KEY, this.items);
    this.emitter.fire();
  }

  dispose(): void {
    this.emitter.dispose();
  }
}
