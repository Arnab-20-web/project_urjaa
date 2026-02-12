package store

import (
	"sync"
	"upstox-option-backend/internal/models"
)

// DataStore holds all in-memory data with intelligent multi-instrument support
type DataStore struct {
	mu sync.RWMutex

	// Binary ID mapping
	IDToInstrument map[int]*models.InstrumentMapping
	InstrumentToID map[string]int

	// Multi-instrument support with ID range allocation
	// Key: underlying name (e.g., "NIFTY", "BANKNIFTY")
	Underlyings    map[string]*models.UnderlyingInfo

	// Expiry tracking
	// Key: expiry date string
	Expiries       map[string]*models.ExpiryInfo

	// Global ID counter for new instruments
	NextGlobalID   int

	// ID Range allocation per instrument (10000 IDs per instrument)
	IDRangeSize    int

	// Market data arrays - optimized for bandwidth
	// Format: [ID, Value]
	LTPData    [][]interface{} // [[id, ltp], [id, ltp], ...]
	PriceData  [][]interface{} // [[id, close_price], ...]
	OIData     [][]interface{} // [[id, oi, prev_oi, volume], ...]
	GreeksData [][]interface{} // [[id, delta, gamma, theta, vega, iv, pop], ...]

	// Additional info
	LastUpdated     string
}

// NewDataStore creates a new in-memory data store
func NewDataStore() *DataStore {
	return &DataStore{
		IDToInstrument: make(map[int]*models.InstrumentMapping),
		InstrumentToID: make(map[string]int),
		Underlyings:    make(map[string]*models.UnderlyingInfo),
		Expiries:       make(map[string]*models.ExpiryInfo),
		NextGlobalID:   0,
		IDRangeSize:    10000, // 10k IDs per instrument
		LTPData:        make([][]interface{}, 0),
		PriceData:      make([][]interface{}, 0),
		OIData:         make([][]interface{}, 0),
		GreeksData:     make([][]interface{}, 0),
	}
}

// GetOrCreateID returns the ID for an instrument, creating one if it doesn't exist
// Automatically handles multiple underlyings with intelligent ID range allocation
func (ds *DataStore) GetOrCreateID(instrumentKey, underlyingKey, symbol string, strikePrice float64, optionType, expiry string) int {
	ds.mu.Lock()
	defer ds.mu.Unlock()

	// Check if ID already exists
	if id, exists := ds.InstrumentToID[instrumentKey]; exists {
		return id
	}

	// Extract underlying name from key (e.g., "NSE_INDEX|Nifty 50" -> "NIFTY")
	underlyingName := ds.extractUnderlyingName(underlyingKey)

	// Get or create underlying info
	underlying := ds.getOrCreateUnderlying(underlyingKey, underlyingName)

	// Get expiry sequence
	expirySeq := ds.getOrCreateExpiry(expiry)

	// Allocate ID from the underlying's range
	id := underlying.NextID
	underlying.NextID++

	mapping := &models.InstrumentMapping{
		ID:             id,
		InstrumentKey:  instrumentKey,
		Underlying:     underlyingName,
		Symbol:         symbol,
		StrikePrice:    strikePrice,
		OptionType:     optionType,
		Expiry:         expiry,
		ExpirySequence: expirySeq,
	}

	ds.IDToInstrument[id] = mapping
	ds.InstrumentToID[instrumentKey] = id

	return id
}

// extractUnderlyingName extracts a clean name from the instrument key
func (ds *DataStore) extractUnderlyingName(underlyingKey string) string {
	// Handle Upstox common patterns
	if underlyingKey == "NSE_INDEX|Nifty 50" {
		return "NIFTY"
	}
	if underlyingKey == "NSE_INDEX|Nifty Bank" {
		return "BANKNIFTY"
	}
	if underlyingKey == "NSE_INDEX|NIFTY FIN SERVICE" {
		return "FINNIFTY"
	}
	if underlyingKey == "NSE_INDEX|NIFTY MID SELECT" {
		return "MIDCPNIFTY"
	}
	if underlyingKey == "BSE_INDEX|SENSEX" || underlyingKey == "BSE_INDEX|Sensex" || underlyingKey == "BSE_INDEX|SENSEX 50" {
		return "SENSEX"
	}

	// Handle Dhan patterns (DHAN|scrip_id)
	// Common Dhan scrip IDs:
	// 13 = NIFTY, 25 = BANKNIFTY, 27 = FINNIFTY, 51 = MIDCPNIFTY
	if underlyingKey == "DHAN|13" {
		return "NIFTY_DHAN"
	}
	if underlyingKey == "DHAN|25" {
		return "BANKNIFTY_DHAN"
	}
	if underlyingKey == "DHAN|27" {
		return "FINNIFTY_DHAN"
	}
	if underlyingKey == "DHAN|51" {
		return "MIDCPNIFTY_DHAN"
	}

	// Generic extraction: take part after "|" and clean it
	parts := splitString(underlyingKey, "|")
	if len(parts) > 1 {
		// For Dhan, append "_DHAN" to distinguish from Upstox
		if parts[0] == "DHAN" {
			return cleanName(parts[1]) + "_DHAN"
		}
		return cleanName(parts[1])
	}
	return cleanName(underlyingKey)
}

