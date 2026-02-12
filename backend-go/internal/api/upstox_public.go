package api

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
)

// PublicCandleResponse represents the response from public Upstox chart API
type PublicCandleResponse struct {
	Success bool `json:"success"`
	Data    struct {
		Meta struct {
			PrevTimestamp int64 `json:"prevTimestamp"`
		} `json:"meta"`
		Candles [][]interface{} `json:"candles"` // [[timestamp, open, high, low, close, volume, oi], ...]
	} `json:"data"`
}

// FetchPublicCandles fetches candle data from public Upstox chart API (no authentication required)
// This uses the public endpoint: https://service.upstox.com/chart/open/v3/candles
// Returns data in binary array format: [[timestamp, open, high, low, close, volume, oi], ...]
func (c *UpstoxClient) FetchPublicCandles(instrumentKey, interval, from, limit string) (*PublicCandleResponse, error) {
	// Build URL with query parameters
	baseURL := "https://service.upstox.com/chart/open/v3/candles"
	params := url.Values{}
	params.Add("instrumentKey", instrumentKey)
	params.Add("interval", interval)
	params.Add("from", from)
	params.Add("limit", limit)

	fullURL := fmt.Sprintf("%s?%s", baseURL, params.Encode())

	req, err := http.NewRequest("GET", fullURL, nil)
	if err != nil {
		return nil, fmt.Errorf("failed to create request: %w", err)
	}

	req.Header.Set("Accept", "application/json")
	// No authorization header needed for public API

	resp, err := c.HTTPClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("failed to fetch public candles: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("failed to read response: %w", err)
	}

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("API returned status %d: %s", resp.StatusCode, string(body))
	}

	var result PublicCandleResponse
	if err := json.Unmarshal(body, &result); err != nil {
		return nil, fmt.Errorf("failed to parse response: %w", err)
	}

	return &result, nil
}
