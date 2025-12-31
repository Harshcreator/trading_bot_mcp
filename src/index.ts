import dotenv from 'dotenv';
dotenv.config();

import { logger } from './utils/logger.js';
import { cacheService } from './services/cache.js';
import { binanceService } from './services/binance.js';
import { ollamaService } from './services/ollama.js';
import { strategyAgent, riskAgent, executionAgent } from './agents/index.js';
import { startApiServer } from './mcp/http-server.js';

async function gracefulShutdown(signal: string): Promise<void> {
  logger.info(`Received ${signal}, shutting down gracefully...`);
  
  // Stop auto trading
  strategyAgent.stopAutoAnalysis();
  executionAgent.disableAutoExecute();
  
  // Disconnect services
  binanceService.disconnect();
  await cacheService.disconnect();
  
  logger.info('Shutdown complete');
  process.exit(0);
}

async function main(): Promise<void> {
  logger.info('Starting Trading AI Agent...');
  logger.info('Environment:', { nodeEnv: process.env.NODE_ENV });

  // Setup graceful shutdown handlers
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));

  // Initialize services
  try {
    logger.info('Connecting to Redis...');
    await cacheService.connect();
    logger.info('Redis connected');
  } catch (error) {
    logger.error('Failed to connect to Redis', { error });
    process.exit(1);
  }

  // Check Ollama health
  try {
    logger.info('Checking Ollama health...');
    const ollamaHealthy = await ollamaService.checkHealth();
    if (ollamaHealthy) {
      logger.info('Ollama is healthy');
    } else {
      logger.warn('Ollama is not responding - AI features may not work');
    }
  } catch (error) {
    logger.warn('Ollama health check failed', { error });
  }

  // Connect to Binance WebSocket
  const defaultSymbols = ['BTCUSDT', 'ETHUSDT', 'BNBUSDT'];
  try {
    logger.info('Connecting to Binance WebSocket...', { symbols: defaultSymbols });
    await binanceService.connect(defaultSymbols);
    
    // Add symbols to strategy agent
    for (const symbol of defaultSymbols) {
      await strategyAgent.addSymbol(symbol);
    }
    
    logger.info('Binance WebSocket connected');
  } catch (error) {
    logger.warn('Failed to connect to Binance WebSocket', { error });
  }

  // Setup event handlers
  setupEventHandlers();

  // Start HTTP API server
  await startApiServer();

  logger.info('Trading AI Agent started successfully!');
  logger.info('API available at http://localhost:3000/api');
  logger.info('Endpoints:');
  logger.info('  GET  /api/health - Health check');
  logger.info('  GET  /api/price/:symbol - Get price');
  logger.info('  GET  /api/orderbook/:symbol - Get order book');
  logger.info('  POST /api/analyze - Analyze market');
  logger.info('  POST /api/trade - Execute trade');
  logger.info('  GET  /api/balance - Get account balance');
  logger.info('  GET  /api/portfolio - Get portfolio state');
  logger.info('  GET  /api/orders - Get open orders');
  logger.info('  GET  /api/trades - Get trade history');
  logger.info('  POST /api/chat - Chat with AI');
  logger.info('  POST /api/strategy - Generate strategy');
  logger.info('  POST /api/auto/start - Start auto trading');
  logger.info('  POST /api/auto/stop - Stop auto trading');
  logger.info('  GET  /api/auto/status - Get auto trading status');
}

function setupEventHandlers(): void {
  // Strategy agent events
  strategyAgent.on('decision', async (decision) => {
    logger.info('Strategy decision received', { 
      symbol: decision.symbol, 
      action: decision.action,
      confidence: decision.analysis.confidence,
    });
    
    // Automatically assess risk for auto trading
    if (executionAgent.isAutoExecuteEnabled()) {
      const assessment = await riskAgent.assessDecision(decision);
      if (assessment.approved) {
        await executionAgent.queueOrder(assessment);
      }
    }
  });

  strategyAgent.on('priceUpdate', (ticker) => {
    logger.debug('Price update', { symbol: ticker.symbol, price: ticker.price });
  });

  // Risk agent events
  riskAgent.on('approved', (assessment) => {
    logger.info('Risk assessment approved', { 
      symbol: assessment.originalDecision.symbol,
      riskScore: assessment.riskScore,
    });
  });

  riskAgent.on('rejected', (assessment) => {
    logger.warn('Risk assessment rejected', { 
      symbol: assessment.originalDecision.symbol,
      reasons: assessment.reasons,
    });
  });

  // Execution agent events
  executionAgent.on('orderQueued', (order) => {
    logger.info('Order queued', { orderId: order.id, symbol: order.symbol });
  });

  executionAgent.on('orderFilled', (result) => {
    logger.info('Order filled', { 
      orderId: result.id, 
      trade: result.trade,
    });
  });

  executionAgent.on('orderFailed', (result) => {
    logger.error('Order failed', { 
      orderId: result.id, 
      error: result.error,
    });
  });

  // Binance events
  binanceService.on('disconnected', () => {
    logger.error('Binance WebSocket disconnected - auto trading paused');
    strategyAgent.stopAutoAnalysis();
    executionAgent.disableAutoExecute();
  });
}

main().catch((error) => {
  logger.error('Fatal error', { error });
  process.exit(1);
});
