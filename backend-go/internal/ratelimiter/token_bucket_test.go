package ratelimiter

import (
	"context"
	"testing"
	"time"
)

func TestTokenBucket_Basic(t *testing.T) {
	// Create a rate limiter: 10 requests per second, burst of 5
	tb := NewTokenBucket(10, 5)

	// Should be able to acquire 5 tokens immediately (burst size)
	for i := 0; i < 5; i++ {
		if !tb.TryAcquire() {
			t.Errorf("Failed to acquire token %d from initial burst", i+1)
		}
	}

	// 6th token should fail (no tokens left)
	if tb.TryAcquire() {
		t.Error("Should not be able to acquire 6th token immediately")
	}
}

func TestTokenBucket_Wait(t *testing.T) {
	// Create a rate limiter: 10 requests per second, burst of 2
	tb := NewTokenBucket(10, 2)

	ctx := context.Background()

	// Use up the burst
	tb.Wait(ctx)
	tb.Wait(ctx)

	// Next wait should block briefly
	start := time.Now()
	if err := tb.Wait(ctx); err != nil {
		t.Errorf("Wait failed: %v", err)
	}
	elapsed := time.Since(start)

	// Should have waited approximately 100ms (1/10 second)
	if elapsed < 50*time.Millisecond || elapsed > 200*time.Millisecond {
		t.Errorf("Wait time %v is outside expected range (50-200ms)", elapsed)
	}
}

func TestTokenBucket_Refill(t *testing.T) {
	// Create a rate limiter: 10 requests per second, burst of 5
	tb := NewTokenBucket(10, 5)

	// Use all tokens
	for i := 0; i < 5; i++ {
		tb.TryAcquire()
	}

	// Wait for refill (200ms = 2 tokens at 10/sec rate)
	time.Sleep(200 * time.Millisecond)

	// Should be able to acquire 2 tokens now
	if !tb.TryAcquire() {
		t.Error("Should have refilled at least 1 token")
	}
	if !tb.TryAcquire() {
		t.Error("Should have refilled at least 2 tokens")
	}

	// 3rd should fail
	if tb.TryAcquire() {
		t.Error("Should not have 3 tokens after 200ms")
	}
}

func TestTokenBucket_ContextCancellation(t *testing.T) {
	tb := NewTokenBucket(1, 1)

	// Use the only token
	tb.TryAcquire()

	// Create a context with timeout
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()

	// Wait should fail due to context timeout
	start := time.Now()
	err := tb.Wait(ctx)
	elapsed := time.Since(start)

	if err == nil {
		t.Error("Expected error due to context timeout")
	}

	if elapsed > 100*time.Millisecond {
		t.Errorf("Context timeout took too long: %v", elapsed)
	}
}

func TestTokenBucket_HighThroughput(t *testing.T) {
	// Simulate Upstox rate limit: 45 req/sec
	tb := NewTokenBucket(45, 10)

	ctx := context.Background()
	start := time.Now()

	// Try to make 50 requests
	requestCount := 50
	for i := 0; i < requestCount; i++ {
		if err := tb.Wait(ctx); err != nil {
			t.Fatalf("Request %d failed: %v", i+1, err)
		}
	}

	elapsed := time.Since(start)

	// With 10 burst + 45/sec rate, 50 requests should take approximately:
	// - First 10 requests: instant (burst)
	// - Next 40 requests: 40/45 = ~0.89 seconds
	// Total: ~0.9 seconds
	expectedMin := 800 * time.Millisecond
	expectedMax := 1200 * time.Millisecond

	if elapsed < expectedMin || elapsed > expectedMax {
		t.Errorf("Time for %d requests was %v, expected between %v and %v",
			requestCount, elapsed, expectedMin, expectedMax)
	}

	t.Logf("✅ Processed %d requests in %v (rate: %.2f req/sec)",
		requestCount, elapsed, float64(requestCount)/elapsed.Seconds())
}
