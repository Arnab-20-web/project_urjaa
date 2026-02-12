package scheduler

import (
	"context"
	"fmt"
	"log"
	"sync"
	"time"

	"upstox-option-backend/internal/api"
	"upstox-option-backend/internal/models"
	"upstox-option-backend/internal/ratelimiter"
	"upstox-option-backend/internal/store"

	"github.com/robfig/cron/v3"
)

// InstrumentConfig holds configuration for a single instrument
type InstrumentConfig struct {
	InstrumentKey string   `json:"instrument_key"`
	ExpiryDates   []string `json:"expiry_dates"`
}

// Scheduler handles periodic data loading
type Scheduler struct {
	cron                *cron.Cron
	store               *store.DataStore
	upstoxClient        *api.UpstoxClient
	dhanClient          *api.DhanClient
	expiryDates         []string
	dhanUnderlyingScrip int
	dhanUnderlyingSeg   string
	dhanExpiryDates     []string
	// Multiple instrument configurations
	instrumentConfigs   []InstrumentConfig
	accessToken         string
	// Rate limiter for Upstox API (50 req/sec limit)
	rateLimiter         *ratelimiter.TokenBucket
	mu                  sync.Mutex // Protects concurrent access to configs
}

// NewScheduler creates a new scheduler
func NewScheduler(store *store.DataStore, upstoxClient *api.UpstoxClient, dhanClient *api.DhanClient) *Scheduler {
	// Upstox allows 50 requests per second
	// We use 45 to be safe and allow burst of 15 for initial load
	return &Scheduler{
		cron:                cron.New(cron.WithSeconds()), // Enable seconds support
		store:               store,
		upstoxClient:        upstoxClient,
		dhanClient:          dhanClient,
		expiryDates:         []string{}, // Will be set from config or API
		dhanUnderlyingScrip: 0,
		dhanUnderlyingSeg:   "",
		dhanExpiryDates:     []string{},
		instrumentConfigs:   []InstrumentConfig{},
		accessToken:         "",
		rateLimiter:         ratelimiter.NewTokenBucket(45, 15), // 45 req/sec, burst 15
	}
}

// Start starts the scheduler
func (s *Scheduler) Start() {
	// Schedule Upstox updates every 5 seconds
	s.cron.AddFunc("*/5 * * * * *", func() {
		now := time.Now()
		log.Printf("⏰ Updating Upstox data at %s", now.Format("15:04:05"))

		// Update Upstox data
		if err := s.UpdateData(); err != nil {
			log.Printf("❌ Error updating Upstox data: %v", err)
		} else {
			log.Printf("✅ Upstox data updated successfully at %s", now.Format("15:04:05"))
		}
	})

	// Delay Dhan initial update to prevent rate limiting
	// First update will happen after 30 seconds, then every 30 seconds after that
	go func() {
		// Wait 30 seconds before starting Dhan updates
		time.Sleep(30 * time.Second)

		// Do first update
		now := time.Now()
		log.Printf("⏰ Updating Dhan data at %s (initial)", now.Format("15:04:05"))
		if err := s.UpdateDhanData(); err != nil {
			log.Printf("❌ Error updating Dhan data: %v", err)
		} else {
			log.Printf("✅ Dhan data updated successfully at %s", now.Format("15:04:05"))
		}

		// Schedule Dhan updates every 30 seconds
		s.cron.AddFunc("*/30 * * * * *", func() {
			now := time.Now()
			log.Printf("⏰ Updating Dhan data at %s", now.Format("15:04:05"))

			// Update Dhan data
			if err := s.UpdateDhanData(); err != nil {
				log.Printf("❌ Error updating Dhan data: %v", err)
			} else {
				log.Printf("✅ Dhan data updated successfully at %s", now.Format("15:04:05"))
			}
		})
	}()

	s.cron.Start()
	log.Println("Scheduler started - Upstox: every 5 seconds, Dhan: every 30 seconds (with 30s initial delay)")
}

// Stop stops the scheduler
func (s *Scheduler) Stop() {
	s.cron.Stop()
	log.Println("Scheduler stopped")
}

// SetExpiryDates sets the expiry dates to fetch
func (s *Scheduler) SetExpiryDates(dates []string) {
	s.expiryDates = dates
}

// SetDhanConfig sets the Dhan API configuration
func (s *Scheduler) SetDhanConfig(underlyingScrip int, underlyingSeg string, expiryDates []string) {
	s.dhanUnderlyingScrip = underlyingScrip
	s.dhanUnderlyingSeg = underlyingSeg
	s.dhanExpiryDates = expiryDates
}

