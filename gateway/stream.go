package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"
)

const streamChannel = "ai:events"

type streamEvent struct {
	ID         string `json:"-"`
	Type       string `json:"type"`
	Side       string `json:"side,omitempty"`
	Generation string `json:"generation,omitempty"`
	Sequence   int    `json:"sequence"`
	Text       string `json:"text,omitempty"`
}

func (e streamEvent) key() string {
	return "ai:view:" + e.ID + ":" + strings.SplitN(e.Type, "_", 2)[0] + ":" + e.Side
}

type subscriber struct {
	side     string
	unlocked bool
	queue    chan streamEvent
}

func (sub *subscriber) allows(e streamEvent) bool {
	return (!strings.HasPrefix(e.Type, "deduction_") || sub.unlocked) && (e.Side == "" || e.Side == sub.side || sub.side == "both")
}

type streamHub struct {
	sync.Mutex
	clients map[string]map[*subscriber]bool
}

func (h *streamHub) subscribe(id string, sub *subscriber) func() {
	h.Lock()
	defer h.Unlock()
	if h.clients == nil {
		h.clients = make(map[string]map[*subscriber]bool)
	}
	if h.clients[id] == nil {
		h.clients[id] = make(map[*subscriber]bool)
	}
	h.clients[id][sub] = true
	return func() {
		h.Lock()
		defer h.Unlock()
		delete(h.clients[id], sub)
		if len(h.clients[id]) == 0 {
			delete(h.clients, id)
		}
	}
}
func (h *streamHub) deliver(e streamEvent) {
	h.Lock()
	defer h.Unlock()
	for sub := range h.clients[e.ID] {
		if !sub.allows(e) {
			continue
		}
		select {
		case sub.queue <- e:
		default:
			delete(h.clients[e.ID], sub)
			close(sub.queue)
		}
	}
}
func (s *server) listenStreams(ctx context.Context) {
	sub := s.streams.Subscribe(ctx, streamChannel)
	defer sub.Close()
	messages := sub.Channel()
	for {
		var msg *redis.Message
		select {
		case <-ctx.Done():
			return
		case msg = <-messages:
			if msg == nil {
				return
			}
		}
		id, payload, ok := strings.Cut(msg.Payload, "|")
		var e streamEvent
		if ok && json.Unmarshal([]byte(payload), &e) == nil {
			e.ID = id
			s.hub.deliver(e)
		}
		if ctx.Err() != nil {
			return
		}
	}
}

// Publish and advance the snapshot together. A gap requires a complete replacement.
var pushStream = redis.NewScript(`
local prev=redis.call('hmget',KEYS[1],'generation','sequence')
if prev[1] and (prev[1]>ARGV[1] or (prev[1]==ARGV[1] and tonumber(prev[2])>=tonumber(ARGV[2]))) then return 0 end
if ARGV[5]=='full' then
 redis.call('hset',KEYS[1],'text',ARGV[3])
elseif prev[1]~=ARGV[1] or tonumber(prev[2])+1~=tonumber(ARGV[2]) then
 return -1
else
 redis.call('hset',KEYS[1],'text',redis.call('hget',KEYS[1],'text')..ARGV[3])
end
redis.call('hset',KEYS[1],'generation',ARGV[1],'sequence',ARGV[2])
redis.call('expire',KEYS[1],1800)
redis.call('publish','ai:events',ARGV[4])
return 1`)

