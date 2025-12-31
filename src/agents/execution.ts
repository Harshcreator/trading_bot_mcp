import { EventEmitter } from 'events';
import { v4 as uuidv4 } from 'uuid';
import { logger } from '../utils/logger.js';
import { binanceService, Trade } from '../services/binance.js';
import { cacheService } from '../services/cache.js';
import { RiskAssessment, ExecutionResult, PendingOrder } from './types.js';

export class ExecutionAgent extends EventEmitter {
  private pendingOrders: Map<string, PendingOrder> = new Map();
  private executionQueue: PendingOrder[] = [];
  private processing = false;
  private autoExecute = false;

  constructor() {
    super();
  }

  async queueOrder(assessment: RiskAssessment): Promise<string> {
    if (!assessment.approved) {
      throw new Error('Cannot queue rejected assessment');
    }

    const order: PendingOrder = {
      id: uuidv4(),
      symbol: assessment.originalDecision.symbol,
      side: assessment.originalDecision.action as 'BUY' | 'SELL',
      quantity: assessment.adjustedQuantity || assessment.originalDecision.quantity,
      price: assessment.originalDecision.price,
      orderType: assessment.originalDecision.orderType,
      stopLoss: assessment.originalDecision.stopLoss,
      takeProfit: assessment.originalDecision.takeProfit,
      assessment,
      createdAt: Date.now(),
      status: 'PENDING',
    };

    this.pendingOrders.set(order.id, order);
    this.executionQueue.push(order);
    
    logger.info('Order queued for execution', { orderId: order.id, symbol: order.symbol, side: order.side });
    this.emit('orderQueued', order);

    if (this.autoExecute) {
      this.processQueue();
    }

    return order.id;
  }

  async executeOrder(orderId: string): Promise<ExecutionResult> {
    const order = this.pendingOrders.get(orderId);
    if (!order) {
      throw new Error(`Order ${orderId} not found`);
    }

    if (order.status !== 'PENDING') {
      throw new Error(`Order ${orderId} is not in PENDING status`);
    }

    order.status = 'EXECUTING';
    this.emit('orderExecuting', order);

    try {
      logger.info('Executing order', { orderId, symbol: order.symbol, side: order.side });

      let trade: Trade;
      
      if (order.orderType === 'MARKET') {
        trade = await binanceService.placeMarketOrder(
          order.symbol,
          order.side,
          order.quantity
        );
      } else {
        trade = await binanceService.placeLimitOrder(
          order.symbol,
          order.side,
          order.quantity,
          order.price
        );
      }

      order.status = 'FILLED';
      
      // Update position in cache
      await this.updatePosition(order, trade);

      const result: ExecutionResult = {
        id: orderId,
        success: true,
        trade,
        assessment: order.assessment,
        executedAt: Date.now(),
      };

      logger.info('Order executed successfully', { orderId, tradeId: trade.id });
      this.emit('orderFilled', result);
      
      return result;
    } catch (error) {
      order.status = 'FAILED';
      
      const result: ExecutionResult = {
        id: orderId,
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        assessment: order.assessment,
        executedAt: Date.now(),
      };

      logger.error('Order execution failed', { orderId, error });
      this.emit('orderFailed', result);
      
      return result;
    }
  }

  private async updatePosition(order: PendingOrder, trade: Trade): Promise<void> {
    const existingPosition = await cacheService.getPosition(order.symbol) as {
      quantity: number;
      entryPrice: number;
      totalCost: number;
    } | null;

    if (order.side === 'BUY') {
      const newQuantity = (existingPosition?.quantity || 0) + trade.quantity;
      const newTotalCost = (existingPosition?.totalCost || 0) + (trade.quantity * trade.price);
      const newEntryPrice = newTotalCost / newQuantity;

      await cacheService.setPosition(order.symbol, {
        quantity: newQuantity,
        entryPrice: newEntryPrice,
        totalCost: newTotalCost,
        lastUpdated: Date.now(),
      });
    } else {
      const remainingQuantity = (existingPosition?.quantity || 0) - trade.quantity;
      
      if (remainingQuantity <= 0) {
        await cacheService.delete(`position:${order.symbol}`);
      } else {
        await cacheService.setPosition(order.symbol, {
          quantity: remainingQuantity,
          entryPrice: existingPosition?.entryPrice || 0,
          totalCost: remainingQuantity * (existingPosition?.entryPrice || 0),
          lastUpdated: Date.now(),
        });
      }
    }
  }

  async cancelOrder(orderId: string): Promise<void> {
    const order = this.pendingOrders.get(orderId);
    if (!order) {
      throw new Error(`Order ${orderId} not found`);
    }

    if (order.status !== 'PENDING') {
      throw new Error(`Cannot cancel order in ${order.status} status`);
    }

    order.status = 'CANCELLED';
    this.executionQueue = this.executionQueue.filter(o => o.id !== orderId);
    
    logger.info('Order cancelled', { orderId });
    this.emit('orderCancelled', order);
  }

  private async processQueue(): Promise<void> {
    if (this.processing || this.executionQueue.length === 0) return;

    this.processing = true;

    while (this.executionQueue.length > 0) {
      const order = this.executionQueue.shift();
      if (order && order.status === 'PENDING') {
        await this.executeOrder(order.id);
        // Small delay between orders
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }

    this.processing = false;
  }

  enableAutoExecute(): void {
    this.autoExecute = true;
    logger.info('Auto-execute enabled');
    this.processQueue();
  }

  disableAutoExecute(): void {
    this.autoExecute = false;
    logger.info('Auto-execute disabled');
  }

  getPendingOrders(): PendingOrder[] {
    return Array.from(this.pendingOrders.values()).filter(o => o.status === 'PENDING');
  }

  getOrderHistory(): PendingOrder[] {
    return Array.from(this.pendingOrders.values());
  }

  getOrder(orderId: string): PendingOrder | undefined {
    return this.pendingOrders.get(orderId);
  }

  isAutoExecuteEnabled(): boolean {
    return this.autoExecute;
  }
}

export const executionAgent = new ExecutionAgent();