// SetAccessToken sets the Upstox access token for creating dynamic clients
func (s *Scheduler) SetAccessToken(token string) {
	s.accessToken = token
}

// AddInstrumentConfig adds or updates an instrument configuration
func (s *Scheduler) AddInstrumentConfig(instrumentKey string, expiryDates []string) {
	// Check if instrument already exists
	for i, config := range s.instrumentConfigs {
		if config.InstrumentKey == instrumentKey {
			// Update existing config
			s.instrumentConfigs[i].ExpiryDates = expiryDates
			log.Printf("✅ Updated instrument config: %s with %d expiries", instrumentKey, len(expiryDates))
			return
		}
	}

	// Add new config
	s.instrumentConfigs = append(s.instrumentConfigs, InstrumentConfig{
		InstrumentKey: instrumentKey,
		ExpiryDates:   expiryDates,
	})
	log.Printf("✅ Added new instrument config: %s with %d expiries", instrumentKey, len(expiryDates))
}

// RemoveInstrumentConfig removes an instrument configuration
func (s *Scheduler) RemoveInstrumentConfig(instrumentKey string) bool {
	for i, config := range s.instrumentConfigs {
		if config.InstrumentKey == instrumentKey {
			// Remove from slice
			s.instrumentConfigs = append(s.instrumentConfigs[:i], s.instrumentConfigs[i+1:]...)
			log.Printf("✅ Removed instrument config: %s", instrumentKey)
			return true
		}
	}
	return false
}

// GetInstrumentConfigs returns all configured instruments
func (s *Scheduler) GetInstrumentConfigs() []InstrumentConfig {
	return s.instrumentConfigs
}

// LoadData loads all static data (instrument IDs) and initial market data
func (s *Scheduler) LoadData() error {
	log.Println("Loading static data and creating instrument mappings...")

	// Load data for dynamically configured instruments (priority)
	if len(s.instrumentConfigs) > 0 {
		log.Printf("📋 Loading data for %d configured instruments...", len(s.instrumentConfigs))
		return s.loadDataForInstrumentConfigs()
	}

	// Fallback to legacy single instrument mode
	if len(s.expiryDates) == 0 {
		return fmt.Errorf("no expiry dates configured")
	}

	// Fetch data for all expiry dates
	responses, err := s.upstoxClient.FetchMultipleExpiries(s.expiryDates)
	if err != nil {
		return fmt.Errorf("failed to fetch option chain: %w", err)
	}

	// Process all responses and create ID mappings
	for _, resp := range responses {
		if resp.Status != "success" {
			continue
		}

		for _, option := range resp.Data {
			// Create ID for Call option
			if option.CallOptions.InstrumentKey != "" {
				s.store.GetOrCreateID(
					option.CallOptions.InstrumentKey,
					option.UnderlyingKey,
					fmt.Sprintf("%.0fCE", option.StrikePrice),
					option.StrikePrice,
					"CE",
					option.Expiry,
				)
			}

			// Create ID for Put option
			if option.PutOptions.InstrumentKey != "" {
				s.store.GetOrCreateID(
					option.PutOptions.InstrumentKey,
					option.UnderlyingKey,
					fmt.Sprintf("%.0fPE", option.StrikePrice),
					option.StrikePrice,
					"PE",
					option.Expiry,
				)
			}

			// Store underlying price
			if option.UnderlyingSpotPrice > 0 {
				s.store.SetUnderlyingPrice(option.UnderlyingKey, option.UnderlyingSpotPrice)
			}
		}
	}

	// Now update market data
	if err := s.UpdateData(); err != nil {
		return fmt.Errorf("failed to update market data: %w", err)
	}

	log.Printf("Data loaded successfully. Total instruments: %d", len(s.store.GetIDMapping()))
	return nil
}

// fetchOptionChainWithRateLimit fetches option chain with rate limiting
func (s *Scheduler) fetchOptionChainWithRateLimit(client *api.UpstoxClient, expiryDate string) (*models.UpstoxResponse, error) {
	// Wait for rate limiter token
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	if err := s.rateLimiter.Wait(ctx); err != nil {
		return nil, fmt.Errorf("rate limiter timeout: %w", err)
	}

	// Fetch the data
	return client.FetchOptionChain(expiryDate)
}

