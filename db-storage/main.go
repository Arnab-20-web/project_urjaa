package main

import (
	"bufio"
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	_ "github.com/lib/pq"
)

// Global db reference for HTTP handlers
var globalDB *sql.DB

// loadEnv reads a .env file and sets environment variables
func loadEnv(filename string) error {
	f, err := os.Open(filename)
	if err != nil {
		return err
	}
	defer f.Close()

	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		parts := strings.SplitN(line, "=", 2)
		if len(parts) != 2 {
			continue
		}
		key := strings.TrimSpace(parts[0])
		val := strings.TrimSpace(parts[1])
		if os.Getenv(key) == "" {
			os.Setenv(key, val)
		}
	}
	return scanner.Err()
}

// getEnv returns env var value or a default
func getEnv(key, defaultVal string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return defaultVal
}

// envInstrumentConfigs parses INSTRUMENT_CONFIGS JSON from env into []InstrumentConfig
func envInstrumentConfigs() []InstrumentConfig {
	raw := os.Getenv("INSTRUMENT_CONFIGS")
	if raw == "" {
		return nil
	}

	// JSON format: [{"instrument_key":"...","expiry_dates":["..."]}]
	var parsed []struct {
		InstrumentKey string   `json:"instrument_key"`
		ExpiryDates   []string `json:"expiry_dates"`
	}
	if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
		log.Printf("Warning: failed to parse INSTRUMENT_CONFIGS: %v", err)
		return nil
	}

	// Deduplicate by instrument key, merging expiry dates
	seen := map[string]int{}
	var configs []InstrumentConfig
	for _, p := range parsed {
		if idx, ok := seen[p.InstrumentKey]; ok {
			// Merge expiry dates, avoid duplicates
			existing := map[string]bool{}
			for _, d := range configs[idx].ExpiryDates {
				existing[d] = true
			}
			for _, d := range p.ExpiryDates {
				if !existing[d] {
					configs[idx].ExpiryDates = append(configs[idx].ExpiryDates, d)
					existing[d] = true
				}
			}
		} else {
			seen[p.InstrumentKey] = len(configs)
			configs = append(configs, InstrumentConfig{
				InstrumentKey: p.InstrumentKey,
				ExpiryDates:   p.ExpiryDates,
			})
		}
	}
	return configs
}

// isMarketOpen checks if current time is within market hours (9:15 AM to 3:30 PM)
func isMarketOpen() bool {
	now := time.Now()
	hours := now.Hour()
	minutes := now.Minute()
	currentTime := hours*60 + minutes
	marketOpen := 9*60 + 15   // 9:15 AM
	marketClose := 15*60 + 30 // 3:30 PM
	return currentTime >= marketOpen && currentTime <= marketClose
}

// ExposureResponse represents the API response structure
type ExposureResponse struct {
	Success bool `json:"success"`
	Data    struct {
		TotalCallDeltaOI    float64 `json:"total_call_delta_oi"`
		TotalPutDeltaOI     float64 `json:"total_put_delta_oi"`
		TotalCallDeltaOIChg float64 `json:"total_call_delta_oi_chg"`
		TotalPutDeltaOIChg  float64 `json:"total_put_delta_oi_chg"`
	} `json:"data"`
}

// OIResponse represents the OI API response structure
type OIResponse struct {
	Success bool `json:"success"`
	Data    struct {
		TotalCallOI     float64 `json:"total_call_oi"`
		TotalPutOI      float64 `json:"total_put_oi"`
		TotalCallOIChg  float64 `json:"total_call_oi_chg"`
		TotalPutOIChg   float64 `json:"total_put_oi_chg"`
		TotalCallVolume float64 `json:"total_call_volume"`
		TotalPutVolume  float64 `json:"total_put_volume"`
	} `json:"data"`
}

// GammaExposureResponse represents the gamma exposure API response
type GammaExposureResponse struct {
	Success bool                   `json:"success"`
	Data    map[string]interface{} `json:"data"`
}

// InstrumentConfig holds per-instrument configuration
type InstrumentConfig struct {
	InstrumentKey string
	ExpiryDates   []string
}

// Config holds the application configuration
type Config struct {
	DBHost      string
	DBPort      string
	DBUser      string
	DBPassword  string
	DBName      string
	BackendURL  string
	Instruments []InstrumentConfig
	PollInterval time.Duration
}

