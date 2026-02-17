package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"

	"upstox-option-backend/internal/models"
)

// GetLTP returns LTP data in array format [[id, ltp], ...]
func (h *Handler) GetLTP(w http.ResponseWriter, r *http.Request) {
	data := h.store.GetLTP()

	// Get filters from query parameters
	expiryFilter := r.URL.Query().Get("expiry")
	underlyingFilter := r.URL.Query().Get("underlying")

	// Filter data if needed
	var filteredData [][]interface{}
	if expiryFilter != "" || underlyingFilter != "" {
		filteredData = make([][]interface{}, 0)
		for _, row := range data {
			if len(row) < 2 {
				continue
			}
			id, ok := row[0].(int)
			if !ok {
				continue
			}
			mapping, exists := h.store.GetInstrumentByID(id)
			if !exists {
				continue
			}
			// Filter by expiry if provided
			if expiryFilter != "" && mapping.Expiry != expiryFilter {
				continue
			}
			// Filter by underlying if provided
			if underlyingFilter != "" && mapping.Underlying != underlyingFilter {
				continue
			}
			filteredData = append(filteredData, row)
		}
	} else {
		filteredData = data
	}

	response := Response{
		Success: true,
		Data:    filteredData,
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// GetPrices returns underlying prices and closing prices [[id, close_price], ...]
func (h *Handler) GetPrices(w http.ResponseWriter, r *http.Request) {
	priceData := h.store.GetPrices()
	underlyings := h.store.GetAllUnderlyings()

	// Get filters from query parameters
	expiryFilter := r.URL.Query().Get("expiry")
	underlyingFilter := r.URL.Query().Get("underlying")

	// Filter price data if needed
	var filteredPriceData [][]interface{}
	if expiryFilter != "" || underlyingFilter != "" {
		filteredPriceData = make([][]interface{}, 0)
		for _, row := range priceData {
			if len(row) < 2 {
				continue
			}
			id, ok := row[0].(int)
			if !ok {
				continue
			}
			mapping, exists := h.store.GetInstrumentByID(id)
			if !exists {
				continue
			}
			// Filter by expiry if provided
			if expiryFilter != "" && mapping.Expiry != expiryFilter {
				continue
			}
			// Filter by underlying if provided
			if underlyingFilter != "" && mapping.Underlying != underlyingFilter {
				continue
			}
			filteredPriceData = append(filteredPriceData, row)
		}
	} else {
		filteredPriceData = priceData
	}

	// Build underlying prices map
	underlyingPrices := make(map[string]float64)
	for name, info := range underlyings {
		underlyingPrices[name] = info.SpotPrice
	}

	response := Response{
		Success: true,
		Data: map[string]interface{}{
			"underlying_prices": underlyingPrices, // Now supports multiple instruments
			"prices":            filteredPriceData,
		},
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// GetOI returns OI data with strike-wise aggregation
func (h *Handler) GetOI(w http.ResponseWriter, r *http.Request) {
	data := h.store.GetOI()

	// Get expiry filter from query parameter
	expiryFilter := r.URL.Query().Get("expiry")

	// Get underlying filter from query parameter
	underlyingFilter := r.URL.Query().Get("underlying")

	// Calculate totals and organize by strike price
	var totalCallOI, totalPutOI, totalCallOIChg, totalPutOIChg float64
	var totalCallVolume, totalPutVolume float64
	strikeMap := make(map[float64]map[string]interface{})

	for _, row := range data {
		if len(row) < 4 {
			continue
		}

		id, ok := row[0].(int)
		if !ok {
			continue
		}

		// Get instrument mapping to check option type
		mapping, exists := h.store.GetInstrumentByID(id)
		if !exists {
			continue
		}

		// Filter by expiry if provided
		if expiryFilter != "" && mapping.Expiry != expiryFilter {
			continue
		}

		// Filter by underlying if provided
		if underlyingFilter != "" && mapping.Underlying != underlyingFilter {
			continue
		}

		// Parse OI values
		var oi, prevOI, volume float64
		if oiVal, ok := row[1].(float64); ok {
			oi = oiVal
		}
		if prevOIVal, ok := row[2].(float64); ok {
			prevOI = prevOIVal
		}
		if volVal, ok := row[3].(float64); ok {
			volume = volVal
		}

		// Calculate OI change
		oiChg := oi - prevOI

		// Initialize strike entry if not exists
		if _, exists := strikeMap[mapping.StrikePrice]; !exists {
			strikeMap[mapping.StrikePrice] = map[string]interface{}{
				"strike_price": mapping.StrikePrice,
				"call_oi":      0.0,
				"put_oi":       0.0,
				"call_oi_chg":  0.0,
				"put_oi_chg":   0.0,
				"call_volume":  0.0,
				"put_volume":   0.0,
			}
		}

		// Sum based on option type
		switch mapping.OptionType {
		case "CE":
			totalCallOI += oi
			totalCallOIChg += oiChg
			totalCallVolume += volume
			strikeMap[mapping.StrikePrice]["call_oi"] = oi
			strikeMap[mapping.StrikePrice]["call_oi_chg"] = oiChg
			strikeMap[mapping.StrikePrice]["call_volume"] = volume
		case "PE":
			totalPutOI += oi
			totalPutOIChg += oiChg
			totalPutVolume += volume
			strikeMap[mapping.StrikePrice]["put_oi"] = oi
			strikeMap[mapping.StrikePrice]["put_oi_chg"] = oiChg
			strikeMap[mapping.StrikePrice]["put_volume"] = volume
		}
	}

	// Convert strike map to sorted array
	strikeData := make([]map[string]interface{}, 0, len(strikeMap))
	for _, strikeInfo := range strikeMap {
		strikeData = append(strikeData, strikeInfo)
	}

	response := Response{
		Success: true,
		Data: map[string]interface{}{
			"raw_oi":            data, // Raw [[id, oi, prev_oi, volume], ...] for worker processing
			"oi_data":           strikeData,
			"total_call_oi":     totalCallOI,
			"total_put_oi":      totalPutOI,
			"total_call_oi_chg": totalCallOIChg,
			"total_put_oi_chg":  totalPutOIChg,
			"total_call_volume": totalCallVolume,
			"total_put_volume":  totalPutVolume,
		},
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// GetGreeks returns Greeks data [[id, delta, gamma, theta, vega, iv, pop], ...]
func (h *Handler) GetGreeks(w http.ResponseWriter, r *http.Request) {
	data := h.store.GetGreeks()

	// Get filters from query parameters
	expiryFilter := r.URL.Query().Get("expiry")
	underlyingFilter := r.URL.Query().Get("underlying")

	// Filter data if needed
	var filteredData [][]interface{}
	if expiryFilter != "" || underlyingFilter != "" {
		filteredData = make([][]interface{}, 0)
		for _, row := range data {
			if len(row) < 1 {
				continue
			}
			id, ok := row[0].(int)
			if !ok {
				continue
			}
			mapping, exists := h.store.GetInstrumentByID(id)
			if !exists {
				continue
			}
			// Filter by expiry if provided
			if expiryFilter != "" && mapping.Expiry != expiryFilter {
				continue
			}
			// Filter by underlying if provided
			if underlyingFilter != "" && mapping.Underlying != underlyingFilter {
				continue
			}
			filteredData = append(filteredData, row)
		}
	} else {
		filteredData = data
	}

	response := Response{
		Success: true,
		Data:    filteredData,
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// GetExposure returns delta OI (absolute values) with strike-wise aggregation
func (h *Handler) GetExposure(w http.ResponseWriter, r *http.Request) {
	oiData := h.store.GetOI()
	greeksData := h.store.GetGreeks()

	// Get filters from query parameters
	expiryFilter := r.URL.Query().Get("expiry")
	underlyingFilter := r.URL.Query().Get("underlying")

	// Build delta map by ID for quick lookup
	deltaMap := make(map[int]float64)
	for _, row := range greeksData {
		if len(row) < 2 {
			continue
		}
		id, ok := row[0].(int)
		if !ok {
			continue
		}
		delta, ok := row[1].(float64)
		if !ok {
			continue
		}
		deltaMap[id] = delta
	}

	// Calculate totals and organize by strike price
	var totalCallDeltaOI, totalPutDeltaOI float64
	var totalCallDeltaOIChg, totalPutDeltaOIChg float64
	strikeMap := make(map[float64]map[string]interface{})
	exposureData := make([][]interface{}, 0)

	for _, row := range oiData {
		if len(row) < 4 {
			continue
		}

		id, ok := row[0].(int)
		if !ok {
			continue
		}

		// Get instrument mapping
		mapping, exists := h.store.GetInstrumentByID(id)
		if !exists {
			continue
		}

		// Filter by expiry if provided
		if expiryFilter != "" && mapping.Expiry != expiryFilter {
			continue
		}

		// Filter by underlying if provided
		if underlyingFilter != "" && mapping.Underlying != underlyingFilter {
			continue
		}

		// Get OI values
		var oi, prevOI float64
		if oiVal, ok := row[1].(float64); ok {
			oi = oiVal
		}
		if prevOIVal, ok := row[2].(float64); ok {
			prevOI = prevOIVal
		}

		// Get delta value
		delta, hasDelta := deltaMap[id]
		if !hasDelta {
			continue
		}

		// Calculate Delta OI (absolute value)
		deltaOI := delta * oi
		if deltaOI < 0 {
			deltaOI = -deltaOI
		}

		// Calculate Delta OI Change (absolute value)
		deltaOIChg := delta * (oi - prevOI)
		if deltaOIChg < 0 {
			deltaOIChg = -deltaOIChg
		}

		// Add to array: [id, delta_oi]
		exposureData = append(exposureData, []interface{}{id, deltaOI})

		// Initialize strike entry if not exists
		if _, exists := strikeMap[mapping.StrikePrice]; !exists {
			strikeMap[mapping.StrikePrice] = map[string]interface{}{
				"strike_price":      mapping.StrikePrice,
				"call_delta_oi":     0.0,
				"put_delta_oi":      0.0,
				"call_delta_oi_chg": 0.0,
				"put_delta_oi_chg":  0.0,
			}
		}

		// Sum based on option type
		switch mapping.OptionType {
		case "CE":
			totalCallDeltaOI += deltaOI
			totalCallDeltaOIChg += deltaOIChg
			strikeMap[mapping.StrikePrice]["call_delta_oi"] = deltaOI
			strikeMap[mapping.StrikePrice]["call_delta_oi_chg"] = deltaOIChg
		case "PE":
			totalPutDeltaOI += deltaOI
			totalPutDeltaOIChg += deltaOIChg
			strikeMap[mapping.StrikePrice]["put_delta_oi"] = deltaOI
			strikeMap[mapping.StrikePrice]["put_delta_oi_chg"] = deltaOIChg
		}
	}

	// Convert strike map to array
	strikeData := make([]map[string]interface{}, 0, len(strikeMap))
	for _, strikeInfo := range strikeMap {
		strikeData = append(strikeData, strikeInfo)
	}

	response := Response{
		Success: true,
		Data: map[string]interface{}{
			"raw_exposure":            exposureData, // Raw [[id, delta_oi], ...] for worker processing
			"exposure_data":           strikeData,   // Strike-wise data for charts
			"total_call_delta_oi":     totalCallDeltaOI,
			"total_put_delta_oi":      totalPutDeltaOI,
			"total_call_delta_oi_chg": totalCallDeltaOIChg,
			"total_put_delta_oi_chg":  totalPutDeltaOIChg,
		},
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// GetGammaExposure1Point returns gamma exposure for 1 point move in index
// Formula: Gamma × Contract Size × OI × Spot Price (multiply by -1 for puts)
func (h *Handler) GetGammaExposure1Point(w http.ResponseWriter, r *http.Request) {
	oiData := h.store.GetOI()
	greeksData := h.store.GetGreeks()
	underlyings := h.store.GetAllUnderlyings()

	// Get filters from query parameters
	expiryFilter := r.URL.Query().Get("expiry")
	underlyingFilter := r.URL.Query().Get("underlying")

	// Build gamma map by ID for quick lookup
	gammaMap := make(map[int]float64)
	for _, row := range greeksData {
		if len(row) < 3 {
			continue
		}
		id, ok := row[0].(int)
		if !ok {
			continue
		}
		gamma, ok := row[2].(float64) // Gamma is at index 2: [id, delta, gamma, ...]
		if !ok {
			continue
		}
		gammaMap[id] = gamma
	}

	// Calculate totals and organize by strike price
	var totalCallGammaExp, totalPutGammaExp float64
	strikeMap := make(map[float64]map[string]interface{})
	gammaExpData := make([][]interface{}, 0)

	for _, row := range oiData {
		if len(row) < 2 {
			continue
		}

		id, ok := row[0].(int)
		if !ok {
			continue
		}

		// Get instrument mapping
		mapping, exists := h.store.GetInstrumentByID(id)
		if !exists {
			continue
		}

		// Filter by expiry if provided
		if expiryFilter != "" && mapping.Expiry != expiryFilter {
			continue
		}

		// Filter by underlying if provided
		if underlyingFilter != "" && mapping.Underlying != underlyingFilter {
			continue
		}

		// Get OI value
		var oi float64
		if oiVal, ok := row[1].(float64); ok {
			oi = oiVal
		}

		// Get gamma value
		gamma, hasGamma := gammaMap[id]
		if !hasGamma {
			continue
		}

		// Get spot price for the underlying
		spotPrice := 0.0
		if underlying, exists := underlyings[mapping.Underlying]; exists {
			spotPrice = underlying.SpotPrice
		}
		if spotPrice == 0 {
			continue
		}

		// Get contract size (NIFTY = 65)
		contractSize := h.getContractSize(mapping.Underlying)

		// Calculate Gamma Exposure: Gamma × Contract Size × OI × Spot Price
		gammaExp := gamma * contractSize * oi * spotPrice

		// For puts, multiply by -1
		if mapping.OptionType == "PE" {
			gammaExp = -gammaExp
		}

		// Add to array: [id, gamma_exposure]
		gammaExpData = append(gammaExpData, []interface{}{id, gammaExp})

		// Initialize strike entry if not exists
		if _, exists := strikeMap[mapping.StrikePrice]; !exists {
			strikeMap[mapping.StrikePrice] = map[string]interface{}{
				"strike_price":   mapping.StrikePrice,
				"call_gamma_exp": 0.0,
				"put_gamma_exp":  0.0,
			}
		}

		// Sum based on option type
		if mapping.OptionType == "CE" {
			totalCallGammaExp += gammaExp
			strikeMap[mapping.StrikePrice]["call_gamma_exp"] = gammaExp
		} else {
			totalPutGammaExp += gammaExp
			strikeMap[mapping.StrikePrice]["put_gamma_exp"] = gammaExp
		}
	}

	// Convert strike map to array
	strikeData := make([]map[string]interface{}, 0, len(strikeMap))
	for _, strikeInfo := range strikeMap {
		strikeData = append(strikeData, strikeInfo)
	}

	response := Response{
		Success: true,
		Data: map[string]interface{}{
			"raw_gamma_exposure":   gammaExpData, // Raw [[id, gamma_exp], ...] for worker processing
			"gamma_exposure_data":  strikeData,   // Strike-wise data for charts
			"total_call_gamma_exp": totalCallGammaExp,
			"total_put_gamma_exp":  totalPutGammaExp,
		},
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// GetGammaExposure1Percent returns gamma exposure for 1% move in index
// Formula: Gamma × Contract Size × OI × Spot Price × 2 (multiply by -1 for puts)
func (h *Handler) GetGammaExposure1Percent(w http.ResponseWriter, r *http.Request) {
	oiData := h.store.GetOI()
	greeksData := h.store.GetGreeks()
	underlyings := h.store.GetAllUnderlyings()

	// Get filters from query parameters
	expiryFilter := r.URL.Query().Get("expiry")
	underlyingFilter := r.URL.Query().Get("underlying")

	// Build gamma map by ID for quick lookup
	gammaMap := make(map[int]float64)
	for _, row := range greeksData {
		if len(row) < 3 {
			continue
		}
		id, ok := row[0].(int)
		if !ok {
			continue
		}
		gamma, ok := row[2].(float64) // Gamma is at index 2: [id, delta, gamma, ...]
		if !ok {
			continue
		}
		gammaMap[id] = gamma
	}

	// Calculate totals and organize by strike price
	var totalCallGammaExp, totalPutGammaExp float64
	strikeMap := make(map[float64]map[string]interface{})
	gammaExpData := make([][]interface{}, 0)

	for _, row := range oiData {
		if len(row) < 2 {
			continue
		}

		id, ok := row[0].(int)
		if !ok {
			continue
		}

		// Get instrument mapping
		mapping, exists := h.store.GetInstrumentByID(id)
		if !exists {
			continue
		}

		// Filter by expiry if provided
		if expiryFilter != "" && mapping.Expiry != expiryFilter {
			continue
		}

		// Filter by underlying if provided
		if underlyingFilter != "" && mapping.Underlying != underlyingFilter {
			continue
		}

		// Get OI value
		var oi float64
		if oiVal, ok := row[1].(float64); ok {
			oi = oiVal
		}

		// Get gamma value
		gamma, hasGamma := gammaMap[id]
		if !hasGamma {
			continue
		}

		// Get spot price for the underlying
		spotPrice := 0.0
		if underlying, exists := underlyings[mapping.Underlying]; exists {
			spotPrice = underlying.SpotPrice
		}
		if spotPrice == 0 {
			continue
		}

		// Get contract size (NIFTY = 65)
		contractSize := h.getContractSize(mapping.Underlying)

		// Calculate Gamma Exposure for 1% move: Gamma × Contract Size × OI × Spot Price × 2
		gammaExp := gamma * contractSize * oi * spotPrice * 2

		// For puts, multiply by -1
		if mapping.OptionType == "PE" {
			gammaExp = -gammaExp
		}

		// Add to array: [id, gamma_exposure]
		gammaExpData = append(gammaExpData, []interface{}{id, gammaExp})

		// Initialize strike entry if not exists
		if _, exists := strikeMap[mapping.StrikePrice]; !exists {
			strikeMap[mapping.StrikePrice] = map[string]interface{}{
				"strike_price":   mapping.StrikePrice,
				"call_gamma_exp": 0.0,
				"put_gamma_exp":  0.0,
			}
		}

		// Sum based on option type
		if mapping.OptionType == "CE" {
			totalCallGammaExp += gammaExp
			strikeMap[mapping.StrikePrice]["call_gamma_exp"] = gammaExp
		} else {
			totalPutGammaExp += gammaExp
			strikeMap[mapping.StrikePrice]["put_gamma_exp"] = gammaExp
		}
	}

	// Convert strike map to array
	strikeData := make([]map[string]interface{}, 0, len(strikeMap))
	for _, strikeInfo := range strikeMap {
		strikeData = append(strikeData, strikeInfo)
	}

	response := Response{
		Success: true,
		Data: map[string]interface{}{
			"raw_gamma_exposure":   gammaExpData, // Raw [[id, gamma_exp], ...] for worker processing
			"gamma_exposure_data":  strikeData,   // Strike-wise data for charts
			"total_call_gamma_exp": totalCallGammaExp,
			"total_put_gamma_exp":  totalPutGammaExp,
		},
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// getContractSize returns the contract size for a given underlying
func (h *Handler) getContractSize(underlying string) float64 {
	switch underlying {
	case "NIFTY":
		return 65
	case "BANKNIFTY":
		return 15
	case "FINNIFTY":
		return 25
	case "MIDCPNIFTY":
		return 50
	default:
		return 65 // Default to NIFTY
	}
}

// GetSeriesConfig returns all instrument keys with strike prices for a particular expiry
// Returns format: [[instrument_key, strike_price, option_type], ...]
// Query parameters:
// - expiry: Required - expiry date in YYYY-MM-DD format
// - underlying: Optional - filter by underlying (e.g., "NIFTY", "BANKNIFTY")
func (h *Handler) GetSeriesConfig(w http.ResponseWriter, r *http.Request) {
	// Get expiry from query parameter
	expiry := r.URL.Query().Get("expiry")
	if expiry == "" {
		response := Response{
			Success: false,
			Error:   "expiry parameter is required (format: YYYY-MM-DD)",
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		json.NewEncoder(w).Encode(response)
		return
	}

	// Get optional underlying filter
	underlyingFilter := r.URL.Query().Get("underlying")

	// Get all instruments from the store
	idMapping := h.store.GetIDMapping()

	// Build series config array
	seriesConfig := make([][]interface{}, 0)

	for _, mapping := range idMapping {
		// Filter by expiry
		if mapping.Expiry != expiry {
			continue
		}

		// Filter by underlying if provided
		if underlyingFilter != "" && mapping.Underlying != underlyingFilter {
			continue
		}

		// Add to series config: [instrument_key, strike_price, option_type]
		seriesConfig = append(seriesConfig, []interface{}{
			mapping.InstrumentKey,
			mapping.StrikePrice,
			mapping.OptionType,
		})
	}

	response := Response{
		Success: true,
		Data:    seriesConfig,
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// GetHistoricalExpiries returns all historical expiry dates for a given instrument in array format [[expiry_date], ...]
func (h *Handler) GetHistoricalExpiries(w http.ResponseWriter, r *http.Request) {
	// Get instrument_key from query parameter (e.g., "NSE_INDEX|Nifty 50")
	instrumentKey := r.URL.Query().Get("instrument_key")
	if instrumentKey == "" {
		response := Response{
			Success: false,
			Error:   "instrument_key parameter is required",
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		json.NewEncoder(w).Encode(response)
		return
	}

	// Fetch historical expiries from Upstox API with access token
	expiryDates, err := h.upstoxClient.FetchHistoricalExpiries(instrumentKey)
	if err != nil {
		response := Response{
			Success: false,
			Error:   "failed to fetch historical expiries: " + err.Error(),
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		json.NewEncoder(w).Encode(response)
		return
	}

	// Convert expiry dates to array format [[expiry], [expiry], ...]
	expiryArray := make([][]interface{}, 0, len(expiryDates))
	for _, expiry := range expiryDates {
		expiryArray = append(expiryArray, []interface{}{expiry})
	}

	response := Response{
		Success: true,
		Data:    expiryArray,
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// GetHistoricalData returns historical candle data in binary array format [[timestamp, open, high, low, close, volume, oi], ...]
// Query parameters:
// - instrument_key: Required (e.g., "NSE_INDEX|Nifty 50")
// - interval: Required - "1" for 1min, "5" for 5min, "60" for 1hr
// - from_date: Optional - start date in YYYY-MM-DD format (auto-calculated based on interval if not provided)
// - to_date: Optional - end date in YYYY-MM-DD format (defaults to previous trading day)
func (h *Handler) GetHistoricalData(w http.ResponseWriter, r *http.Request) {
	// Get instrument_key from query parameter
	instrumentKey := r.URL.Query().Get("instrument_key")
	if instrumentKey == "" {
		response := Response{
			Success: false,
			Error:   "instrument_key parameter is required",
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		json.NewEncoder(w).Encode(response)
		return
	}

	// Get interval from query parameter
	interval := r.URL.Query().Get("interval")
	if interval == "" {
		response := Response{
			Success: false,
			Error:   "interval parameter is required (1, 5, or 60)",
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		json.NewEncoder(w).Encode(response)
		return
	}

	// Determine unit based on interval (Upstox API expects plural forms)
	var unit string
	switch interval {
	case "1", "5", "15", "30":
		unit = "minutes" // Plural form required by Upstox API
	case "60":
		unit = "hours" // Plural form required by Upstox API
		interval = "1" // Convert 60 minutes to 1 hour
	default:
		response := Response{
			Success: false,
			Error:   "invalid interval. Supported: 1, 5, 15, 30 (minutes) or 60 (1 hour)",
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		json.NewEncoder(w).Encode(response)
		return
	}

	// Get to_date (defaults to previous trading day)
	toDate := r.URL.Query().Get("to_date")
	if toDate == "" {
		// Default to previous day (as markets might not be open today)
		toDate = getPreviousTradingDay()
	}

	// Get from_date (auto-calculate based on interval if not provided)
	fromDate := r.URL.Query().Get("from_date")
	if fromDate == "" {
		fromDate = calculateFromDate(toDate, unit)
	}

	// Fetch historical candle data from Upstox API
	candleData, err := h.upstoxClient.FetchHistoricalCandles(instrumentKey, unit, interval, toDate, fromDate)
	if err != nil {
		response := Response{
			Success: false,
			Error:   "failed to fetch historical data: " + err.Error(),
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		json.NewEncoder(w).Encode(response)
		return
	}

	response := Response{
		Success: true,
		Data:    candleData,
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// Helper functions for date calculations

// getPreviousTradingDay returns the previous trading day in YYYY-MM-DD format
func getPreviousTradingDay() string {
	now := time.Now()

	// Go back one day
	previousDay := now.AddDate(0, 0, -1)

	// If it's Sunday, go back 2 more days (to Friday)
	if previousDay.Weekday() == time.Sunday {
		previousDay = previousDay.AddDate(0, 0, -2)
	}
	// If it's Saturday, go back 1 more day (to Friday)
	if previousDay.Weekday() == time.Saturday {
		previousDay = previousDay.AddDate(0, 0, -1)
	}

	return previousDay.Format("2006-01-02")
}

// calculateFromDate calculates the from_date based on to_date and unit, respecting API limits
func calculateFromDate(toDate, unit string) string {
	t, err := time.Parse("2006-01-02", toDate)
	if err != nil {
		// If parsing fails, return a safe default (1 day back)
		return time.Now().AddDate(0, 0, -1).Format("2006-01-02")
	}

	var fromDate time.Time
	switch unit {
	case "minutes":
		// For minutes: max 1 month of data
		fromDate = t.AddDate(0, -1, 0)
	case "hours":
		// For hours: max 1 quarter (3 months) of data
		fromDate = t.AddDate(0, -3, 0)
	default:
		// Default to 1 month
		fromDate = t.AddDate(0, -1, 0)
	}

	return fromDate.Format("2006-01-02")
}

// GetIntradayData returns intraday candle data in binary array format [[timestamp, open, high, low, close, volume, oi], ...]
// Query parameters:
// - instrument_key: Required (e.g., "NSE_FO|12345" for options)
// - unit: Optional - defaults to "minutes"
// - interval: Optional - defaults to "1" (for 1-minute candles)
func (h *Handler) GetIntradayData(w http.ResponseWriter, r *http.Request) {
	// Get instrument_key from query parameter
	instrumentKey := r.URL.Query().Get("instrument_key")
	if instrumentKey == "" {
		response := Response{
			Success: false,
			Error:   "instrument_key parameter is required",
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		json.NewEncoder(w).Encode(response)
		return
	}

	// Get unit from query parameter (default to "minutes")
	unit := r.URL.Query().Get("unit")
	if unit == "" {
		unit = "minutes"
	}

	// Get interval from query parameter (default to "1" for 1-minute candles)
	interval := r.URL.Query().Get("interval")
	if interval == "" {
		interval = "1"
	}

	// Validate unit and interval
	if unit != "minutes" && unit != "hours" && unit != "days" {
		response := Response{
			Success: false,
			Error:   "invalid unit. Supported: minutes, hours, days",
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		json.NewEncoder(w).Encode(response)
		return
	}

	// Fetch intraday candle data from Upstox API
	candleData, err := h.upstoxClient.FetchIntradayCandles(instrumentKey, unit, interval)
	if err != nil {
		response := Response{
			Success: false,
			Error:   "failed to fetch intraday data: " + err.Error(),
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		json.NewEncoder(w).Encode(response)
		return
	}

	response := Response{
		Success: true,
		Data:    candleData,
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// GetPublicCandles fetches candle data from public Upstox chart API (no auth required)
// Query parameters:
// - instrument_key: Required (e.g., "NSE_INDEX|Nifty 50")
// - interval: Required - "I1", "I5", "I15", "I30" for intraday
// - from: Required - timestamp in milliseconds
// - limit: Optional - defaults to 500
func (h *Handler) GetPublicCandles(w http.ResponseWriter, r *http.Request) {
	// Get parameters from query
	instrumentKey := r.URL.Query().Get("instrument_key")
	if instrumentKey == "" {
		response := Response{
			Success: false,
			Error:   "instrument_key parameter is required",
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		json.NewEncoder(w).Encode(response)
		return
	}

	interval := r.URL.Query().Get("interval")
	if interval == "" {
		response := Response{
			Success: false,
			Error:   "interval parameter is required (I1, I5, I15, I30)",
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		json.NewEncoder(w).Encode(response)
		return
	}

	from := r.URL.Query().Get("from")
	if from == "" {
		response := Response{
			Success: false,
			Error:   "from parameter is required (timestamp in milliseconds)",
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		json.NewEncoder(w).Encode(response)
		return
	}

	limit := r.URL.Query().Get("limit")
	if limit == "" {
		limit = "500"
	}

	// Call public Upstox API
	candleData, err := h.upstoxClient.FetchPublicCandles(instrumentKey, interval, from, limit)
	if err != nil {
		response := Response{
			Success: false,
			Error:   "failed to fetch candle data: " + err.Error(),
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		json.NewEncoder(w).Encode(response)
		return
	}

	response := Response{
		Success: true,
		Data:    candleData,
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// DataFetchRequest represents the request body for data fetch endpoint
type DataFetchRequest struct {
	InstrumentKey string    `json:"instrument_key"`
	ExpiryDates   []string  `json:"expiry_dates"`
	StrikePrices  []float64 `json:"strike_prices,omitempty"`
	Fields        []string  `json:"fields,omitempty"` // e.g., ["ltp", "greeks", "oi", "volume"]
}

// DataFetch fetches option chain data based on user request and returns in optimized binary format
// Supports multiple expiry dates, strike price filtering, and field selection
// POST /api/data-fetch
//
//	Body: {
//	  "instrument_key": "NSE_INDEX|Nifty 50",
//	  "expiry_dates": ["2025-02-13", "2025-02-20"],
//	  "strike_prices": [21100, 21200], // optional
//	  "fields": ["ltp", "greeks", "oi"] // optional, defaults to all
//	}
func (h *Handler) DataFetch(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		response := Response{
			Success: false,
			Error:   "method not allowed, use POST",
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusMethodNotAllowed)
		json.NewEncoder(w).Encode(response)
		return
	}

	// Parse request body
	var req DataFetchRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		response := Response{
			Success: false,
			Error:   "invalid request body: " + err.Error(),
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		json.NewEncoder(w).Encode(response)
		return
	}

	// Validate required fields
	if req.InstrumentKey == "" {
		response := Response{
			Success: false,
			Error:   "instrument_key is required",
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		json.NewEncoder(w).Encode(response)
		return
	}

	if len(req.ExpiryDates) == 0 {
		response := Response{
			Success: false,
			Error:   "at least one expiry_date is required",
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		json.NewEncoder(w).Encode(response)
		return
	}

	// Create a temporary client with the requested instrument key
	client := NewUpstoxClient(h.upstoxClient.AccessToken, req.InstrumentKey)

	// Fetch data for all expiry dates
	results, err := client.FetchMultipleExpiries(req.ExpiryDates)
	if err != nil {
		response := Response{
			Success: false,
			Error:   "failed to fetch data: " + err.Error(),
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		json.NewEncoder(w).Encode(response)
		return
	}

	// Process and filter data in binary array format
	arrayData := h.processDataFetchResultsArray(results, req.StrikePrices, req.Fields)

	response := Response{
		Success: true,
		Data:    arrayData,
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// processDataFetchResultsArray processes and filters option chain data in binary array format
// Returns: [[expiry, strike, call_data[], put_data[]], ...]
// Structure maintains consistent indices: [0]=expiry, [1]=strike, [2]=call_data, [3]=put_data
// Within call_data/put_data: [0]=instrument_key, [1...n]=only requested fields (no nil placeholders)
func (h *Handler) processDataFetchResultsArray(results []*models.UpstoxResponse, strikePrices []float64, fields []string) [][]interface{} {
	// Build strike price filter map for O(1) lookup
	strikeFilter := make(map[float64]bool)
	if len(strikePrices) > 0 {
		for _, sp := range strikePrices {
			strikeFilter[sp] = true
		}
	}

	// Build field filter map
	fieldFilter := make(map[string]bool)
	includeAll := len(fields) == 0
	if !includeAll {
		for _, field := range fields {
			fieldFilter[field] = true
		}
	}

	// Process each result
	processedData := make([][]interface{}, 0)

	for _, result := range results {
		if result == nil || result.Status != "success" {
			continue
		}

		for _, optionData := range result.Data {
			// Apply strike price filter if specified
			if len(strikeFilter) > 0 && !strikeFilter[optionData.StrikePrice] {
				continue
			}

			// Build row in consistent array format: [expiry, strike, call_data, put_data]
			// This maintains predictable indices regardless of which fields are requested
			row := make([]interface{}, 4)

			// [0] expiry (always included)
			row[0] = optionData.Expiry

			// [1] strike_price (always included)
			row[1] = optionData.StrikePrice

			// [2] call_data array (only requested fields, no nil placeholders)
			callArray := h.buildOptionArray(&optionData.CallOptions, fieldFilter, includeAll)
			row[2] = callArray

			// [3] put_data array (only requested fields, no nil placeholders)
			putArray := h.buildOptionArray(&optionData.PutOptions, fieldFilter, includeAll)
			row[3] = putArray

			processedData = append(processedData, row)
		}
	}

	return processedData
}

// buildOptionArray builds array for call/put option data
// Only includes requested fields (no nil placeholders for unrequested fields)
// Always includes instrument_key as first element
func (h *Handler) buildOptionArray(option *models.OptionDetail, fieldFilter map[string]bool, includeAll bool) []interface{} {
	arr := make([]interface{}, 0)

	// Always include instrument_key as first element
	arr = append(arr, option.InstrumentKey)

	// Only append fields that are actually requested (no nil values)
	if includeAll || fieldFilter["ltp"] || fieldFilter["market_data"] {
		arr = append(arr, option.MarketData.LTP)
	}

	if includeAll || fieldFilter["oi"] || fieldFilter["market_data"] {
		arr = append(arr, option.MarketData.OI)
	}

	if includeAll || fieldFilter["oi"] || fieldFilter["market_data"] {
		arr = append(arr, option.MarketData.PrevOI)
	}

	if includeAll || fieldFilter["volume"] || fieldFilter["market_data"] {
		arr = append(arr, option.MarketData.Volume)
	}

	if includeAll || fieldFilter["market_data"] {
		arr = append(arr, option.MarketData.ClosePrice)
	}

	if includeAll || fieldFilter["market_data"] {
		arr = append(arr, option.MarketData.BidPrice)
	}

	if includeAll || fieldFilter["market_data"] {
		arr = append(arr, option.MarketData.BidQty)
	}

	if includeAll || fieldFilter["market_data"] {
		arr = append(arr, option.MarketData.AskPrice)
	}

	if includeAll || fieldFilter["market_data"] {
		arr = append(arr, option.MarketData.AskQty)
	}

	if includeAll || fieldFilter["greeks"] || fieldFilter["delta"] {
		arr = append(arr, option.OptionGreeks.Delta)
	}

	if includeAll || fieldFilter["greeks"] || fieldFilter["gamma"] {
		arr = append(arr, option.OptionGreeks.Gamma)
	}

	if includeAll || fieldFilter["greeks"] || fieldFilter["theta"] {
		arr = append(arr, option.OptionGreeks.Theta)
	}

	if includeAll || fieldFilter["greeks"] || fieldFilter["vega"] {
		arr = append(arr, option.OptionGreeks.Vega)
	}

	if includeAll || fieldFilter["greeks"] || fieldFilter["iv"] {
		arr = append(arr, option.OptionGreeks.IV)
	}

	if includeAll || fieldFilter["greeks"] || fieldFilter["pop"] {
		arr = append(arr, option.OptionGreeks.POP)
	}

	return arr
}

// Helper functions for field filtering
func needsCallData(fieldFilter map[string]bool) bool {
	return fieldFilter["call_options"] || fieldFilter["ltp"] || fieldFilter["oi"] ||
		fieldFilter["volume"] || fieldFilter["greeks"] || fieldFilter["market_data"]
}

func needsPutData(fieldFilter map[string]bool) bool {
	return fieldFilter["put_options"] || fieldFilter["ltp"] || fieldFilter["oi"] ||
		fieldFilter["volume"] || fieldFilter["greeks"] || fieldFilter["market_data"]
}

// GetConfig returns configuration data for the frontend
// Without expiry param: returns upstox_token
// With expiry param: returns instrument_keys for that expiry (optionally filtered by instrument_key)
func (h *Handler) GetConfig(w http.ResponseWriter, r *http.Request) {
	expiry := r.URL.Query().Get("expiry")
	instrumentKeyParam := r.URL.Query().Get("instrument_key")

	if expiry == "" {
		// Return the Upstox access token
		response := Response{
			Success: true,
			Data: map[string]interface{}{
				"upstox_token": h.upstoxClient.AccessToken,
			},
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(response)
		return
	}

	// Extract underlying symbol from instrument_key parameter if provided
	// Use same logic as store.extractUnderlyingName to ensure consistency
	var targetUnderlying string
	if instrumentKeyParam != "" {
		// Handle Upstox common patterns
		if instrumentKeyParam == "NSE_INDEX|Nifty 50" {
			targetUnderlying = "NIFTY"
		} else if instrumentKeyParam == "NSE_INDEX|Nifty Bank" {
			targetUnderlying = "BANKNIFTY"
		} else if instrumentKeyParam == "NSE_INDEX|NIFTY FIN SERVICE" {
			targetUnderlying = "FINNIFTY"
		} else if instrumentKeyParam == "NSE_INDEX|NIFTY MID SELECT" {
			targetUnderlying = "MIDCPNIFTY"
		} else if instrumentKeyParam == "BSE_INDEX|SENSEX" || instrumentKeyParam == "BSE_INDEX|Sensex" || instrumentKeyParam == "BSE_INDEX|SENSEX 50" {
			targetUnderlying = "SENSEX"
		} else {
			// Generic extraction for other cases
			parts := strings.Split(instrumentKeyParam, "|")
			if len(parts) > 1 {
				symbolPart := parts[1]
				// Remove spaces and numbers (e.g., "Nifty 50" -> "NIFTY", "BANKNIFTY25FEB" -> "BANKNIFTY")
				// First remove trailing numbers like " 50"
				symbolPart = strings.TrimSpace(symbolPart)
				symbolPart = regexp.MustCompile(`\s+\d+$`).ReplaceAllString(symbolPart, "")
				// Then remove date suffixes like "25FEB"
				symbolPart = regexp.MustCompile(`\d+[A-Z]+$`).ReplaceAllString(symbolPart, "")
				targetUnderlying = strings.ToUpper(symbolPart)
			}
		}
	}

	// Return instrument keys for the specified expiry (and underlying if provided)
	idMapping := h.store.GetIDMapping()
	instrumentKeys := make([]string, 0)

	for _, mapping := range idMapping {
		if mapping.Expiry == expiry && mapping.InstrumentKey != "" {
			// If instrument_key param was provided, filter by underlying
			if targetUnderlying != "" && mapping.Underlying != targetUnderlying {
				continue
			}
			instrumentKeys = append(instrumentKeys, mapping.InstrumentKey)
		}
	}

	response := Response{
		Success: true,
		Data: map[string]interface{}{
			"instrument_keys": instrumentKeys,
			"expiry":          expiry,
			"underlying":      targetUnderlying,
			"count":           len(instrumentKeys),
		},
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// GetSpreadData returns all spread data in a single aggregated response (array format)
// Combines: LTP, Prices, OI, Greeks, Exposure, GammaExposure, Instruments into one call
// Query parameters:
// - expiry: Required - expiry date (e.g., "2026-02-10")
// - underlying: Required - underlying name (e.g., "NIFTY")
// - gamma_mode: Optional - "1percent" (default) or "1point"
// Response data is an array with positional indices:
// [0] ltp           [[id, ltp], ...]
// [1] prices        {underlying_prices: {...}, prices: [[id, close], ...]}
// [2] oi            {raw_oi: [...], oi_data: [...], totals...}
// [3] greeks        [[id, delta, gamma, theta, vega, iv, pop], ...]
// [4] exposure      {raw_exposure: [...], exposure_data: [...], totals...}
// [5] gamma_exp     {raw_gamma_exposure: [...], gamma_exposure_data: [...], totals...}
// [6] instruments   {instruments_by_underlying: {...}, total_instruments: N, total_underlyings: N}
func (h *Handler) GetSpreadData(w http.ResponseWriter, r *http.Request) {
	expiryFilter := r.URL.Query().Get("expiry")
	underlyingFilter := r.URL.Query().Get("underlying")
	gammaMode := r.URL.Query().Get("gamma_mode")
	if gammaMode == "" {
		gammaMode = "1percent"
	}

	// === [0] LTP ===
	ltpData := h.store.GetLTP()
	var filteredLTP [][]interface{}
	if expiryFilter != "" || underlyingFilter != "" {
		filteredLTP = make([][]interface{}, 0)
		for _, row := range ltpData {
			if len(row) < 2 {
				continue
			}
			id, ok := row[0].(int)
			if !ok {
				continue
			}
			mapping, exists := h.store.GetInstrumentByID(id)
			if !exists {
				continue
			}
			if expiryFilter != "" && mapping.Expiry != expiryFilter {
				continue
			}
			if underlyingFilter != "" && mapping.Underlying != underlyingFilter {
				continue
			}
			filteredLTP = append(filteredLTP, row)
		}
	} else {
		filteredLTP = ltpData
	}

	// === [1] Prices ===
	priceData := h.store.GetPrices()
	underlyings := h.store.GetAllUnderlyings()
	var filteredPriceData [][]interface{}
	if expiryFilter != "" || underlyingFilter != "" {
		filteredPriceData = make([][]interface{}, 0)
		for _, row := range priceData {
			if len(row) < 2 {
				continue
			}
			id, ok := row[0].(int)
			if !ok {
				continue
			}
			mapping, exists := h.store.GetInstrumentByID(id)
			if !exists {
				continue
			}
			if expiryFilter != "" && mapping.Expiry != expiryFilter {
				continue
			}
			if underlyingFilter != "" && mapping.Underlying != underlyingFilter {
				continue
			}
			filteredPriceData = append(filteredPriceData, row)
		}
	} else {
		filteredPriceData = priceData
	}
	underlyingPrices := make(map[string]float64)
	for name, info := range underlyings {
		underlyingPrices[name] = info.SpotPrice
	}

	// === [2] OI ===
	oiRawData := h.store.GetOI()
	var totalCallOI, totalPutOI, totalCallOIChg, totalPutOIChg float64
	var totalCallVolume, totalPutVolume float64
	oiStrikeMap := make(map[float64]map[string]interface{})
	filteredRawOI := make([][]interface{}, 0)

	for _, row := range oiRawData {
		if len(row) < 4 {
			continue
		}
		id, ok := row[0].(int)
		if !ok {
			continue
		}
		mapping, exists := h.store.GetInstrumentByID(id)
		if !exists {
			continue
		}
		if expiryFilter != "" && mapping.Expiry != expiryFilter {
			continue
		}
		if underlyingFilter != "" && mapping.Underlying != underlyingFilter {
			continue
		}
		filteredRawOI = append(filteredRawOI, row)

		var oi, prevOI, volume float64
		if oiVal, ok := row[1].(float64); ok {
			oi = oiVal
		}
		if prevOIVal, ok := row[2].(float64); ok {
			prevOI = prevOIVal
		}
		if volVal, ok := row[3].(float64); ok {
			volume = volVal
		}
		oiChg := oi - prevOI

		if _, exists := oiStrikeMap[mapping.StrikePrice]; !exists {
			oiStrikeMap[mapping.StrikePrice] = map[string]interface{}{
				"strike_price": mapping.StrikePrice,
				"call_oi": 0.0, "put_oi": 0.0,
				"call_oi_chg": 0.0, "put_oi_chg": 0.0,
				"call_volume": 0.0, "put_volume": 0.0,
			}
		}
		switch mapping.OptionType {
		case "CE":
			totalCallOI += oi
			totalCallOIChg += oiChg
			totalCallVolume += volume
			oiStrikeMap[mapping.StrikePrice]["call_oi"] = oi
			oiStrikeMap[mapping.StrikePrice]["call_oi_chg"] = oiChg
			oiStrikeMap[mapping.StrikePrice]["call_volume"] = volume
		case "PE":
			totalPutOI += oi
			totalPutOIChg += oiChg
			totalPutVolume += volume
			oiStrikeMap[mapping.StrikePrice]["put_oi"] = oi
			oiStrikeMap[mapping.StrikePrice]["put_oi_chg"] = oiChg
			oiStrikeMap[mapping.StrikePrice]["put_volume"] = volume
		}
	}
	oiStrikeData := make([]map[string]interface{}, 0, len(oiStrikeMap))
	for _, strikeInfo := range oiStrikeMap {
		oiStrikeData = append(oiStrikeData, strikeInfo)
	}

	// === [3] Greeks ===
	greeksData := h.store.GetGreeks()
	var filteredGreeks [][]interface{}
	if expiryFilter != "" || underlyingFilter != "" {
		filteredGreeks = make([][]interface{}, 0)
		for _, row := range greeksData {
			if len(row) < 1 {
				continue
			}
			id, ok := row[0].(int)
			if !ok {
				continue
			}
			mapping, exists := h.store.GetInstrumentByID(id)
			if !exists {
				continue
			}
			if expiryFilter != "" && mapping.Expiry != expiryFilter {
				continue
			}
			if underlyingFilter != "" && mapping.Underlying != underlyingFilter {
				continue
			}
			filteredGreeks = append(filteredGreeks, row)
		}
	} else {
		filteredGreeks = greeksData
	}

	// Build delta and gamma maps for exposure/gamma calculations
	deltaMap := make(map[int]float64)
	gammaMap := make(map[int]float64)
	for _, row := range greeksData {
		if len(row) < 3 {
			continue
		}
		id, ok := row[0].(int)
		if !ok {
			continue
		}
		if delta, ok := row[1].(float64); ok {
			deltaMap[id] = delta
		}
		if gamma, ok := row[2].(float64); ok {
			gammaMap[id] = gamma
		}
	}

	// === [4] Exposure (Delta OI) ===
	var totalCallDeltaOI, totalPutDeltaOI float64
	var totalCallDeltaOIChg, totalPutDeltaOIChg float64
	expStrikeMap := make(map[float64]map[string]interface{})
	exposureRawData := make([][]interface{}, 0)

	for _, row := range oiRawData {
		if len(row) < 4 {
			continue
		}
		id, ok := row[0].(int)
		if !ok {
			continue
		}
		mapping, exists := h.store.GetInstrumentByID(id)
		if !exists {
			continue
		}
		if expiryFilter != "" && mapping.Expiry != expiryFilter {
			continue
		}
		if underlyingFilter != "" && mapping.Underlying != underlyingFilter {
			continue
		}
		var oi, prevOI float64
		if oiVal, ok := row[1].(float64); ok {
			oi = oiVal
		}
		if prevOIVal, ok := row[2].(float64); ok {
			prevOI = prevOIVal
		}
		delta, hasDelta := deltaMap[id]
		if !hasDelta {
			continue
		}
		deltaOI := delta * oi
		if deltaOI < 0 {
			deltaOI = -deltaOI
		}
		deltaOIChg := delta * (oi - prevOI)
		if deltaOIChg < 0 {
			deltaOIChg = -deltaOIChg
		}
		exposureRawData = append(exposureRawData, []interface{}{id, deltaOI})
		if _, exists := expStrikeMap[mapping.StrikePrice]; !exists {
			expStrikeMap[mapping.StrikePrice] = map[string]interface{}{
				"strike_price": mapping.StrikePrice,
				"call_delta_oi": 0.0, "put_delta_oi": 0.0,
				"call_delta_oi_chg": 0.0, "put_delta_oi_chg": 0.0,
			}
		}
		switch mapping.OptionType {
		case "CE":
			totalCallDeltaOI += deltaOI
			totalCallDeltaOIChg += deltaOIChg
			expStrikeMap[mapping.StrikePrice]["call_delta_oi"] = deltaOI
			expStrikeMap[mapping.StrikePrice]["call_delta_oi_chg"] = deltaOIChg
		case "PE":
			totalPutDeltaOI += deltaOI
			totalPutDeltaOIChg += deltaOIChg
			expStrikeMap[mapping.StrikePrice]["put_delta_oi"] = deltaOI
			expStrikeMap[mapping.StrikePrice]["put_delta_oi_chg"] = deltaOIChg
		}
	}
	expStrikeData := make([]map[string]interface{}, 0, len(expStrikeMap))
	for _, strikeInfo := range expStrikeMap {
		expStrikeData = append(expStrikeData, strikeInfo)
	}

	// === [5] Gamma Exposure ===
	var totalCallGammaExp, totalPutGammaExp float64
	gammaStrikeMap := make(map[float64]map[string]interface{})
	gammaExpRawData := make([][]interface{}, 0)

	for _, row := range oiRawData {
		if len(row) < 2 {
			continue
		}
		id, ok := row[0].(int)
		if !ok {
			continue
		}
		mapping, exists := h.store.GetInstrumentByID(id)
		if !exists {
			continue
		}
		if expiryFilter != "" && mapping.Expiry != expiryFilter {
			continue
		}
		if underlyingFilter != "" && mapping.Underlying != underlyingFilter {
			continue
		}
		var oi float64
		if oiVal, ok := row[1].(float64); ok {
			oi = oiVal
		}
		gamma, hasGamma := gammaMap[id]
		if !hasGamma {
			continue
		}
		spotPrice := 0.0
		if underlying, exists := underlyings[mapping.Underlying]; exists {
			spotPrice = underlying.SpotPrice
		}
		if spotPrice == 0 {
			continue
		}
		contractSize := h.getContractSize(mapping.Underlying)

		var gammaExp float64
		if gammaMode == "1point" {
			gammaExp = gamma * contractSize * oi * spotPrice
		} else {
			gammaExp = gamma * contractSize * oi * spotPrice * 2
		}
		if mapping.OptionType == "PE" {
			gammaExp = -gammaExp
		}
		gammaExpRawData = append(gammaExpRawData, []interface{}{id, gammaExp})
		if _, exists := gammaStrikeMap[mapping.StrikePrice]; !exists {
			gammaStrikeMap[mapping.StrikePrice] = map[string]interface{}{
				"strike_price":   mapping.StrikePrice,
				"call_gamma_exp": 0.0,
				"put_gamma_exp":  0.0,
			}
		}
		if mapping.OptionType == "CE" {
			totalCallGammaExp += gammaExp
			gammaStrikeMap[mapping.StrikePrice]["call_gamma_exp"] = gammaExp
		} else {
			totalPutGammaExp += gammaExp
			gammaStrikeMap[mapping.StrikePrice]["put_gamma_exp"] = gammaExp
		}
	}
	gammaStrikeData := make([]map[string]interface{}, 0, len(gammaStrikeMap))
	for _, strikeInfo := range gammaStrikeMap {
		gammaStrikeData = append(gammaStrikeData, strikeInfo)
	}

	// === [6] Instruments ===
	idMapping := h.store.GetIDMapping()
	instrumentsByUnderlying := make(map[string][]map[string]interface{})
	for _, mapping := range idMapping {
		instrument := map[string]interface{}{
			"id":              mapping.ID,
			"instrument_key":  mapping.InstrumentKey,
			"symbol":          mapping.Symbol,
			"strike_price":    mapping.StrikePrice,
			"option_type":     mapping.OptionType,
			"expiry":          mapping.Expiry,
			"expiry_sequence": mapping.ExpirySequence,
		}
		instrumentsByUnderlying[mapping.Underlying] = append(
			instrumentsByUnderlying[mapping.Underlying],
			instrument,
		)
	}

	// Build the aggregated array response
	aggregatedData := []interface{}{
		// [0] LTP
		filteredLTP,
		// [1] Prices
		map[string]interface{}{
			"underlying_prices": underlyingPrices,
			"prices":            filteredPriceData,
		},
		// [2] OI
		map[string]interface{}{
			"raw_oi":            filteredRawOI,
			"oi_data":           oiStrikeData,
			"total_call_oi":     totalCallOI,
			"total_put_oi":      totalPutOI,
			"total_call_oi_chg": totalCallOIChg,
			"total_put_oi_chg":  totalPutOIChg,
			"total_call_volume": totalCallVolume,
			"total_put_volume":  totalPutVolume,
		},
		// [3] Greeks
		filteredGreeks,
		// [4] Exposure
		map[string]interface{}{
			"raw_exposure":            exposureRawData,
			"exposure_data":           expStrikeData,
			"total_call_delta_oi":     totalCallDeltaOI,
			"total_put_delta_oi":      totalPutDeltaOI,
			"total_call_delta_oi_chg": totalCallDeltaOIChg,
			"total_put_delta_oi_chg":  totalPutDeltaOIChg,
		},
		// [5] Gamma Exposure
		map[string]interface{}{
			"raw_gamma_exposure":   gammaExpRawData,
			"gamma_exposure_data":  gammaStrikeData,
			"total_call_gamma_exp": totalCallGammaExp,
			"total_put_gamma_exp":  totalPutGammaExp,
		},
		// [6] Instruments
		map[string]interface{}{
			"total_instruments":         len(idMapping),
			"total_underlyings":         len(underlyings),
			"instruments_by_underlying": instrumentsByUnderlying,
		},
	}

	response := Response{
		Success: true,
		Data:    aggregatedData,
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// GetMargin proxies the margin calculation request to Upstox API.
// POST /api/margin
// Body: { "instruments": [{ "instrument_key": "...", "quantity": 1, "transaction_type": "BUY", "product": "D", "price": 0 }] }
func (h *Handler) GetMargin(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusMethodNotAllowed)
		json.NewEncoder(w).Encode(Response{Success: false, Error: "method not allowed, use POST"})
		return
	}

	// Read the incoming request body
	bodyBytes, err := io.ReadAll(r.Body)
	if err != nil {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		json.NewEncoder(w).Encode(Response{Success: false, Error: "failed to read request body"})
		return
	}
	defer r.Body.Close()

	// Forward to Upstox margin API
	upstoxURL := fmt.Sprintf("%s/charges/margin", UpstoxBaseURL)
	req, err := http.NewRequest("POST", upstoxURL, bytes.NewReader(bodyBytes))
	if err != nil {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		json.NewEncoder(w).Encode(Response{Success: false, Error: "failed to create upstream request"})
		return
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Authorization", fmt.Sprintf("Bearer %s", h.upstoxClient.AccessToken))

	resp, err := h.upstoxClient.HTTPClient.Do(req)
	if err != nil {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadGateway)
		json.NewEncoder(w).Encode(Response{Success: false, Error: "failed to reach Upstox API: " + err.Error()})
		return
	}
	defer resp.Body.Close()

	respBytes, err := io.ReadAll(resp.Body)
	if err != nil {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		json.NewEncoder(w).Encode(Response{Success: false, Error: "failed to read Upstox response"})
		return
	}

	// Pass through the raw Upstox response
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(resp.StatusCode)
	w.Write(respBytes)
}
