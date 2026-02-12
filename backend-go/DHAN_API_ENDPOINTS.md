# Dhan API Endpoints Documentation

This document describes the Dhan option chain API endpoints available in the backend.

## Configuration

Add the following environment variables to your `.env` file:

```env
DHAN_ACCESS_TOKEN=your_dhan_jwt_token
DHAN_CLIENT_ID=your_dhan_client_id
```

## Rate Limiting

All Dhan endpoints respect the 3-second rate limit as per Dhan API documentation.

## Endpoints

### 1. Get Greeks Data

**Endpoint:** `GET /api/dhan/greeks`

**Description:** Fetches Greeks (delta, gamma, theta, vega) and IV data for options.

**Query Parameters:**
- `underlying_scrip` (required): Security ID (e.g., `13` for Nifty 50)
- `underlying_seg` (required): Exchange segment (e.g., `IDX_I`)
- `expiry` (required): Expiry date in YYYY-MM-DD format (e.g., `2024-10-31`)
- `option_type` (optional): Filter by option type - `CE`, `PE`, or empty for both

**Response Format:**
```json
{
  "success": true,
  "data": [
    [strike_price, option_type, delta, gamma, theta, vega, iv],
    [24000, "CE", 0.45, 0.0012, -15.2, 18.5, 0.18],
    [24000, "PE", -0.55, 0.0012, -14.8, 18.3, 0.19],
    ...
  ]
}
```

**Example:**
```bash
curl "http://localhost:8080/api/dhan/greeks?underlying_scrip=13&underlying_seg=IDX_I&expiry=2024-10-31&option_type=CE"
```

---

### 2. Get Prices Data

**Endpoint:** `GET /api/dhan/prices`

**Description:** Fetches LTP, bid/ask prices and quantities for options.

**Query Parameters:**
- `underlying_scrip` (required): Security ID
- `underlying_seg` (required): Exchange segment
- `expiry` (required): Expiry date in YYYY-MM-DD format
- `option_type` (optional): Filter by option type - `CE`, `PE`, or empty for both

**Response Format:**
```json
{
  "success": true,
  "data": [
    [strike_price, option_type, ltp, bid_price, ask_price, bid_qty, ask_qty],
    [24000, "CE", 125.5, 124.0, 126.0, 100, 150],
    [24000, "PE", 85.2, 84.5, 86.0, 200, 120],
    ...
  ]
}
```

**Example:**
```bash
curl "http://localhost:8080/api/dhan/prices?underlying_scrip=13&underlying_seg=IDX_I&expiry=2024-10-31"
```

---

### 3. Get Open Interest and Volume

**Endpoint:** `GET /api/dhan/oi`

**Description:** Fetches open interest, previous OI, OI change, and volume data.

**Query Parameters:**
- `underlying_scrip` (required): Security ID
- `underlying_seg` (required): Exchange segment
- `expiry` (required): Expiry date in YYYY-MM-DD format
- `option_type` (optional): Filter by option type - `CE`, `PE`, or empty for both

**Response Format:**
```json
{
  "success": true,
  "data": [
    [strike_price, option_type, oi, prev_oi, oi_change, volume],
    [24000, "CE", 125000, 120000, 5000, 15000],
    [24000, "PE", 180000, 175000, 5000, 22000],
    ...
  ]
}
```

**Example:**
```bash
curl "http://localhost:8080/api/dhan/oi?underlying_scrip=13&underlying_seg=IDX_I&expiry=2024-10-31&option_type=PE"
```

---

### 4. Get Underlying Data

**Endpoint:** `GET /api/dhan/underlying`

**Description:** Fetches underlying instrument data and previous day metrics.

**Query Parameters:**
- `underlying_scrip` (required): Security ID
- `underlying_seg` (required): Exchange segment
- `expiry` (required): Expiry date in YYYY-MM-DD format

**Response Format:**
```json
{
  "success": true,
  "data": [
    [last_price, close_price, prev_oi, volume],
    [24150.50, 24000.00, 5000000, 125000]
  ]
}
```

**Example:**
```bash
curl "http://localhost:8080/api/dhan/underlying?underlying_scrip=13&underlying_seg=IDX_I&expiry=2024-10-31"
```

---

### 5. Get Exposure (Delta OI)

**Endpoint:** `GET /api/dhan/exposure`

**Description:** Fetches Delta OI (delta × open interest) for all strikes with absolute values. Shows market maker exposure and positioning.

**Query Parameters:**
- `underlying_scrip` (required): Security ID
- `underlying_seg` (required): Exchange segment
- `expiry` (required): Expiry date in YYYY-MM-DD format
- `option_type` (optional): Filter by option type - `CE`, `PE`, or empty for both

**Response Format:**
```json
{
  "success": true,
  "data": {
    "exposure_data": [
      [strike_price, option_type, delta_oi, delta_oi_chg],
      [24000, "CE", 56250.5, 2250.0],
      [24000, "PE", 99000.8, -1500.0],
      ...
    ],
    "total_call_delta_oi": 2500000.50,
    "total_put_delta_oi": 3200000.75,
    "total_call_delta_oi_chg": 125000.00,
    "total_put_delta_oi_chg": 85000.00
  }
}
```

**Field Descriptions:**
- `delta_oi`: Absolute value of (delta × open interest) - represents market maker exposure
- `delta_oi_chg`: Absolute value of (delta × OI change) - represents exposure change from previous day
- `total_call_delta_oi`: Sum of all call options' delta OI
- `total_put_delta_oi`: Sum of all put options' delta OI

**Example:**
```bash
curl "http://localhost:8080/api/dhan/exposure?underlying_scrip=13&underlying_seg=IDX_I&expiry=2024-10-31"
```

---

### 6. Get Expiry List

**Endpoint:** `GET /api/dhan/expiry-list`

**Description:** Fetches all available expiry dates for a given underlying instrument.

**Query Parameters:**
- `underlying_scrip` (required): Security ID
- `underlying_seg` (required): Exchange segment

**Response Format:**
```json
{
  "success": true,
  "data": [
    ["2024-10-24"],
    ["2024-10-31"],
    ["2024-11-07"],
    ...
  ]
}
```

**Example:**
```bash
curl "http://localhost:8080/api/dhan/expiry-list?underlying_scrip=13&underlying_seg=IDX_I"
```

---

## Common Underlying Scrips

| Instrument | UnderlyingScrip | UnderlyingSeg |
|------------|-----------------|---------------|
| Nifty 50   | 13              | IDX_I         |
| Bank Nifty | 25              | IDX_I         |
| FinNifty   | 27              | IDX_I         |

## Error Handling

All endpoints return errors in the following format:

```json
{
  "success": false,
  "error": "error message here"
}
```

**Common Error Codes:**
- `400 Bad Request`: Missing required parameters
- `500 Internal Server Error`: API call failed or rate limit exceeded

## Data Format

All endpoints return data in **array format** (not objects) for optimal performance and reduced payload size. This binary/array format is ideal for:
- Fast parsing in frontend workers
- Efficient memory usage
- Quick data processing
- Reduced network bandwidth

## Integration Example

```javascript
// Fetch Greeks data for Nifty CE options
const response = await fetch(
  'http://localhost:8080/api/dhan/greeks?' +
  'underlying_scrip=13&underlying_seg=IDX_I&expiry=2024-10-31&option_type=CE'
);

const result = await response.json();

if (result.success) {
  // Process array data
  result.data.forEach(row => {
    const [strikePrice, optionType, delta, gamma, theta, vega, iv] = row;
    console.log(`Strike: ${strikePrice}, Delta: ${delta}`);
  });
}
```
