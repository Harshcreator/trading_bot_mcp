import express, { Request, Response, Router } from 'express';
import { z } from 'zod';
import { logger } from '../utils/logger.js';
import { binanceService } from '../services/binance.js';
import { ollamaService } from '../services/ollama.js';
import { cacheService } from '../services/cache.js';
import { strategyAgent, riskAgent, executionAgent } from '../agents/index.js';
import { config } from '../config/index.js';

const router: Router = express.Router();

// Middleware for JSON parsing
router.use(express.json());

// Health check endpoint
router.get('/health', async (_req: Request, res: Response) => {
  const health = {
    status: 'ok',
    timestamp: new Date().toISOString(),
    services: {
      redis: cacheService.isConnected(),
      binance: binanceService.isConnected(),
      ollama: await ollamaService.checkHealth().catch(() => false),
    },
  };
  
  const allHealthy = Object.values(health.services).every(Boolean);
  res.status(allHealthy ? 200 : 503).json(health);
});

// Get price
router.get('/price/:symbol', async (req: Request, res: Response) => {
  try {
    const { symbol } = req.params;
    const price = await binanceService.getPrice(symbol.toUpperCase());
    res.json({ symbol: symbol.toUpperCase(), price, timestamp: Date.now() });
  } catch (error) {
    logger.error('Failed to get price', { error });
    res.status(500).json({ error: 'Failed to get price' });
  }
});

// Get order book
router.get('/orderbook/:symbol', async (req: Request, res: Response) => {
  try {
    const { symbol } = req.params;
    const limit = parseInt(req.query.limit as string) || 20;
    const orderBook = await binanceService.getOrderBook(symbol.toUpperCase(), limit);
    res.json(orderBook);
  } catch (error) {
    logger.error('Failed to get order book', { error });
    res.status(500).json({ error: 'Failed to get order book' });
  }
});

// Analyze market
router.post('/analyze', async (req: Request, res: Response) => {
  try {
    const schema = z.object({
      symbol: z.string(),
    });
    const { symbol } = schema.parse(req.body);
    
    const decision = await strategyAgent.analyze(symbol.toUpperCase());
    if (!decision) {
      res.json({ action: 'HOLD', reason: 'No strong signal detected' });
      return;
    }
    res.json(decision);
  } catch (error) {
    logger.error('Failed to analyze market', { error });
    res.status(500).json({ error: 'Failed to analyze market' });
  }
});

// Execute trade
router.post('/trade', async (req: Request, res: Response) => {
  try {
    const schema = z.object({
      symbol: z.string(),
      action: z.enum(['BUY', 'SELL']),
      quantity: z.number().positive(),
      orderType: z.enum(['MARKET', 'LIMIT']).default('MARKET'),
      price: z.number().optional(),
    });
    const { symbol, action, quantity, orderType, price } = schema.parse(req.body);
    
    const symbolUpper = symbol.toUpperCase();
    const currentPrice = price || await binanceService.getPrice(symbolUpper);
    
    const decision = {
      symbol: symbolUpper,
      action,
      quantity,
      price: currentPrice,
      orderType,
      analysis: { action, confidence: 1.0, reasoning: 'Manual trade request' },
      timestamp: Date.now(),
    };

    const assessment = await riskAgent.assessDecision(decision);
    
    if (!assessment.approved) {
      res.status(400).json({
        success: false,
        reason: 'Risk assessment rejected',
        details: assessment.reasons,
      });
      return;
    }

    const orderId = await executionAgent.queueOrder(assessment);
    const result = await executionAgent.executeOrder(orderId);
    
    res.json(result);
  } catch (error) {
    logger.error('Failed to execute trade', { error });
    res.status(500).json({ error: 'Failed to execute trade' });
  }
});

// Get account balance
router.get('/balance', async (_req: Request, res: Response) => {
  try {
    const balances = await binanceService.getAccountBalance();
    const significantBalances = balances.filter(b => b.free > 0 || b.locked > 0);
    res.json(significantBalances);
  } catch (error) {
    logger.error('Failed to get balance', { error });
    res.status(500).json({ error: 'Failed to get balance' });
  }
});

// Get portfolio state
router.get('/portfolio', async (_req: Request, res: Response) => {
  try {
    const portfolio = await riskAgent.getPortfolioState();
    res.json({
      totalValue: portfolio.totalValue,
      availableBalance: portfolio.availableBalance,
      positions: Object.fromEntries(portfolio.positions),
      dailyPnL: portfolio.dailyPnL,
      dailyTradeCount: portfolio.dailyTradeCount,
    });
  } catch (error) {
    logger.error('Failed to get portfolio', { error });
    res.status(500).json({ error: 'Failed to get portfolio' });
  }
});