// getOrCreateUnderlying gets or creates underlying info with auto ID range allocation
func (ds *DataStore) getOrCreateUnderlying(key, name string) *models.UnderlyingInfo {
	if underlying, exists := ds.Underlyings[name]; exists {
		underlying.Key = key // Update key in case it changed
		return underlying
	}

	// Allocate new ID range for this instrument
	rangeStart := ds.NextGlobalID * ds.IDRangeSize
	if rangeStart == 0 {
		rangeStart = 1 // Start from 1, not 0
	}

	underlying := &models.UnderlyingInfo{
		Key:          key,
		Name:         name,
		IDRangeStart: rangeStart,
		NextID:       rangeStart,
		ExpiryDates:  make([]string, 0),
	}

	ds.Underlyings[name] = underlying
	ds.NextGlobalID++

	return underlying
}

// getOrCreateExpiry tracks expiry dates and returns sequence number
func (ds *DataStore) getOrCreateExpiry(expiry string) int {
	if expiryInfo, exists := ds.Expiries[expiry]; exists {
		expiryInfo.InstrumentCount++
		return expiryInfo.Sequence
	}

	// Determine sequence based on existing expiries
	sequence := len(ds.Expiries)

	expiryInfo := &models.ExpiryInfo{
		Date:           expiry,
		Sequence:       sequence,
		IsMonthly:      false, // Could add logic to detect monthly vs weekly
		IsWeekly:       true,
		InstrumentCount: 1,
	}

	ds.Expiries[expiry] = expiryInfo

	return sequence
}

// Helper functions
func splitString(s, sep string) []string {
	result := make([]string, 0)
	current := ""
	for i := 0; i < len(s); i++ {
		if i+len(sep) <= len(s) && s[i:i+len(sep)] == sep {
			result = append(result, current)
			current = ""
			i += len(sep) - 1
		} else {
			current += string(s[i])
		}
	}
	result = append(result, current)
	return result
}

func cleanName(s string) string {
	// Remove spaces and special chars, uppercase
	result := ""
	for _, c := range s {
		if (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') {
			if c >= 'a' && c <= 'z' {
				result += string(c - 32) // Convert to uppercase
			} else {
				result += string(c)
			}
		}
	}
	return result
}

// GetInstrumentByID returns instrument mapping by ID
func (ds *DataStore) GetInstrumentByID(id int) (*models.InstrumentMapping, bool) {
	ds.mu.RLock()
	defer ds.mu.RUnlock()
	mapping, exists := ds.IDToInstrument[id]
	return mapping, exists
}

// UpdateLTP updates LTP data by merging with existing data by ID
func (ds *DataStore) UpdateLTP(data [][]interface{}) {
	ds.mu.Lock()
	defer ds.mu.Unlock()

	// Build map of existing data by ID
	existingMap := make(map[int][]interface{})
	for _, row := range ds.LTPData {
		if len(row) >= 2 {
			if id, ok := row[0].(int); ok {
				existingMap[id] = row
			}
		}
	}

	// Merge new data
	for _, row := range data {
		if len(row) >= 2 {
			if id, ok := row[0].(int); ok {
				existingMap[id] = row
			}
		}
	}

	// Convert back to array
	result := make([][]interface{}, 0, len(existingMap))
	for _, row := range existingMap {
		result = append(result, row)
	}
	ds.LTPData = result
}

// GetLTP returns LTP data
func (ds *DataStore) GetLTP() [][]interface{} {
	ds.mu.RLock()
	defer ds.mu.RUnlock()
	return ds.LTPData
}

// UpdatePrices updates price data by merging with existing data by ID
func (ds *DataStore) UpdatePrices(data [][]interface{}) {
	ds.mu.Lock()
	defer ds.mu.Unlock()

	// Build map of existing data by ID
	existingMap := make(map[int][]interface{})
	for _, row := range ds.PriceData {
		if len(row) >= 2 {
			if id, ok := row[0].(int); ok {
				existingMap[id] = row
			}
		}
	}

	// Merge new data
	for _, row := range data {
		if len(row) >= 2 {
			if id, ok := row[0].(int); ok {
				existingMap[id] = row
			}
		}
	}

	// Convert back to array
	result := make([][]interface{}, 0, len(existingMap))
	for _, row := range existingMap {
		result = append(result, row)
	}
	ds.PriceData = result
}