// loadDataForInstrumentConfigs loads data for all configured instruments
func (s *Scheduler) loadDataForInstrumentConfigs() error {
	log.Printf("🚦 Starting data load with rate limiter (%.2f tokens available)", s.rateLimiter.GetAvailableTokens())

	for _, config := range s.instrumentConfigs {
		log.Printf("📡 Fetching data for instrument: %s (%d expiries)", config.InstrumentKey, len(config.ExpiryDates))

		// Create client for this instrument
		client := api.NewUpstoxClient(s.accessToken, config.InstrumentKey)

		// Fetch data for all expiry dates with rate limiting
		responses := make([]*models.UpstoxResponse, 0, len(config.ExpiryDates))
		for _, expiry := range config.ExpiryDates {
			resp, err := s.fetchOptionChainWithRateLimit(client, expiry)
			if err != nil {
				log.Printf("⚠️ Failed to fetch %s expiry %s: %v", config.InstrumentKey, expiry, err)
				continue
			}
			responses = append(responses, resp)
		}

		if len(responses) == 0 {
			log.Printf("⚠️ No data fetched for %s, skipping", config.InstrumentKey)
			continue
		}

		// Process all responses and create ID mappings
		for _, resp := range responses {
			if resp.Status != "success" {
				continue
			}

			for _, option := range resp.Data {
				// Create ID for Call option
				if option.CallOptions.InstrumentKey != "" {
					s.store.GetOrCreateID(
						option.CallOptions.InstrumentKey,
						option.UnderlyingKey,
						fmt.Sprintf("%.0fCE", option.StrikePrice),
						option.StrikePrice,
						"CE",
						option.Expiry,
					)
				}

				// Create ID for Put option
				if option.PutOptions.InstrumentKey != "" {
					s.store.GetOrCreateID(
						option.PutOptions.InstrumentKey,
						option.UnderlyingKey,
						fmt.Sprintf("%.0fPE", option.StrikePrice),
						option.StrikePrice,
						"PE",
						option.Expiry,
					)
				}

				// Store underlying price
				if option.UnderlyingSpotPrice > 0 {
					s.store.SetUnderlyingPrice(option.UnderlyingKey, option.UnderlyingSpotPrice)
				}
			}
		}

		log.Printf("✅ Loaded data for %s", config.InstrumentKey)
	}

	// Now update market data
	if err := s.UpdateData(); err != nil {
		return fmt.Errorf("failed to update market data: %w", err)
	}

	log.Printf("Data loaded successfully. Total instruments: %d", len(s.store.GetIDMapping()))
	return nil
}