func main() {
	// Load .env from backend-go directory (sibling of db-storage)
	// Try executable dir first, then working dir
	exePath, _ := os.Executable()
	exeDir := filepath.Dir(exePath)
	envPath := filepath.Join(exeDir, "..", "backend-go", ".env")
	if _, statErr := os.Stat(envPath); statErr != nil {
		// Fallback: look relative to working directory
		envPath = filepath.Join("..", "backend-go", ".env")
	}
	if err := loadEnv(envPath); err != nil {
		log.Printf("Warning: could not load .env from %s: %v", envPath, err)
	} else {
		log.Printf("Loaded .env from %s", envPath)
	}

	// Parse poll interval
	pollSecs, err := strconv.Atoi(getEnv("DB_POLL_INTERVAL", "60"))
	if err != nil || pollSecs <= 0 {
		pollSecs = 60
	}

	// Parse instruments from INSTRUMENT_CONFIGS (same JSON used by backend-go)
	instruments := envInstrumentConfigs()
	if len(instruments) == 0 {
		log.Fatal("No instruments found in INSTRUMENT_CONFIGS env var")
	}

	config := Config{
		DBHost:       getEnv("DB_HOST", "localhost"),
		DBPort:       getEnv("DB_PORT", "5432"),
		DBUser:       getEnv("DB_USER", "postgres"),
		DBPassword:   getEnv("DB_PASSWORD", "1234"),
		DBName:       getEnv("DB_NAME", "Exposure_engine"),
		BackendURL:   getEnv("DB_BACKEND_URL", "http://localhost:8080"),
		Instruments:  instruments,
		PollInterval: time.Duration(pollSecs) * time.Second,
	}

	// Log loaded config for debugging
	log.Printf("DB Config: host=%s port=%s user=%s dbname=%s",
		config.DBHost, config.DBPort, config.DBUser, config.DBName)

	// Step 1: Create database if it doesn't exist
	if err := ensureDatabaseExists(config); err != nil {
		log.Fatalf("Failed to ensure database exists: %v", err)
	}

	// Step 2: Connect to the target database
	db, err := connectDB(config)
	if err != nil {
		log.Fatalf("Failed to connect to database: %v", err)
	}
	defer db.Close()

	log.Printf("Connected to database: %s", config.DBName)

	// Step 3: Create table and hypertable if they don't exist
	if err := ensureTableExists(db); err != nil {
		log.Fatalf("Failed to ensure table exists: %v", err)
	}

	// Step 4: Verify table exists
	exists, err := tableExists(db, "exposure_oi_data")
	if err != nil {
		log.Fatalf("Failed to check table existence: %v", err)
	}
	log.Printf("Table 'exposure_oi_data' exists: %v", exists)

	for _, inst := range config.Instruments {
		log.Printf("Instrument: %s, Expiry dates: %v", inst.InstrumentKey, inst.ExpiryDates)
	}
	log.Printf("Poll interval: %v", config.PollInterval)

	// Set global db reference for HTTP handlers
	globalDB = db

	// Start HTTP server in goroutine
	go startHTTPServer()

	// Start the data collection loop
	ticker := time.NewTicker(config.PollInterval)
	defer ticker.Stop()

	// Run immediately on start
	collectAndSaveData(db, config)

	// Then run on interval
	for range ticker.C {
		collectAndSaveData(db, config)
	}
}

// CORS middleware
func corsMiddleware(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")

		if r.Method == "OPTIONS" {
			w.WriteHeader(http.StatusOK)
			return
		}

		next(w, r)
	}
}

// startHTTPServer starts the HTTP server for serving historical data
func startHTTPServer() {
	http.HandleFunc("/api/historical-exposure", corsMiddleware(handleHistoricalExposure))
	http.HandleFunc("/api/health", corsMiddleware(handleHealth))

	log.Printf("Starting HTTP server on :8081...")
	if err := http.ListenAndServe(":8081", nil); err != nil {
		log.Printf("HTTP server error: %v", err)
	}
}

// handleHealth returns server health status
func handleHealth(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"success": true,
		"message": "db-storage service is running",
	})
}

