package main

import (
	"context"
	"crypto/sha256"
	"fmt"
	"strconv"
	"time"

	"github.com/redis/go-redis/v9"
)

// One atomic admission across global, account and user dimensions. In-flight
// scores are leases so a gateway crash can't hold capacity indefinitely.
var admit = redis.NewScript(`
local minute = math.floor(tonumber(redis.call('TIME')[1]) / 60)
local now = tonumber(ARGV[1])
local expires = tonumber(ARGV[2])
local tokens = tonumber(ARGV[4])
local globals = KEYS[3] .. minute
local accounts = KEYS[4] .. minute
local users = KEYS[5] .. minute
local usage = KEYS[6] .. minute
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', now)
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[5]) or
   redis.call('ZCARD', KEYS[2]) >= tonumber(ARGV[6]) or
   tonumber(redis.call('GET', globals) or 0) >= tonumber(ARGV[7]) or
   tonumber(redis.call('GET', accounts) or 0) >= tonumber(ARGV[8]) or
   tonumber(redis.call('GET', users) or 0) >= tonumber(ARGV[9]) or
   tonumber(redis.call('GET', usage) or 0) + tokens > tonumber(ARGV[10]) then
  return 0
end
for _, key in ipairs({globals, accounts, users}) do
  redis.call('INCR', key)
  redis.call('EXPIRE', key, 120)
end
redis.call('INCRBY', usage, tokens)
redis.call('EXPIRE', usage, 120)
for _, key in ipairs({KEYS[1], KEYS[2]}) do
  redis.call('ZADD', key, expires, ARGV[3])
  redis.call('PEXPIRE', key, expires - now + 60000)
end
return 1
`)

func (s *server) limit(ctx context.Context, c call, r route, reservedTokens int) (func(), error) {
	account := fmt.Sprintf("%x", sha256.Sum256([]byte(r.Provider+"\x00"+r.Key)))
	user := strconv.FormatInt(c.User, 10)
	if c.Kind == "tutorial" {
		// Visitor-level admission also happens at the existing tutorial entry.
		user = "tutorial:" + c.Action
	}
	keys := []string{"llm:inflight", "llm:inflight:" + user, "llm:rpm:", "llm:rpm:account:" + account + ":",
		"llm:rpm:user:" + user + ":", "llm:tpm:" + account + ":"}
	member := c.Action + ":" + c.Node + ":" + c.Step + ":" + strconv.Itoa(c.Number) + ":" + strconv.FormatInt(time.Now().UnixNano(), 10)
	now := time.Now()
	allowed, err := admit.Run(ctx, s.redis, keys, now.UnixMilli(), now.Add(hardTimeout+time.Minute).UnixMilli(), member,
		reservedTokens, s.cfg.Inflight, s.cfg.UserInflight, s.cfg.RPM, s.cfg.AccountRPM, s.cfg.UserRPM, s.cfg.AccountTPM).Int()
	if err != nil {
		return nil, err
	}
	if allowed != 1 {
		return nil, errLimited
	}
	return func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_, _ = s.redis.Pipelined(cleanup, func(pipe redis.Pipeliner) error {
			pipe.ZRem(cleanup, keys[0], member)
			pipe.ZRem(cleanup, keys[1], member)
			return nil
		})
	}, nil
}
