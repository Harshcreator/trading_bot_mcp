import dotenv from 'dotenv';

dotenv.config();

export const config = {
  binance: {
    apiKey: process.env.BINANCE_API_KEY || '',
    apiSecret: process.env.BINANCE_API_SECRET || '',
    testnet: process.env.BINANCE_TESTNET === 'true',
    // Use production WebSocket for market data (free, no auth needed)
    wsUrl: 'wss://stream.binance.com:9443/ws',
    // Use testnet API for trading if enabled
    apiUrl: process.env.BINANCE_TESTNET === 'true'
      ? 'https://testnet.binance.vision/api'
      : 'https://api.binance.com/api',
  },
  ollama: {
    host: process.env.OLLAMA_HOST || 'http://localhost:11434',
    model: process.env.OLLAMA_MODEL || 'llama3.2',
  },
  redis: {
    url: process.env.REDIS_URL || 'redis://localhost:6379',
  },
  server: {
    port: parseInt(process.env.PORT || '3000', 10),
    nodeEnv: process.env.NODE_ENV || 'development',
  },
  trading: {
    maxPositionSize: parseFloat(process.env.MAX_POSITION_SIZE || '1000'),
    maxDailyTrades: parseInt(process.env.MAX_DAILY_TRADES || '50', 10),
    riskPercentage: parseFloat(process.env.RISK_PERCENTAGE || '0.02'),
  },
} as const;

export type Config = typeof config;
