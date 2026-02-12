package api

import (
	"encoding/json"
	"net/http"
	"reflect"
)

// InstrumentConfigRequest represents request to add/update instrument configuration
type InstrumentConfigRequest struct {
	InstrumentKey string   `json:"instrument_key"`
	ExpiryDates   []string `json:"expiry_dates"`
}

// SchedulerInterface defines methods needed from scheduler (to avoid circular dependency)
type SchedulerInterface interface {
	AddInstrumentConfig(instrumentKey string, expiryDates []string)
	RemoveInstrumentConfig(instrumentKey string) bool
	LoadData() error
}

// InstrumentConfig holds configuration for a single instrument
type InstrumentConfig struct {
	InstrumentKey string   `json:"instrument_key"`
	ExpiryDates   []string `json:"expiry_dates"`
}

// AddInstrumentConfig adds or updates an instrument configuration
// POST /api/instruments/config
// Body: {"instrument_key": "NSE_INDEX|Nifty Bank", "expiry_dates": ["2026-02-11", "2026-02-18"]}
func (h *Handler) AddInstrumentConfig(w http.ResponseWriter, r *http.Request) {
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

	var req InstrumentConfigRequest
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

	// Add configuration via scheduler
	if scheduler, ok := h.scheduler.(SchedulerInterface); ok {
		scheduler.AddInstrumentConfig(req.InstrumentKey, req.ExpiryDates)

		response := Response{
			Success: true,
			Data: map[string]interface{}{
				"message":        "Instrument configuration added successfully",
				"instrument_key": req.InstrumentKey,
				"expiry_count":   len(req.ExpiryDates),
			},
		}

		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(response)
	} else {
		response := Response{
			Success: false,
			Error:   "scheduler not properly initialized",
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		json.NewEncoder(w).Encode(response)
	}
}

// RemoveInstrumentConfig removes an instrument configuration
// DELETE /api/instruments/config?instrument_key=NSE_INDEX|Nifty Bank
func (h *Handler) RemoveInstrumentConfig(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		response := Response{
			Success: false,
			Error:   "method not allowed, use DELETE",
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusMethodNotAllowed)
		json.NewEncoder(w).Encode(response)
		return
	}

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

	// Remove configuration via scheduler
	if scheduler, ok := h.scheduler.(SchedulerInterface); ok {
		removed := scheduler.RemoveInstrumentConfig(instrumentKey)

		if removed {
			response := Response{
				Success: true,
				Data: map[string]interface{}{
					"message":        "Instrument configuration removed successfully",
					"instrument_key": instrumentKey,
				},
			}
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(response)
		} else {
			response := Response{
				Success: false,
				Error:   "instrument configuration not found",
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusNotFound)
			json.NewEncoder(w).Encode(response)
		}
	} else {
		response := Response{
			Success: false,
			Error:   "scheduler not properly initialized",
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		json.NewEncoder(w).Encode(response)
	}
}

// GetInstrumentConfigs returns all configured instruments
// GET /api/instruments/configs
func (h *Handler) GetInstrumentConfigs(w http.ResponseWriter, r *http.Request) {
	if h.scheduler == nil {
		response := Response{
			Success: false,
			Error:   "scheduler not properly initialized",
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		json.NewEncoder(w).Encode(response)
		return
	}

	// Use reflection to call GetInstrumentConfigs method
	schedulerValue := reflect.ValueOf(h.scheduler)
	method := schedulerValue.MethodByName("GetInstrumentConfigs")

	if !method.IsValid() {
		response := Response{
			Success: false,
			Error:   "scheduler does not implement GetInstrumentConfigs",
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		json.NewEncoder(w).Encode(response)
		return
	}

	// Call the method
	results := method.Call([]reflect.Value{})
	configs := results[0].Interface()

	// Get count using reflection
	configsValue := reflect.ValueOf(configs)
	count := 0
	if configsValue.Kind() == reflect.Slice {
		count = configsValue.Len()
	}

	response := Response{
		Success: true,
		Data: map[string]interface{}{
			"configs": configs,
			"count":   count,
		},
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// ReloadInstrumentData triggers a reload of data for all configured instruments
// POST /api/instruments/reload
func (h *Handler) ReloadInstrumentData(w http.ResponseWriter, r *http.Request) {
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

	if scheduler, ok := h.scheduler.(SchedulerInterface); ok {
		if err := scheduler.LoadData(); err != nil {
			response := Response{
				Success: false,
				Error:   "failed to reload data: " + err.Error(),
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusInternalServerError)
			json.NewEncoder(w).Encode(response)
			return
		}

		response := Response{
			Success: true,
			Data: map[string]interface{}{
				"message": "Data reloaded successfully for all configured instruments",
			},
		}

		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(response)
	} else {
		response := Response{
			Success: false,
			Error:   "scheduler not properly initialized",
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		json.NewEncoder(w).Encode(response)
	}
}
