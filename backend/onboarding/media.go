package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type mediaPresignInput struct {
	Type        string `json:"type"`
	Filename    string `json:"filename"`
	ContentType string `json:"contentType"`
}

func lockMediaQuota(ctx context.Context, tx pgx.Tx, userID string) error {
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, userID)
	return err
}

func writeQuotaError(w http.ResponseWriter, status int, code, message string, used, limit int) {
	writeJSON(w, status, map[string]any{
		"error": code, "message": message, "used": used, "limit": limit,
		"remaining": max(0, limit-used),
	})
}

func (s *server) postQuota(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	userID := r.Context().Value(userIDKey{}).(string)
	var used int
	if err := s.db.QueryRow(r.Context(), `
		SELECT
			(SELECT COUNT(*) FROM posts
			 WHERE author_id = $1 AND created_at > NOW() - INTERVAL '24 hours') +
			(SELECT COUNT(*) FROM media_upload_reservations
			 WHERE user_id = $1 AND upload_type = 'post' AND expires_at > NOW())
	`, userID).Scan(&used); err != nil {
		http.Error(w, "could not check daily post limit", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{
		"used": used, "limit": 3, "remaining": max(0, 3-used),
	})
}

func (s *server) presignMedia(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.storage == nil {
		http.Error(w, "object storage is not configured", http.StatusServiceUnavailable)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
	var input mediaPresignInput
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil || decoder.Decode(&struct{}{}) != io.EOF {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "INVALID_MEDIA", "message": "Invalid upload request."})
		return
	}
	if _, err := mediaSuffix(input.ContentType); err != nil || strings.TrimSpace(input.Filename) == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "INVALID_MEDIA", "message": "Unsupported media type or missing filename."})
		return
	}
	if input.Type != "clip" && input.Type != "post" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "INVALID_MEDIA", "message": "Upload type must be clip or post."})
		return
	}
	userID := r.Context().Value(userIDKey{}).(string)
	tx, err := s.db.Begin(r.Context())
	if err != nil {
		http.Error(w, "could not reserve upload", http.StatusInternalServerError)
		return
	}
	defer tx.Rollback(r.Context())
	if err := lockMediaQuota(r.Context(), tx, userID); err != nil {
		http.Error(w, "could not check media quota", http.StatusInternalServerError)
		return
	}
	if _, err := tx.Exec(r.Context(), `
		DELETE FROM media_upload_reservations
		WHERE user_id = $1 AND expires_at <= NOW()
	`, userID); err != nil {
		http.Error(w, "could not reserve upload", http.StatusInternalServerError)
		return
	}
	var used int
	if input.Type == "clip" {
		if err := tx.QueryRow(r.Context(), `
			SELECT
				(SELECT COUNT(*) FROM profile_clips WHERE user_id = $1) +
				(SELECT COUNT(*) FROM media_upload_reservations
				 WHERE user_id = $1 AND upload_type = 'clip' AND expires_at > NOW())
		`, userID).Scan(&used); err != nil {
			http.Error(w, "could not check clip limit", http.StatusInternalServerError)
			return
		}
		if used >= 5 {
			writeQuotaError(w, http.StatusBadRequest, "CLIP_LIMIT_REACHED",
				"Maximum 5 profile clips allowed. Delete an existing clip before uploading a new one.", used, 5)
			return
		}
	} else {
		if err := tx.QueryRow(r.Context(), `
			SELECT
				(SELECT COUNT(*) FROM posts
				 WHERE author_id = $1 AND created_at > NOW() - INTERVAL '24 hours') +
				(SELECT COUNT(*) FROM media_upload_reservations
				 WHERE user_id = $1 AND upload_type = 'post' AND expires_at > NOW())
		`, userID).Scan(&used); err != nil {
			http.Error(w, "could not check daily post limit", http.StatusInternalServerError)
			return
		}
		if used >= 3 {
			writeQuotaError(w, http.StatusTooManyRequests, "DAILY_POST_LIMIT_REACHED",
				"You can only create 3 posts every 24 hours.", used, 3)
			return
		}
	}
	key, presignedURL, err := s.storage.presignMediaUpload(
		r.Context(), userID, input.Type, input.Filename, input.ContentType)
	if err != nil {
		log.Printf("presign media upload: %v", err)
		http.Error(w, "could not create upload URL", http.StatusInternalServerError)
		return
	}
	if _, err := tx.Exec(r.Context(), `
		INSERT INTO media_upload_reservations(user_id, upload_type, object_key, content_type, expires_at)
		VALUES($1, $2, $3, $4, NOW() + INTERVAL '15 minutes')
	`, userID, input.Type, key, input.ContentType); err != nil {
		http.Error(w, "could not reserve upload", http.StatusInternalServerError)
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		http.Error(w, "could not reserve upload", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"presignedUrl": presignedURL, "objectKey": key, "expiresInSeconds": 900,
	})
}