// handleHistoricalExposure returns historical exposure data in array format
func handleHistoricalExposure(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")

	if globalDB == nil {
		json.NewEncoder(w).Encode(map[string]interface{}{
			"success": false,
			"error":   "Database not connected",
		})
		return
	}

	// Get query parameters
	expiry := strings.TrimSpace(r.URL.Query().Get("expiry"))
	instrument := strings.TrimSpace(r.URL.Query().Get("instrument"))
	limit := r.URL.Query().Get("limit")
	if limit == "" {
		limit = "1000" // Default limit
	}

	log.Printf("Historical exposure request - expiry: %q, instrument: %q, limit: %s", expiry, instrument, limit)

	// Build query — filter by expiry and optionally by instrument_name prefix
	var query string
	var args []interface{}

	selectCols := `
		SELECT timestamp, instrument_name, expiry,
			   call_gamma_exposure, put_gamma_exposure, net_gamma_exposure,
			   call_delta_oi, put_delta_oi,
			   COALESCE(total_call_oi, 0), COALESCE(total_put_oi, 0),
			   COALESCE(total_call_oi_chg, 0), COALESCE(total_put_oi_chg, 0),
			   COALESCE(total_call_volume, 0), COALESCE(total_put_volume, 0),
			   COALESCE(pcr, 0), COALESCE(delta_oi_pcr, 0), COALESCE(oi_chg_pcr, 0),
			   COALESCE(volume_pcr, 0)
		FROM exposure_oi_data`

	if expiry != "" && instrument != "" {
		// Filter by both expiry and instrument key prefix
		query = selectCols + `
			WHERE expiry = $1::date AND instrument_name LIKE $2
			ORDER BY timestamp ASC
			LIMIT $3
		`
		args = []interface{}{expiry, instrument + "%", limit}
	} else if expiry != "" {
		query = selectCols + `
			WHERE expiry = $1::date
			ORDER BY timestamp ASC
			LIMIT $2
		`
		args = []interface{}{expiry, limit}
	} else {
		query = selectCols + `
			ORDER BY timestamp ASC
			LIMIT $1
		`
		args = []interface{}{limit}
	}

	rows, err := globalDB.Query(query, args...)
	if err != nil {
		json.NewEncoder(w).Encode(map[string]interface{}{
			"success": false,
			"error":   fmt.Sprintf("Query error: %v", err),
		})
		return
	}
	defer rows.Close()

	// Build array format response: [[timestamp, call_delta_oi, put_delta_oi, pcr, delta_oi_pcr, ...], ...]
	var data [][]interface{}

	for rows.Next() {
		var (
			timestamp         time.Time
			instrumentName    string
			expiryDate        time.Time
			callGammaExposure float64
			putGammaExposure  float64
			netGammaExposure  float64
			callDeltaOI       float64
			putDeltaOI        float64
			totalCallOI       float64
			totalPutOI        float64
			totalCallOIChg    float64
			totalPutOIChg     float64
			totalCallVolume   float64
			totalPutVolume    float64
			pcr               float64 // total_put_oi / total_call_oi
			deltaOIPCR        float64 // total_put_delta_oi / total_call_delta_oi
			oiChgPCR          float64 // abs(put_oi_chg) / abs(call_oi_chg)
			volumePCR         float64 // total_call_volume / total_put_volume
		)

		err := rows.Scan(&timestamp, &instrumentName, &expiryDate,
			&callGammaExposure, &putGammaExposure, &netGammaExposure,
			&callDeltaOI, &putDeltaOI,
			&totalCallOI, &totalPutOI, &totalCallOIChg, &totalPutOIChg,
			&totalCallVolume, &totalPutVolume,
			&pcr, &deltaOIPCR, &oiChgPCR, &volumePCR)
		if err != nil {
			log.Printf("Row scan error: %v", err)
			continue
		}

		// Convert to Unix timestamp for chart compatibility
		unixTimestamp := timestamp.Unix()

		// Array format: [timestamp, callDeltaOI, putDeltaOI, pcr, oiChgPCR, callGammaExp, putGammaExp, netGammaExp,
		//                totalCallOI, totalPutOI, totalCallOIChg, totalPutOIChg, deltaOIPCR, totalCallVolume, totalPutVolume, volumePCR]
		row := []interface{}{
			unixTimestamp,
			callDeltaOI,
			putDeltaOI,
			pcr,       // [3] PCR = total_put_oi / total_call_oi (matches dashboard)
			oiChgPCR,  // [4] OI Change PCR = abs(put_oi_chg) / abs(call_oi_chg) (matches dashboard)
			callGammaExposure,
			putGammaExposure,
			netGammaExposure,
			totalCallOI,
			totalPutOI,
			totalCallOIChg,
			totalPutOIChg,
			deltaOIPCR, // [12] Delta OI PCR = total_put_delta_oi / total_call_delta_oi
			totalCallVolume,
			totalPutVolume,
			volumePCR, // [15] Volume PCR = total_call_volume / total_put_volume
		}
		data = append(data, row)
	}

	log.Printf("Historical exposure: returning %d rows for expiry %q", len(data), expiry)

	json.NewEncoder(w).Encode(map[string]interface{}{
		"success": true,
		"data":    data,
		"columns": []string{"timestamp", "call_delta_oi", "put_delta_oi", "pcr", "oi_chg_pcr", "call_gamma_exp", "put_gamma_exp", "net_gamma_exp", "total_call_oi", "total_put_oi", "total_call_oi_chg", "total_put_oi_chg", "delta_oi_pcr", "total_call_volume", "total_put_volume", "volume_pcr"},
	})
}

