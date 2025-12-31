import { Ollama } from 'ollama';
import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';
import { CircuitBreaker } from '../utils/circuit-breaker.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface TradingAnalysis {
  action: 'BUY' | 'SELL' | 'HOLD';
  confidence: number;
  reasoning: string;
  suggestedPrice?: number;
  suggestedQuantity?: number;
  stopLoss?: number;
  takeProfit?: number;
}

export interface MarketContext {
  symbol: string;
  currentPrice: number;
  priceChange24h?: number;
  volume24h?: number;
  orderBook?: {
    topBid: number;
    topAsk: number;
    spread: number;
  };
  positions?: {
    quantity: number;
    entryPrice: number;
    unrealizedPnL: number;
  };
  recentTrades?: {
    side: string;
    price: number;
    quantity: number;
    timestamp: number;
  }[];
}

export class OllamaService {
  private client: Ollama;
  private circuitBreaker: CircuitBreaker;
  private conversationHistory: Map<string, ChatMessage[]> = new Map();

  constructor() {
    this.client = new Ollama({
      host: config.ollama.host,
    });

    this.circuitBreaker = new CircuitBreaker({
      name: 'ollama-api',
      failureThreshold: 3,
      resetTimeout: 60000,
    });
  }

  async checkHealth(): Promise<boolean> {
    try {
      const response = await this.client.list();
      const hasModel = response.models.some(m => m.name.includes(config.ollama.model));
      
      if (!hasModel) {
        logger.warn(`Model ${config.ollama.model} not found, available models:`, {
          models: response.models.map(m => m.name),
        });
      }
      
      return true;
    } catch (error) {
      logger.error('Ollama health check failed', { error });
      return false;
    }
  }

  async analyzeMarket(context: MarketContext): Promise<TradingAnalysis> {
    return this.circuitBreaker.execute(async () => {
      const systemPrompt = `You are an expert cryptocurrency trading analyst AI. Analyze market data and provide trading recommendations.

Your analysis must be returned as valid JSON with this exact structure:
{
  "action": "BUY" | "SELL" | "HOLD",
  "confidence": 0.0 to 1.0,
  "reasoning": "detailed explanation",
  "suggestedPrice": number or null,
  "suggestedQuantity": number or null,
  "stopLoss": number or null,
  "takeProfit": number or null
}

Consider these factors:
1. Current price trends and momentum
2. Order book depth and spread
3. Risk/reward ratio
4. Position sizing based on available capital
5. Market volatility

Be conservative with confidence scores. Only recommend action if confidence > 0.6.`;

      const userPrompt = `Analyze this market data for ${context.symbol}:

Current Price: $${context.currentPrice.toFixed(2)}
${context.priceChange24h !== undefined ? `24h Change: ${context.priceChange24h.toFixed(2)}%` : ''}
${context.volume24h !== undefined ? `24h Volume: $${context.volume24h.toLocaleString()}` : ''}
${context.orderBook ? `
Order Book:
- Top Bid: $${context.orderBook.topBid.toFixed(2)}
- Top Ask: $${context.orderBook.topAsk.toFixed(2)}
- Spread: ${context.orderBook.spread.toFixed(4)}%
` : ''}
${context.positions ? `
Current Position:
- Quantity: ${context.positions.quantity}
- Entry Price: $${context.positions.entryPrice.toFixed(2)}
- Unrealized P&L: $${context.positions.unrealizedPnL.toFixed(2)}
` : 'No current position'}

Provide your trading analysis as JSON.`;

      const response = await this.client.chat({
        model: config.ollama.model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        format: 'json',
        options: {
          temperature: 0.3,
          num_predict: 500,
        },
      });

      try {
        const analysis = JSON.parse(response.message.content) as TradingAnalysis;
        logger.debug('Market analysis completed', { symbol: context.symbol, analysis });
        return analysis;
      } catch {
        logger.error('Failed to parse Ollama response', { content: response.message.content });
        return {
          action: 'HOLD',
          confidence: 0,
          reasoning: 'Failed to parse AI response',
        };
      }
    });
  }