type createProfileClipInput struct {
	ObjectKey string `json:"objectKey"`
	Title     string `json:"title"`
	Caption   string `json:"caption"`
	MediaType string `json:"mediaType"`
}

func (s *server) clips(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
	var input createProfileClipInput
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil || decoder.Decode(&struct{}{}) != io.EOF {
		http.Error(w, "invalid clip", http.StatusBadRequest)
		return
	}
	if input.MediaType != "image" && input.MediaType != "video" ||
		len(input.Title) > 100 || len(input.Caption) > 500 {
		http.Error(w, "invalid clip details", http.StatusBadRequest)
		return
	}
	userID := r.Context().Value(userIDKey{}).(string)
	if !strings.HasPrefix(input.ObjectKey, "clips/"+userID+"/") || len(input.ObjectKey) > 500 {
		http.Error(w, "invalid clip object key", http.StatusBadRequest)
		return
	}
	if s.storage == nil {
		http.Error(w, "object storage is not configured", http.StatusServiceUnavailable)
		return
	}
	if err := s.storage.objectExists(r.Context(), input.ObjectKey); err != nil {
		http.Error(w, "uploaded clip could not be found", http.StatusBadRequest)
		return
	}
	tx, err := s.db.Begin(r.Context())
	if err != nil {
		http.Error(w, "could not save clip", http.StatusInternalServerError)
		return
	}
	defer tx.Rollback(r.Context())
	if err := lockMediaQuota(r.Context(), tx, userID); err != nil {
		http.Error(w, "could not check clip limit", http.StatusInternalServerError)
		return
	}
	var contentType string
	if err := tx.QueryRow(r.Context(), `
		SELECT content_type FROM media_upload_reservations
		WHERE user_id = $1 AND upload_type = 'clip' AND object_key = $2 AND expires_at > NOW()
		FOR UPDATE
	`, userID, input.ObjectKey).Scan(&contentType); errors.Is(err, pgx.ErrNoRows) {
		http.Error(w, "clip upload reservation expired or not found", http.StatusBadRequest)
		return
	} else if err != nil {
		http.Error(w, "could not verify clip upload", http.StatusInternalServerError)
		return
	}
	if !strings.HasPrefix(contentType, input.MediaType+"/") {
		http.Error(w, "clip media type does not match uploaded file", http.StatusBadRequest)
		return
	}
	var used int
	if err := tx.QueryRow(r.Context(), `
		SELECT
			(SELECT COUNT(*) FROM profile_clips WHERE user_id = $1) +
			(SELECT COUNT(*) FROM media_upload_reservations
			 WHERE user_id = $1 AND upload_type = 'clip' AND expires_at > NOW()
			   AND object_key <> $2)
	`, userID, input.ObjectKey).Scan(&used); err != nil {
		http.Error(w, "could not check clip limit", http.StatusInternalServerError)
		return
	}
	if used >= 5 {
		writeQuotaError(w, http.StatusBadRequest, "CLIP_LIMIT_REACHED",
			"Maximum 5 profile clips allowed. Delete an existing clip before uploading a new one.", used+1, 5)
		return
	}
	if _, err := tx.Exec(r.Context(), `DELETE FROM media_upload_reservations WHERE object_key = $1`, input.ObjectKey); err != nil {
		http.Error(w, "could not confirm clip upload", http.StatusInternalServerError)
		return
	}
	var clipID string
	if err := tx.QueryRow(r.Context(), `
		INSERT INTO profile_clips(user_id, object_key, title, caption, media_type)
		VALUES($1, $2, $3, $4, $5) RETURNING id::TEXT
	`, userID, input.ObjectKey, strings.TrimSpace(input.Title), strings.TrimSpace(input.Caption), input.MediaType).Scan(&clipID); err != nil {
		http.Error(w, "could not save clip", http.StatusInternalServerError)
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		http.Error(w, "could not save clip", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]string{"id": clipID})
}

