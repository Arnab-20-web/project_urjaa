# Option Chain Backend (Go)

High-performance backend service for fetching and serving option chain data from **Upstox** and **Dhan** APIs with optimized bandwidth usage and **intelligent multi-instrument support**.

## Features

- **Dual API Support**: Works with both Upstox and Dhan APIs
- **Intelligent Binary ID Mapping**: Automatic ID allocation with instrument-specific ranges (Upstox)
- **Multi-Instrument Support**: Handle NIFTY, BANKNIFTY, FINNIFTY, and more simultaneously
- **Auto-Discovery**: Automatically detects new instruments and expiry dates
- **Smart ID Range Allocation**: Each instrument gets 10,000 IDs (1-9999, 10000-19999, etc.)
- **Array-based Data Format**: Uses `[ID, Value]` format instead of JSON objects for bandwidth optimization
- **Scheduled Data Loading**: Loads static instrument data at 9:15 AM daily
- **Real-time Updates**: Updates market data every 5 seconds during market hours
- **Separate APIs**: Dedicated endpoints for LTP, Prices, OI, Greeks, and Exposure
- **Delta OI Calculation**: Automatic calculation of Delta × OI for exposure analysis
- **In-Memory Store**: Fast access with thread-safe operations

## Architecture

### Intelligent Multi-Instrument Mapping System

The backend uses a **high-end intelligent mapping system** that automatically handles multiple instruments with zero configuration:

#### How It Works

1. **Auto-Detection**: When API data arrives, the system automatically extracts underlying instruments
   - `NSE_INDEX|Nifty 50` → `NIFTY`
   - `NSE_INDEX|Nifty Bank` → `BANKNIFTY`
   - `NSE_INDEX|NIFTY FIN SERVICE` → `FINNIFTY`
   - Any new instrument → Auto-extracted and mapped

2. **Smart ID Range Allocation**: Each instrument gets its own ID range (10,000 IDs per instrument)
   - NIFTY: IDs 1-9,999
   - BANKNIFTY: IDs 10,000-19,999
   - FINNIFTY: IDs 20,000-29,999
   - And so on...

3. **Expiry Auto-Discovery**: The system automatically tracks all expiry dates
   - Assigns sequence numbers (0=nearest, 1=next, etc.)
   - Counts instruments per expiry
   - Supports unlimited expiry dates

4. **Zero-Config Expansion**: Just add new instruments to your config, everything else is automatic!

### Data Flow
1. **9:15 AM**: Load all strikes and instrument IDs from Upstox API
2. **Auto-Discovery**: System detects instruments and assigns ID ranges automatically
3. **Create Mappings**: Assign binary IDs to each option (e.g., "NIFTY 21500CE" → 105, "BANKNIFTY 48000PE" → 10523)
4. **Market Hours**: Update market data every 5 seconds (9:15 AM - 3:30 PM)
5. **Serve Data**: Provide optimized array-based responses with multi-instrument support

### API Endpoints

#### 1. GET /api/ltp
Returns Last Traded Price for all options
```json
{
  "success": true,
  "data": [
    [105, 245.50],
    [106, 189.25],
    [107, 0.35]
  ]
}
```

#### 2. GET /api/prices
Returns underlying prices for all instruments and closing prices
```json
{
  "success": true,
  "data": {
    "underlying_prices": {
      "NIFTY": 22976.2,
      "BANKNIFTY": 48234.5,
      "FINNIFTY": 23145.8
    },
    "prices": [
      [105, 245.90],
      [106, 189.50],
      [10001, 1234.50]
    ]
  }
}
```
Now supports multiple instruments simultaneously!

#### 3. GET /api/oi
Returns Open Interest data
```json
{
  "success": true,
  "data": [
    [105, 750, 1500, 0],
    [106, 5636475, 5797500, 22315725]
  ]
}
```
Format: `[ID, OI, PrevOI, Volume]`

#### 4. GET /api/greeks
Returns option Greeks
```json
{
  "success": true,
  "data": [
    [105, 0.743, 0.0001, -472.8941, 4.1731, 262.31, 40.56],
    [106, -0.0013, 0, -1.2461, 0.0568, 50.78, 0.15]
  ]
}
```
Format: `[ID, Delta, Gamma, Theta, Vega, IV, POP]`

