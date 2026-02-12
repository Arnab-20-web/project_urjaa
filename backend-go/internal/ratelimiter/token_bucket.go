package ratelimiter

import (
	"context"
	"sync"
	"time"
)

// TokenBucket implements a token bucket rate limiter
// This is the industry standard for rate limiting in prop trading systems
type TokenBucket struct {
	tokens         float64       // Current number of tokens
	maxTokens      float64       // Maximum token capacity
	refillRate     float64       // Tokens added per second
	lastRefillTime time.Time     // Last time tokens were refilled
	mu             sync.Mutex    // Protects concurrent access
}

// NewTokenBucket creates a new token bucket rate limiter
// maxRequests: maximum requests allowed per second (e.g., 50 for Upstox)
// burstSize: maximum burst size (optional, defaults to maxRequests)
func NewTokenBucket(maxRequests int, burstSize int) *TokenBucket {
	if burstSize <= 0 {
		burstSize = maxRequests
	}

	return &TokenBucket{
		tokens:         float64(burstSize),
		maxTokens:      float64(burstSize),
		refillRate:     float64(maxRequests),
		lastRefillTime: time.Now(),
	}
}

// refill adds tokens based on time elapsed
func (tb *TokenBucket) refill() {
	now := time.Now()
	elapsed := now.Sub(tb.lastRefillTime).Seconds()

	// Add tokens based on elapsed time
	tokensToAdd := elapsed * tb.refillRate
	tb.tokens = min(tb.tokens+tokensToAdd, tb.maxTokens)
	tb.lastRefillTime = now
}

// Wait blocks until a token is available
// Returns immediately if token is available, otherwise waits
func (tb *TokenBucket) Wait(ctx context.Context) error {
	tb.mu.Lock()
	defer tb.mu.Unlock()

	for {
		tb.refill()

		if tb.tokens >= 1.0 {
			tb.tokens--
			return nil
		}

		// Calculate wait time
		tokensNeeded := 1.0 - tb.tokens
		waitDuration := time.Duration(tokensNeeded/tb.refillRate*1000) * time.Millisecond

		// Release lock while waiting
		tb.mu.Unlock()

		select {
		case <-time.After(waitDuration):
			// Continue to next iteration
		case <-ctx.Done():
			tb.mu.Lock() // Re-acquire before returning
			return ctx.Err()
		}

		tb.mu.Lock() // Re-acquire for next iteration
	}
}

// TryAcquire attempts to acquire a token without waiting
// Returns true if token was acquired, false otherwise
func (tb *TokenBucket) TryAcquire() bool {
	tb.mu.Lock()
	defer tb.mu.Unlock()

	tb.refill()

	if tb.tokens >= 1.0 {
		tb.tokens--
		return true
	}

	return false
}

// min returns the minimum of two float64 values
func min(a, b float64) float64 {
	if a < b {
		return a
	}
	return b
}

// GetAvailableTokens returns the current number of available tokens (for monitoring)
func (tb *TokenBucket) GetAvailableTokens() float64 {
	tb.mu.Lock()
	defer tb.mu.Unlock()

	tb.refill()
	return tb.tokens
}