func (s *server) sender(ctx context.Context, j job, lane string) func(string) {
	channel, side := "narration", lane
	if lane == "global" {
		channel, side = "deduction", "challenger"
	}
	e := streamEvent{ID: j.Target, Type: channel + "_reset", Generation: fmt.Sprintf("%020d:%020d", j.Version, time.Now().UnixNano()), Side: side}
	var all strings.Builder
	send := func(mode string) int {
		bound, cancel := context.WithTimeout(ctx, time.Second)
		defer cancel()
		n, err := pushStream.Run(bound, s.streams, []string{e.key()}, e.Generation, e.Sequence, e.Text, e.ID+"|"+quoted(e), mode).Int()
		if err != nil {
			return -1
		}
		return n
	}
	send("full")
	return func(text string) {
		e.Sequence++
		e.Type = channel + "_chunk"
		e.Text = text
		all.WriteString(text)
		if send("append") == -1 {
			e.Type = channel + "_snapshot"
			e.Text = all.String()
			send("full")
		}
	}
}
func (s *server) terminal(ctx context.Context, id, status string) {
	s.streams.Publish(ctx, streamChannel, id+"|"+quoted(streamEvent{Type: "terminal"}))
}
func (s *server) snapshotEvent(ctx context.Context, e streamEvent) (streamEvent, bool) {
	data, err := s.streams.HGetAll(ctx, e.key()).Result()
	if err != nil || data["generation"] == "" {
		return e, false
	}
	e.Type = strings.SplitN(e.Type, "_", 2)[0] + "_snapshot"
	e.Generation = data["generation"]
	e.Text = data["text"]
	if _, err = fmt.Sscan(data["sequence"], &e.Sequence); err != nil {
		return e, false
	}
	return e, true
}
func (s *server) stream(w http.ResponseWriter, r *http.Request, u identity) {
	ctx, id := r.Context(), r.PathValue("id")
	c, err := loadBattle(ctx, s.store.db, id)
	if err != nil {
		fail(w, err)
		return
	}
	side := viewSide(c, u.uid)
	if side == "" {
		fail(w, apiError{404, "挑战不存在"})
		return
	}
	sub := &subscriber{side: side, unlocked: c["unlocked"] == true && side != "guardian", queue: make(chan streamEvent, 128)}
	defer s.hub.subscribe(id, sub)()
	s.stats.subscribers.Add(1)
	defer s.stats.subscribers.Add(-1)
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	ctrl := http.NewResponseController(w)
	send := func(kind string, v any) bool {
		_ = ctrl.SetWriteDeadline(time.Now().Add(15 * time.Second))
		_, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", kind, quoted(v))
		return err == nil && ctrl.Flush() == nil
	}
	terminal := func() bool {
		latest, err := loadBattle(ctx, s.store.db, id)
		if err != nil || viewSide(latest, u.uid) != side {
			return true
		}
		switch latest["status"] {
		case "failed":
			reason := str(obj(latest, "derived"), "failure_reason")
			if side == "guardian" && reason == "insufficient_points" {
				reason = ""
			}
			event := object{"type": "error", "status": "failed",
				"message": failureMessage(reason, "本次推演未能完成，请重新开始挑战。")}
			if reason != "" {
				event["failure_reason"] = reason
			}
			send("error", event)
			return true
		case "won", "lost":
			for _, m := range list(latest, "messages") {
				if m["role"] == "views" {
					send("turn", object{"type": "turn", "side": side, "turn": visibleTurn(m, side, latest["unlocked"] == true)})
				}
			}
			send("done", object{"type": "done", "status": latest["status"]})
			return true
		}
		return false
	}
	if terminal() {
		return
	}
	if ctrl.Flush() != nil {
		return
	}
	seen := map[string]streamEvent{}
	for _, lane := range []string{"global", "challenger", "guardian"} {
		e := streamEvent{ID: id, Type: "narration_snapshot", Side: lane}
		if lane == "global" {
			e.Type = "deduction_snapshot"
			e.Side = "challenger"
		}
		if !sub.allows(e) {
			continue
		}
		if snap, ok := s.snapshotEvent(ctx, e); ok {
			seen[e.key()] = snap
			if !send(snap.Type, snap) {
				return
			}
		}
	}
	t := time.NewTicker(15 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			if terminal() {
				return
			}
			_ = ctrl.SetWriteDeadline(time.Now().Add(15 * time.Second))
			if _, err = fmt.Fprint(w, ": keepalive\n\n"); err != nil || ctrl.Flush() != nil {
				return
			}
		case e, ok := <-sub.queue:
			if !ok {
				s.stats.slowReaders.Add(1)
				return
			}
			if e.Type == "terminal" {
				terminal()
				return
			}
			prev := seen[e.key()]
			if e.Generation < prev.Generation || e.Generation == prev.Generation && e.Sequence <= prev.Sequence {
				continue
			}
			if strings.HasSuffix(e.Type, "_chunk") && (e.Generation != prev.Generation || e.Sequence != prev.Sequence+1) {
				snap, found := s.snapshotEvent(ctx, e)
				if !found || snap.Generation < e.Generation || snap.Generation == e.Generation && snap.Sequence < e.Sequence {
					return
				}
				e = snap
			}
			seen[e.key()] = e
			if !send(e.Type, e) {
				return
			}
		}
	}
}
