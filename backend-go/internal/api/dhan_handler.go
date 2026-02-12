package api

import (
	"encoding/json"
	"fmt"
	"net/http"
)

// ========================================
// DHAN API ENDPOINTS
// ========================================

// GetDhanLTP returns LTP data from store in array format [[id, ltp], ...]
// Data is filtered to only include Dhan instruments based on expiry filter
func (h *Handler) GetDhanLTP(w http.ResponseWriter, r *http.Request) {
	// Get all LTP data from store
	data := h.store.GetLTP()

	// Get expiry filter from query parameter (optional)
	expiryFilter := r.URL.Query().Get("expiry")

	// Filter data to only include Dhan instruments
	filteredData := make([][]interface{}, 0)
	for _, row := range data {
		if len(row) < 2 {
			continue
		}

		id, ok := row[0].(int)
		if !ok {
			continue
		}

		// Get instrument mapping to check if it's a Dhan instrument
		mapping, exists := h.store.GetInstrumentByID(id)
		if !exists {
			continue
		}

		// Only include Dhan instruments (underlying ends with "_DHAN")
		if len(mapping.Underlying) < 5 || mapping.Underlying[len(mapping.Underlying)-5:] != "_DHAN" {
			continue
		}

		// Filter by expiry if provided
		if expiryFilter != "" && mapping.Expiry != expiryFilter {
			continue
		}

		filteredData = append(filteredData, row)
	}

	response := Response{
		Success: true,
		Data:    filteredData,
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// GetDhanGreeks returns Greeks data from store in array format [[id, delta, gamma, theta, vega, iv, pop], ...]
// Data is filtered to only include Dhan instruments based on expiry filter
func (h *Handler) GetDhanGreeks(w http.ResponseWriter, r *http.Request) {
	// Get all Greeks data from store
	data := h.store.GetGreeks()

	// Get expiry filter from query parameter (optional)
	expiryFilter := r.URL.Query().Get("expiry")

	// Filter data to only include Dhan instruments
	filteredData := make([][]interface{}, 0)
	for _, row := range data {
		if len(row) < 7 {
			continue
		}

		id, ok := row[0].(int)
		if !ok {
			continue
		}

		// Get instrument mapping to check if it's a Dhan instrument
		mapping, exists := h.store.GetInstrumentByID(id)
		if !exists {
			continue
		}

		// Only include Dhan instruments (underlying ends with "_DHAN")
		if len(mapping.Underlying) < 5 || mapping.Underlying[len(mapping.Underlying)-5:] != "_DHAN" {
			continue
		}

		// Filter by expiry if provided
		if expiryFilter != "" && mapping.Expiry != expiryFilter {
			continue
		}

		filteredData = append(filteredData, row)
	}

	response := Response{
		Success: true,
		Data:    filteredData,
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// GetDhanPrices returns price data from store with underlying prices
// Returns: {"underlying_prices": {"DHAN_NIFTY": 123.45}, "prices": [[id, close_price], ...]}
func (h *Handler) GetDhanPrices(w http.ResponseWriter, r *http.Request) {
	// Get price data from store
	priceData := h.store.GetPrices()

	// Get expiry filter from query parameter (optional)
	expiryFilter := r.URL.Query().Get("expiry")

	// Get all underlyings
	underlyings := h.store.GetAllUnderlyings()

	// Build underlying prices map (only Dhan instruments)
	underlyingPrices := make(map[string]float64)
	for name, info := range underlyings {
		// Only include Dhan instruments (names ending with _DHAN)
		if len(name) >= 5 && name[len(name)-5:] == "_DHAN" {
			underlyingPrices[name] = info.SpotPrice
		}
	}

	// Filter prices to only include Dhan instruments
	filteredPrices := make([][]interface{}, 0)
	for _, row := range priceData {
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

		// Only include Dhan instruments (underlying ends with "_DHAN")
		if len(mapping.Underlying) < 5 || mapping.Underlying[len(mapping.Underlying)-5:] != "_DHAN" {
			continue
		}

		// Filter by expiry if provided
		if expiryFilter != "" && mapping.Expiry != expiryFilter {
			continue
		}

		filteredPrices = append(filteredPrices, row)
	}

	response := Response{
		Success: true,
		Data: map[string]interface{}{
			"underlying_prices": underlyingPrices,
			"prices":            filteredPrices,
		},
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// GetDhanOI returns Open Interest and Volume data from store with strike-wise aggregation
// Returns: {"raw_oi": [[id, oi, prev_oi, volume], ...], "oi_data": [...], "totals": {...}}
func (h *Handler) GetDhanOI(w http.ResponseWriter, r *http.Request) {
	// Get OI data from store
	data := h.store.GetOI()

	// Get expiry filter from query parameter (optional)
	expiryFilter := r.URL.Query().Get("expiry")

	// Calculate totals and organize by strike price
	var totalCallOI, totalPutOI, totalCallOIChg, totalPutOIChg float64
	var totalCallVolume, totalPutVolume float64
	strikeMap := make(map[float64]map[string]interface{})
	filteredData := make([][]interface{}, 0)

	for _, row := range data {
		if len(row) < 4 {
			continue
		}

		id, ok := row[0].(int)
		if !ok {
			continue
		}

		// Get instrument mapping to check if it's a Dhan instrument
		mapping, exists := h.store.GetInstrumentByID(id)
		if !exists {
			continue
		}

		// Only include Dhan instruments (underlying ends with "_DHAN")
		if len(mapping.Underlying) < 5 || mapping.Underlying[len(mapping.Underlying)-5:] != "_DHAN" {
			continue
		}

		// Filter by expiry if provided
		if expiryFilter != "" && mapping.Expiry != expiryFilter {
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

		// Add to filtered data
		filteredData = append(filteredData, row)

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
			"raw_oi":            filteredData,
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

// GetDhanUnderlying returns underlying instrument data from store
// Returns: [[last_price, close_price, prev_oi, volume]]
// Note: Currently only returns spot price from store, other fields are placeholders
func (h *Handler) GetDhanUnderlying(w http.ResponseWriter, r *http.Request) {
	// Get all underlyings from store
	underlyings := h.store.GetAllUnderlyings()

	// Find first Dhan underlying
	var underlyingData [][]interface{}
	for name, info := range underlyings {
		// Only include Dhan instruments (names ending with _DHAN)
		if len(name) >= 5 && name[len(name)-5:] == "_DHAN" {
			// Return underlying data
			underlyingData = [][]interface{}{
				{
					info.SpotPrice, // last_price
					info.SpotPrice, // close_price (placeholder, using spot price)
					0.0,            // prev_oi (not stored separately for underlying)
					0.0,            // volume (not stored separately for underlying)
				},
			}
			break
		}
	}

	// If no Dhan underlying found, return empty array
	if underlyingData == nil {
		underlyingData = [][]interface{}{}
	}

	response := Response{
		Success: true,
		Data:    underlyingData,
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// GetDhanExpiryList returns available expiry dates for a given underlying from Dhan API
// Returns: [[expiry_date], ...]
func (h *Handler) GetDhanExpiryList(w http.ResponseWriter, r *http.Request) {
	// Get query parameters
	underlyingScrip := r.URL.Query().Get("underlying_scrip")
	underlyingSeg := r.URL.Query().Get("underlying_seg")

	if underlyingScrip == "" || underlyingSeg == "" {
		response := Response{
			Success: false,
			Error:   "underlying_scrip and underlying_seg are required",
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		json.NewEncoder(w).Encode(response)
		return
	}

	// Convert underlyingScrip to int
	var scripInt int
	if _, err := fmt.Sscanf(underlyingScrip, "%d", &scripInt); err != nil {
		response := Response{
			Success: false,
			Error:   "invalid underlying_scrip format",
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		json.NewEncoder(w).Encode(response)
		return
	}

	// Fetch expiry list from Dhan
	expiries, err := h.dhanClient.FetchExpiryList(scripInt, underlyingSeg)
	if err != nil {
		response := Response{
			Success: false,
			Error:   "failed to fetch expiry list: " + err.Error(),
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		json.NewEncoder(w).Encode(response)
		return
	}

	// Convert to array format [[expiry], ...]
	expiryArray := make([][]interface{}, 0, len(expiries))
	for _, expiry := range expiries {
		expiryArray = append(expiryArray, []interface{}{expiry})
	}

	response := Response{
		Success: true,
		Data:    expiryArray,
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// GetDhanExposure returns delta OI (absolute values) from store with strike-wise aggregation
// Returns: {"raw_exposure": [[id, delta_oi], ...], "exposure_data": [...], "totals": {...}}
func (h *Handler) GetDhanExposure(w http.ResponseWriter, r *http.Request) {
	// Get OI and Greeks data from store
	oiData := h.store.GetOI()
	greeksData := h.store.GetGreeks()

	// Get expiry filter from query parameter (optional)
	expiryFilter := r.URL.Query().Get("expiry")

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
	exposureArray := make([][]interface{}, 0)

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

		// Only include Dhan instruments (underlying ends with "_DHAN")
		if len(mapping.Underlying) < 5 || mapping.Underlying[len(mapping.Underlying)-5:] != "_DHAN" {
			continue
		}

		// Filter by expiry if provided
		if expiryFilter != "" && mapping.Expiry != expiryFilter {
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
		exposureArray = append(exposureArray, []interface{}{id, deltaOI})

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
			"raw_exposure":            exposureArray,
			"exposure_data":           strikeData,
			"total_call_delta_oi":     totalCallDeltaOI,
			"total_put_delta_oi":      totalPutDeltaOI,
			"total_call_delta_oi_chg": totalCallDeltaOIChg,
			"total_put_delta_oi_chg":  totalPutDeltaOIChg,
		},
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