// UpdateData updates only the market data (LTP, OI, Greeks)
func (s *Scheduler) UpdateData() error {
	// Update data for dynamically configured instruments (priority)
	if len(s.instrumentConfigs) > 0 {
		return s.updateDataForInstrumentConfigs()
	}

	// Fallback to legacy single instrument mode
	if len(s.expiryDates) == 0 {
		log.Println("⚠️  No expiry dates configured, skipping update")
		return nil // No data to update
	}

	// Fetch fresh data
	log.Printf("📡 Fetching option chain data for %d expiries...", len(s.expiryDates))
	responses, err := s.upstoxClient.FetchMultipleExpiries(s.expiryDates)
	if err != nil {
		return fmt.Errorf("failed to fetch option chain: %w", err)
	}
	log.Printf("📥 Received %d responses from Upstox API", len(responses))

	// Prepare arrays for different data types
	ltpData := make([][]interface{}, 0)
	priceData := make([][]interface{}, 0)
	oiData := make([][]interface{}, 0)
	greeksData := make([][]interface{}, 0)

	for _, resp := range responses {
		if resp.Status != "success" {
			continue
		}

		for _, option := range resp.Data {
			// Process Call options
			if option.CallOptions.InstrumentKey != "" {
				callID, exists := s.store.InstrumentToID[option.CallOptions.InstrumentKey]
				if !exists {
					// Create ID if it doesn't exist (shouldn't happen if LoadData was called)
					callID = s.store.GetOrCreateID(
						option.CallOptions.InstrumentKey,
						option.UnderlyingKey,
						fmt.Sprintf("%.0fCE", option.StrikePrice),
						option.StrikePrice,
						"CE",
						option.Expiry,
					)
				}

				// LTP: [id, ltp]
				ltpData = append(ltpData, []interface{}{callID, option.CallOptions.MarketData.LTP})

				// Price: [id, close_price]
				priceData = append(priceData, []interface{}{callID, option.CallOptions.MarketData.ClosePrice})

				// OI: [id, oi, prev_oi, volume]
				oiData = append(oiData, []interface{}{
					callID,
					option.CallOptions.MarketData.OI,
					option.CallOptions.MarketData.PrevOI,
					option.CallOptions.MarketData.Volume,
				})

				// Greeks: [id, delta, gamma, theta, vega, iv, pop]
				greeksData = append(greeksData, []interface{}{
					callID,
					option.CallOptions.OptionGreeks.Delta,
					option.CallOptions.OptionGreeks.Gamma,
					option.CallOptions.OptionGreeks.Theta,
					option.CallOptions.OptionGreeks.Vega,
					option.CallOptions.OptionGreeks.IV,
					option.CallOptions.OptionGreeks.POP,
				})
			}

			// Process Put options
			if option.PutOptions.InstrumentKey != "" {
				putID, exists := s.store.InstrumentToID[option.PutOptions.InstrumentKey]
				if !exists {
					putID = s.store.GetOrCreateID(
						option.PutOptions.InstrumentKey,
						option.UnderlyingKey,
						fmt.Sprintf("%.0fPE", option.StrikePrice),
						option.StrikePrice,
						"PE",
						option.Expiry,
					)
				}

				// LTP: [id, ltp]
				ltpData = append(ltpData, []interface{}{putID, option.PutOptions.MarketData.LTP})

				// Price: [id, close_price]
				priceData = append(priceData, []interface{}{putID, option.PutOptions.MarketData.ClosePrice})

				// OI: [id, oi, prev_oi, volume]
				oiData = append(oiData, []interface{}{
					putID,
					option.PutOptions.MarketData.OI,
					option.PutOptions.MarketData.PrevOI,
					option.PutOptions.MarketData.Volume,
				})

				// Greeks: [id, delta, gamma, theta, vega, iv, pop]
				greeksData = append(greeksData, []interface{}{
					putID,
					option.PutOptions.OptionGreeks.Delta,
					option.PutOptions.OptionGreeks.Gamma,
					option.PutOptions.OptionGreeks.Theta,
					option.PutOptions.OptionGreeks.Vega,
					option.PutOptions.OptionGreeks.IV,
					option.PutOptions.OptionGreeks.POP,
				})
			}

			// Update underlying price
			if option.UnderlyingSpotPrice > 0 {
				s.store.SetUnderlyingPrice(option.UnderlyingKey, option.UnderlyingSpotPrice)
			}
		}
	}

	// Update all data in store
	s.store.UpdateLTP(ltpData)
	s.store.UpdatePrices(priceData)
	s.store.UpdateOI(oiData)
	s.store.UpdateGreeks(greeksData)
	s.store.SetLastUpdated(time.Now().Format(time.RFC3339))

	log.Printf("💾 Stored %d LTP, %d OI, %d Greeks records", len(ltpData), len(oiData), len(greeksData))
	return nil
}

