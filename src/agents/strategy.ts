import { EventEmitter } from 'events';
import { logger } from '../utils/logger.js';
import { binanceService, Ticker } from '../services/binance.js';
import { ollamaService, MarketContext } from '../services/ollama.js';
import { cacheService } from '../services/cache.js';
import { StrategyDecision } from './types.js';

export class StrategyAgent extends EventEmitter {
  private watchedSymbols: Set<string> = new Set();
  private analysisInterval: NodeJS.Timeout | null = null;
  private readonly analysisIntervalMs = 60000; // 1 minute

  constructor() {
    super();
    this.setupEventHandlers();
  }

  private setupEventHandlers(): void {
    binanceService.on('ticker', (ticker: Ticker) => {
      this.handleTickerUpdate(ticker);
    });
  }

  private async handleTickerUpdate(ticker: Ticker): Promise<void> {
    if (!this.watchedSymbols.has(ticker.symbol)) return;
    
    // Update cache
    await cacheService.setPrice(ticker.symbol, ticker.price);
    
    // Emit price update event
    this.emit('priceUpdate', ticker);
  }

  async addSymbol(symbol: string): Promise<void> {
    this.watchedSymbols.add(symbol);
    logger.info('Symbol added to strategy agent', { symbol });
  }

  removeSymbol(symbol: string): void {
    this.watchedSymbols.delete(symbol);
    logger.info('Symbol removed from strategy agent', { symbol });
  }

  async analyze(symbol: string): Promise<StrategyDecision | null> {
    try {
      logger.debug('Starting market analysis', { symbol });

      // Gather market context
      const [price, orderBook, position] = await Promise.all([
        binanceService.getPrice(symbol),
        binanceService.getOrderBook(symbol, 10).catch(() => null),
        cacheService.getPosition(symbol),
      ]);

      const context: MarketContext = {
        symbol,
        currentPrice: price,
        orderBook: orderBook ? {
          topBid: orderBook.bids[0]?.[0] || 0,
          topAsk: orderBook.asks[0]?.[0] || 0,
          spread: orderBook.asks[0]?.[0] && orderBook.bids[0]?.[0]
            ? ((orderBook.asks[0][0] - orderBook.bids[0][0]) / orderBook.bids[0][0]) * 100
            : 0,
        } : undefined,
        positions: position ? {
          quantity: (position as { quantity: number }).quantity,
          entryPrice: (position as { entryPrice: number }).entryPrice,
          unrealizedPnL: ((position as { quantity: number }).quantity * price) - 
            ((position as { quantity: number }).quantity * (position as { entryPrice: number }).entryPrice),
        } : undefined,
      };

      // Get AI analysis
      const analysis = await ollamaService.analyzeMarket(context);

      if (analysis.action === 'HOLD' || analysis.confidence < 0.6) {
        logger.debug('Strategy agent recommends HOLD', { symbol, confidence: analysis.confidence });
        return null;
      }

      const decision: StrategyDecision = {
        symbol,
        action: analysis.action,
        quantity: analysis.suggestedQuantity || this.calculateDefaultQuantity(price),
        price: analysis.suggestedPrice || price,
        orderType: analysis.suggestedPrice ? 'LIMIT' : 'MARKET',
        stopLoss: analysis.stopLoss,
        takeProfit: analysis.takeProfit,
        analysis,
        timestamp: Date.now(),
      };

      logger.info('Strategy decision made', { decision });
      this.emit('decision', decision);

      return decision;
    } catch (error) {
      logger.error('Strategy analysis failed', { symbol, error });
      return null;
    }
  }

  private calculateDefaultQuantity(price: number): number {
    // Default to $100 worth
    return Math.floor((100 / price) * 10000) / 10000;
  }

  startAutoAnalysis(): void {
    if (this.analysisInterval) {
      logger.warn('Auto analysis already running');
      return;
    }

    logger.info('Starting auto analysis', { 
      symbols: Array.from(this.watchedSymbols),
      intervalMs: this.analysisIntervalMs,
    });

    this.analysisInterval = setInterval(async () => {
      for (const symbol of this.watchedSymbols) {
        await this.analyze(symbol);
        // Small delay between analyses to avoid rate limits
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
    }, this.analysisIntervalMs);
  }

  stopAutoAnalysis(): void {
    if (this.analysisInterval) {
      clearInterval(this.analysisInterval);
      this.analysisInterval = null;
      logger.info('Auto analysis stopped');
    }
  }

  getWatchedSymbols(): string[] {
    return Array.from(this.watchedSymbols);
  }
}

export const strategyAgent = new StrategyAgent();
