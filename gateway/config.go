package main

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata"
)

const (
	multiplierScale = 1_000
	tokensPerPoint  = 1_000
	checkinPoints   = 30
	walletCap       = 300
	maxTokens       = 32_768
	maxBody         = 1 << 20
	maxResponse     = 8 << 20
	hardTimeout     = 120 * time.Second
	idleTimeout     = 40 * time.Second
	decisionTime    = 30 * time.Second
)

type model struct {
	ID     string `json:"id"`
	Tools  bool   `json:"tools"`
	Stream bool   `json:"stream"`
}

type provider struct {
	ID     string  `json:"id"`
	Name   string  `json:"name"`
	URL    string  `json:"base_url"`
	Models []model `json:"models"`
}

// Only IDs and credentials are user inputs. The upstream address is server-owned.
var providers = []provider{
	{"openai", "OpenAI", "https://api.openai.com/v1", []model{{"gpt-4.1-mini", true, true}, {"gpt-4o-mini", true, true}}},
	{"deepseek", "DeepSeek", "https://api.deepseek.com", []model{{"deepseek-flash", true, true}}},
	{"moonshot", "Moonshot（Kimi）", "https://api.moonshot.cn/v1", []model{{"kimi-k2.6", true, true}}},
	{"dashscope", "通义千问", "https://dashscope.aliyuncs.com/compatible-mode/v1", []model{{"qwen-plus", true, true}, {"qwen-flash", true, true}}},
	{"glm", "智谱 GLM", "https://open.bigmodel.cn/api/paas/v4", []model{{"glm-4.7", true, true}}},
	{"minimax", "MiniMax", "https://api.minimax.io/v1", []model{{"MiniMax-M3", true, true}}},
}

func lookupModel(providerID, id string) (provider, model, bool) {
	for _, p := range providers {
		if p.ID == providerID {
			for _, m := range p.Models {
				if m.ID == id {
					return p, m, true
				}
			}
		}
	}
	return provider{}, model{}, false
}

type configuration struct {
	Listen, DB, Redis, Token                                     string
	PlatformURL, PlatformKey, Model                              string
	DecisionURL, DecisionKey                                     string
	Primary, Challenger                                          string
	EncryptionKey                                                []byte
	Multipliers                                                  map[string]int64
	DailyTokenBudget                                             int64
	RPM, Inflight, UserRPM, UserInflight, AccountRPM, AccountTPM int
	Location                                                     *time.Location
}

func env(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

func loadConfig() (configuration, error) {
	cfg := configuration{
		Listen: env("LLM_GATEWAY_LISTEN", ":8110"),
		DB:     os.Getenv("LLM_GATEWAY_DATABASE_URL"), Redis: os.Getenv("LLM_LIMIT_REDIS_URL"),
		Token:       os.Getenv("LLM_GATEWAY_TOKEN"),
		PlatformURL: os.Getenv("LLM_BASE_URL"), PlatformKey: os.Getenv("LLM_API_KEY"), Model: os.Getenv("LLM_MODEL"),
		DecisionURL: env("DECISION_API_URL", "https://openrouter.ai/api/alpha/decisions"),
		DecisionKey: os.Getenv("DECISION_API_KEY"),
		Primary:     os.Getenv("DECISION_MODEL_PRIMARY"), Challenger: os.Getenv("DECISION_MODEL_CHALLENGER"),
	}
	var err error
	cfg.EncryptionKey, err = base64.URLEncoding.DecodeString(os.Getenv("LLM_GATEWAY_STORAGE_KEY"))
	if err != nil || len(cfg.EncryptionKey) != 32 || len(cfg.Token) < 24 || cfg.DB == "" || cfg.Redis == "" {
		return cfg, errors.New("database, limit Redis, service token and 32-byte URL-safe storage key are required")
	}
	cfg.Location, err = time.LoadLocation("Asia/Shanghai")
	if err != nil {
		return cfg, err
	}
	var rawMultipliers map[string]*float64
	if err = json.Unmarshal([]byte(env("LLM_MODEL_MULTIPLIERS", "{}")), &rawMultipliers); err != nil || rawMultipliers == nil {
		return cfg, errors.New("LLM_MODEL_MULTIPLIERS must be a JSON object")
	}
	cfg.Multipliers = make(map[string]int64, len(rawMultipliers))
	for id, value := range rawMultipliers {
		if id == "" || value == nil || *value < 0 || *value > 100 {
			return cfg, fmt.Errorf("invalid multiplier: %s", id)
		}
		scaled := *value * multiplierScale
		rounded := math.Round(scaled)
		if math.Abs(scaled-rounded) > 1e-8 {
			return cfg, fmt.Errorf("multiplier has more than three decimal places: %s", id)
		}
		cfg.Multipliers[id] = int64(rounded)
	}
	cfg.DailyTokenBudget, err = strconv.ParseInt(env("LLM_DAILY_TOKEN_BUDGET", "0"), 10, 64)
	if err != nil || cfg.DailyTokenBudget < 0 {
		return cfg, errors.New("invalid LLM_DAILY_TOKEN_BUDGET")
	}
	for key, item := range map[string]struct {
		target       *int
		defaultValue string
	}{
		"LLM_GLOBAL_RPM": {&cfg.RPM, "3000"}, "LLM_GLOBAL_INFLIGHT": {&cfg.Inflight, "1500"},
		"LLM_USER_RPM": {&cfg.UserRPM, "60"}, "LLM_USER_INFLIGHT": {&cfg.UserInflight, "8"},
		"LLM_ACCOUNT_RPM": {&cfg.AccountRPM, "600"}, "LLM_ACCOUNT_TPM": {&cfg.AccountTPM, "1200000"},
	} {
		*item.target, err = strconv.Atoi(env(key, item.defaultValue))
		if err != nil || *item.target < 1 {
			return cfg, fmt.Errorf("invalid %s", key)
		}
	}
	for _, address := range []string{cfg.PlatformURL, cfg.DecisionURL} {
		if address == "" {
			continue
		}
		u, parseErr := url.Parse(address)
		if parseErr != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" ||
			u.User != nil || u.RawQuery != "" || u.Fragment != "" {
			return cfg, errors.New("invalid operator-configured provider URL")
		}
	}
	cfg.PlatformURL = strings.TrimRight(cfg.PlatformURL, "/")
	return cfg, nil
}
