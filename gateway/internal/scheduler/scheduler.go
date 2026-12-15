// Package scheduler bounds in-process model calls and rotates waiting tenants.
package scheduler

import (
	"context"
	"errors"
	"sync"
)

var ErrFull = errors.New("model queue full")

type waiter struct {
	ready   chan struct{}
	granted bool
}

type tenant struct {
	waiting []*waiter
	running int
}

type Queue struct {
	mu              sync.Mutex
	users           map[string]*tenant
	ring            []string
	active, pending int
	limit, perUser  int
}

func New(limit, perUser int) *Queue {
	return &Queue{users: make(map[string]*tenant), limit: limit, perUser: perUser}
}

func (q *Queue) Acquire(ctx context.Context, key string) (func(), error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	q.mu.Lock()
	t := q.users[key]
	if q.pending >= q.limit*4 || t != nil && len(t.waiting) >= q.perUser*4 {
		q.mu.Unlock()
		return nil, ErrFull
	}
	if t == nil {
		t = &tenant{}
		q.users[key] = t
	}
	if len(t.waiting) == 0 {
		q.ring = append(q.ring, key)
	}
	w := &waiter{ready: make(chan struct{})}
	t.waiting = append(t.waiting, w)
	q.pending++
	q.grant()
	q.mu.Unlock()
	release := sync.OnceFunc(func() {
		q.mu.Lock()
		defer q.mu.Unlock()
		t.running--
		q.active--
		q.cleanup(key, t)
		q.grant()
	})
	select {
	case <-w.ready:
		return release, nil
	case <-ctx.Done():
		q.mu.Lock()
		if w.granted {
			q.mu.Unlock()
			release()
		} else {
			for i, x := range t.waiting {
				if x == w {
					t.waiting = append(t.waiting[:i], t.waiting[i+1:]...)
					q.pending--
					break
				}
			}
			if len(t.waiting) == 0 {
				for i, x := range q.ring {
					if x == key {
						q.ring = append(q.ring[:i], q.ring[i+1:]...)
						break
					}
				}
			}
			q.cleanup(key, t)
			q.mu.Unlock()
		}
		return nil, ctx.Err()
	}
}
func (q *Queue) cleanup(key string, t *tenant) {
	if t.running == 0 && len(t.waiting) == 0 {
		delete(q.users, key)
	}
}
func (q *Queue) grant() {
	for remaining := len(q.ring); q.active < q.limit && remaining > 0; {
		key := q.ring[0]
		q.ring = q.ring[1:]
		t := q.users[key]
		if t.running >= q.perUser {
			q.ring = append(q.ring, key)
			remaining--
			continue
		}
		w := t.waiting[0]
		t.waiting = t.waiting[1:]
		if len(t.waiting) > 0 {
			q.ring = append(q.ring, key)
		}
		w.granted = true
		t.running++
		q.active++
		q.pending--
		close(w.ready)
		remaining = len(q.ring)
	}
}