func (s *server) profileClips(ctx context.Context, userID string) ([]map[string]any, error) {
	rows, err := s.db.Query(ctx, `
		SELECT id::TEXT, object_key, title, caption, media_type, created_at
		FROM profile_clips WHERE user_id = $1 ORDER BY created_at DESC
	`, userID)
	if err != nil {
		return nil, fmt.Errorf("load profile clips: %w", err)
	}
	defer rows.Close()
	clips := []map[string]any{}
	for rows.Next() {
		var id, key, title, caption, mediaType string
		var createdAt time.Time
		if err := rows.Scan(&id, &key, &title, &caption, &mediaType, &createdAt); err != nil {
			return nil, fmt.Errorf("read profile clips: %w", err)
		}
		if s.storage == nil {
			return nil, fmt.Errorf("object storage is not configured")
		}
		url, err := s.storage.mediaURL(ctx, key)
		if err != nil {
			return nil, err
		}
		clips = append(clips, map[string]any{
			"id": id, "title": title, "caption": caption, "mediaType": mediaType,
			"url": url, "createdAt": createdAt,
		})
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read profile clips: %w", err)
	}
	return clips, nil
}

func validMediaID(value string) bool {
	if len(value) != 36 {
		return false
	}
	for index, character := range value {
		if index == 8 || index == 13 || index == 18 || index == 23 {
			if character != '-' {
				return false
			}
		} else if !((character >= '0' && character <= '9') ||
			(character >= 'a' && character <= 'f') || (character >= 'A' && character <= 'F')) {
			return false
		}
	}
	return true
}

func (s *server) deleteClip(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	id := r.PathValue("clipID")
	if !validMediaID(id) {
		http.Error(w, "invalid clip id", http.StatusBadRequest)
		return
	}
	userID := r.Context().Value(userIDKey{}).(string)
	var key string
	err := s.db.QueryRow(r.Context(), `
		SELECT object_key FROM profile_clips WHERE id = $1::UUID AND user_id = $2
	`, id, userID).Scan(&key)
	if errors.Is(err, pgx.ErrNoRows) {
		http.Error(w, "clip not found", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, "could not load clip", http.StatusInternalServerError)
		return
	}
	if s.storage == nil {
		http.Error(w, "object storage is not configured", http.StatusServiceUnavailable)
		return
	}
	if err := s.storage.deleteObject(r.Context(), key); err != nil {
		log.Printf("delete profile clip object: %v", err)
		http.Error(w, "could not delete clip media", http.StatusInternalServerError)
		return
	}
	if _, err := s.db.Exec(r.Context(), `
		DELETE FROM profile_clips WHERE id = $1::UUID AND user_id = $2
	`, id, userID); err != nil {
		http.Error(w, "could not delete clip record", http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) deletePost(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	id := r.PathValue("postID")
	if !validMediaID(id) {
		http.Error(w, "invalid post id", http.StatusBadRequest)
		return
	}
	userID := r.Context().Value(userIDKey{}).(string)
	rows, err := s.db.Query(r.Context(), `
		SELECT pm.object_key
		FROM posts p LEFT JOIN post_media pm ON pm.post_id = p.id
		WHERE p.id = $1::UUID AND p.author_id = $2
	`, id, userID)
	if err != nil {
		http.Error(w, "could not load post", http.StatusInternalServerError)
		return
	}
	var keys []string
	found := false
	for rows.Next() {
		found = true
		var key *string
		if err := rows.Scan(&key); err != nil {
			rows.Close()
			http.Error(w, "could not load post media", http.StatusInternalServerError)
			return
		}
		if key != nil {
			keys = append(keys, *key)
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		http.Error(w, "could not load post media", http.StatusInternalServerError)
		return
	}
	rows.Close()
	if !found {
		http.Error(w, "post not found", http.StatusNotFound)
		return
	}
	if len(keys) > 0 && s.storage == nil {
		http.Error(w, "object storage is not configured", http.StatusServiceUnavailable)
		return
	}
	for _, key := range keys {
		if err := s.storage.deleteObject(r.Context(), key); err != nil {
			log.Printf("delete post media object: %v", err)
			http.Error(w, "could not delete post media", http.StatusInternalServerError)
			return
		}
	}
	result, err := s.db.Exec(r.Context(), `DELETE FROM posts WHERE id = $1::UUID AND author_id = $2`, id, userID)
	if err != nil {
		http.Error(w, "could not delete post", http.StatusInternalServerError)
		return
	}
	if result.RowsAffected() == 0 {
		http.Error(w, "post not found", http.StatusNotFound)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
