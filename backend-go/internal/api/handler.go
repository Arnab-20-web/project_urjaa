package api

import (
	"encoding/json"
	"net/http"
	"upstox-option-backend/internal/store"
)

// Handler handles HTTP requests
type Handler struct {
	store        *store.DataStore
	upstoxClient *UpstoxClient
	dhanClient   *DhanClient
	upstoxExpiries []string
	dhanExpiries []string
	scheduler    interface{} // Will be set to *scheduler.Scheduler to avoid circular dependency
}

// NewHandler creates a new HTTP handler
func NewHandler(store *store.DataStore, upstoxClient *UpstoxClient, dhanClient *DhanClient) *Handler {
	return &Handler{
		store:        store,
		upstoxClient: upstoxClient,
		dhanClient:   dhanClient,
		upstoxExpiries: []string{},
		dhanExpiries: []string{},
	}
}

// SetExpiryDates sets the configured expiry dates
func (h *Handler) SetExpiryDates(upstoxExpiries []string, dhanExpiries []string) {
	h.upstoxExpiries = upstoxExpiries
	h.dhanExpiries = dhanExpiries
}

// SetScheduler sets the scheduler reference for dynamic instrument management
func (h *Handler) SetScheduler(scheduler interface{}) {
	h.scheduler = scheduler
}

// Response structure for API responses
type Response struct {
	Success bool        `json:"success"`
	Data    interface{} `json:"data,omitempty"`
	Error   string      `json:"error,omitempty"`
}

// ReloadData triggers a manual data reload
func (h *Handler) ReloadData(w http.ResponseWriter, r *http.Request) {
	// This will be implemented in the scheduler
	response := Response{
		Success: true,
		Data:    "Data reload triggered",
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// Health returns the health status of the service
func (h *Handler) Health(w http.ResponseWriter, r *http.Request) {
	lastUpdated := h.store.GetLastUpdated()
	idMapping := h.store.GetIDMapping()
	underlyings := h.store.GetAllUnderlyings()
	expiries := h.store.GetAllExpiries()

	// Build underlyings info
	underlyingInfo := make(map[string]map[string]interface{})
	for name, info := range underlyings {
		underlyingInfo[name] = map[string]interface{}{
			"spot_price":  info.SpotPrice,
			"id_range":    map[string]int{"start": info.IDRangeStart, "next": info.NextID},
			"last_updated": info.LastUpdated,
		}
	}

	response := Response{
		Success: true,
		Data: map[string]interface{}{
			"status":             "ok",
			"last_updated":       lastUpdated,
			"total_instruments":  len(idMapping),
			"total_underlyings":  len(underlyings),
			"total_expiries":     len(expiries),
			"underlyings":        underlyingInfo,
			"upstox_expiries":    h.upstoxExpiries,
			"dhan_expiries":      h.dhanExpiries,
		},
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// GetInstruments returns all instrument mappings organized by underlying
func (h *Handler) GetInstruments(w http.ResponseWriter, r *http.Request) {
	idMapping := h.store.GetIDMapping()
	underlyings := h.store.GetAllUnderlyings()

	// Organize instruments by underlying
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

	response := Response{
		Success: true,
		Data: map[string]interface{}{
			"total_instruments":      len(idMapping),
			"total_underlyings":      len(underlyings),
			"instruments_by_underlying": instrumentsByUnderlying,
		},
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}