package api

import (
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"time"

	"upstox-option-backend/internal/models"
)

const (
	UpstoxBaseURL = "https://api.upstox.com/v2"
	MaxRetries    = 3
	InitialBackoff = 1 * time.Second
	RateLimitDelay = 200 * time.Millisecond
)

// UpstoxClient handles communication with Upstox API
type UpstoxClient struct {
	AccessToken   string
	InstrumentKey string
	HTTPClient    *http.Client
}

// NewUpstoxClient creates a new Upstox API client
func NewUpstoxClient(accessToken, instrumentKey string) *UpstoxClient {
	return &UpstoxClient{
		AccessToken:   accessToken,
		InstrumentKey: instrumentKey,
		HTTPClient: &http.Client{
			Timeout: 30 * time.Second,
		},
	}
}

// FetchOptionChain fetches option chain data for a specific expiry date with retry logic
func (c *UpstoxClient) FetchOptionChain(expiryDate string) (*models.UpstoxResponse, error) {
	var lastErr error
	backoff := InitialBackoff

	for attempt := 1; attempt <= MaxRetries; attempt++ {
		result, err := c.fetchOptionChainAttempt(expiryDate)
		if err == nil {
			if attempt > 1 {
				log.Printf("✅ Successfully fetched data for %s after %d attempts", expiryDate, attempt)
			}
			return result, nil
		}

		lastErr = err

		// Don't retry on authentication errors (401) or bad requests (400)
		if isNonRetryableError(err) {
			log.Printf("❌ Non-retryable error for expiry %s: %v", expiryDate, err)
			return nil, err
		}

		if attempt < MaxRetries {
			log.Printf("⚠️ Attempt %d/%d failed for expiry %s: %v. Retrying in %v...",
				attempt, MaxRetries, expiryDate, err, backoff)
			time.Sleep(backoff)
			backoff *= 2 // Exponential backoff
		}
	}

	log.Printf("❌ All %d attempts failed for expiry %s: %v", MaxRetries, expiryDate, lastErr)
	return nil, fmt.Errorf("failed after %d attempts: %w", MaxRetries, lastErr)
}

// fetchOptionChainAttempt performs a single attempt to fetch option chain data
func (c *UpstoxClient) fetchOptionChainAttempt(expiryDate string) (*models.UpstoxResponse, error) {
	// Build URL with proper encoding
	baseURL := fmt.Sprintf("%s/option/chain", UpstoxBaseURL)
	params := url.Values{}
	params.Add("instrument_key", c.InstrumentKey)
	params.Add("expiry_date", expiryDate)

	fullURL := fmt.Sprintf("%s?%s", baseURL, params.Encode())

	req, err := http.NewRequest("GET", fullURL, nil)
	if err != nil {
		return nil, fmt.Errorf("failed to create request: %w", err)
	}

	req.Header.Set("Accept", "application/json")
	req.Header.Set("Authorization", fmt.Sprintf("Bearer %s", c.AccessToken))

	resp, err := c.HTTPClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("failed to fetch data: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("failed to read response: %w", err)
	}

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("API returned status %d: %s", resp.StatusCode, string(body))
	}

	var result models.UpstoxResponse
	if err := json.Unmarshal(body, &result); err != nil {
		return nil, fmt.Errorf("failed to parse response: %w", err)
	}

	return &result, nil
}

// isNonRetryableError checks if an error should not be retried
func isNonRetryableError(err error) bool {
	if err == nil {
		return false
	}
	errStr := err.Error()
	// Don't retry on 400 (bad request) or 401 (unauthorized)
	return contains(errStr, "status 400") || contains(errStr, "status 401") || contains(errStr, "status 403")
}

// contains checks if a string contains a substring
func contains(s, substr string) bool {
	return len(s) >= len(substr) && (s == substr || len(s) > len(substr) && (s[:len(substr)] == substr || s[len(s)-len(substr):] == substr || containsMiddle(s, substr)))
}

func containsMiddle(s, substr string) bool {
	for i := 0; i <= len(s)-len(substr); i++ {
		if s[i:i+len(substr)] == substr {
			return true
		}
	}
	return false
}

// FetchMultipleExpiries fetches option chain data for multiple expiry dates with partial failure support
func (c *UpstoxClient) FetchMultipleExpiries(expiryDates []string) ([]*models.UpstoxResponse, error) {
	results := make([]*models.UpstoxResponse, 0, len(expiryDates))
	var failedExpiries []string

	for i, expiry := range expiryDates {
		// Add rate limiting delay between requests (except for the first one)
		if i > 0 {
			time.Sleep(RateLimitDelay)
		}

		data, err := c.FetchOptionChain(expiry)
		if err != nil {
			log.Printf("⚠️ Failed to fetch data for expiry %s: %v (continuing with other expiries)", expiry, err)
			failedExpiries = append(failedExpiries, expiry)
			continue // Continue with other expiries instead of failing completely
		}
		results = append(results, data)
	}

	// Only return error if ALL expiries failed
	if len(results) == 0 && len(failedExpiries) > 0 {
		return nil, fmt.Errorf("all expiries failed: %v", failedExpiries)
	}

	// Log partial failures
	if len(failedExpiries) > 0 {
		log.Printf("⚠️ Partial success: %d/%d expiries fetched successfully. Failed: %v",
			len(results), len(expiryDates), failedExpiries)
	}

	return results, nil
}

