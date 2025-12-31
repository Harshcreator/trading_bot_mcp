import WebSocket from 'ws';
import crypto from 'crypto';
import axios, { AxiosInstance } from 'axios';
import { EventEmitter } from 'events';
import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';
import { CircuitBreaker } from '../utils/circuit-breaker.js';
import { cacheService } from './cache.js';

export interface Ticker {
  symbol: string;
  price: number;
  timestamp: number;
}

export interface OrderBook {
  symbol: string;
  bids: [number, number][];
  asks: [number, number][];
  timestamp: number;
}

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

export interface AccountBalance {
  asset: string;
  free: number;
  locked: number;
}

export class BinanceService extends EventEmitter {
  private ws: WebSocket | null = null;
  private api: AxiosInstance;
  private circuitBreaker: CircuitBreaker;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 5;
  private subscribedStreams: Set<string> = new Set();
  private pingInterval: NodeJS.Timeout | null = null;

  constructor() {
    super();
    
    this.api = axios.create({
      baseURL: config.binance.apiUrl,
      timeout: 10000,
      headers: {
        'X-MBX-APIKEY': config.binance.apiKey,
      },
    });

    this.circuitBreaker = new CircuitBreaker({
      name: 'binance-api',
      failureThreshold: 5,
      resetTimeout: 30000,
    });
  }

  private sign(params: Record<string, string | number>): string {
    const queryString = Object.entries(params)
      .map(([key, value]) => `${key}=${value}`)
      .join('&');
    
    return crypto
      .createHmac('sha256', config.binance.apiSecret)
      .update(queryString)
      .digest('hex');
  }

