# Testing Dhan API Option Chain Endpoint

This guide shows you how to test the Dhan API option chain endpoint using different methods.

## Method 1: Using the Go Test Script (Recommended)

### Run the test script:

```bash
cd backend-go
go run test_dhan_api.go
```

The script will:
- ✅ Read credentials from your `.env` file
- ✅ Send a request to Dhan API with your configured parameters
- ✅ Show the full JSON response
- ✅ Display underlying LTP and strike count

### Expected Output:

```
🧪 Testing Dhan API Option Chain Endpoint
==========================================
📊 Underlying Scrip: 467013
📊 Underlying Seg: MCX_COMM
📅 Expiry: 2026-02-17

📡 Sending request to Dhan API...
🔗 URL: https://api.dhan.co/v2/optionchain

📥 Response Status: 200 OK

✅ Success! API Response:
==========================================
{
  "data": {
    "last_price": 5388.00,
    "oc": {
      "23800": { ... },
      "23850": { ... }
    }
  }
}

📈 Underlying LTP: 5388.00
📊 Number of strikes: 62
```

## Method 2: Using cURL

### Basic cURL command:

```bash
curl -X POST https://api.dhan.co/v2/optionchain \
  -H "Content-Type: application/json" \
  -H "Accept: application/json" \
  -H "access-token: YOUR_DHAN_ACCESS_TOKEN" \
  -H "client-id: YOUR_DHAN_CLIENT_ID" \
  -d '{
    "UnderlyingScrip": 467013,
    "UnderlyingSeg": "MCX_COMM",
    "Expiry": "2026-02-17"
  }'
```

### With your actual credentials (PowerShell):

```powershell
# Replace these with your actual values from .env
$accessToken = "eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzUxMiJ9..."
$clientId = "1109356823"

$body = @{
    UnderlyingScrip = 467013
    UnderlyingSeg = "MCX_COMM"
    Expiry = "2026-02-17"
} | ConvertTo-Json

Invoke-RestMethod -Uri "https://api.dhan.co/v2/optionchain" `
  -Method POST `
  -Headers @{
    "Content-Type" = "application/json"
    "Accept" = "application/json"
    "access-token" = $accessToken
    "client-id" = $clientId
  } `
  -Body $body
```

## Method 3: Test via Your Backend Server

### 1. Start your backend server:

```bash
cd backend-go
go run main.go
```

### 2. Call the backend endpoint:

**Get Dhan Option Chain Greeks:**
```bash
curl http://localhost:8080/api/dhan/greeks?underlying_scrip=467013&expiry=2026-02-17
```

**Get Dhan Underlying Price:**
```bash
curl http://localhost:8080/api/dhan/underlying?underlying_scrip=467013&expiry=2026-02-17
```

**Get Dhan LTP Prices:**
```bash
curl http://localhost:8080/api/dhan/prices?underlying_scrip=467013&expiry=2026-02-17
```

**Get Dhan OI and Volume:**
```bash
curl http://localhost:8080/api/dhan/oi?underlying_scrip=467013&expiry=2026-02-17
```

**Get Dhan Exposure (Delta OI):**
```bash
curl http://localhost:8080/api/dhan/exposure?underlying_scrip=467013&expiry=2026-02-17
```

**Get Available Expiry Dates:**
```bash
curl http://localhost:8080/api/dhan/expiries?underlying_scrip=467013
```

## Common Underlying Scrip Codes

| Instrument | Scrip Code | Segment |
|------------|-----------|---------|
| Nifty 50 | 13 | IDX_I |
| Bank Nifty | 25 | IDX_I |
| Fin Nifty | 27 | IDX_I |
| Sensex | 51 | BSE_INDEX |
| MCX (Your current) | 467013 | MCX_COMM |

## Troubleshooting

### Error: "Invalid access token"
- Check if your `DHAN_ACCESS_TOKEN` in `.env` is valid and not expired
- Dhan tokens typically expire after 24 hours
- Generate a new token from: https://api.dhan.co/

### Error: "Invalid underlying scrip"
- Verify the scrip code is correct for your instrument
- Check if the segment matches (e.g., IDX_I for NSE indices, MCX_COMM for MCX commodities)

### Error: "No data found"
- The expiry date might be invalid or expired
- Use the expiry list endpoint to get valid expiry dates
- Ensure the expiry date is in `YYYY-MM-DD` format

### Getting same underlying price repeatedly
- ✅ This has been fixed in the latest update
- The scheduler now properly stores the underlying price in the data store
- The price should update every time new data is fetched

## Testing the Scheduler (Automatic Updates)

Watch the logs to see automatic updates happening:

```bash
cd backend-go
go run main.go
```

You should see logs like:
```
2026/01/19 16:52:00 📡 Fetching Dhan option chain data for 1 expiries...
2026/01/19 16:52:05 📥 Received Dhan data for expiry 2026-02-17 with 62 strikes
2026/01/19 16:52:05 ✅ Processed Dhan data: Underlying LTP: 5388.00
2026/01/19 16:52:05 ✅ Dhan data updated successfully at 2026-01-19T16:52:05+05:30
```

The underlying LTP value should change when the market price changes.