// ensureDatabaseExists connects to postgres default DB and creates target database if needed
func ensureDatabaseExists(config Config) error {
	// Connect to default 'postgres' database first
	connStr := fmt.Sprintf(
		"host=%s port=%s user=%s password=%s dbname=postgres sslmode=disable",
		config.DBHost, config.DBPort, config.DBUser, config.DBPassword,
	)

	db, err := sql.Open("postgres", connStr)
	if err != nil {
		return fmt.Errorf("failed to connect to postgres: %v", err)
	}
	defer db.Close()

	if err := db.Ping(); err != nil {
		return fmt.Errorf("failed to ping postgres: %v", err)
	}

	log.Printf("Connected to postgres default database")

	// Check if target database exists
	var exists bool
	query := `SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname = $1)`
	err = db.QueryRow(query, config.DBName).Scan(&exists)
	if err != nil {
		return fmt.Errorf("failed to check database existence: %v", err)
	}

	if exists {
		log.Printf("Database '%s' already exists", config.DBName)
		return nil
	}

	// Create database (cannot use parameterized query for CREATE DATABASE)
	log.Printf("Creating database '%s'...", config.DBName)
	_, err = db.Exec(fmt.Sprintf(`CREATE DATABASE "%s"`, config.DBName))
	if err != nil {
		return fmt.Errorf("failed to create database: %v", err)
	}

	log.Printf("Database '%s' created successfully", config.DBName)
	return nil
}

// ensureTableExists creates the table and hypertable if they don't exist
func ensureTableExists(db *sql.DB) error {
	// Check if table exists first
	exists, err := tableExists(db, "exposure_oi_data")
	if err != nil {
		return err
	}

	if exists {
		log.Printf("Table 'exposure_oi_data' already exists")
		// Run migration to add new columns if they don't exist
		if err := migrateTable(db); err != nil {
			log.Printf("Warning: Migration error (may be harmless): %v", err)
		}
		return nil
	}

	log.Printf("Creating table 'exposure_oi_data'...")

	// Create the table with clean schema
	// PCR columns:
	// - pcr: total_put_oi / total_call_oi (matches dashboard "Total OI Distribution")
	// - delta_oi_pcr: total_put_delta_oi / total_call_delta_oi (matches dashboard "Delta PCR Distribution")
	// - oi_chg_pcr: abs(total_put_oi_chg) / abs(total_call_oi_chg) (matches dashboard "OI Change Distribution")
	// - volume_pcr: total_call_volume / total_put_volume
	createTableQuery := `
		CREATE TABLE IF NOT EXISTS exposure_oi_data (
			timestamp TIMESTAMPTZ NOT NULL,
			instrument_name TEXT NOT NULL,
			expiry DATE NOT NULL,
			call_gamma_exposure DOUBLE PRECISION,
			put_gamma_exposure DOUBLE PRECISION,
			net_gamma_exposure DOUBLE PRECISION,
			call_delta_oi DOUBLE PRECISION,
			put_delta_oi DOUBLE PRECISION,
			total_call_oi DOUBLE PRECISION,
			total_put_oi DOUBLE PRECISION,
			total_call_oi_chg DOUBLE PRECISION,
			total_put_oi_chg DOUBLE PRECISION,
			total_call_volume DOUBLE PRECISION,
			total_put_volume DOUBLE PRECISION,
			pcr REAL,
			delta_oi_pcr REAL,
			oi_chg_pcr REAL,
			volume_pcr REAL
		)
	`

	_, err = db.Exec(createTableQuery)
	if err != nil {
		return fmt.Errorf("failed to create table: %v", err)
	}

	log.Printf("Table 'exposure_oi_data' created successfully")

	// Try to create hypertable (TimescaleDB extension)
	log.Printf("Converting to hypertable...")
	_, err = db.Exec(`SELECT create_hypertable('exposure_oi_data', 'timestamp', if_not_exists => TRUE)`)
	if err != nil {
		log.Printf("Warning: Could not create hypertable (TimescaleDB may not be installed): %v", err)
		// Not a fatal error - table will work without hypertable
	} else {
		log.Printf("Hypertable created successfully")
	}

	return nil
}