// updateDataForInstrumentConfigs updates market data for all configured instruments
func (s *Scheduler) updateDataForInstrumentConfigs() error {
	log.Printf("🚦 Starting data update with rate limiter (%.2f tokens available)", s.rateLimiter.GetAvailableTokens())

	// Prepare arrays for different data types (shared across all instruments)
	ltpData := make([][]interface{}, 0)
	priceData := make([][]interface{}, 0)
	oiData := make([][]interface{}, 0)
	greeksData := make([][]interface{}, 0)

	// Fetch data for each configured instrument
	for _, config := range s.instrumentConfigs {
		// Create client for this instrument
		client := api.NewUpstoxClient(s.accessToken, config.InstrumentKey)

		// Fetch fresh data with rate limiting
		responses := make([]*models.UpstoxResponse, 0, len(config.ExpiryDates))
		for _, expiry := range config.ExpiryDates {
			resp, err := s.fetchOptionChainWithRateLimit(client, expiry)
			if err != nil {
				log.Printf("⚠️ Failed to fetch %s expiry %s: %v", config.InstrumentKey, expiry, err)
				continue
			}
			responses = append(responses, resp)
		}

		if len(responses) == 0 {
			log.Printf("⚠️ No data fetched for %s, skipping", config.InstrumentKey)
			continue
		}

		// Process all responses
		for _, resp := range responses {
			if resp.Status != "success" {
				continue
			}

			for _, option := range resp.Data {
				// Process Call options
				if option.CallOptions.InstrumentKey != "" {
					callID, exists := s.store.InstrumentToID[option.CallOptions.InstrumentKey]
					if !exists {
						// Create ID if it doesn't exist
						callID = s.store.GetOrCreateID(
							option.CallOptions.InstrumentKey,
							option.UnderlyingKey,
							fmt.Sprintf("%.0fCE", option.StrikePrice),
							option.StrikePrice,
							"CE",
							option.Expiry,
						)
					}

					// LTP: [id, ltp]
					ltpData = append(ltpData, []interface{}{callID, option.CallOptions.MarketData.LTP})

					// Price: [id, close_price]
					priceData = append(priceData, []interface{}{callID, option.CallOptions.MarketData.ClosePrice})

					// OI: [id, oi, prev_oi, volume]
					oiData = append(oiData, []interface{}{
						callID,
						option.CallOptions.MarketData.OI,
						option.CallOptions.MarketData.PrevOI,
						option.CallOptions.MarketData.Volume,
					})

					// Greeks: [id, delta, gamma, theta, vega, iv, pop]
					greeksData = append(greeksData, []interface{}{
						callID,
						option.CallOptions.OptionGreeks.Delta,
						option.CallOptions.OptionGreeks.Gamma,
						option.CallOptions.OptionGreeks.Theta,
						option.CallOptions.OptionGreeks.Vega,
						option.CallOptions.OptionGreeks.IV,
						option.CallOptions.OptionGreeks.POP,
					})
				}

				// Process Put options
				if option.PutOptions.InstrumentKey != "" {
					putID, exists := s.store.InstrumentToID[option.PutOptions.InstrumentKey]
					if !exists {
						putID = s.store.GetOrCreateID(
							option.PutOptions.InstrumentKey,
							option.UnderlyingKey,
							fmt.Sprintf("%.0fPE", option.StrikePrice),
							option.StrikePrice,
							"PE",
							option.Expiry,
						)
					}

					// LTP: [id, ltp]
					ltpData = append(ltpData, []interface{}{putID, option.PutOptions.MarketData.LTP})

					// Price: [id, close_price]
					priceData = append(priceData, []interface{}{putID, option.PutOptions.MarketData.ClosePrice})

					// OI: [id, oi, prev_oi, volume]
					oiData = append(oiData, []interface{}{
						putID,
						option.PutOptions.MarketData.OI,
						option.PutOptions.MarketData.PrevOI,
						option.PutOptions.MarketData.Volume,
					})

					// Greeks: [id, delta, gamma, theta, vega, iv, pop]
					greeksData = append(greeksData, []interface{}{
						putID,
						option.PutOptions.OptionGreeks.Delta,
						option.PutOptions.OptionGreeks.Gamma,
						option.PutOptions.OptionGreeks.Theta,
						option.PutOptions.OptionGreeks.Vega,
						option.PutOptions.OptionGreeks.IV,
						option.PutOptions.OptionGreeks.POP,
					})
				}

				// Update underlying price
				if option.UnderlyingSpotPrice > 0 {
					s.store.SetUnderlyingPrice(option.UnderlyingKey, option.UnderlyingSpotPrice)
				}
			}
		}
	}

	// Update all data in store
	s.store.UpdateLTP(ltpData)
	s.store.UpdatePrices(priceData)
	s.store.UpdateOI(oiData)
	s.store.UpdateGreeks(greeksData)
	s.store.SetLastUpdated(time.Now().Format(time.RFC3339))

	log.Printf("💾 Stored %d LTP, %d OI, %d Greeks records across %d instruments",
		len(ltpData), len(oiData), len(greeksData), len(s.instrumentConfigs))
	log.Printf("🚦 Rate limiter status after update: %.2f tokens remaining", s.rateLimiter.GetAvailableTokens())
	return nil
}

