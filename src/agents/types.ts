// Trade type (duplicated to avoid circular dependency)
export interface Trade {
  id: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  type: 'MARKET' | 'LIMIT';
  quantity: number;
  price: number;
  status: string;
  timestamp: number;
}

// Strategy types
export interface TradingAnalysis {
  action: 'BUY' | 'SELL' | 'HOLD';
  confidence: number;
  reasoning: string;
  suggestedPrice?: number;
  suggestedQuantity?: number;
  stopLoss?: number;
  takeProfit?: number;
}

export interface StrategyDecision {
  symbol: string;
  action: 'BUY' | 'SELL' | 'HOLD';
  quantity: number;
  price: number;
  orderType: 'MARKET' | 'LIMIT';
  stopLoss?: number;
  takeProfit?: number;
  analysis: TradingAnalysis;
  timestamp: number;
}

// Risk types
export interface RiskAssessment {
  approved: boolean;
  originalDecision: StrategyDecision;
  adjustedQuantity?: number;
  riskScore: number;
  reasons: string[];
  timestamp: number;
}

export interface PortfolioState {
  totalValue: number;
  availableBalance: number;
  positions: Map<string, { quantity: number; value: number; entryPrice: number }>;
  dailyPnL: number;
  dailyTradeCount: number;
}

// Execution types
export interface ExecutionResult {
  id: string;
  success: boolean;
  trade?: Trade;
  error?: string;
  assessment: RiskAssessment;
  executedAt: number;
}

export interface PendingOrder {
  id: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  quantity: number;
  price: number;
  orderType: 'MARKET' | 'LIMIT';
  stopLoss?: number;
  takeProfit?: number;
  assessment: RiskAssessment;
  createdAt: number;
  status: 'PENDING' | 'EXECUTING' | 'FILLED' | 'FAILED' | 'CANCELLED';
}
