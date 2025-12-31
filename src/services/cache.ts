import { createClient, RedisClientType } from 'redis';
import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';

export class CacheService {
  private client: RedisClientType;
  private connected = false;

  constructor() {
    this.client = createClient({
      url: config.redis.url,
    });

    this.client.on('error', (err) => {
      logger.error('Redis Client Error', { error: err.message });
    });

    this.client.on('connect', () => {
      logger.info('Redis client connected');
      this.connected = true;
    });

    this.client.on('disconnect', () => {
      logger.warn('Redis client disconnected');
      this.connected = false;
    });
  }

  async connect(): Promise<void> {
    if (!this.connected) {
      await this.client.connect();
    }
  }

  async disconnect(): Promise<void> {
    if (this.connected) {
      await this.client.disconnect();
    }
  }

  async get<T>(key: string): Promise<T | null> {
    const value = await this.client.get(key);
    if (!value) return null;
    return JSON.parse(value) as T;
  }

  async set<T>(key: string, value: T, ttlSeconds?: number): Promise<void> {
    const serialized = JSON.stringify(value);
    if (ttlSeconds) {
      await this.client.setEx(key, ttlSeconds, serialized);
    } else {
      await this.client.set(key, serialized);
    }
  }

  async delete(key: string): Promise<void> {
    await this.client.del(key);
  }

  async exists(key: string): Promise<boolean> {
    const result = await this.client.exists(key);
    return result === 1;
  }

  // Price cache methods
  async setPrice(symbol: string, price: number): Promise<void> {
    await this.set(`price:${symbol}`, { price, timestamp: Date.now() }, 60);
  }

  async getPrice(symbol: string): Promise<{ price: number; timestamp: number } | null> {
    return this.get(`price:${symbol}`);
  }

  // Position cache methods
  async setPosition(symbol: string, position: object): Promise<void> {
    await this.set(`position:${symbol}`, position);
  }

  async getPosition(symbol: string): Promise<object | null> {
    return this.get(`position:${symbol}`);
  }

  async getAllPositions(): Promise<Map<string, object>> {
    const keys = await this.client.keys('position:*');
    const positions = new Map<string, object>();
    
    for (const key of keys) {
      const symbol = key.replace('position:', '');
      const position = await this.get<object>(key);
      if (position) {
        positions.set(symbol, position);
      }
    }
    
    return positions;
  }

  // Trade history methods
  async addTrade(trade: object): Promise<void> {
    const key = `trades:${new Date().toISOString().split('T')[0]}`;
    await this.client.rPush(key, JSON.stringify(trade));
    await this.client.expire(key, 86400 * 7); // Keep for 7 days
  }

  async getTodayTrades(): Promise<object[]> {
    const key = `trades:${new Date().toISOString().split('T')[0]}`;
    const trades = await this.client.lRange(key, 0, -1);
    return trades.map(t => JSON.parse(t));
  }

  async getTodayTradeCount(): Promise<number> {
    const key = `trades:${new Date().toISOString().split('T')[0]}`;
    return await this.client.lLen(key);
  }

  // Market data stream
  async publishMarketData(channel: string, data: object): Promise<void> {
    await this.client.publish(channel, JSON.stringify(data));
  }

  async subscribeMarketData(channel: string, callback: (data: object) => void): Promise<void> {
    const subscriber = this.client.duplicate();
    await subscriber.connect();
    await subscriber.subscribe(channel, (message) => {
      callback(JSON.parse(message));
    });
  }

  isConnected(): boolean {
    return this.connected;
  }
}

export const cacheService = new CacheService();