// GetPrices returns price data
func (ds *DataStore) GetPrices() [][]interface{} {
	ds.mu.RLock()
	defer ds.mu.RUnlock()
	return ds.PriceData
}

// UpdateOI updates OI data by merging with existing data by ID
func (ds *DataStore) UpdateOI(data [][]interface{}) {
	ds.mu.Lock()
	defer ds.mu.Unlock()

	// Build map of existing data by ID
	existingMap := make(map[int][]interface{})
	for _, row := range ds.OIData {
		if len(row) >= 4 {
			if id, ok := row[0].(int); ok {
				existingMap[id] = row
			}
		}
	}

	// Merge new data
	for _, row := range data {
		if len(row) >= 4 {
			if id, ok := row[0].(int); ok {
				existingMap[id] = row
			}
		}
	}

	// Convert back to array
	result := make([][]interface{}, 0, len(existingMap))
	for _, row := range existingMap {
		result = append(result, row)
	}
	ds.OIData = result
}

// GetOI returns OI data
func (ds *DataStore) GetOI() [][]interface{} {
	ds.mu.RLock()
	defer ds.mu.RUnlock()
	return ds.OIData
}

// UpdateGreeks updates Greeks data by merging with existing data by ID
func (ds *DataStore) UpdateGreeks(data [][]interface{}) {
	ds.mu.Lock()
	defer ds.mu.Unlock()

	// Build map of existing data by ID
	existingMap := make(map[int][]interface{})
	for _, row := range ds.GreeksData {
		if len(row) >= 7 {
			if id, ok := row[0].(int); ok {
				existingMap[id] = row
			}
		}
	}

	// Merge new data
	for _, row := range data {
		if len(row) >= 7 {
			if id, ok := row[0].(int); ok {
				existingMap[id] = row
			}
		}
	}

	// Convert back to array
	result := make([][]interface{}, 0, len(existingMap))
	for _, row := range existingMap {
		result = append(result, row)
	}
	ds.GreeksData = result
}

// GetGreeks returns Greeks data
func (ds *DataStore) GetGreeks() [][]interface{} {
	ds.mu.RLock()
	defer ds.mu.RUnlock()
	return ds.GreeksData
}

// SetUnderlyingPrice sets the underlying spot price for a specific instrument
func (ds *DataStore) SetUnderlyingPrice(underlyingKey string, price float64) {
	ds.mu.Lock()
	defer ds.mu.Unlock()

	underlyingName := ds.extractUnderlyingName(underlyingKey)
	if underlying, exists := ds.Underlyings[underlyingName]; exists {
		underlying.SpotPrice = price
	}
}

// GetUnderlyingPrice gets the underlying spot price for a specific instrument
func (ds *DataStore) GetUnderlyingPrice(underlyingName string) float64 {
	ds.mu.RLock()
	defer ds.mu.RUnlock()

	if underlying, exists := ds.Underlyings[underlyingName]; exists {
		return underlying.SpotPrice
	}
	return 0
}

// GetAllUnderlyings returns all underlying instruments
func (ds *DataStore) GetAllUnderlyings() map[string]*models.UnderlyingInfo {
	ds.mu.RLock()
	defer ds.mu.RUnlock()

	result := make(map[string]*models.UnderlyingInfo)
	for k, v := range ds.Underlyings {
		result[k] = v
	}
	return result
}

// GetAllExpiries returns all discovered expiry dates
func (ds *DataStore) GetAllExpiries() map[string]*models.ExpiryInfo {
	ds.mu.RLock()
	defer ds.mu.RUnlock()

	result := make(map[string]*models.ExpiryInfo)
	for k, v := range ds.Expiries {
		result[k] = v
	}
	return result
}

// SetLastUpdated sets the last update timestamp
func (ds *DataStore) SetLastUpdated(timestamp string) {
	ds.mu.Lock()
	defer ds.mu.Unlock()
	ds.LastUpdated = timestamp
}

// GetLastUpdated gets the last update timestamp
func (ds *DataStore) GetLastUpdated() string {
	ds.mu.RLock()
	defer ds.mu.RUnlock()
	return ds.LastUpdated
}

// GetIDMapping returns all ID mappings
func (ds *DataStore) GetIDMapping() map[int]*models.InstrumentMapping {
	ds.mu.RLock()
	defer ds.mu.RUnlock()

	// Create a copy to avoid race conditions
	result := make(map[int]*models.InstrumentMapping)
	for k, v := range ds.IDToInstrument {
		result[k] = v
	}
	return result
}