// UpdateDhanData updates market data from Dhan API
func (s *Scheduler) UpdateDhanData() error {
	// Skip if Dhan is not configured
	if s.dhanClient == nil || s.dhanUnderlyingScrip == 0 || len(s.dhanExpiryDates) == 0 {
		log.Println("⚠️  Dhan API not configured, skipping update")
		return nil
	}

	log.Printf("📡 Fetching Dhan option chain data for %d expiries...", len(s.dhanExpiryDates))

	// Create underlying key for Dhan: DHAN|scrip_id
	underlyingKey := fmt.Sprintf("DHAN|%d", s.dhanUnderlyingScrip)

	// Prepare slices for batch updates
	var ltpData [][]interface{}
	var priceData [][]interface{}
	var oiData [][]interface{}
	var greeksData [][]interface{}

	// Fetch data for each expiry
	for _, expiry := range s.dhanExpiryDates {
		resp, err := s.dhanClient.FetchOptionChain(s.dhanUnderlyingScrip, s.dhanUnderlyingSeg, expiry)
		if err != nil {
			log.Printf("❌ Failed to fetch Dhan data for expiry %s: %v", expiry, err)
			continue
		}

		if resp.Status != "success" {
			log.Printf("❌ Dhan API returned non-success status for expiry %s", expiry)
			continue
		}

		log.Printf("📥 Received Dhan data for expiry %s with %d strikes", expiry, len(resp.Data))

		// Update underlying price
		if resp.Underlying.LastPrice > 0 {
			s.store.SetUnderlyingPrice(underlyingKey, resp.Underlying.LastPrice)
		}

		// Process each strike
		for _, strike := range resp.Data {
			// Process Call options
			if strike.Call != nil {
				// Create instrument key: DHAN|scrip_id|strike|CE|expiry
				callInstrumentKey := fmt.Sprintf("DHAN|%d|%.0f|CE|%s", s.dhanUnderlyingScrip, strike.StrikePrice, expiry)
				callSymbol := fmt.Sprintf("%.0fCE", strike.StrikePrice)

				// Get or create ID for this instrument
				callID := s.store.GetOrCreateID(
					callInstrumentKey,
					underlyingKey,
					callSymbol,
					strike.StrikePrice,
					"CE",
					expiry,
				)

				// LTP: [id, ltp]
				ltpData = append(ltpData, []interface{}{callID, strike.Call.LTP})

				// Price: [id, close_price]
				priceData = append(priceData, []interface{}{callID, strike.Call.PreviousClosePrice})

				// OI: [id, oi, prev_oi, volume]
				oiData = append(oiData, []interface{}{
					callID,
					strike.Call.OpenInterest,
					strike.Call.PrevOI,
					strike.Call.Volume,
				})

				// Greeks: [id, delta, gamma, theta, vega, iv, pop]
				// Note: Dhan doesn't provide POP, so we use 0
				greeksData = append(greeksData, []interface{}{
					callID,
					strike.Call.Greeks.Delta,
					strike.Call.Greeks.Gamma,
					strike.Call.Greeks.Theta,
					strike.Call.Greeks.Vega,
					strike.Call.ImpliedVolatility,
					0.0, // POP not available in Dhan
				})
			}

			// Process Put options
			if strike.Put != nil {
				// Create instrument key: DHAN|scrip_id|strike|PE|expiry
				putInstrumentKey := fmt.Sprintf("DHAN|%d|%.0f|PE|%s", s.dhanUnderlyingScrip, strike.StrikePrice, expiry)
				putSymbol := fmt.Sprintf("%.0fPE", strike.StrikePrice)

				// Get or create ID for this instrument
				putID := s.store.GetOrCreateID(
					putInstrumentKey,
					underlyingKey,
					putSymbol,
					strike.StrikePrice,
					"PE",
					expiry,
				)

				// LTP: [id, ltp]
				ltpData = append(ltpData, []interface{}{putID, strike.Put.LTP})

				// Price: [id, close_price]
				priceData = append(priceData, []interface{}{putID, strike.Put.PreviousClosePrice})

				// OI: [id, oi, prev_oi, volume]
				oiData = append(oiData, []interface{}{
					putID,
					strike.Put.OpenInterest,
					strike.Put.PrevOI,
					strike.Put.Volume,
				})

				// Greeks: [id, delta, gamma, theta, vega, iv, pop]
				// Note: Dhan doesn't provide POP, so we use 0
				greeksData = append(greeksData, []interface{}{
					putID,
					strike.Put.Greeks.Delta,
					strike.Put.Greeks.Gamma,
					strike.Put.Greeks.Theta,
					strike.Put.Greeks.Vega,
					strike.Put.ImpliedVolatility,
					0.0, // POP not available in Dhan
				})
			}
		}

		log.Printf("✅ Processed Dhan data: Underlying LTP: %.2f", resp.Underlying.LastPrice)
	}

	// Update all data in store
	s.store.UpdateLTP(ltpData)
	s.store.UpdatePrices(priceData)
	s.store.UpdateOI(oiData)
	s.store.UpdateGreeks(greeksData)
	s.store.SetLastUpdated(time.Now().Format(time.RFC3339))

	log.Printf("✅ Dhan data updated successfully at %s", time.Now().Format(time.RFC3339))

	return nil
}
