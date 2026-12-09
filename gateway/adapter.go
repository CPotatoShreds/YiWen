package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	bifrost "github.com/maximhq/bifrost/core"
	"github.com/maximhq/bifrost/core/schemas"
)

type routeKey struct{}

type sdkAccount struct {
	urls    map[schemas.ModelProvider]string
	workers int
}

func sdkProvider(id string) schemas.ModelProvider { return schemas.ModelProvider("ynfight-" + id) }

func (a sdkAccount) GetConfiguredProviders() ([]schemas.ModelProvider, error) {
	ids := make([]schemas.ModelProvider, 0, len(a.urls))
	for id := range a.urls {
		ids = append(ids, id)
	}
	return ids, nil
}

func (a sdkAccount) GetConfigForProvider(id schemas.ModelProvider) (*schemas.ProviderConfig, error) {
	address, ok := a.urls[id]
	if !ok {
		return nil, errors.New("unknown provider")
	}
	endpoint, err := url.Parse(address)
	if err != nil {
		return nil, err
	}
	path := strings.TrimRight(endpoint.EscapedPath(), "/") + "/chat/completions"
	return &schemas.ProviderConfig{
		NetworkConfig: schemas.NetworkConfig{
			BaseURL: endpoint.Scheme + "://" + endpoint.Host, DefaultRequestTimeoutInSeconds: int(hardTimeout / time.Second),
			StreamIdleTimeoutInSeconds: int(idleTimeout / time.Second),
			MaxConnsPerHost:            a.workers,
		},
		ConcurrencyAndBufferSize: schemas.ConcurrencyAndBufferSize{Concurrency: a.workers, BufferSize: 64},
		CustomProviderConfig: &schemas.CustomProviderConfig{
			BaseProviderType: schemas.OpenAI,
			RequestPathOverrides: map[schemas.RequestType]string{
				schemas.ChatCompletionRequest: path, schemas.ChatCompletionStreamRequest: path,
			},
		},
	}, nil
}

func (a sdkAccount) GetKeysForProvider(ctx context.Context, id schemas.ModelProvider) ([]schemas.Key, error) {
	r, ok := ctx.Value(routeKey{}).(route)
	if !ok || r.Key == "" || sdkProvider(r.Provider) != id || a.urls[id] != r.URL {
		return nil, errors.New("credential unavailable for request")
	}
	return []schemas.Key{{
		ID:     fmt.Sprintf("%x", sha256.Sum256([]byte(r.Key))),
		Value:  schemas.SecretVar{Val: r.Key, SecretType: schemas.SecretTypePlainText},
		Models: schemas.WhiteList{r.Model}, Weight: 1,
	}}, nil
}

type adapter struct {
	client  *bifrost.Bifrost
	account sdkAccount
}

// The provider can echo request data in error bodies. Only the service's
// sanitized classifications are written to production logs.
type sdkLogger struct{ schemas.Logger }

func (l sdkLogger) Error(_ string, _ ...any) { slog.Warn("Bifrost SDK reported an error") }
func (l sdkLogger) Fatal(_ string, _ ...any) { l.Logger.Fatal("Bifrost SDK fatal error") }

func newAdapter(ctx context.Context, cfg configuration) (*adapter, error) {
	account := sdkAccount{urls: map[schemas.ModelProvider]string{}, workers: max(1, cfg.Inflight)}
	for _, p := range providers {
		account.urls[sdkProvider(p.ID)] = p.URL
	}
	if strings.HasPrefix(cfg.PlatformURL, "https://") {
		account.urls[sdkProvider("platform")] = cfg.PlatformURL
	}
	logger := sdkLogger{bifrost.NewDefaultLogger(schemas.LogLevelError)}
	client, err := bifrost.Init(ctx, schemas.BifrostConfig{Account: account, DropExcessRequests: true, Logger: logger})
	if err != nil {
		return nil, err
	}
	return &adapter{client: client, account: account}, nil
}

func (a *adapter) close() { a.client.Shutdown() }

type upstreamError struct{ status int }

func (e upstreamError) Error() string { return fmt.Sprintf("upstream status %d", e.status) }

func sdkError(e *schemas.BifrostError) error {
	if e.StatusCode != nil {
		return upstreamError{*e.StatusCode}
	}
	return errors.New("SDK request failed")
}

func (a *adapter) chat(ctx context.Context, r route, request []byte, stream bool, chunk func([]byte) error) ([]byte, error) {
	var input struct {
		Messages []schemas.ChatMessage `json:"messages"`
	}
	if err := json.Unmarshal(request, &input); err != nil || len(input.Messages) == 0 {
		return nil, upstreamError{http.StatusBadRequest}
	}
	bctx := schemas.NewBifrostContext(context.WithValue(ctx, routeKey{}, r), schemas.NoDeadline)
	bctx.SetValue(schemas.BifrostContextKeyUseRawRequestBody, true)
	req := &schemas.BifrostChatRequest{
		Provider: sdkProvider(r.Provider), Model: r.Model, Input: input.Messages, RawRequestBody: request,
	}
	if !stream {
		resp, sdkErr := a.client.ChatCompletionRequest(bctx, req)
		if sdkErr != nil {
			return nil, sdkError(sdkErr)
		}
		return json.Marshal(resp.WithPreservedUsage())
	}
	frames, sdkErr := a.client.ChatCompletionStreamRequest(bctx, req)
	if sdkErr != nil {
		return nil, sdkError(sdkErr)
	}
	for {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case frame, ok := <-frames:
			if !ok {
				return nil, nil
			}
			if frame == nil || schemas.IsStreamCommitMarker(frame) {
				continue
			}
			if frame.BifrostError != nil {
				return nil, sdkError(frame.BifrostError)
			}
			if frame.BifrostChatResponse == nil {
				continue
			}
			raw, err := json.Marshal(frame.BifrostChatResponse.WithPreservedUsage())
			if err != nil {
				return nil, err
			}
			if err := chunk(raw); err != nil {
				return nil, err
			}
		}
	}
}
