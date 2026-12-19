package main

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type profile struct {
	ID       int64     `json:"id"`
	Label    string    `json:"label"`
	Provider string    `json:"provider"`
	Model    string    `json:"model"`
	Active   bool      `json:"is_active"`
	Created  time.Time `json:"created_at"`
	BaseURL  string    `json:"base_url"`
}

type profileInput struct {
	Label    string `json:"label"`
	Provider string `json:"provider"`
	Model    string `json:"model"`
	APIKey   string `json:"api_key"`
}

func (s store) cipher() cipher.AEAD {
	key, _ := aes.NewCipher(s.cfg.EncryptionKey)
	aead, _ := cipher.NewGCM(key)
	return aead
}

func (s store) seal(user int64, provider, plaintext string) ([]byte, error) {
	aead := s.cipher()
	nonce := make([]byte, aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	withVersion := append([]byte{1}, nonce...)
	return aead.Seal(withVersion, nonce, []byte(plaintext), []byte(fmt.Sprintf("%d:%s", user, provider))), nil
}

func (s store) secret(user int64, provider string, encoded []byte) (string, error) {
	aead := s.cipher()
	n := aead.NonceSize()
	if len(encoded) < 1+n+aead.Overhead() || encoded[0] != 1 {
		return "", errors.New("credential_missing")
	}
	raw, err := aead.Open(nil, encoded[1:1+n], encoded[1+n:], []byte(fmt.Sprintf("%d:%s", user, provider)))
	return string(raw), err
}

const profileSelect = `SELECT p.id,p.label,p.provider,p.model,
	COALESCE(w.active_profile=p.id,false),p.created_at FROM llm_gateway.profiles p
	LEFT JOIN llm_gateway.wallets w ON p.user_id=w.user_id WHERE p.user_id=$1`

func readProfile(row pgx.Row) (profile, error) {
	var p profile
	err := row.Scan(&p.ID, &p.Label, &p.Provider, &p.Model, &p.Active, &p.Created)
	if configured, _, ok := lookupModel(p.Provider, p.Model); ok {
		p.BaseURL = configured.URL
	}
	return p, err
}

type wallet struct {
	Points    int64 `json:"points"`
	Available int64 `json:"available"`
	CheckedIn bool  `json:"checked_in"`
}

func (s store) wallet(ctx context.Context, user int64, checkin bool) (wallet, error) {
	var w wallet
	today := s.day()
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if err := ensureWallet(ctx, tx, user); err != nil {
			return err
		}
		if checkin {
			_, err := tx.Exec(ctx, `UPDATE llm_gateway.wallets SET points=greatest(points,least($3,points+$4)),checkin_day=$2::text::date
				WHERE user_id=$1 AND (checkin_day IS NULL OR checkin_day < $2::text::date)`, user, today, walletCap, checkinPoints)
			if err != nil {
				return err
			}
		}
		return tx.QueryRow(ctx, `SELECT points,points-held,COALESCE(checkin_day=$2::text::date,false)
			FROM llm_gateway.wallets WHERE user_id=$1`, user, today).Scan(&w.Points, &w.Available, &w.CheckedIn)
	})
	return w, err
}

