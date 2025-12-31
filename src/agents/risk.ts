import { EventEmitter } from 'events';
import { logger } from '../utils/logger.js';
import { config } from '../config/index.js';
import { ollamaService } from '../services/ollama.js';
import { cacheService } from '../services/cache.js';
import { binanceService, AccountBalance } from '../services/binance.js';
import { StrategyDecision, RiskAssessment, PortfolioState } from './types.js';

export class RiskAgent extends EventEmitter {
  private portfolioState: PortfolioState | null = null;
  private lastBalanceUpdate = 0;
  private readonly balanceUpdateInterval = 30000; // 30 seconds

  constructor() {
    super();
  }

  async updatePortfolioState(): Promise<PortfolioState> {
    try {
      const balances = await binanceService.getAccountBalance();
      const positions = await cacheService.getAllPositions();
      const todayTrades = await cacheService.getTodayTrades();
      
      // Calculate total value and available balance
      let totalValue = 0;
      let availableBalance = 0;
      
      const usdtBalance = balances.find((b: AccountBalance) => b.asset === 'USDT');
      if (usdtBalance) {
        availableBalance = usdtBalance.free;
        totalValue += usdtBalance.free + usdtBalance.locked;
      }

      // Calculate position values
      const positionMap = new Map<string, { quantity: number; value: number; entryPrice: number }>();
      
      for (const [symbol, position] of positions) {
        const pos = position as { quantity: number; entryPrice: number };
        try {
          const currentPrice = await binanceService.getPrice(symbol);
          const value = pos.quantity * currentPrice;
          totalValue += value;
          positionMap.set(symbol, {
            quantity: pos.quantity,
            value,
            entryPrice: pos.entryPrice,
          });
        } catch {
          logger.warn('Failed to get price for position', { symbol });
        }
      }

      // Calculate daily P&L
      const dailyPnL = todayTrades.reduce((sum, trade) => {
        const t = trade as { side: string; quantity: number; price: number };
        return sum + (t.side === 'SELL' ? t.quantity * t.price : -t.quantity * t.price);
      }, 0);

      this.portfolioState = {
        totalValue,
        availableBalance,
        positions: positionMap,
        dailyPnL,
        dailyTradeCount: todayTrades.length,
      };

      this.lastBalanceUpdate = Date.now();
      logger.debug('Portfolio state updated', { 
        totalValue, 
        availableBalance, 
        positionCount: positionMap.size,
        dailyTradeCount: todayTrades.length,
      });

      return this.portfolioState;
    } catch (error) {
      logger.error('Failed to update portfolio state', { error });
      throw error;
    }
  }

  async getPortfolioState(): Promise<PortfolioState> {
    if (!this.portfolioState || Date.now() - this.lastBalanceUpdate > this.balanceUpdateInterval) {
      return this.updatePortfolioState();
    }
    return this.portfolioState;
  }

  async assessDecision(decision: StrategyDecision): Promise<RiskAssessment> {
    try {
      logger.debug('Assessing risk for decision', { symbol: decision.symbol, action: decision.action });

      const portfolio = await this.getPortfolioState();

      // Basic rule-based checks first
      const basicChecks = this.performBasicChecks(decision, portfolio);
      if (!basicChecks.passed) {
        const assessment: RiskAssessment = {
          approved: false,
          originalDecision: decision,
          riskScore: 1.0,
          reasons: basicChecks.reasons,
          timestamp: Date.now(),
        };
        this.emit('rejected', assessment);
        return assessment;
      }

      // AI-powered risk assessment
      const aiAssessment = await ollamaService.assessRisk(
        {
          symbol: decision.symbol,
          side: decision.action as 'BUY' | 'SELL',
          quantity: decision.quantity,
          price: decision.price,
        },
        {
          totalValue: portfolio.totalValue,
          positions: portfolio.positions,
          dailyPnL: portfolio.dailyPnL,
        }
      );

      const assessment: RiskAssessment = {
        approved: aiAssessment.approved,
        originalDecision: decision,
        adjustedQuantity: aiAssessment.adjustedQuantity,
        riskScore: aiAssessment.riskScore,
        reasons: aiAssessment.reasons,
        timestamp: Date.now(),
      };

      if (assessment.approved) {
        logger.info('Risk assessment approved', { symbol: decision.symbol, riskScore: assessment.riskScore });
        this.emit('approved', assessment);
      } else {
        logger.warn('Risk assessment rejected', { symbol: decision.symbol, reasons: assessment.reasons });
        this.emit('rejected', assessment);
      }

      return assessment;
    } catch (error) {
      logger.error('Risk assessment failed', { error });
      return {
        approved: false,
        originalDecision: decision,
        riskScore: 1.0,
        reasons: ['Risk assessment system error - rejecting for safety'],
        timestamp: Date.now(),
      };
    }
  }

  private performBasicChecks(
    decision: StrategyDecision,
    portfolio: PortfolioState
  ): { passed: boolean; reasons: string[] } {
    const reasons: string[] = [];

    // Check daily trade limit
    if (portfolio.dailyTradeCount >= config.trading.maxDailyTrades) {
      reasons.push(`Daily trade limit reached (${config.trading.maxDailyTrades})`);
    }

    // Check position size limit
    const tradeValue = decision.quantity * decision.price;
    if (tradeValue > config.trading.maxPositionSize) {
      reasons.push(`Trade value $${tradeValue.toFixed(2)} exceeds max position size $${config.trading.maxPositionSize}`);
    }

    // Check risk percentage
    const maxRiskAmount = portfolio.totalValue * config.trading.riskPercentage;
    if (tradeValue > maxRiskAmount) {
      reasons.push(`Trade value exceeds max risk amount $${maxRiskAmount.toFixed(2)}`);
    }

    // Check available balance for buys
    if (decision.action === 'BUY' && tradeValue > portfolio.availableBalance) {
      reasons.push(`Insufficient balance: need $${tradeValue.toFixed(2)}, have $${portfolio.availableBalance.toFixed(2)}`);
    }

    // Check if we have position for sells
    if (decision.action === 'SELL') {
      const position = portfolio.positions.get(decision.symbol);
      if (!position || position.quantity < decision.quantity) {
        reasons.push(`Insufficient position to sell: need ${decision.quantity}, have ${position?.quantity || 0}`);
      }
    }

    return {
      passed: reasons.length === 0,
      reasons,
    };
  }

  async getExposure(symbol: string): Promise<{
    quantity: number;
    value: number;
    percentageOfPortfolio: number;
  } | null> {
    const portfolio = await this.getPortfolioState();
    const position = portfolio.positions.get(symbol);
    
    if (!position) return null;
    
    return {
      quantity: position.quantity,
      value: position.value,
      percentageOfPortfolio: (position.value / portfolio.totalValue) * 100,
    };
  }
}

export const riskAgent = new RiskAgent();
