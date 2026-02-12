package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sync"
	"time"
)

const (
	DhanBaseURL = "https://api.dhan.co/v2"
)

// DhanClient handles communication with Dhan API
type DhanClient struct {
	AccessToken string
	ClientID    string
	HTTPClient  *http.Client
	rateLimiter *time.Ticker
	mu          sync.Mutex
}

// NewDhanClient creates a new Dhan API client with rate limiting (3 seconds between calls)
func NewDhanClient(accessToken, clientID string) *DhanClient {
	return &DhanClient{
		AccessToken: accessToken,
		ClientID:    clientID,
		HTTPClient: &http.Client{
			Timeout: 30 * time.Second,
		},
		rateLimiter: time.NewTicker(3 * time.Second),
	}
}

// DhanOptionChainRequest represents the request body for Dhan option chain API
type DhanOptionChainRequest struct {
	UnderlyingScrip int    `json:"UnderlyingScrip"`
	UnderlyingSeg   string `json:"UnderlyingSeg"`
	Expiry          string `json:"Expiry"`
}

// DhanExpiryListRequest represents the request body for Dhan expiry list API
type DhanExpiryListRequest struct {
	UnderlyingScrip int    `json:"UnderlyingScrip"`
	UnderlyingSeg   string `json:"UnderlyingSeg"`
}

// DhanGreeks represents the greeks nested structure
type DhanGreeks struct {
	Delta float64 `json:"delta"`
	Gamma float64 `json:"gamma"`
	Theta float64 `json:"theta"`
	Vega  float64 `json:"vega"`
}

// DhanOptionData represents a single option (CE or PE) in the chain
type DhanOptionData struct {
	Greeks             DhanGreeks `json:"greeks"`
	ImpliedVolatility  float64    `json:"implied_volatility"`
	LTP                float64    `json:"last_price"`
	OpenInterest       float64    `json:"oi"`
	PrevOI             float64    `json:"previous_oi"`
	PreviousClosePrice float64    `json:"previous_close_price"`
	PreviousVolume     float64    `json:"previous_volume"`
	Volume             float64    `json:"volume"`
	TopBidPrice        float64    `json:"top_bid_price"`
	TopBidQty          int        `json:"top_bid_quantity"`
	TopAskPrice        float64    `json:"top_ask_price"`
	TopAskQty          int        `json:"top_ask_quantity"`

	// Computed fields for backward compatibility
	Delta    float64 `json:"-"`
	Gamma    float64 `json:"-"`
	Theta    float64 `json:"-"`
	Vega     float64 `json:"-"`
	IV       float64 `json:"-"`
	BidPrice float64 `json:"-"`
	BidQty   int     `json:"-"`
	AskPrice float64 `json:"-"`
	AskQty   int     `json:"-"`
}

// DhanStrikeData represents data for both CE and PE at a strike
type DhanStrikeData struct {
	StrikePrice float64         `json:"strike_price"`
	Call        *DhanOptionData `json:"ce"`
	Put         *DhanOptionData `json:"pe"`
}

// DhanUnderlyingData represents underlying instrument data
type DhanUnderlyingData struct {
	LastPrice  float64 `json:"last_price"`
	ClosePrice float64 `json:"close_price"`
	PrevOI     float64 `json:"prev_oi"`
	Volume     float64 `json:"volume"`
}

// DhanAPIResponse represents the API wrapper
type DhanAPIResponse struct {
	Data DhanOptionChainData `json:"data"`
}

// DhanOptionChainData contains the last_price and oc map
type DhanOptionChainData struct {
	LastPrice float64                      `json:"last_price"`
	OC        map[string]DhanStrikeOptions `json:"oc"`
}

// DhanStrikeOptions contains ce and pe for a strike
type DhanStrikeOptions struct {
	CE *DhanOptionData `json:"ce"`
	PE *DhanOptionData `json:"pe"`
}

// DhanOptionChainResponse represents the processed response
type DhanOptionChainResponse struct {
	Status     string              `json:"status"`
	Data       []DhanStrikeData    `json:"data"`
	Underlying DhanUnderlyingData  `json:"underlying"`
}

