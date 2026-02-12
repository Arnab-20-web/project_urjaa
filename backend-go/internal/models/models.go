package models

// UpstoxResponse represents the API response from Upstox
type UpstoxResponse struct {
	Status string       `json:"status"`
	Data   []OptionData `json:"data"`
}

// OptionData represents individual option chain data
type OptionData struct {
	Expiry             string       `json:"expiry"`
	PCR                float64      `json:"pcr"`
	StrikePrice        float64      `json:"strike_price"`
	UnderlyingKey      string       `json:"underlying_key"`
	UnderlyingSpotPrice float64     `json:"underlying_spot_price"`
	CallOptions        OptionDetail `json:"call_options"`
	PutOptions         OptionDetail `json:"put_options"`
}

// OptionDetail contains market data and greeks for an option
type OptionDetail struct {
	InstrumentKey string       `json:"instrument_key"`
	MarketData    MarketData   `json:"market_data"`
	OptionGreeks  OptionGreeks `json:"option_greeks"`
}

// MarketData contains market information
type MarketData struct {
	LTP        float64 `json:"ltp"`
	Volume     float64 `json:"volume"`
	OI         float64 `json:"oi"`
	ClosePrice float64 `json:"close_price"`
	BidPrice   float64 `json:"bid_price"`
	BidQty     float64 `json:"bid_qty"`
	AskPrice   float64 `json:"ask_price"`
	AskQty     float64 `json:"ask_qty"`
	PrevOI     float64 `json:"prev_oi"`
}

// OptionGreeks contains the greeks
type OptionGreeks struct {
	Vega  float64 `json:"vega"`
	Theta float64 `json:"theta"`
	Gamma float64 `json:"gamma"`
	Delta float64 `json:"delta"`
	IV    float64 `json:"iv"`
	POP   float64 `json:"pop"`
}

// InstrumentMapping maps instrument keys to binary IDs
type InstrumentMapping struct {
	ID             int
	InstrumentKey  string
	Underlying     string  // e.g., "NIFTY", "BANKNIFTY", "FINNIFTY"
	Symbol         string  // e.g., "24500CE"
	StrikePrice    float64
	OptionType     string  // "CE" or "PE"
	Expiry         string
	ExpirySequence int     // 0=nearest, 1=next, 2=monthly, etc.
}

// UnderlyingInfo stores metadata about each underlying instrument
type UnderlyingInfo struct {
	Key              string  // e.g., "NSE_INDEX|Nifty 50"
	Name             string  // e.g., "NIFTY"
	SpotPrice        float64
	IDRangeStart     int     // Starting ID for this instrument (e.g., 1000, 2000)
	NextID           int     // Next available ID for this instrument
	ExpiryDates      []string // Discovered expiry dates
	LastUpdated      string
}

// ExpiryInfo contains metadata about expiry dates
type ExpiryInfo struct {
	Date           string
	Sequence       int    // 0=nearest weekly, 1=next weekly, 2=monthly, etc.
	IsMonthly      bool
	IsWeekly       bool
	InstrumentCount int   // Number of instruments for this expiry
}
