import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { logger } from '../utils/logger.js';
import { binanceService } from '../services/binance.js';
import { ollamaService } from '../services/ollama.js';
import { cacheService } from '../services/cache.js';
import { strategyAgent, riskAgent, executionAgent } from '../agents/index.js';

// Create the MCP server instance
const server = new McpServer({
  name: 'trading-bot-mcp',
  version: '1.0.0',
});

// ============== TRADING TOOLS ==============

server.tool(
  'get_price',
  'Get the current price of a trading pair',
  {
    symbol: z.string().describe('Trading symbol (e.g., BTCUSDT, ETHUSDT)'),
  },
  async ({ symbol }) => {
    try {
      const price = await binanceService.getPrice(symbol.toUpperCase());
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ symbol: symbol.toUpperCase(), price, timestamp: Date.now() }),
          },
        ],
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Error: ${error instanceof Error ? error.message : 'Unknown error'}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  'get_order_book',
  'Get the order book for a trading pair',
  {
    symbol: z.string().describe('Trading symbol (e.g., BTCUSDT)'),
    limit: z.number().optional().default(20).describe('Number of orders to return'),
  },
  async ({ symbol, limit }) => {
    try {
      const orderBook = await binanceService.getOrderBook(symbol.toUpperCase(), limit);
      return {
        content: [{ type: 'text', text: JSON.stringify(orderBook) }],
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Error: ${error instanceof Error ? error.message : 'Unknown error'}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  'analyze_market',
  'Use AI to analyze market conditions and get trading recommendations',
  {
    symbol: z.string().describe('Trading symbol to analyze'),
  },
  async ({ symbol }) => {
    try {
      const decision = await strategyAgent.analyze(symbol.toUpperCase());
      if (!decision) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ action: 'HOLD', reason: 'No strong signal detected' }) }],
        };
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(decision) }],
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Error: ${error instanceof Error ? error.message : 'Unknown error'}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  'execute_trade',
  'Execute a buy or sell order (requires risk approval)',
  {
    symbol: z.string().describe('Trading symbol'),
    action: z.enum(['BUY', 'SELL']).describe('Trade action'),
    quantity: z.number().positive().describe('Quantity to trade'),
    orderType: z.enum(['MARKET', 'LIMIT']).default('MARKET').describe('Order type'),
    price: z.number().optional().describe('Limit price (required for LIMIT orders)'),
  },
  async ({ symbol, action, quantity, orderType, price }) => {
    try {
      const symbolUpper = symbol.toUpperCase();
      const currentPrice = price || await binanceService.getPrice(symbolUpper);
      
      // Create a mock decision for risk assessment
      const decision = {
        symbol: symbolUpper,
        action,
        quantity,
        price: currentPrice,
        orderType,
        analysis: {
          action,
          confidence: 1.0,
          reasoning: 'Manual trade request',
        },
        timestamp: Date.now(),
      };

      // Assess risk
      const assessment = await riskAgent.assessDecision(decision);
      
      if (!assessment.approved) {
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                success: false,
                reason: 'Risk assessment rejected',
                details: assessment.reasons,
              }),
            },
          ],
        };
      }

      // Queue and execute
      const orderId = await executionAgent.queueOrder(assessment);
      const result = await executionAgent.executeOrder(orderId);

      return {
        content: [{ type: 'text', text: JSON.stringify(result) }],
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Error: ${error instanceof Error ? error.message : 'Unknown error'}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  'get_account_balance',
  'Get account balance and available funds',
  {},
  async () => {
    try {
      const balances = await binanceService.getAccountBalance();
      const significantBalances = balances.filter(b => b.free > 0 || b.locked > 0);
      return {
        content: [{ type: 'text', text: JSON.stringify(significantBalances) }],
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Error: ${error instanceof Error ? error.message : 'Unknown error'}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  'get_open_orders',
  'Get all open orders',
  {
    symbol: z.string().optional().describe('Filter by symbol (optional)'),
  },
  async ({ symbol }) => {
    try {
      const orders = await binanceService.getOpenOrders(symbol?.toUpperCase());
      return {
        content: [{ type: 'text', text: JSON.stringify(orders) }],
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Error: ${error instanceof Error ? error.message : 'Unknown error'}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  'cancel_order',
  'Cancel an open order',
  {
    symbol: z.string().describe('Trading symbol'),
    orderId: z.string().describe('Order ID to cancel'),
  },
  async ({ symbol, orderId }) => {
    try {
      await binanceService.cancelOrder(symbol.toUpperCase(), orderId);
      return {
        content: [{ type: 'text', text: JSON.stringify({ success: true, message: `Order ${orderId} cancelled` }) }],
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Error: ${error instanceof Error ? error.message : 'Unknown error'}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  'get_portfolio_state',
  'Get current portfolio state including positions and P&L',
  {},
  async () => {
    try {
      const portfolio = await riskAgent.getPortfolioState();
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              totalValue: portfolio.totalValue,
              availableBalance: portfolio.availableBalance,
              positions: Object.fromEntries(portfolio.positions),
              dailyPnL: portfolio.dailyPnL,
              dailyTradeCount: portfolio.dailyTradeCount,
            }),
          },
        ],
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Error: ${error instanceof Error ? error.message : 'Unknown error'}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  'get_trade_history',
  'Get today\'s trade history',
  {},
  async () => {
    try {
      const trades = await cacheService.getTodayTrades();
      return {
        content: [{ type: 'text', text: JSON.stringify(trades) }],
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Error: ${error instanceof Error ? error.message : 'Unknown error'}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  'chat_with_ai',
  'Have a conversation with the trading AI assistant',
  {
    message: z.string().describe('Your message to the AI'),
    sessionId: z.string().optional().default('default').describe('Session ID for conversation context'),
  },
  async ({ message, sessionId }) => {
    try {
      const response = await ollamaService.chat(sessionId, message);
      return {
        content: [{ type: 'text', text: response }],
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Error: ${error instanceof Error ? error.message : 'Unknown error'}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  'generate_strategy',
  'Generate a trading strategy for a symbol',
  {
    symbol: z.string().describe('Trading symbol'),
    timeframe: z.string().describe('Timeframe (e.g., 1h, 4h, 1d)'),
    riskTolerance: z.enum(['low', 'medium', 'high']).describe('Risk tolerance level'),
  },
  async ({ symbol, timeframe, riskTolerance }) => {
    try {
      const strategy = await ollamaService.generateTradingStrategy(
        symbol.toUpperCase(),
        timeframe,
        riskTolerance
      );
      return {
        content: [{ type: 'text', text: JSON.stringify(strategy) }],
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Error: ${error instanceof Error ? error.message : 'Unknown error'}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  'start_auto_trading',
  'Start automated trading for specified symbols',
  {
    symbols: z.array(z.string()).describe('List of symbols to trade'),
  },
  async ({ symbols }) => {
    try {
      for (const symbol of symbols) {
        await strategyAgent.addSymbol(symbol.toUpperCase());
      }
      strategyAgent.startAutoAnalysis();
      executionAgent.enableAutoExecute();
      
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: true,
              message: 'Auto trading started',
              symbols: symbols.map(s => s.toUpperCase()),
            }),
          },
        ],
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Error: ${error instanceof Error ? error.message : 'Unknown error'}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  'stop_auto_trading',
  'Stop automated trading',
  {},
  async () => {
    try {
      strategyAgent.stopAutoAnalysis();
      executionAgent.disableAutoExecute();
      
      return {
        content: [{ type: 'text', text: JSON.stringify({ success: true, message: 'Auto trading stopped' }) }],
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Error: ${error instanceof Error ? error.message : 'Unknown error'}` }],
        isError: true,
      };
    }
  }
);

// ============== RESOURCES ==============

server.resource(
  'market://prices',
  'Current prices for watched symbols',
  async () => {
    const symbols = strategyAgent.getWatchedSymbols();
    const prices: Record<string, number> = {};
    
    for (const symbol of symbols) {
      try {
        prices[symbol] = await binanceService.getPrice(symbol);
      } catch {
        prices[symbol] = 0;
      }
    }
    
    return {
      contents: [
        {
          uri: 'market://prices',
          mimeType: 'application/json',
          text: JSON.stringify(prices),
        },
      ],
    };
  }
);

server.resource(
  'portfolio://state',
  'Current portfolio state',
  async () => {
    try {
      const portfolio = await riskAgent.getPortfolioState();
      return {
        contents: [
          {
            uri: 'portfolio://state',
            mimeType: 'application/json',
            text: JSON.stringify({
              totalValue: portfolio.totalValue,
              availableBalance: portfolio.availableBalance,
              positions: Object.fromEntries(portfolio.positions),
              dailyPnL: portfolio.dailyPnL,
              dailyTradeCount: portfolio.dailyTradeCount,
            }),
          },
        ],
      };
    } catch {
      return {
        contents: [
          {
            uri: 'portfolio://state',
            mimeType: 'application/json',
            text: JSON.stringify({ error: 'Failed to fetch portfolio state' }),
          },
        ],
      };
    }
  }
);

// ============== PROMPTS ==============

server.prompt(
  'analyze-trade',
  'Analyze a potential trade',
  {
    symbol: z.string().describe('Trading symbol to analyze'),
    action: z.enum(['BUY', 'SELL']).describe('Trade action'),
  },
  async ({ symbol, action }) => ({
    messages: [
      {
        role: 'user',
        content: {
          type: 'text',
          text: `Analyze a potential ${action} trade for ${symbol}. Consider current market conditions, price trends, and risk factors. Provide a detailed recommendation.`,
        },
      },
    ],
  })
);

server.prompt(
  'market-overview',
  'Get a market overview for cryptocurrencies',
  {},
  async () => ({
    messages: [
      {
        role: 'user',
        content: {
          type: 'text',
          text: 'Provide a comprehensive overview of the current cryptocurrency market conditions, including major trends, sentiment, and potential opportunities.',
        },
      },
    ],
  })
);

// ============== SERVER STARTUP ==============

async function main(): Promise<void> {
  logger.info('Starting MCP trading server...');

  // Initialize services
  await cacheService.connect();
  
  // Check Ollama health
  const ollamaHealthy = await ollamaService.checkHealth();
  if (!ollamaHealthy) {
    logger.warn('Ollama service is not healthy - AI features may not work');
  }

  // Connect to Binance WebSocket for common pairs
  const defaultSymbols = ['BTCUSDT', 'ETHUSDT'];
  try {
    await binanceService.connect(defaultSymbols);
    for (const symbol of defaultSymbols) {
      await strategyAgent.addSymbol(symbol);
    }
  } catch (error) {
    logger.warn('Failed to connect to Binance WebSocket', { error });
  }

  // Start the MCP server with stdio transport
  const transport = new StdioServerTransport();
  await server.connect(transport);

  logger.info('MCP trading server started successfully');
}

main().catch((error) => {
  logger.error('Failed to start MCP server', { error });
  process.exit(1);
});
