package scheduler

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestFairRotationCancellationAndBound(t *testing.T) {
	q := New(1, 1)
	release, err := q.Acquire(t.Context(), "busy")
	if err != nil {
		t.Fatal(err)
	}
	type result struct {
		key     string
		release func()
		err     error
	}
	results := make(chan result, 6)
	add := func(ctx context.Context, key string, pending int) {
		go func() { done, err := q.Acquire(ctx, key); results <- result{key, done, err} }()
		until := time.Now().Add(time.Second)
		for {
			q.mu.Lock()
			n := q.pending
			q.mu.Unlock()
			if n == pending {
				return
			}
			if time.Now().After(until) {
				t.Fatalf("pending %d want %d", n, pending)
			}
			time.Sleep(time.Millisecond)
		}
	}
	add(t.Context(), "busy", 1)
	add(t.Context(), "busy", 2)
	add(t.Context(), "quiet", 3)
	cancelled, cancel := context.WithCancel(t.Context())
	add(cancelled, "cancelled", 4)
	if _, err := q.Acquire(t.Context(), "overflow"); !errors.Is(err, ErrFull) {
		t.Fatal(err)
	}
	cancel()
	if v := <-results; !errors.Is(v.err, context.Canceled) {
		t.Fatal(v)
	}
	release()
	for _, key := range []string{"busy", "quiet", "busy"} {
		select {
		case v := <-results:
			if v.key != key || v.err != nil {
				t.Fatalf("granted %q want %q: %v", v.key, key, v.err)
			}
			v.release()
			v.release()
		case <-time.After(time.Second):
			t.Fatal("permit leaked")
		}
	}
	if len(q.users)+len(q.ring)+q.pending+q.active != 0 {
		t.Fatal("idle tenants retained")
	}
}

func TestPerTenantCeilingDoesNotBlockOthers(t *testing.T) {
	q := New(2, 1)
	release, err := q.Acquire(t.Context(), "a")
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Millisecond)
	defer cancel()
	if _, err = q.Acquire(ctx, "a"); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal(err)
	}
	other, err := q.Acquire(t.Context(), "b")
	if err != nil {
		t.Fatal(err)
	}
	other()
}
