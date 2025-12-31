# Trading AI Agent with MCP

A high-performance trading AI agent using Model Context Protocol (MCP) servers, Binance API, Ollama LLM, and Redis for caching.

## Features

- 🤖 **Multi-Agent Architecture**: Strategy, Risk, and Execution agents working together
- 📊 **Real-time Market Data**: WebSocket connection to Binance for live price feeds
- 🧠 **AI-Powered Analysis**: Ollama LLM for market analysis and trading decisions
- 🛡️ **Risk Management**: Automated risk assessment before trade execution
- ⚡ **High Performance**: Redis caching, connection pooling, circuit breakers
- 🔌 **MCP Server**: Standard protocol for AI tool integration
- 🌐 **REST API**: Full HTTP API for external integrations

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│                    Trading Bot                          │
├─────────────────────────────────────────────────────────┤
│  ┌───────────┐  ┌───────────┐  ┌───────────┐          │
│  │ Strategy  │──│   Risk    │──│ Execution │          │
│  │  Agent    │  │  Agent    │  │  Agent    │          │
│  └─────┬─────┘  └─────┬─────┘  └─────┬─────┘          │
├────────┼──────────────┼──────────────┼─────────────────┤
│  ┌─────▼─────────────▼──────────────▼─────┐           │
│  │              Services Layer             │           │
│  │  ┌─────────┐ ┌─────────┐ ┌─────────┐  │           │
│  │  │ Binance │ │ Ollama  │ │  Redis  │  │           │
│  │  │ Service │ │ Service │ │  Cache  │  │           │
│  │  └─────────┘ └─────────┘ └─────────┘  │           │
│  └───────────────────────────────────────┘           │
└─────────────────────────────────────────────────────────┘
```

## Prerequisites

- Node.js 22+
- Redis server
- Ollama with llama3.2 model
- Binance API keys (testnet recommended for development)

## Quick Start

### 1. Clone and Install

```bash
git clone <repo>
cd trading_bot_mco
npm install
```

### 2. Configure Environment

```bash
cp .env.example .env
# Edit .env with your API keys
```

### 3. Start Redis (if not running)

```bash
# Using Docker
docker run -d -p 6379:6379 redis:7-alpine

# Or with docker-compose
docker-compose up redis -d
```

### 4. Start Ollama (if not running)

```bash
# Install Ollama from https://ollama.ai
ollama pull llama3.2
ollama serve
```

### 5. Run the Bot

```bash
# Development mode (with hot reload)
npm run dev

# Production mode
npm run build
npm start

# MCP server mode (for AI tool integration)
npm run mcp:server
```

## API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/health` | Health check |
| GET | `/api/price/:symbol` | Get current price |
| GET | `/api/orderbook/:symbol` | Get order book |
| POST | `/api/analyze` | AI market analysis |
| POST | `/api/trade` | Execute a trade |
| GET | `/api/balance` | Account balance |
| GET | `/api/portfolio` | Portfolio state |
| GET | `/api/orders` | Open orders |
| DELETE | `/api/orders/:symbol/:orderId` | Cancel order |
| GET | `/api/trades` | Trade history |
| POST | `/api/chat` | Chat with AI |
| POST | `/api/strategy` | Generate strategy |
| POST | `/api/auto/start` | Start auto trading |
| POST | `/api/auto/stop` | Stop auto trading |
| GET | `/api/auto/status` | Auto trading status |

## Example Usage

### Get Price
```bash
curl http://localhost:3000/api/price/BTCUSDT
```

### Analyze Market
```bash
curl -X POST http://localhost:3000/api/analyze \
  -H "Content-Type: application/json" \
  -d '{"symbol": "BTCUSDT"}'
```

### Execute Trade
```bash
curl -X POST http://localhost:3000/api/trade \
  -H "Content-Type: application/json" \
  -d '{
    "symbol": "BTCUSDT",
    "action": "BUY",
    "quantity": 0.001,
    "orderType": "MARKET"
  }'
```

### Start Auto Trading
```bash
curl -X POST http://localhost:3000/api/auto/start \
  -H "Content-Type: application/json" \
  -d '{"symbols": ["BTCUSDT", "ETHUSDT"]}'
```

### Chat with AI
```bash
curl -X POST http://localhost:3000/api/chat \
  -H "Content-Type: application/json" \
  -d '{"message": "What is the current market sentiment for BTC?"}'
```

## MCP Server Tools

When running as an MCP server, these tools are available:

- `get_price` - Get current price
- `get_order_book` - Get order book
- `analyze_market` - AI market analysis
- `execute_trade` - Execute a trade
- `get_account_balance` - Get balance
- `get_open_orders` - List open orders
- `cancel_order` - Cancel an order
- `get_portfolio_state` - Portfolio status
- `get_trade_history` - Trade history
- `chat_with_ai` - AI conversation
- `generate_strategy` - Generate trading strategy
- `start_auto_trading` - Start auto mode
- `stop_auto_trading` - Stop auto mode

## Deployment

### Railway (Recommended for Free Tier)

1. Push to GitHub
2. Connect Railway to your repo
3. Add environment variables
4. Deploy automatically

### Fly.io

```bash
fly launch
fly secrets set BINANCE_API_KEY=xxx BINANCE_API_SECRET=xxx
fly deploy
```

### Docker Compose (Local/VPS)

```bash
docker-compose up -d
```

## Configuration

| Variable | Description | Default |
|----------|-------------|---------|
| `BINANCE_API_KEY` | Binance API key | - |
| `BINANCE_API_SECRET` | Binance API secret | - |
| `BINANCE_TESTNET` | Use testnet | `true` |
| `OLLAMA_HOST` | Ollama server URL | `http://localhost:11434` |
| `OLLAMA_MODEL` | LLM model name | `llama3.2` |
| `REDIS_URL` | Redis connection URL | `redis://localhost:6379` |
| `PORT` | HTTP server port | `3000` |
| `MAX_POSITION_SIZE` | Max trade value USD | `1000` |
| `MAX_DAILY_TRADES` | Max trades per day | `50` |
| `RISK_PERCENTAGE` | Max risk per trade | `0.02` |

## Risk Warning

⚠️ **This software is for educational purposes only.** Trading cryptocurrencies involves significant risk. Never trade with money you cannot afford to lose. Always use testnet first.

## License

ISC
