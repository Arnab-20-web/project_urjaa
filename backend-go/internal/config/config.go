package config

import (
	"encoding/json"
	"fmt"
	"os"
	"strings"
)

// InstrumentConfig holds instrument key and its expiry dates
type InstrumentConfig struct {
	InstrumentKey string   `json:"instrument_key"`
	ExpiryDates   []string `json:"expiry_dates"`
}

type Config struct {
	AccessToken        string
	InstrumentKeys     []string             // Support multiple instruments (backward compatibility)
	ExpiryDates        []string             // Global expiry dates (backward compatibility)
	InstrumentConfigs  []InstrumentConfig   // New: instrument-specific expiry dates

	// Dhan API credentials
	DhanAccessToken     string
	DhanClientID        string
	DhanUnderlyingScrip int
	DhanUnderlyingSeg   string
	DhanExpiryDates     []string
}

func LoadConfig() *Config {
	cfg := &Config{
		AccessToken:    getEnv("ALPHAHEDGE_ACCESS_TOKEN", ""),

		// Dhan credentials and settings
		DhanAccessToken:     getEnv("DHAN_ACCESS_TOKEN", ""),
		DhanClientID:        getEnv("DHAN_CLIENT_ID", ""),
		DhanUnderlyingScrip: getEnvInt("DHAN_UNDERLYING_SCRIP", 13),
		DhanUnderlyingSeg:   getEnv("DHAN_UNDERLYING_SEG", "IDX"),
		DhanExpiryDates:     parseExpiryDates(getEnv("DHAN_EXPIRY_DATES", "")),
	}

	// Try new format first: INSTRUMENT_CONFIGS (JSON format)
	instrumentConfigsJSON := getEnv("INSTRUMENT_CONFIGS", "")
	if instrumentConfigsJSON != "" {
		configs := parseInstrumentConfigsJSON(instrumentConfigsJSON)
		if len(configs) > 0 {
			cfg.InstrumentConfigs = configs
			// Also populate InstrumentKeys and ExpiryDates for backward compatibility
			cfg.InstrumentKeys, cfg.ExpiryDates = extractKeysAndDates(configs)
			return cfg
		}
	}

	// Fallback to old format: INSTRUMENT_KEY (singular) or INSTRUMENT_KEYS (plural)
	instrumentKey := getEnv("INSTRUMENT_KEY", "")
	instrumentKeys := getEnv("INSTRUMENT_KEYS", "")

	if instrumentKey != "" {
		// Old format: single instrument with global expiry dates
		cfg.InstrumentKeys = []string{instrumentKey}
		cfg.ExpiryDates = parseExpiryDates(getEnv("EXPIRY_DATES", ""))
		// Create InstrumentConfigs from old format
		cfg.InstrumentConfigs = []InstrumentConfig{
			{
				InstrumentKey: instrumentKey,
				ExpiryDates:   cfg.ExpiryDates,
			},
		}
	} else if instrumentKeys != "" {
		// Multiple instruments with shared expiry dates
		cfg.InstrumentKeys = parseInstrumentKeys(instrumentKeys)
		cfg.ExpiryDates = parseExpiryDates(getEnv("EXPIRY_DATES", ""))
		// Create InstrumentConfigs from old format
		cfg.InstrumentConfigs = make([]InstrumentConfig, 0)
		for _, key := range cfg.InstrumentKeys {
			cfg.InstrumentConfigs = append(cfg.InstrumentConfigs, InstrumentConfig{
				InstrumentKey: key,
				ExpiryDates:   cfg.ExpiryDates,
			})
		}
	} else {
		// Default configuration
		cfg.InstrumentKeys = []string{"NSE_INDEX|Nifty 50"}
		cfg.ExpiryDates = []string{}
		cfg.InstrumentConfigs = []InstrumentConfig{
			{
				InstrumentKey: "NSE_INDEX|Nifty 50",
				ExpiryDates:   []string{},
			},
		}
	}

	return cfg
}

// parseInstrumentConfigsJSON parses JSON format instrument configurations
// Format: [{"instrument_key":"NSE_INDEX|Nifty 50","expiry_dates":["2026-02-10","2026-02-17"]},...]
func parseInstrumentConfigsJSON(jsonStr string) []InstrumentConfig {
	var configs []InstrumentConfig
	if err := json.Unmarshal([]byte(jsonStr), &configs); err != nil {
		fmt.Printf("Warning: Failed to parse INSTRUMENT_CONFIGS JSON: %v\n", err)
		return []InstrumentConfig{}
	}
	return configs
}

// extractKeysAndDates extracts all instrument keys and all unique expiry dates
func extractKeysAndDates(configs []InstrumentConfig) ([]string, []string) {
	keys := make([]string, 0, len(configs))
	dateMap := make(map[string]bool)

	for _, config := range configs {
		keys = append(keys, config.InstrumentKey)
		for _, date := range config.ExpiryDates {
			dateMap[date] = true
		}
	}

	dates := make([]string, 0, len(dateMap))
	for date := range dateMap {
		dates = append(dates, date)
	}

	return keys, dates
}

func parseInstrumentKeys(keys string) []string {
	if keys == "" {
		return []string{"NSE_INDEX|Nifty 50"} // Default to Nifty
	}
	// Support comma-separated instrument keys
	// Example: "NSE_INDEX|Nifty 50,NSE_INDEX|Nifty Bank,NSE_INDEX|NIFTY FIN SERVICE"
	return strings.Split(keys, ",")
}

func getEnv(key, defaultValue string) string {
	value := os.Getenv(key)
	if value == "" {
		return defaultValue
	}
	return value
}

func getEnvInt(key string, defaultValue int) int {
	value := os.Getenv(key)
	if value == "" {
		return defaultValue
	}
	var intValue int
	if _, err := fmt.Sscanf(value, "%d", &intValue); err != nil {
		return defaultValue
	}
	return intValue
}

func parseExpiryDates(dates string) []string {
	if dates == "" {
		return []string{}
	}
	return strings.Split(dates, ",")
}