#### 5. GET /api/health
Returns service health status with multi-instrument info
```json
{
  "success": true,
  "data": {
    "status": "ok",
    "last_updated": "2025-01-17T10:30:00Z",
    "total_instruments": 750,
    "total_underlyings": 3,
    "total_expiries": 5,
    "underlyings": {
      "NIFTY": {
        "spot_price": 22976.2,
        "id_range": {"start": 1, "next": 523},
        "last_updated": "2025-01-17T10:30:00Z"
      },
      "BANKNIFTY": {
        "spot_price": 48234.5,
        "id_range": {"start": 10000, "next": 10234},
        "last_updated": "2025-01-17T10:30:00Z"
      }
    }
  }
}
```

#### 6. GET /api/instruments
Returns all instrument mappings organized by underlying
```json
{
  "success": true,
  "data": {
    "total_instruments": 750,
    "total_underlyings": 3,
    "instruments_by_underlying": {
      "NIFTY": [
        {
          "id": 105,
          "instrument_key": "NSE_FO|51059",
          "symbol": "21500CE",
          "strike_price": 21500,
          "option_type": "CE",
          "expiry": "2025-02-13",
          "expiry_sequence": 0
        }
      ],
      "BANKNIFTY": [...]
    }
  }
}
```

#### 7. POST /api/reload
Manually trigger data reload

### Dhan API Endpoints

All Dhan endpoints require query parameters for filtering.

#### 1. GET /api/dhan/greeks
Returns Greeks data from Dhan API
```bash
GET /api/dhan/greeks?underlying_scrip=13&underlying_seg=IDX_I&expiry=2026-01-20&option_type=CE
```
Returns: `[[strike_price, option_type, delta, gamma, theta, vega, iv], ...]`

#### 2. GET /api/dhan/prices
Returns price data (LTP, bid, ask) from Dhan API
```bash
GET /api/dhan/prices?underlying_scrip=13&underlying_seg=IDX_I&expiry=2026-01-20
```
Returns: `[[strike_price, option_type, ltp, bid_price, ask_price, bid_qty, ask_qty], ...]`

#### 3. GET /api/dhan/oi
Returns Open Interest and Volume data from Dhan API
```bash
GET /api/dhan/oi?underlying_scrip=13&underlying_seg=IDX_I&expiry=2026-01-20
```
Returns: `[[strike_price, option_type, oi, previous_oi, oi_change, volume], ...]`

**Note:** OI Change is calculated as `oi - previous_oi` ✅

#### 4. GET /api/dhan/exposure
Returns Delta OI (exposure) data from Dhan API
```bash
GET /api/dhan/exposure?underlying_scrip=13&underlying_seg=IDX_I&expiry=2026-01-20
```
Returns: `[[strike_price, option_type, delta_oi, delta_oi_chg], ...]`

**Formula:**
- `Delta OI = |Delta × OI|`
- `Delta OI Change = |Delta × (OI - Previous OI)|` ✅

#### 5. GET /api/dhan/underlying
Returns underlying instrument data from Dhan API
```bash
GET /api/dhan/underlying?underlying_scrip=13&underlying_seg=IDX_I&expiry=2026-01-20
```
Returns: `[[last_price, close_price, prev_oi, volume]]`

#### 6. GET /api/dhan/expiry-list
Returns available expiry dates from Dhan API
```bash
GET /api/dhan/expiry-list?underlying_scrip=13&underlying_seg=IDX_I
```
Returns: `[[expiry_date], ...]`

**Query Parameters:**
- `underlying_scrip`: Scrip code (13=Nifty, 25=BankNifty, 27=FinNifty)
- `underlying_seg`: Segment (IDX_I for NSE Index, BSE_INDEX for BSE)
- `expiry`: Expiry date in YYYY-MM-DD format
- `option_type`: (Optional) Filter by CE or PE

## Setup Instructions

### Prerequisites
- Go 1.21 or higher
- Upstox API access token (for Upstox endpoints)
- Dhan API credentials (for Dhan endpoints)

### Installation

1. **Clone the repository**
```bash
cd backend-go
```

2. **Install dependencies**
```bash
go mod download
```

3. **Configure environment**
```bash
cp .env.example .env
```

Edit `.env` file with your API credentials:

```env
# ============================================
# UPSTOX API CONFIGURATION
# ============================================
UPSTOX_ACCESS_TOKEN=your_upstox_access_token_here
INSTRUMENT_KEY=NSE_INDEX|Nifty 50
EXPIRY_DATES=2026-01-20,2026-01-27

# ============================================
# DHAN API CONFIGURATION
# ============================================
DHAN_ACCESS_TOKEN=your_dhan_access_token_here
DHAN_CLIENT_ID=your_dhan_client_id_here
DHAN_UNDERLYING_SCRIP=13          # 13=Nifty, 25=BankNifty, 27=FinNifty
DHAN_UNDERLYING_SEG=IDX_I         # IDX_I for NSE Index
DHAN_EXPIRY=2026-01-20

# ============================================
# SERVER CONFIGURATION
# ============================================
PORT=8080
```

**Getting API Credentials:**

**Upstox API:**
1. Visit https://api.upstox.com/
2. Login to Developer Console
3. Generate Access Token
4. Copy the token to `UPSTOX_ACCESS_TOKEN`

**Dhan API:**
1. Visit https://api.dhan.co/
2. Login to Developer Console
3. Go to API Access section
4. Generate Access Token and note your Client ID
5. Copy credentials to `DHAN_ACCESS_TOKEN` and `DHAN_CLIENT_ID`

**Dhan Scrip Codes:**
- Nifty 50: `13`
- Bank Nifty: `25`
- Fin Nifty: `27`
- Sensex: `51`

4. **Run the server**
```bash
go run main.go
```

Or build and run:
```bash
go build -o upstox-backend
./upstox-backend
```

### Docker Support (Optional)

```dockerfile
FROM golang:1.21-alpine AS builder
WORKDIR /app
COPY . .
RUN go mod download
RUN go build -o upstox-backend

FROM alpine:latest
RUN apk --no-cache add ca-certificates
WORKDIR /root/
COPY --from=builder /app/upstox-backend .
EXPOSE 8080
CMD ["./upstox-backend"]
```

Build and run:
```bash
docker build -t upstox-backend .
docker run -p 8080:8080 --env-file .env upstox-backend
```

## Configuration

### Environment Variables

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `UPSTOX_ACCESS_TOKEN` | Your Upstox API access token | - | Yes |
| `INSTRUMENT_KEYS` | Comma-separated instrument keys (supports multiple) | `NSE_INDEX\|Nifty 50` | No |
| `EXPIRY_DATES` | Comma-separated expiry dates (auto-detected if empty) | - | No |
| `PORT` | Server port | `8080` | No |

### Multi-Instrument Configuration Examples

**Single Instrument (NIFTY only):**
```env
INSTRUMENT_KEYS=NSE_INDEX|Nifty 50
```

**Multiple Instruments:**
```env
INSTRUMENT_KEYS=NSE_INDEX|Nifty 50,NSE_INDEX|Nifty Bank,NSE_INDEX|NIFTY FIN SERVICE
```

**All Major Indices:**
```env
INSTRUMENT_KEYS=NSE_INDEX|Nifty 50,NSE_INDEX|Nifty Bank,NSE_INDEX|NIFTY FIN SERVICE,NSE_INDEX|NIFTY MID SELECT
```

### Expiry Date Format
- Format: `YYYY-MM-DD`
- Example: `2025-02-13,2025-02-20,2025-02-27`
- Leave empty for auto-discovery (system will detect expiries from API data)

## Performance Optimization

### Bandwidth Savings
Traditional JSON format:
```json
{
  "instrument_id": "NSE_FO|51059",
  "ltp": 245.50,
  "strike": 21100,
  "type": "CE"
}
```
~80 bytes per option

Optimized array format:
```json
[105, 245.50]
```
~15 bytes per option

**~80% bandwidth reduction** 🚀

### Memory Usage
- Binary ID mapping: O(1) lookup
- In-memory storage with RWMutex for thread safety
- Minimal allocations during updates

## Development

### Project Structure
```
backend-go/
├── main.go                 # Entry point
├── internal/
│   ├── api/
│   │   ├── handler.go     # HTTP handlers
│   │   └── upstox.go      # Upstox API client
│   ├── config/
│   │   └── config.go      # Configuration
│   ├── models/
│   │   └── models.go      # Data models
│   ├── scheduler/
│   │   └── scheduler.go   # Cron scheduler
│   └── store/
│       └── store.go       # In-memory data store
├── go.mod
├── go.sum
├── .env.example
└── README.md
```

### Running Tests
```bash
go test ./...
```

### Build for Production
```bash
CGO_ENABLED=0 GOOS=linux go build -a -installsuffix cgo -o upstox-backend .
```

## Scheduled Tasks

### 9:15 AM Daily
- Loads all strikes and instrument IDs
- Creates binary ID mappings
- Initial market data fetch

