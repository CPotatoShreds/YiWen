package main

import (
	"fmt"
	"net/http"
	"sync/atomic"
)

type telemetry struct {
	jobs, subscribers atomic.Int64
	slowReaders       atomic.Uint64
	replayed          atomic.Uint64
	total             atomic.Uint64
	success           atomic.Uint64
	rejected          atomic.Uint64
	upstream429       atomic.Uint64
	estimated         atomic.Uint64
	recordRetries     atomic.Uint64
	active            atomic.Int64
	admitted          atomic.Uint64
	admissionNanos    atomic.Uint64
	firstFrames       atomic.Uint64
	firstFrameNanos   atomic.Uint64
	bifrostRetries    atomic.Uint64
}

func (s *server) metrics(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	_, _ = fmt.Fprintf(w, `ynfight_ai_workflows_active %d
ynfight_sse_streams_active %d
ynfight_sse_slow_disconnects_total %d
ynfight_gateway_replays_total %d
ynfight_gateway_requests_total %d
ynfight_gateway_success_total %d
ynfight_gateway_rejected_total %d
ynfight_gateway_upstream_rate_limited_total %d
ynfight_gateway_estimated_usage_total %d
ynfight_gateway_usage_write_retries_total %d
ynfight_gateway_in_flight %d
ynfight_gateway_admission_seconds_count %d
ynfight_gateway_admission_seconds_sum %.9f
ynfight_gateway_first_frame_seconds_count %d
ynfight_gateway_first_frame_seconds_sum %.9f
ynfight_gateway_bifrost_retries_total %d
`, s.stats.jobs.Load(), s.stats.subscribers.Load(), s.stats.slowReaders.Load(), s.stats.replayed.Load(),
		s.stats.total.Load(), s.stats.success.Load(), s.stats.rejected.Load(), s.stats.upstream429.Load(),
		s.stats.estimated.Load(), s.stats.recordRetries.Load(), s.stats.active.Load(), s.stats.admitted.Load(),
		float64(s.stats.admissionNanos.Load())/1e9, s.stats.firstFrames.Load(),
		float64(s.stats.firstFrameNanos.Load())/1e9, s.stats.bifrostRetries.Load())
}