// migrateTable adds new columns to existing table if they don't exist
func migrateTable(db *sql.DB) error {
	// Add new columns for OI data (ignore errors if columns already exist)
	migrations := []string{
		"ALTER TABLE exposure_oi_data ADD COLUMN IF NOT EXISTS total_call_oi DOUBLE PRECISION",
		"ALTER TABLE exposure_oi_data ADD COLUMN IF NOT EXISTS total_put_oi DOUBLE PRECISION",
		"ALTER TABLE exposure_oi_data ADD COLUMN IF NOT EXISTS total_call_oi_chg DOUBLE PRECISION",
		"ALTER TABLE exposure_oi_data ADD COLUMN IF NOT EXISTS total_put_oi_chg DOUBLE PRECISION",
		"ALTER TABLE exposure_oi_data ADD COLUMN IF NOT EXISTS total_call_volume DOUBLE PRECISION",
		"ALTER TABLE exposure_oi_data ADD COLUMN IF NOT EXISTS total_put_volume DOUBLE PRECISION",
		"ALTER TABLE exposure_oi_data ADD COLUMN IF NOT EXISTS oi_chg_pcr REAL",
		"ALTER TABLE exposure_oi_data ADD COLUMN IF NOT EXISTS volume_pcr REAL",
		// Remove old oi_pcr column if it exists (we now use pcr for OI-based PCR)
		"ALTER TABLE exposure_oi_data DROP COLUMN IF EXISTS oi_pcr",
		// Clear old pcr values that were incorrectly stored as Delta OI PCR
		// Set pcr to NULL for rows where total_call_oi is NULL (old data)
		"UPDATE exposure_oi_data SET pcr = NULL WHERE total_call_oi IS NULL",
	}

	for _, migration := range migrations {
		_, err := db.Exec(migration)
		if err != nil {
			log.Printf("Migration warning: %v", err)
			// Continue with other migrations even if one fails
		}
	}

	log.Printf("Table migration completed")
	return nil
}

// tableExists checks if a table exists in the database
func tableExists(db *sql.DB, tableName string) (bool, error) {
	var exists bool
	query := `
		SELECT EXISTS (
			SELECT FROM information_schema.tables
			WHERE table_schema = 'public'
			AND table_name = $1
		)
	`
	err := db.QueryRow(query, tableName).Scan(&exists)
	if err != nil {
		return false, fmt.Errorf("failed to check table existence: %v", err)
	}
	return exists, nil
}

func connectDB(config Config) (*sql.DB, error) {
	// Log the database name being used for debugging
	log.Printf("Attempting to connect to database: [%s]", config.DBName)

	connStr := fmt.Sprintf(
		"host=%s port=%s user=%s password=%s dbname=%s sslmode=disable",
		config.DBHost, config.DBPort, config.DBUser, config.DBPassword, config.DBName,
	)

	log.Printf("Connection string: %s", connStr)

	db, err := sql.Open("postgres", connStr)
	if err != nil {
		return nil, err
	}

	// Test connection
	if err := db.Ping(); err != nil {
		return nil, err
	}

	return db, nil
}