func (s *server) selection(w http.ResponseWriter, r *http.Request) {
	user, err := requestUser(r)
	if err != nil {
		writeError(w, 400, "invalid_user")
		return
	}
	var input struct {
		ProfileID json.RawMessage `json:"profile_id"`
	}
	if !decode(w, r, &input) {
		return
	}
	if len(input.ProfileID) == 0 {
		writeError(w, 422, "invalid_request")
		return
	}
	var selected *int64
	raw := strings.TrimSpace(string(input.ProfileID))
	if raw != "null" {
		var id int64
		if err := json.Unmarshal([]byte(raw), &id); err != nil || id < 1 {
			writeError(w, 422, "invalid_request")
			return
		}
		selected = &id
	}
	var result object
	err = pgx.BeginFunc(r.Context(), s.store.db, func(tx pgx.Tx) error {
		ctx := r.Context()
		if err := ensureWallet(ctx, tx, user); err != nil {
			return err
		}
		var locked int64
		if err := tx.QueryRow(ctx, "SELECT user_id FROM llm_gateway.wallets WHERE user_id=$1 FOR UPDATE", user).Scan(&locked); err != nil {
			return err
		}
		if selected != nil {
			var exists bool
			if err := tx.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM llm_gateway.profiles WHERE id=$1 AND user_id=$2)", *selected, user).Scan(&exists); err != nil {
				return err
			}
			if !exists {
				return pgx.ErrNoRows
			}
		}
		if _, err := tx.Exec(ctx, "UPDATE llm_gateway.wallets SET active_profile=$2 WHERE user_id=$1", user, selected); err != nil {
			return err
		}
		result = object{"profile_id": selected}
		return nil
	})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		writeError(w, 404, "profile_not_found")
	case err != nil:
		writeError(w, 503, "storage_unavailable")
	default:
		writeJSON(w, 200, result)
	}
}

func (s *server) profiles(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	user, err := requestUser(r)
	if err != nil {
		writeError(w, 400, "invalid_user")
		return
	}
	if r.Method == http.MethodGet {
		rows, err := s.store.db.Query(r.Context(), profileSelect+" ORDER BY p.id", user)
		if err != nil {
			writeError(w, 503, "storage_unavailable")
			return
		}
		defer rows.Close()
		items := []profile{}
		for rows.Next() {
			p, err := readProfile(rows)
			if err != nil {
				writeError(w, 503, "storage_unavailable")
				return
			}
			items = append(items, p)
		}
		if rows.Err() != nil {
			writeError(w, 503, "storage_unavailable")
			return
		}
		writeJSON(w, 200, items)
		return
	}
	s.saveProfile(w, r, user, 0)
}

func (s *server) saveProfile(w http.ResponseWriter, r *http.Request, user, id int64) {
	var input profileInput
	if !decode(w, r, &input) {
		return
	}
	input.Label = strings.TrimSpace(input.Label)
	input.APIKey = strings.TrimSpace(input.APIKey)
	if input.APIKey != "" && !secureTransport(r) {
		publicError(w, http.StatusForbidden, "LLM_KEY_HTTPS_REQUIRED", "请通过 HTTPS 提交模型密钥。")
		return
	}
	if len(input.APIKey) > 4096 || strings.ContainsAny(input.APIKey, "\r\n") {
		writeError(w, 422, "invalid_profile")
		return
	}
	var result profile
	err := pgx.BeginFunc(r.Context(), s.store.db, func(tx pgx.Tx) error {
		ctx := r.Context()
		if err := ensureWallet(ctx, tx, user); err != nil {
			return err
		}
		// Serializes first-create and activation for this user.
		var locked int64
		if err := tx.QueryRow(ctx, "SELECT user_id FROM llm_gateway.wallets WHERE user_id=$1 FOR UPDATE", user).Scan(&locked); err != nil {
			return err
		}
		var secret []byte
		if id != 0 {
			var priorProvider, priorLabel, priorModel string
			err := tx.QueryRow(ctx, "SELECT provider,label,model,secret FROM llm_gateway.profiles WHERE id=$1 AND user_id=$2 FOR UPDATE",
				id, user).Scan(&priorProvider, &priorLabel, &priorModel, &secret)
			if err != nil {
				return err
			}
			if input.Provider == "" {
				input.Provider = priorProvider
			}
			if input.Label == "" {
				input.Label = priorLabel
			}
			if input.Model == "" {
				input.Model = priorModel
			}
			if priorProvider != input.Provider {
				secret = nil
			}
		}
		if _, _, ok := lookupModel(input.Provider, input.Model); !ok || input.Label == "" || len([]rune(input.Label)) > 50 {
			return errInvalidProfile
		}
		if input.APIKey != "" {
			var err error
			secret, err = s.store.seal(user, input.Provider, input.APIKey)
			if err != nil {
				return err
			}
		}
		if len(secret) == 0 {
			return errMissingCredential
		}
		if id == 0 {
			err := tx.QueryRow(ctx, `INSERT INTO llm_gateway.profiles (user_id,label,provider,model,secret)
				VALUES($1,$2,$3,$4,$5) RETURNING id`, user, input.Label, input.Provider, input.Model, secret).Scan(&id)
			if err != nil {
				return err
			}
		} else {
			_, err := tx.Exec(ctx, "UPDATE llm_gateway.profiles SET label=$3,provider=$4,model=$5,secret=$6 WHERE id=$1 AND user_id=$2",
				id, user, input.Label, input.Provider, input.Model, secret)
			if err != nil {
				return err
			}
		}
		var err error
		result, err = readProfile(tx.QueryRow(ctx, profileSelect+" AND p.id=$2", user, id))
		return err
	})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		writeError(w, 404, "profile_not_found")
	case errors.Is(err, errMissingCredential):
		writeError(w, 422, "credential_missing")
	case errors.Is(err, errInvalidProfile):
		writeError(w, 422, "invalid_profile")
	case err != nil:
		writeError(w, 503, "storage_unavailable")
	default:
		status := 200
		if r.Method == http.MethodPost {
			status = 201
		}
		writeJSON(w, status, result)
	}
}