### Every 5 Seconds (Market Hours)
- Updates LTP, OI, Prices, Greeks
- Only runs between 9:15 AM - 3:30 PM

## Error Handling

The service includes comprehensive error handling:
- API failures are logged but don't crash the service
- Failed updates continue with existing data
- Health endpoint shows last successful update

## CORS Configuration

Default allowed origins:
- `http://localhost:5173` (Vite)
- `http://localhost:3000` (React)

Modify in [main.go](main.go:47) to add more origins.

## Logging

Logs include:
- Server startup and configuration
- Data load/update events
- API errors and warnings
- Scheduler events

## Intelligent Mapping System - Deep Dive

### How the Auto-Discovery Works

The system uses advanced pattern matching and intelligent ID allocation:

#### 1. Instrument Detection
When data arrives from the Upstox API, the system:
```go
// Automatically extracts underlying name from instrument key
"NSE_INDEX|Nifty 50" → "NIFTY"
"NSE_INDEX|Nifty Bank" → "BANKNIFTY"
"NSE_INDEX|NIFTY FIN SERVICE" → "FINNIFTY"

// Generic extraction for any new instrument
"NSE_INDEX|Some New Index" → "SOMENEWINDEX"
```

#### 2. ID Range Allocation Strategy
Each instrument gets a dedicated range of 10,000 IDs:

| Instrument | ID Range | Example IDs |
|------------|----------|-------------|
| NIFTY | 1 - 9,999 | 1, 2, 3, ... 523 |
| BANKNIFTY | 10,000 - 19,999 | 10000, 10001, ... 10234 |
| FINNIFTY | 20,000 - 29,999 | 20000, 20001, ... 20145 |
| MIDCPNIFTY | 30,000 - 39,999 | 30000, 30001, ... |
| Custom Instrument | 40,000 - 49,999 | 40000, 40001, ... |

**Benefits:**
- No ID collisions between instruments
- Easy to identify which instrument an ID belongs to
- Scales to 100+ instruments (1 million IDs)
- Fast lookups (O(1) complexity)

#### 3. Expiry Tracking
The system automatically:
- Detects all unique expiry dates from API data
- Assigns sequence numbers (0=nearest, 1=next, etc.)
- Counts instruments per expiry for analytics
- Updates the expiry list dynamically

#### 4. Adding New Instruments
To add a new instrument, simply update your `.env`:
```env
# Before
INSTRUMENT_KEYS=NSE_INDEX|Nifty 50

# After - Just add it!
INSTRUMENT_KEYS=NSE_INDEX|Nifty 50,NSE_INDEX|Nifty Bank
```

The system will automatically:
1. Detect the new instrument
2. Allocate ID range 10,000-19,999 for BANKNIFTY
3. Create mappings for all strikes
4. Start tracking its data

**No code changes required!**

### Data Structure Example

When NIFTY and BANKNIFTY are loaded:

```
Store:
├── Underlyings
│   ├── NIFTY
│   │   ├── IDRangeStart: 1
│   │   ├── NextID: 523
│   │   └── SpotPrice: 22976.2
│   └── BANKNIFTY
│       ├── IDRangeStart: 10000
│       ├── NextID: 10234
│       └── SpotPrice: 48234.5
│
├── Expiries
│   ├── 2025-02-13 (Sequence: 0, Weekly)
│   ├── 2025-02-20 (Sequence: 1, Weekly)
│   └── 2025-02-27 (Sequence: 2, Monthly)
│
└── Mappings
    ├── 105 → NIFTY 21500CE (Expiry: 2025-02-13)
    ├── 106 → NIFTY 21500PE (Expiry: 2025-02-13)
    ├── 10001 → BANKNIFTY 48000CE (Expiry: 2025-02-13)
    └── 10002 → BANKNIFTY 48000PE (Expiry: 2025-02-13)
```

### Performance Characteristics

- **ID Lookup**: O(1) - Direct map lookup
- **Instrument Detection**: O(1) - String pattern matching
- **Memory per Instrument**: ~50 bytes
- **Thread-Safe**: RWMutex for concurrent access
- **Auto-Scaling**: Handles unlimited instruments and expiries

## Support

For issues or questions, please check:
1. Upstox API credentials are valid
2. Instrument keys are correctly formatted
3. Expiry dates are in correct format (if specified)
4. Market hours for data updates
5. Server logs for error messages

## License

MIT