// FetchOptionChain fetches option chain data from Dhan API with rate limiting
func (c *DhanClient) FetchOptionChain(underlyingScrip int, underlyingSeg, expiry string) (*DhanOptionChainResponse, error) {
	// Rate limiting - wait for ticker
	c.mu.Lock()
	<-c.rateLimiter.C
	c.mu.Unlock()

	requestBody := DhanOptionChainRequest{
		UnderlyingScrip: underlyingScrip,
		UnderlyingSeg:   underlyingSeg,
		Expiry:          expiry,
	}

	jsonData, err := json.Marshal(requestBody)
	if err != nil {
		return nil, fmt.Errorf("failed to marshal request: %w", err)
	}

	url := fmt.Sprintf("%s/optionchain", DhanBaseURL)
	req, err := http.NewRequest("POST", url, bytes.NewBuffer(jsonData))
	if err != nil {
		return nil, fmt.Errorf("failed to create request: %w", err)
	}

	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("access-token", c.AccessToken)
	req.Header.Set("client-id", c.ClientID)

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

	var apiResponse DhanAPIResponse
	if err := json.Unmarshal(body, &apiResponse); err != nil {
		return nil, fmt.Errorf("failed to parse response: %w", err)
	}

	// Convert map structure to array structure
	result := &DhanOptionChainResponse{
		Status: "success",
		Data:   make([]DhanStrikeData, 0),
		Underlying: DhanUnderlyingData{
			LastPrice: apiResponse.Data.LastPrice,
		},
	}

	// Convert map[string]DhanStrikeOptions to []DhanStrikeData
	for strikeStr, options := range apiResponse.Data.OC {
		var strikePrice float64
		fmt.Sscanf(strikeStr, "%f", &strikePrice)

		strikeData := DhanStrikeData{
			StrikePrice: strikePrice,
			Call:        options.CE,
			Put:         options.PE,
		}

		// Populate computed fields for backward compatibility
		if strikeData.Call != nil {
			strikeData.Call.Delta = strikeData.Call.Greeks.Delta
			strikeData.Call.Gamma = strikeData.Call.Greeks.Gamma
			strikeData.Call.Theta = strikeData.Call.Greeks.Theta
			strikeData.Call.Vega = strikeData.Call.Greeks.Vega
			strikeData.Call.IV = strikeData.Call.ImpliedVolatility
			strikeData.Call.BidPrice = strikeData.Call.TopBidPrice
			strikeData.Call.BidQty = strikeData.Call.TopBidQty
			strikeData.Call.AskPrice = strikeData.Call.TopAskPrice
			strikeData.Call.AskQty = strikeData.Call.TopAskQty
		}
		if strikeData.Put != nil {
			strikeData.Put.Delta = strikeData.Put.Greeks.Delta
			strikeData.Put.Gamma = strikeData.Put.Greeks.Gamma
			strikeData.Put.Theta = strikeData.Put.Greeks.Theta
			strikeData.Put.Vega = strikeData.Put.Greeks.Vega
			strikeData.Put.IV = strikeData.Put.ImpliedVolatility
			strikeData.Put.BidPrice = strikeData.Put.TopBidPrice
			strikeData.Put.BidQty = strikeData.Put.TopBidQty
			strikeData.Put.AskPrice = strikeData.Put.TopAskPrice
			strikeData.Put.AskQty = strikeData.Put.TopAskQty
		}

		result.Data = append(result.Data, strikeData)
	}

	return result, nil
}

// FetchExpiryList fetches available expiry dates from Dhan API
func (c *DhanClient) FetchExpiryList(underlyingScrip int, underlyingSeg string) ([]string, error) {
	// Rate limiting - wait for ticker
	c.mu.Lock()
	<-c.rateLimiter.C
	c.mu.Unlock()

	requestBody := DhanExpiryListRequest{
		UnderlyingScrip: underlyingScrip,
		UnderlyingSeg:   underlyingSeg,
	}

	jsonData, err := json.Marshal(requestBody)
	if err != nil {
		return nil, fmt.Errorf("failed to marshal request: %w", err)
	}

	url := fmt.Sprintf("%s/optionchain/expirylist", DhanBaseURL)
	req, err := http.NewRequest("POST", url, bytes.NewBuffer(jsonData))
	if err != nil {
		return nil, fmt.Errorf("failed to create request: %w", err)
	}

	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("access-token", c.AccessToken)
	req.Header.Set("client-id", c.ClientID)

	resp, err := c.HTTPClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("failed to fetch expiry list: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("failed to read response: %w", err)
	}

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("API returned status %d: %s", resp.StatusCode, string(body))
	}

	var result struct {
		Status string   `json:"status"`
		Data   []string `json:"data"`
	}
	if err := json.Unmarshal(body, &result); err != nil {
		return nil, fmt.Errorf("failed to parse response: %w", err)
	}

	return result.Data, nil
}

// Close stops the rate limiter
func (c *DhanClient) Close() {
	c.rateLimiter.Stop()
}