var errMissingCredential = errors.New("credential_missing")
var errInvalidProfile = errors.New("invalid_profile")

func (s *server) profileByID(w http.ResponseWriter, r *http.Request) {
	user, id, ok := profileParams(w, r)
	if !ok {
		return
	}
	if r.Method == http.MethodPut {
		s.saveProfile(w, r, user, id)
		return
	}
	var result profile
	var invalid bool
	err := pgx.BeginFunc(r.Context(), s.store.db, func(tx pgx.Tx) error {
		ctx := r.Context()
		if err := ensureWallet(ctx, tx, user); err != nil {
			return err
		}
		var active *int64
		if err := tx.QueryRow(ctx, "SELECT active_profile FROM llm_gateway.wallets WHERE user_id=$1 FOR UPDATE", user).Scan(&active); err != nil {
			return err
		}
		p, err := readProfile(tx.QueryRow(ctx, profileSelect+" AND p.id=$2", user, id))
		if err != nil {
			return err
		}
		if r.Method == http.MethodDelete {
			if _, err = tx.Exec(ctx, "UPDATE llm_gateway.wallets SET active_profile=NULL WHERE user_id=$1 AND active_profile=$2", user, id); err != nil {
				return err
			}
			_, err = tx.Exec(ctx, "DELETE FROM llm_gateway.profiles WHERE id=$1 AND user_id=$2", id, user)
			return err
		}
		if p.BaseURL == "" {
			invalid = true
			return nil
		}
		_, err = tx.Exec(ctx, "UPDATE llm_gateway.wallets SET active_profile=$2 WHERE user_id=$1", user, id)
		p.Active = true
		result = p
		return err
	})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		writeError(w, 404, "profile_not_found")
	case err != nil:
		writeError(w, 503, "storage_unavailable")
	case invalid:
		writeError(w, 422, "credential_missing")
	case r.Method == http.MethodDelete:
		w.WriteHeader(204)
	default:
		writeJSON(w, 200, result)
	}
}

func (s store) personalRoute(ctx context.Context, user, profileID int64) (route, error) {
	var providerID, modelID string
	var enc []byte
	err := s.db.QueryRow(ctx, `SELECT p.provider,p.model,p.secret FROM llm_gateway.profiles p
		LEFT JOIN llm_gateway.wallets w ON w.user_id=p.user_id WHERE p.user_id=$1
		AND p.id=CASE WHEN $2::bigint=0 THEN w.active_profile ELSE $2::bigint END`,
		user, profileID).Scan(&providerID, &modelID, &enc)
	if err != nil {
		return route{}, err
	}
	p, _, ok := lookupModel(providerID, modelID)
	if !ok {
		return route{}, errMissingCredential
	}
	key, err := s.secret(user, p.ID, enc)
	if err != nil {
		return route{}, errMissingCredential
	}
	return route{Source: "personal", Provider: p.ID, Model: modelID, URL: p.URL, Key: key}, nil
}