func collectAndSaveData(db *sql.DB, config Config) {
	// Only collect data during market hours (9:15 AM to 3:30 PM)
	if !isMarketOpen() {
		log.Printf("Market is closed. Skipping data collection.")
		return
	}

	timestamp := time.Now()

	for _, inst := range config.Instruments {
		for _, expiry := range inst.ExpiryDates {
			expiry = strings.TrimSpace(expiry)
			if expiry == "" {
				continue
			}

			// Fetch OI data (for OI-based PCR - same as dashboard)
			oiData, err := fetchOIData(config.BackendURL, inst.InstrumentKey, expiry)
			if err != nil {
				log.Printf("Error fetching OI data for %s expiry %s: %v", inst.InstrumentKey, expiry, err)
				continue
			}

			// Fetch exposure data (delta OI)
			exposureData, err := fetchExposureData(config.BackendURL, inst.InstrumentKey, expiry)
			if err != nil {
				log.Printf("Error fetching exposure data for %s expiry %s: %v", inst.InstrumentKey, expiry, err)
				continue
			}

			// Fetch gamma exposure data
			gammaData, err := fetchGammaExposureData(config.BackendURL, inst.InstrumentKey, expiry)
			if err != nil {
				log.Printf("Error fetching gamma exposure data for %s expiry %s: %v", inst.InstrumentKey, expiry, err)
				continue
			}

			// Extract gamma values from map
			callGammaExp := getFloat64FromMap(gammaData.Data, "total_call_gamma_exp")
			putGammaExp := getFloat64FromMap(gammaData.Data, "total_put_gamma_exp")

			// Calculate derived values
			netGammaExposure := callGammaExp + putGammaExp

			// PCR = total_put_oi / total_call_oi (matches dashboard "Total OI Distribution")
			var pcr float64
			if oiData.Data.TotalCallOI > 0 {
				pcr = oiData.Data.TotalPutOI / oiData.Data.TotalCallOI
			}

			// Delta OI PCR = total_put_delta_oi / total_call_delta_oi (matches dashboard "Delta PCR Distribution")
			var deltaOIPCR float64
			if exposureData.Data.TotalCallDeltaOI > 0 {
				deltaOIPCR = exposureData.Data.TotalPutDeltaOI / exposureData.Data.TotalCallDeltaOI
			}

			// OI Change PCR = abs(total_put_oi_chg) / abs(total_call_oi_chg) (matches dashboard "OI Change Distribution")
			var oiChgPCR float64
			absCallOIChg := oiData.Data.TotalCallOIChg
			if absCallOIChg < 0 {
				absCallOIChg = -absCallOIChg
			}
			absPutOIChg := oiData.Data.TotalPutOIChg
			if absPutOIChg < 0 {
				absPutOIChg = -absPutOIChg
			}
			if absCallOIChg > 0 {
				oiChgPCR = absPutOIChg / absCallOIChg
			}

			// Volume PCR = total_call_volume / total_put_volume
			var volumePCR float64
			if oiData.Data.TotalPutVolume > 0 {
				volumePCR = oiData.Data.TotalCallVolume / oiData.Data.TotalPutVolume
			}

			// Create instrument name with expiry
			instrumentName := fmt.Sprintf("%s_%s", inst.InstrumentKey, expiry)

			// Save to database
			err = saveToDatabase(db, timestamp, instrumentName, expiry,
				callGammaExp,
				putGammaExp,
				netGammaExposure,
				exposureData.Data.TotalCallDeltaOI,
				exposureData.Data.TotalPutDeltaOI,
				oiData.Data.TotalCallOI,
				oiData.Data.TotalPutOI,
				oiData.Data.TotalCallOIChg,
				oiData.Data.TotalPutOIChg,
				oiData.Data.TotalCallVolume,
				oiData.Data.TotalPutVolume,
				pcr,        // PCR = total_put_oi / total_call_oi
				deltaOIPCR, // Delta OI PCR = total_put_delta_oi / total_call_delta_oi
				oiChgPCR,   // OI Change PCR = abs(put_oi_chg) / abs(call_oi_chg)
				volumePCR)  // Volume PCR = total_call_volume / total_put_volume

			if err != nil {
				log.Printf("Error saving data for %s expiry %s: %v", inst.InstrumentKey, expiry, err)
				continue
			}

			log.Printf("Saved data for %s - PCR: %.2f, Delta OI PCR: %.2f, OI Chg PCR: %.2f, Volume PCR: %.2f",
				instrumentName, pcr, deltaOIPCR, oiChgPCR, volumePCR)
		}
	}
}

