# Development Launcher

This dev launcher allows you to run both the **backend (Go)** and **frontend (React)** concurrently with a single command.

## Prerequisites

- Node.js installed
- Go installed
- npm dependencies installed in `frontend-beta` directory

## Setup

### First Time Setup

Run the setup script to configure your backend environment variables:

```bash
npm run setup
```

This will prompt you to enter:
- **UPSTOX_ACCESS_TOKEN**: Your Upstox API access token
- **INSTRUMENT_KEY**: Trading instrument (e.g., `NSE_INDEX|Nifty 50`)
- **EXPIRY_DATES**: Comma-separated expiry dates
- **DHAN_ACCESS_TOKEN**: Your Dhan API access token
- **DHAN_CLIENT_ID**: Your Dhan client ID
- **DHAN_UNDERLYING_SCRIP**: Underlying scrip code
- **DHAN_UNDERLYING_SEG**: Underlying segment
- **DHAN_EXPIRY**: Dhan expiry date
- **PORT**: Backend server port (default: 8080)

The script will create a `.env` file in the `backend-go` directory with your configuration.

## Running the Application

### Option 1: Run with Environment Setup (Recommended for first time)

```bash
npm run dev
```

This will:
1. Run the environment setup (or use existing `.env` if you decline reconfiguration)
2. Start both backend and frontend concurrently

### Option 2: Run Without Setup Prompt (If .env already exists)

```bash
npm run dev:skip-setup
```

This directly starts both servers without the environment configuration prompt.

## Individual Commands

If you want to run services separately:

### Setup environment only
```bash
npm run setup
```

### Run backend only
```bash
npm run backend
```

### Run frontend only
```bash
npm run frontend
```

## Output

The launcher uses `concurrently` to display both backend and frontend logs with color-coded prefixes:
- **BACKEND** - Blue background
- **FRONTEND** - Magenta background

## Stopping the Application

Press `Ctrl+C` to stop both servers.

## Directory Structure

```
d:\frontend-beta\
├── backend-go/          # Go backend
│   ├── .env            # Environment configuration (created by setup)
│   ├── .env.example    # Example environment file
│   └── main.go         # Backend entry point
├── frontend-beta/      # React frontend
│   └── package.json    # Frontend dependencies
├── setup-env.js        # Environment setup script
└── package.json        # Root package with dev launcher scripts
```

## Troubleshooting

### .env file not found
Run `npm run setup` to create the `.env` file.

### Backend fails to start
Check that:
- Go is installed (`go version`)
- `.env` file exists in `backend-go` directory
- All required environment variables are set

### Frontend fails to start
Check that:
- Dependencies are installed in `frontend-beta` directory
- Run `cd frontend-beta && npm install` if needed

### Port already in use
Change the `PORT` in your `.env` file to a different port.
