package main

import (
	"log"
	"net/http"
	"os"
	"time"

	"upstox-option-backend/internal/api"
	"upstox-option-backend/internal/config"
	"upstox-option-backend/internal/scheduler"
	"upstox-option-backend/internal/store"

	"github.com/gorilla/mux"
	"github.com/joho/godotenv"
	"github.com/rs/cors"
)

func main() {
	// Load .env file
	if err := godotenv.Load(); err != nil {
		log.Println("No .env file found or error loading it, using environment variables")
	}

	// Load configuration
	cfg := config.LoadConfig()

	// Initialize in-memory store
	dataStore := store.NewDataStore()

	// Initialize Upstox clients for each instrument
	// For backward compatibility, use first instrument as primary
	primaryInstrument := cfg.InstrumentKeys[0]
	upstoxClient := api.NewUpstoxClient(cfg.AccessToken, primaryInstrument)

	// Initialize Dhan client
	dhanClient := api.NewDhanClient(cfg.DhanAccessToken, cfg.DhanClientID)

	// Initialize scheduler for automatic data fetching
	scheduler := scheduler.NewScheduler(dataStore, upstoxClient, dhanClient)
	scheduler.SetExpiryDates(cfg.ExpiryDates)
	scheduler.SetDhanConfig(cfg.DhanUnderlyingScrip, cfg.DhanUnderlyingSeg, cfg.DhanExpiryDates)
	scheduler.SetAccessToken(cfg.AccessToken) // Set access token for dynamic instrument clients

	// Add all instrument configurations to scheduler
	for _, instConfig := range cfg.InstrumentConfigs {
		scheduler.AddInstrumentConfig(instConfig.InstrumentKey, instConfig.ExpiryDates)
	}

	scheduler.Start()

	// Log configuration
	log.Printf("Access Token configured: %v", cfg.AccessToken != "")
	log.Printf("Instrument Keys: %v", cfg.InstrumentKeys)
	log.Printf("Expiry Dates: %v", cfg.ExpiryDates)

	// Log instrument-specific configurations
	if len(cfg.InstrumentConfigs) > 0 {
		log.Println("\n=== Instrument Configurations ===")
		for i, instConfig := range cfg.InstrumentConfigs {
			log.Printf("  [%d] %s", i+1, instConfig.InstrumentKey)
			log.Printf("      Expiry Dates: %v", instConfig.ExpiryDates)
		}
		log.Println("=================================\n")
	}

	log.Printf("Auto-discovery enabled: Instruments and expiries will be auto-detected")
	log.Printf("Dhan API configured: %v (Scrip: %d, Seg: %s, Expiries: %v)",
		cfg.DhanAccessToken != "", cfg.DhanUnderlyingScrip, cfg.DhanUnderlyingSeg, cfg.DhanExpiryDates)

	// Load data immediately on startup
	log.Println("Loading initial data...")
	if err := scheduler.LoadData(); err != nil {
		log.Printf("Warning: Failed to load initial data: %v", err)
	} else {
		log.Println("Initial data loaded successfully")
	}

	// Setup HTTP router
	router := mux.NewRouter()

	// API endpoints
	handler := api.NewHandler(dataStore, upstoxClient, dhanClient)
	handler.SetExpiryDates(cfg.ExpiryDates, cfg.DhanExpiryDates)
	handler.SetScheduler(scheduler) // Set scheduler reference for dynamic instrument management

	// Upstox endpoints
	router.HandleFunc("/api/config", handler.GetConfig).Methods("GET")
	router.HandleFunc("/api/ltp", handler.GetLTP).Methods("GET")
	router.HandleFunc("/api/prices", handler.GetPrices).Methods("GET")
	router.HandleFunc("/api/oi", handler.GetOI).Methods("GET")
	router.HandleFunc("/api/greeks", handler.GetGreeks).Methods("GET")
	router.HandleFunc("/api/exposure", handler.GetExposure).Methods("GET")
	router.HandleFunc("/api/gamma-exposure-1point", handler.GetGammaExposure1Point).Methods("GET")
	router.HandleFunc("/api/gamma-exposure-1percent", handler.GetGammaExposure1Percent).Methods("GET")
	router.HandleFunc("/api/historical-expiries", handler.GetHistoricalExpiries).Methods("GET")
	router.HandleFunc("/api/historical-data", handler.GetHistoricalData).Methods("GET")
	router.HandleFunc("/api/intraday-data", handler.GetIntradayData).Methods("GET")
	router.HandleFunc("/api/public-candles", handler.GetPublicCandles).Methods("GET")
	router.HandleFunc("/api/series-config", handler.GetSeriesConfig).Methods("GET")
	router.HandleFunc("/api/instruments", handler.GetInstruments).Methods("GET")
	router.HandleFunc("/api/spread-data", handler.GetSpreadData).Methods("GET")
	router.HandleFunc("/api/margin", handler.GetMargin).Methods("POST")
	router.HandleFunc("/api/reload", handler.ReloadData).Methods("POST")
	router.HandleFunc("/api/health", handler.Health).Methods("GET")

	// Dynamic instrument configuration endpoints
	router.HandleFunc("/api/instruments/config", handler.AddInstrumentConfig).Methods("POST")
	router.HandleFunc("/api/instruments/config", handler.RemoveInstrumentConfig).Methods("DELETE")
	router.HandleFunc("/api/instruments/configs", handler.GetInstrumentConfigs).Methods("GET")
	router.HandleFunc("/api/instruments/reload", handler.ReloadInstrumentData).Methods("POST")

	// Dhan API endpoints (read from store, updated by scheduler)
	router.HandleFunc("/api/dhan/ltp", handler.GetDhanLTP).Methods("GET")
	router.HandleFunc("/api/dhan/greeks", handler.GetDhanGreeks).Methods("GET")
	router.HandleFunc("/api/dhan/prices", handler.GetDhanPrices).Methods("GET")
	router.HandleFunc("/api/dhan/oi", handler.GetDhanOI).Methods("GET")
	router.HandleFunc("/api/dhan/underlying", handler.GetDhanUnderlying).Methods("GET")
	router.HandleFunc("/api/dhan/exposure", handler.GetDhanExposure).Methods("GET")
	router.HandleFunc("/api/dhan/expiry-list", handler.GetDhanExpiryList).Methods("GET")

	// CORS middleware
	c := cors.New(cors.Options{
		AllowedOrigins:   []string{"http://localhost:5173", "http://localhost:3000"},
		AllowedMethods:   []string{"GET", "POST", "OPTIONS"},
		AllowedHeaders:   []string{"Content-Type", "Authorization"},
		AllowCredentials: true,
	})

	// Server configuration
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	srv := &http.Server{
		Handler:      c.Handler(router),
		Addr:         ":" + port,
		WriteTimeout: 15 * time.Second,
		ReadTimeout:  15 * time.Second,
	}

	log.Printf("Server starting on port %s", port)
	log.Fatal(srv.ListenAndServe())
}