// HistoricalExpiryResponse represents the response from Upstox historical expiries API
type HistoricalExpiryResponse struct {
	Status string   `json:"status"`
	Data   []string `json:"data"`
}

// FetchHistoricalExpiries fetches all available historical expiry dates for an instrument from Upstox API
func (c *UpstoxClient) FetchHistoricalExpiries(instrumentKey string) ([]string, error) {
	// Build URL with proper encoding
	baseURL := fmt.Sprintf("%s/expired-instruments/expiries", UpstoxBaseURL)
	params := url.Values{}
	params.Add("instrument_key", instrumentKey)

	fullURL := fmt.Sprintf("%s?%s", baseURL, params.Encode())

	req, err := http.NewRequest("GET", fullURL, nil)
	if err != nil {
		return nil, fmt.Errorf("failed to create request: %w", err)
	}

	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Authorization", fmt.Sprintf("Bearer %s", c.AccessToken))

	resp, err := c.HTTPClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("failed to fetch historical expiries: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("failed to read response: %w", err)
	}

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("API returned status %d: %s", resp.StatusCode, string(body))
	}

	var result HistoricalExpiryResponse
	if err := json.Unmarshal(body, &result); err != nil {
		return nil, fmt.Errorf("failed to parse response: %w", err)
	}

	return result.Data, nil
}

// HistoricalCandleResponse represents the response from Upstox historical candle API
type HistoricalCandleResponse struct {
	Status string `json:"status"`
	Data   struct {
		Candles [][]interface{} `json:"candles"` // [[timestamp, open, high, low, close, volume, oi], ...]
	} `json:"data"`
}

// FetchHistoricalCandles fetches historical candle data from Upstox API v3
// Returns data in binary array format: [[timestamp, open, high, low, close, volume, oi], ...]
func (c *UpstoxClient) FetchHistoricalCandles(instrumentKey, unit, interval, toDate, fromDate string) ([][]interface{}, error) {
	// Build URL: https://api.upstox.com/v3/historical-candle/{instrument_key}/{unit}/{interval}/{to_date}/{from_date}
	// Note: Upstox API v3 uses a different base URL structure
	baseURL := fmt.Sprintf("https://api.upstox.com/v3/historical-candle/%s/%s/%s/%s",
		url.PathEscape(instrumentKey),
		unit,
		interval,
		toDate,
	)

	// Add from_date if provided (it's optional)
	if fromDate != "" {
		baseURL = fmt.Sprintf("%s/%s", baseURL, fromDate)
	}

	req, err := http.NewRequest("GET", baseURL, nil)
	if err != nil {
		return nil, fmt.Errorf("failed to create request: %w", err)
	}

	req.Header.Set("Accept", "application/json")
	req.Header.Set("Authorization", fmt.Sprintf("Bearer %s", c.AccessToken))

	resp, err := c.HTTPClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("failed to fetch historical candles: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("failed to read response: %w", err)
	}

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("API returned status %d: %s", resp.StatusCode, string(body))
	}

	var result HistoricalCandleResponse
	if err := json.Unmarshal(body, &result); err != nil {
		return nil, fmt.Errorf("failed to parse response: %w", err)
	}

	// Return the candles data directly in binary array format
	return result.Data.Candles, nil
}

// FetchIntradayCandles fetches intraday candle data from Upstox API v3
// Returns data in binary array format: [[timestamp, open, high, low, close, volume, oi], ...]
// This uses the /v3/historical-candle/intraday endpoint which returns data for the current trading day
func (c *UpstoxClient) FetchIntradayCandles(instrumentKey, unit, interval string) ([][]interface{}, error) {
	// Build URL: https://api.upstox.com/v3/historical-candle/intraday/{instrument_key}/{unit}/{interval}
	baseURL := fmt.Sprintf("https://api.upstox.com/v3/historical-candle/intraday/%s/%s/%s",
		url.PathEscape(instrumentKey),
		unit,
		interval,
	)

	req, err := http.NewRequest("GET", baseURL, nil)
	if err != nil {
		return nil, fmt.Errorf("failed to create request: %w", err)
	}

	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Authorization", fmt.Sprintf("Bearer %s", c.AccessToken))

	resp, err := c.HTTPClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("failed to fetch intraday candles: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("failed to read response: %w", err)
	}

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("API returned status %d: %s", resp.StatusCode, string(body))
	}

	var result HistoricalCandleResponse
	if err := json.Unmarshal(body, &result); err != nil {
		return nil, fmt.Errorf("failed to parse response: %w", err)
	}

	// Return the candles data directly in binary array format
	return result.Data.Candles, nil
}