// instrumentKeyToUnderlying converts an Upstox instrument key to the underlying
// name that backend-go uses for filtering (e.g. "NSE_INDEX|Nifty 50" → "NIFTY").
func instrumentKeyToUnderlying(instrumentKey string) string {
	switch instrumentKey {
	case "NSE_INDEX|Nifty 50":
		return "NIFTY"
	case "NSE_INDEX|Nifty Bank":
		return "BANKNIFTY"
	case "NSE_INDEX|NIFTY FIN SERVICE":
		return "FINNIFTY"
	case "NSE_INDEX|NIFTY MID SELECT":
		return "MIDCPNIFTY"
	case "BSE_INDEX|SENSEX", "BSE_INDEX|Sensex", "BSE_INDEX|SENSEX 50":
		return "SENSEX"
	}
	// Fallback: use the part after '|' uppercased
	if idx := strings.LastIndex(instrumentKey, "|"); idx >= 0 {
		return strings.ToUpper(instrumentKey[idx+1:])
	}
	return strings.ToUpper(instrumentKey)
}

func fetchExposureData(baseURL, instrumentKey, expiry string) (*ExposureResponse, error) {
	underlying := instrumentKeyToUnderlying(instrumentKey)
	url := fmt.Sprintf("%s/api/exposure?expiry=%s&underlying=%s", baseURL, expiry, underlying)

	resp, err := http.Get(url)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	var result ExposureResponse
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, err
	}

	if !result.Success {
		return nil, fmt.Errorf("API returned success=false")
	}

	return &result, nil
}

func fetchOIData(baseURL, instrumentKey, expiry string) (*OIResponse, error) {
	underlying := instrumentKeyToUnderlying(instrumentKey)
	url := fmt.Sprintf("%s/api/oi?expiry=%s&underlying=%s", baseURL, expiry, underlying)

	resp, err := http.Get(url)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	var result OIResponse
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, err
	}

	if !result.Success {
		return nil, fmt.Errorf("API returned success=false")
	}

	return &result, nil
}

func fetchGammaExposureData(baseURL, instrumentKey, expiry string) (*GammaExposureResponse, error) {
	underlying := instrumentKeyToUnderlying(instrumentKey)
	url := fmt.Sprintf("%s/api/gamma-exposure-1point?expiry=%s&underlying=%s", baseURL, expiry, underlying)

	resp, err := http.Get(url)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	var result GammaExposureResponse
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, err
	}

	if !result.Success {
		return nil, fmt.Errorf("API returned success=false")
	}

	return &result, nil
}

// getFloat64FromMap safely extracts a float64 from a map[string]interface{}
func getFloat64FromMap(data map[string]interface{}, key string) float64 {
	if val, ok := data[key]; ok {
		switch v := val.(type) {
		case float64:
			return v
		case int:
			return float64(v)
		case int64:
			return float64(v)
		}
	}
	return 0
}

func saveToDatabase(db *sql.DB, timestamp time.Time, instrumentName string, expiry string,
	callGammaExp, putGammaExp, netGammaExp, callDeltaOI, putDeltaOI,
	totalCallOI, totalPutOI, totalCallOIChg, totalPutOIChg, totalCallVolume, totalPutVolume,
	pcr, deltaOIPCR, oiChgPCR, volumePCR float64) error {

	// Parse expiry string to date
	expiryDate, err := time.Parse("2006-01-02", expiry)
	if err != nil {
		return fmt.Errorf("invalid expiry date format: %v", err)
	}

	query := `
		INSERT INTO exposure_oi_data (
			timestamp, instrument_name, expiry, call_gamma_exposure, put_gamma_exposure,
			net_gamma_exposure, call_delta_oi, put_delta_oi,
			total_call_oi, total_put_oi, total_call_oi_chg, total_put_oi_chg,
			total_call_volume, total_put_volume, pcr, delta_oi_pcr, oi_chg_pcr, volume_pcr
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
	`

	_, err = db.Exec(query, timestamp, instrumentName, expiryDate,
		callGammaExp, putGammaExp, netGammaExp,
		callDeltaOI, putDeltaOI,
		totalCallOI, totalPutOI, totalCallOIChg, totalPutOIChg,
		totalCallVolume, totalPutVolume, pcr, deltaOIPCR, oiChgPCR, volumePCR)

	return err
}