// Get open orders
router.get('/orders', async (req: Request, res: Response) => {
  try {
    const symbol = req.query.symbol as string | undefined;
    const orders = await binanceService.getOpenOrders(symbol?.toUpperCase());
    res.json(orders);
  } catch (error) {
    logger.error('Failed to get orders', { error });
    res.status(500).json({ error: 'Failed to get orders' });
  }
});

// Cancel order
router.delete('/orders/:symbol/:orderId', async (req: Request, res: Response) => {
  try {
    const { symbol, orderId } = req.params;
    await binanceService.cancelOrder(symbol.toUpperCase(), orderId);
    res.json({ success: true, message: `Order ${orderId} cancelled` });
  } catch (error) {
    logger.error('Failed to cancel order', { error });
    res.status(500).json({ error: 'Failed to cancel order' });
  }
});

// Get trade history
router.get('/trades', async (_req: Request, res: Response) => {
  try {
    const trades = await cacheService.getTodayTrades();
    res.json(trades);
  } catch (error) {
    logger.error('Failed to get trades', { error });
    res.status(500).json({ error: 'Failed to get trades' });
  }
});

// Chat with AI
router.post('/chat', async (req: Request, res: Response) => {
  try {
    const schema = z.object({
      message: z.string(),
      sessionId: z.string().optional().default('default'),
    });
    const { message, sessionId } = schema.parse(req.body);
    
    const response = await ollamaService.chat(sessionId, message);
    res.json({ response });
  } catch (error) {
    logger.error('Failed to chat', { error });
    res.status(500).json({ error: 'Failed to chat' });
  }
});

// Generate trading strategy
router.post('/strategy', async (req: Request, res: Response) => {
  try {
    const schema = z.object({
      symbol: z.string(),
      timeframe: z.string(),
      riskTolerance: z.enum(['low', 'medium', 'high']),
    });
    const { symbol, timeframe, riskTolerance } = schema.parse(req.body);
    
    const strategy = await ollamaService.generateTradingStrategy(
      symbol.toUpperCase(),
      timeframe,
      riskTolerance
    );
    res.json(strategy);
  } catch (error) {
    logger.error('Failed to generate strategy', { error });
    res.status(500).json({ error: 'Failed to generate strategy' });
  }
});

// Start auto trading
router.post('/auto/start', async (req: Request, res: Response) => {
  try {
    const schema = z.object({
      symbols: z.array(z.string()),
    });
    const { symbols } = schema.parse(req.body);
    
    for (const symbol of symbols) {
      await strategyAgent.addSymbol(symbol.toUpperCase());
    }
    strategyAgent.startAutoAnalysis();
    executionAgent.enableAutoExecute();
    
    res.json({
      success: true,
      message: 'Auto trading started',
      symbols: symbols.map(s => s.toUpperCase()),
    });
  } catch (error) {
    logger.error('Failed to start auto trading', { error });
    res.status(500).json({ error: 'Failed to start auto trading' });
  }
});

// Stop auto trading
router.post('/auto/stop', async (_req: Request, res: Response) => {
  try {
    strategyAgent.stopAutoAnalysis();
    executionAgent.disableAutoExecute();
    res.json({ success: true, message: 'Auto trading stopped' });
  } catch (error) {
    logger.error('Failed to stop auto trading', { error });
    res.status(500).json({ error: 'Failed to stop auto trading' });
  }
});

// Get auto trading status
router.get('/auto/status', (_req: Request, res: Response) => {
  res.json({
    autoExecuteEnabled: executionAgent.isAutoExecuteEnabled(),
    watchedSymbols: strategyAgent.getWatchedSymbols(),
    pendingOrders: executionAgent.getPendingOrders().length,
  });
});

export function createApiServer(): express.Application {
  const app = express();
  
  // Request logging middleware
  app.use((req: Request, _res: Response, next) => {
    logger.debug('HTTP Request', { method: req.method, path: req.path });
    next();
  });
  
  app.use('/api', router);
  
  return app;
}

export async function startApiServer(): Promise<void> {
  const app = createApiServer();
  
  app.listen(config.server.port, () => {
    logger.info(`API server listening on port ${config.server.port}`);
  });
}
