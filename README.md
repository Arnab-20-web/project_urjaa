# Optionlogy

A real-time options trading analytics platform built for Indian markets (NSE). Track live option chains, analyze open interest, monitor MTM P&L, and run multi-leg strategy analysis — all in a single fast dashboard.

---

## Features

- **Live Option Chain** — Real-time strike-wise OI, volume, delta, gamma, theta, vega via WebSocket
- **OI & Delta Exposure Charts** — Visual call/put OI distribution and delta-weighted exposure
- **MTM Analyzer** — Live mark-to-market P&L tracking with chart history
- **Strategy Analyzer** — Spread, ratio spread, and P&L curve analysis for multi-leg positions
- **Basket Orders** — Build and simulate option leg combinations
- **Top Contracts Table** — Ranked by OI change, volume, and Greeks
- **Candlestick Charts** — TradingView-powered charts with 60fps scroll
- **Broker Integration** — Upstox and Dhan API support

---

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React 19, TypeScript, Vite, Tailwind CSS |
| Charts | Lightweight Charts, amCharts 5, Highcharts |
| State | Zustand, Redux Toolkit |
| Backend | Go (Golang), Gorilla Mux |
| Real-time | WebSocket (native Go + browser WS) |
| Broker APIs | Upstox API, Dhan API |

---

## Prerequisites

Make sure you have the following installed:

- [Node.js](https://nodejs.org/) v18 or higher
- [Go](https://go.dev/dl/) 1.21 or higher
- A broker account with API access — **Upstox** and/or **Dhan**

---

## Getting Started

### 1. Clone the repository

```bash
git clone https://github.com/Arnab-20-web/optionlogy_beta.git
cd optionlogy
```

### 2. Install root dependencies

```bash
npm install
```

### 3. Install frontend dependencies

```bash
cd frontend-beta
npm install
cd ..
```

### 4. Configure environment variables

Run the interactive setup script. It will ask for your broker credentials and create a `.env` file inside `backend-go/`:

```bash
npm run setup
```

You will be prompted for:

| Variable | Description |
|---|---|
| `UPSTOX_ACCESS_TOKEN` | Your Upstox API access token |
| `INSTRUMENT_KEY` | e.g. `NSE_INDEX\|Nifty 50` |
| `EXPIRY_DATES` | Comma-separated expiry dates e.g. `2025-01-30,2025-02-06` |
| `DHAN_ACCESS_TOKEN` | Your Dhan API access token |
| `DHAN_CLIENT_ID` | Your Dhan client ID |
| `DHAN_UNDERLYING_SCRIP` | Underlying scrip code |
| `DHAN_UNDERLYING_SEG` | Underlying segment |
| `DHAN_EXPIRY` | Dhan expiry date |
| `PORT` | Backend port (default: `8080`) |

> You can also manually create `backend-go/.env` by copying `.env.example` and filling in the values.

### 5. Start the application

```bash
npm run dev
```

This starts both the **Go backend** and the **React frontend** concurrently with color-coded logs:

- `BACKEND` — blue
- `FRONTEND` — magenta

The frontend will be available at: **http://localhost:5173**
The backend API runs at: **http://localhost:8080**

---

## Available Scripts

Run these from the project root:

| Command | Description |
|---|---|
| `npm run dev` | Setup env + start backend + frontend |
| `npm run dev:skip-setup` | Start both servers (skip env prompt) |
| `npm run setup` | Configure `.env` interactively |
| `npm run backend` | Build and run Go backend only |
| `npm run frontend` | Run Vite dev server only |

---

## Project Structure

```
optionlogy/
├── backend-go/               # Go backend server
│   ├── internal/
│   │   ├── api/              # Route handlers (Upstox, Dhan, instruments)
│   │   ├── models/           # Data models
│   │   ├── store/            # In-memory data store
│   │   ├── scheduler/        # Cron jobs for data refresh
│   │   └── ratelimiter/      # API rate limiting
│   ├── main.go               # Server entry point
│   └── .env                  # Your credentials (not committed)
│
├── frontend-beta/            # React frontend
│   └── src/
│       ├── components/       # UI components
│       │   ├── Dashboard.tsx
│       │   ├── OptionChain.tsx
│       │   ├── MTMAnalyzer.tsx
│       │   ├── AnalyzerPnL.tsx
│       │   ├── SpreadAnalyzer.tsx
│       │   └── ...
│       ├── stores/           # Zustand global state
│       ├── hooks/            # WebSocket + data hooks
│       ├── workers/          # Web Workers for heavy calculation
│       └── api/              # Axios API layer
│
├── setup-env.js              # Interactive env setup script
└── package.json              # Root scripts (concurrently launcher)
```

---

## Troubleshooting

**Backend fails to start**
- Confirm Go is installed: `go version`
- Confirm `backend-go/.env` exists with all required variables
- Run `npm run setup` to regenerate

**Frontend fails to start**
- Run `cd frontend-beta && npm install`
- Confirm Node.js version: `node -v` (need v18+)

**Port already in use**
- Change `PORT` in `backend-go/.env` to a free port

**No data showing on dashboard**
- Verify your `UPSTOX_ACCESS_TOKEN` or `DHAN_ACCESS_TOKEN` is valid and not expired
- Upstox tokens expire daily — regenerate from the Upstox developer portal

---

## License

MIT