  async assessRisk(
    proposedTrade: {
      symbol: string;
      side: 'BUY' | 'SELL';
      quantity: number;
      price: number;
    },
    portfolio: {
      totalValue: number;
      positions: Map<string, { quantity: number; value: number }>;
      dailyPnL: number;
    }
  ): Promise<{
    approved: boolean;
    riskScore: number;
    reasons: string[];
    adjustedQuantity?: number;
  }> {
    return this.circuitBreaker.execute(async () => {
      const systemPrompt = `You are a risk management AI for cryptocurrency trading. 
Evaluate proposed trades against risk parameters and portfolio exposure.

Return your assessment as JSON:
{
  "approved": boolean,
  "riskScore": 0.0 to 1.0 (1.0 = highest risk),
  "reasons": ["reason1", "reason2"],
  "adjustedQuantity": number or null
}

Risk parameters:
- Max position size: ${config.trading.maxPositionSize} USD
- Max risk per trade: ${config.trading.riskPercentage * 100}% of portfolio
- Max daily trades: ${config.trading.maxDailyTrades}`;

      const tradeValue = proposedTrade.quantity * proposedTrade.price;
      const existingPosition = portfolio.positions.get(proposedTrade.symbol);
      
      const userPrompt = `Evaluate this proposed trade:

Trade Details:
- Symbol: ${proposedTrade.symbol}
- Side: ${proposedTrade.side}
- Quantity: ${proposedTrade.quantity}
- Price: $${proposedTrade.price.toFixed(2)}
- Trade Value: $${tradeValue.toFixed(2)}

Portfolio Status:
- Total Value: $${portfolio.totalValue.toFixed(2)}
- Daily P&L: $${portfolio.dailyPnL.toFixed(2)}
- Existing Position in ${proposedTrade.symbol}: ${existingPosition ? `${existingPosition.quantity} ($${existingPosition.value.toFixed(2)})` : 'None'}

Provide your risk assessment as JSON.`;

      const response = await this.client.chat({
        model: config.ollama.model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        format: 'json',
        options: {
          temperature: 0.1,
          num_predict: 300,
        },
      });

      try {
        const assessment = JSON.parse(response.message.content);
        logger.debug('Risk assessment completed', { proposedTrade, assessment });
        return assessment;
      } catch {
        logger.error('Failed to parse risk assessment', { content: response.message.content });
        return {
          approved: false,
          riskScore: 1.0,
          reasons: ['Failed to parse risk assessment - rejecting for safety'],
        };
      }
    });
  }

  async chat(sessionId: string, message: string): Promise<string> {
    return this.circuitBreaker.execute(async () => {
      const history = this.conversationHistory.get(sessionId) || [];
      
      const systemMessage: ChatMessage = {
        role: 'system',
        content: `You are an AI trading assistant. Help users understand market conditions, 
explain trading strategies, and provide educational information about cryptocurrency trading.
Never provide financial advice or guarantee returns. Always remind users of the risks involved.`,
      };

      const messages = [
        systemMessage,
        ...history,
        { role: 'user' as const, content: message },
      ];

      const response = await this.client.chat({
        model: config.ollama.model,
        messages,
        options: {
          temperature: 0.7,
          num_predict: 1000,
        },
      });

      // Update conversation history
      history.push({ role: 'user', content: message });
      history.push({ role: 'assistant', content: response.message.content });
      
      // Keep only last 10 exchanges
      if (history.length > 20) {
        history.splice(0, 2);
      }
      
      this.conversationHistory.set(sessionId, history);

      return response.message.content;
    });
  }

  clearConversation(sessionId: string): void {
    this.conversationHistory.delete(sessionId);
    logger.debug('Conversation cleared', { sessionId });
  }

  async generateTradingStrategy(
    symbol: string,
    timeframe: string,
    riskTolerance: 'low' | 'medium' | 'high'
  ): Promise<{
    strategy: string;
    entryConditions: string[];
    exitConditions: string[];
    riskManagement: string[];
  }> {
    return this.circuitBreaker.execute(async () => {
      const systemPrompt = `You are a trading strategy expert. Create detailed trading strategies 
based on user requirements. Return your strategy as JSON:
{
  "strategy": "strategy name and description",
  "entryConditions": ["condition1", "condition2"],
  "exitConditions": ["condition1", "condition2"],
  "riskManagement": ["rule1", "rule2"]
}`;

      const userPrompt = `Create a ${riskTolerance} risk trading strategy for ${symbol} on a ${timeframe} timeframe.`;

      const response = await this.client.chat({
        model: config.ollama.model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        format: 'json',
        options: {
          temperature: 0.5,
          num_predict: 800,
        },
      });

      try {
        return JSON.parse(response.message.content);
      } catch {
        return {
          strategy: 'Failed to generate strategy',
          entryConditions: [],
          exitConditions: [],
          riskManagement: [],
        };
      }
    });
  }
}

export const ollamaService = new OllamaService();