  async connect(symbols: string[]): Promise<void> {
    const streams = symbols.map(s => `${s.toLowerCase()}@ticker`).join('/');
    const wsUrl = `${config.binance.wsUrl}/${streams}`;
    
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(wsUrl);

      this.ws.on('open', () => {
        logger.info('Binance WebSocket connected', { symbols });
        this.reconnectAttempts = 0;
        symbols.forEach(s => this.subscribedStreams.add(s));
        this.startPingInterval();
        resolve();
      });

      this.ws.on('message', (data: Buffer) => {
        try {
          const message = JSON.parse(data.toString());
          this.handleMessage(message);
        } catch (error) {
          logger.error('Failed to parse WebSocket message', { error });
        }
      });

      this.ws.on('close', () => {
        logger.warn('Binance WebSocket disconnected');
        this.stopPingInterval();
        this.handleReconnect();
      });

      this.ws.on('error', (error) => {
        logger.error('Binance WebSocket error', { error: error.message });
        reject(error);
      });
    });
  }

  private handleMessage(message: Record<string, unknown>): void {
    if (message.e === '24hrTicker') {
      const ticker: Ticker = {
        symbol: message.s as string,
        price: parseFloat(message.c as string),
        timestamp: message.E as number,
      };
      
      // Cache the price
      cacheService.setPrice(ticker.symbol, ticker.price).catch(err => {
        logger.error('Failed to cache price', { error: err.message });
      });
      
      this.emit('ticker', ticker);
    }
  }

  private startPingInterval(): void {
    this.pingInterval = setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.ping();
      }
    }, 30000);
  }

  private stopPingInterval(): void {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
  }

  private async handleReconnect(): Promise<void> {
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      logger.error('Max reconnection attempts reached');
      this.emit('disconnected');
      return;
    }

    this.reconnectAttempts++;
    const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts), 30000);
    
    logger.info(`Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts})`);
    
    await new Promise(resolve => setTimeout(resolve, delay));
    
    try {
      await this.connect(Array.from(this.subscribedStreams));
    } catch (error) {
      logger.error('Reconnection failed', { error });
    }
  }

  async getPrice(symbol: string): Promise<number> {
    return this.circuitBreaker.execute(async () => {
      // Check cache first
      const cached = await cacheService.getPrice(symbol);
      if (cached && Date.now() - cached.timestamp < 5000) {
        return cached.price;
      }

      const response = await this.api.get('/v3/ticker/price', {
        params: { symbol },
      });
      
      const price = parseFloat(response.data.price);
      await cacheService.setPrice(symbol, price);
      
      return price;
    });
  }

  async getOrderBook(symbol: string, limit = 20): Promise<OrderBook> {
    return this.circuitBreaker.execute(async () => {
      const response = await this.api.get('/v3/depth', {
        params: { symbol, limit },
      });
      
      return {
        symbol,
        bids: response.data.bids.map((b: string[]) => [parseFloat(b[0]), parseFloat(b[1])]),
        asks: response.data.asks.map((a: string[]) => [parseFloat(a[0]), parseFloat(a[1])]),
        timestamp: Date.now(),
      };
    });
  }

  async getAccountBalance(): Promise<AccountBalance[]> {
    return this.circuitBreaker.execute(async () => {
      const timestamp = Date.now();
      const params: Record<string, string | number> = { timestamp };
      const signature = this.sign(params);
      
      const response = await this.api.get('/v3/account', {
        params: { ...params, signature },
      });
      
      return response.data.balances.map((b: { asset: string; free: string; locked: string }) => ({
        asset: b.asset,
        free: parseFloat(b.free),
        locked: parseFloat(b.locked),
      }));
    });
  }

  async placeLimitOrder(
    symbol: string,
    side: 'BUY' | 'SELL',
    quantity: number,
    price: number
  ): Promise<Trade> {
    return this.circuitBreaker.execute(async () => {
      const timestamp = Date.now();
      const params: Record<string, string | number> = {
        symbol,
        side,
        type: 'LIMIT',
        timeInForce: 'GTC',
        quantity: quantity.toFixed(8),
        price: price.toFixed(8),
        timestamp,
      };
      const signature = this.sign(params);
      
      const response = await this.api.post('/v3/order', null, {
        params: { ...params, signature },
      });
      
      const trade: Trade = {
        id: response.data.orderId.toString(),
        symbol: response.data.symbol,
        side: response.data.side,
        type: response.data.type,
        quantity: parseFloat(response.data.origQty),
        price: parseFloat(response.data.price),
        status: response.data.status,
        timestamp: response.data.transactTime,
      };
      
      await cacheService.addTrade(trade);
      logger.info('Limit order placed', { trade });
      
      return trade;
    });
  }

  async placeMarketOrder(
    symbol: string,
    side: 'BUY' | 'SELL',
    quantity: number
  ): Promise<Trade> {
    return this.circuitBreaker.execute(async () => {
      const timestamp = Date.now();
      const params: Record<string, string | number> = {
        symbol,
        side,
        type: 'MARKET',
        quantity: quantity.toFixed(8),
        timestamp,
      };
      const signature = this.sign(params);
      
      const response = await this.api.post('/v3/order', null, {
        params: { ...params, signature },
      });
      
      const trade: Trade = {
        id: response.data.orderId.toString(),
        symbol: response.data.symbol,
        side: response.data.side,
        type: response.data.type,
        quantity: parseFloat(response.data.executedQty),
        price: parseFloat(response.data.fills?.[0]?.price || '0'),
        status: response.data.status,
        timestamp: response.data.transactTime,
      };
      
      await cacheService.addTrade(trade);
      logger.info('Market order placed', { trade });
      
      return trade;
    });
  }

  async cancelOrder(symbol: string, orderId: string): Promise<void> {
    return this.circuitBreaker.execute(async () => {
      const timestamp = Date.now();
      const params: Record<string, string | number> = {
        symbol,
        orderId,
        timestamp,
      };
      const signature = this.sign(params);
      
      await this.api.delete('/v3/order', {
        params: { ...params, signature },
      });
      
      logger.info('Order cancelled', { symbol, orderId });
    });
  }

  async getOpenOrders(symbol?: string): Promise<Trade[]> {
    return this.circuitBreaker.execute(async () => {
      const timestamp = Date.now();
      const params: Record<string, string | number> = { timestamp };
      if (symbol) params.symbol = symbol;
      const signature = this.sign(params);
      
      const response = await this.api.get('/v3/openOrders', {
        params: { ...params, signature },
      });
      
      return response.data.map((o: Record<string, unknown>) => ({
        id: (o.orderId as number).toString(),
        symbol: o.symbol as string,
        side: o.side as 'BUY' | 'SELL',
        type: o.type as 'MARKET' | 'LIMIT',
        quantity: parseFloat(o.origQty as string),
        price: parseFloat(o.price as string),
        status: o.status as string,
        timestamp: o.time as number,
      }));
    });
  }

  disconnect(): void {
    this.stopPingInterval();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.subscribedStreams.clear();
    logger.info('Binance service disconnected');
  }

  isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }
}

export const binanceService = new BinanceService();
