package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/MicahParks/keyfunc/v2"
	"github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/joho/godotenv"
)

type server struct {
	db             *pgxpool.Pool
	jwks           *keyfunc.JWKS
	frontend       string
	clerkSecretKey string
	storage        *objectStorage
}

type playerProfile struct {
	FullName        string   `json:"fullName"`
	Nickname        string   `json:"nickname"`
	DateOfBirth     string   `json:"dateOfBirth"`
	PhoneNumber     string   `json:"phoneNumber"`
	GuardianName    string   `json:"guardianName"`
	GuardianPhone   string   `json:"guardianPhone"`
	GuardianConsent bool     `json:"guardianConsent"`
	AgeGroup        string   `json:"ageGroup"`
	Country         string   `json:"country"`
	City            string   `json:"city"`
	Gender          string   `json:"gender"`
	PrimaryPosition string   `json:"primaryPosition"`
	PositionDetail  string   `json:"positionDetail"`
	PlayerUUID      string   `json:"playerUuid,omitempty"`
	ClaimCode       string   `json:"claimCode,omitempty"`
	PreferredFoot   string   `json:"preferredFoot"`
	PlayingLevel    string   `json:"playingLevel"`
	YearsPlaying    string   `json:"yearsPlaying"`
	Bio             string   `json:"bio"`
	PlayingStyle    []string `json:"playingStyle"`
	Strengths       []string `json:"strengths"`
	Ambitions       string   `json:"ambitions"`
	Languages       []string `json:"languages"`
	AvatarKey       string   `json:"avatarKey"`
}

func loadDotEnv() error {
	for _, path := range []string{"backend/onboarding/.env", "onboarding/.env", ".env"} {
		_, err := os.Stat(path)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return fmt.Errorf("inspect environment file %s: %w", path, err)
		}
		if err := godotenv.Load(path); err != nil {
			return fmt.Errorf("load environment file %s: %w", path, err)
		}
		return nil
	}
	return nil
}

var allowedValues = map[string]map[string]bool{
	"ageGroup":        {"Under 15": true, "15-17": true, "18-21": true, "22+": true},
	"gender":          {"Male": true, "Female": true, "Prefer not to say": true},
	"primaryPosition": {"Forward": true, "Midfielder": true, "Defender": true, "Goalkeeper": true},
	"positionDetail": {
		"": true, "GK": true, "LB": true, "CB": true, "RB": true, "LWB": true, "RWB": true,
		"CDM": true, "CM": true, "CAM": true, "LM": true, "RM": true, "LW": true,
		"RW": true, "SS": true, "CF": true, "ST": true,
	},
	"preferredFoot": {"Left": true, "Right": true, "Both": true},
	"playingLevel":  {"Academy": true, "Amateur": true, "Semi-professional": true, "Professional": true},
	"yearsPlaying":  {"1": true, "2": true, "3": true, "4+": true},
}

func main() {
	if err := loadDotEnv(); err != nil {
		log.Fatal(err)
	}
	databaseURL := os.Getenv("DATABASE_URL")
	issuer := strings.TrimRight(os.Getenv("CLERK_ISSUER_URL"), "/")
	frontend := os.Getenv("FRONTEND_ORIGIN")
	clerkSecretKey := strings.TrimSpace(os.Getenv("CLERK_SECRET_KEY"))
	if databaseURL == "" || issuer == "" || frontend == "" || clerkSecretKey == "" {
		log.Fatal("DATABASE_URL, CLERK_ISSUER_URL, FRONTEND_ORIGIN, and CLERK_SECRET_KEY are required")
	}
	if _, err := url.ParseRequestURI(frontend); err != nil {
		log.Fatalf("invalid FRONTEND_ORIGIN: %v", err)
	}

	ctx := context.Background()
	dbConfig, err := pgxpool.ParseConfig(databaseURL)
	if err != nil {
		log.Fatalf("parse database configuration: %v", err)
	}
	dbConfig.ConnConfig.DefaultQueryExecMode = pgx.QueryExecModeExec
	db, err := pgxpool.NewWithConfig(ctx, dbConfig)
	if err != nil {
		log.Fatalf("create database pool: %v", err)
	}
	defer db.Close()
	if err := db.Ping(ctx); err != nil {
		log.Fatalf("connect to Neon: %v", err)
	}
	jwks, err := keyfunc.Get(issuer+"/.well-known/jwks.json", keyfunc.Options{})
	if err != nil {
		log.Fatalf("load Clerk JWKS: %v", err)
	}

	storage, err := newObjectStorage(ctx)
	if err != nil {
		log.Fatal(err)
	}
	s := &server{
		db:             db,
		jwks:           jwks,
		frontend:       frontend,
		clerkSecretKey: clerkSecretKey,
		storage:        storage,
	}
	mux := http.NewServeMux()
	mux.Handle("/api/auth/sync", s.withSecurity(s.requireAuth(http.HandlerFunc(s.syncAuthSession))))
	mux.Handle("/api/auth/session-state", s.withSecurity(s.requireAuth(http.HandlerFunc(s.getAuthSessionState))))
	mux.Handle("/api/player/profile", s.withSecurity(s.requireAuth(http.HandlerFunc(s.profile))))
	mux.Handle("/api/player/pre-registration/", s.withSecurity(http.HandlerFunc(s.lookupPreRegisteredPlayer)))
	mux.Handle("/api/player/roster-claims/lookup", s.withSecurity(s.requireAuth(http.HandlerFunc(s.lookupRosterClaim))))
	mux.Handle("/api/player/avatar", s.withSecurity(s.requireAuth(http.HandlerFunc(s.uploadAvatar))))
	mux.Handle("/api/media/presign", s.withSecurity(s.requireAuth(http.HandlerFunc(s.presignMedia))))
	mux.Handle("/api/clips", s.withSecurity(s.requireAuth(http.HandlerFunc(s.clips))))
	mux.Handle("/api/clips/{clipID}", s.withSecurity(s.requireAuth(http.HandlerFunc(s.deleteClip))))
	mux.Handle("/api/posts/media", s.withSecurity(s.requireAuth(http.HandlerFunc(s.uploadPostMedia))))
	mux.Handle("/api/posts/feed", s.withSecurity(s.requireAuth(http.HandlerFunc(s.postFeed))))
	mux.Handle("/api/posts/quota", s.withSecurity(s.requireAuth(http.HandlerFunc(s.postQuota))))
	mux.Handle("/api/posts/like/", s.withSecurity(s.requireAuth(http.HandlerFunc(s.toggleLike))))
	mux.Handle("/api/posts/comment/", s.withSecurity(s.requireAuth(http.HandlerFunc(s.comments))))
	mux.Handle("/api/posts", s.withSecurity(s.requireAuth(http.HandlerFunc(s.posts))))
	mux.Handle("/api/posts/{postID}", s.withSecurity(s.requireAuth(http.HandlerFunc(s.deletePost))))
	mux.Handle("/api/follows/", s.withSecurity(s.requireAuth(http.HandlerFunc(s.follow))))
	mux.Handle("/api/search", s.withSecurity(s.requireAuth(http.HandlerFunc(s.search))))
	mux.Handle("/api/teams", s.withSecurity(s.requireAuth(http.HandlerFunc(s.teams))))
	mux.Handle("/api/users/me", s.withSecurity(s.requireAuth(http.HandlerFunc(s.ensureElevenUser))))
	mux.Handle("/api/users/", s.withSecurity(s.requireAuth(http.HandlerFunc(s.userFollow))))
	mux.Handle("/api/player/", s.withSecurity(s.requireAuth(http.HandlerFunc(s.publicPlayer))))
	mux.Handle("/api/profile-views", s.withSecurity(s.requireAuth(http.HandlerFunc(s.profileViews))))
	mux.Handle("/api/profile-views/me", s.withSecurity(s.requireAuth(http.HandlerFunc(s.profileViewsMe))))
	mux.Handle("/api/stats/me", s.withSecurity(s.requireAuth(http.HandlerFunc(s.statsMe))))
	mux.Handle("/api/squads/search", s.withSecurity(s.requireAuth(http.HandlerFunc(s.squadSearch))))
	mux.Handle("/api/training", s.withSecurity(s.requireAuth(http.HandlerFunc(s.training))))
	mux.Handle("/api/training/rsvp/", s.withSecurity(s.requireAuth(http.HandlerFunc(s.trainingRSVP))))
	mux.Handle("/api/coach/trainings", s.withSecurity(s.requireAuth(http.HandlerFunc(s.coachTrainings))))
	mux.Handle("/api/coach/trainings/", s.withSecurity(s.requireAuth(http.HandlerFunc(s.coachTrainingDetail))))
	mux.Handle("/api/coach/squads/", s.withSecurity(s.requireAuth(http.HandlerFunc(s.coachSquadActions))))
	mux.Handle("/api/coach/offers", s.withSecurity(s.requireAuth(http.HandlerFunc(s.coachOffers))))
	mux.Handle("/api/coach/offers/", s.withSecurity(s.requireAuth(http.HandlerFunc(s.coachOfferDetail))))
	mux.Handle("/api/messages", s.withSecurity(s.requireAuth(http.HandlerFunc(s.messages))))
	mux.Handle("/api/messages/", s.withSecurity(s.requireAuth(http.HandlerFunc(s.messagesThread))))
	RegisterPlayerExtensions(mux, s.db, func(h http.HandlerFunc) http.HandlerFunc {
		return s.withSecurity(s.requireAuth(h)).ServeHTTP
	})
	mux.HandleFunc("/api/webhooks/clerk", s.clerkWebhook)
	mux.HandleFunc("/health", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})

	addr := os.Getenv("PORT")
	if addr == "" {
		addr = "8080"
	}
	log.Printf("player API listening on :%s", addr)
	log.Fatal(http.ListenAndServe(":"+addr, mux))
}

func (s *server) withSecurity(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" && !frontendOriginAllowed(origin, s.frontend) {
			http.Error(w, "origin not allowed", http.StatusForbidden)
			return
		}
		allowOrigin := s.frontend
		if origin != "" {
			allowOrigin = origin
		}
		w.Header().Set("Access-Control-Allow-Origin", allowOrigin)
		w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
		w.Header().Set("Access-Control-Expose-Headers", "X-Next-Cursor")
		w.Header().Set("Vary", "Origin")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func frontendOriginAllowed(origin, configuredOrigin string) bool {
	if origin == configuredOrigin {
		return true
	}

	requestURL, err := url.Parse(origin)
	if err != nil {
		return false
	}
	configuredURL, err := url.Parse(configuredOrigin)
	if err != nil {
		return false
	}
	isLoopback := func(host string) bool {
		return strings.EqualFold(host, "localhost") ||
			strings.EqualFold(host, "127.0.0.1") ||
			strings.EqualFold(host, "::1")
	}

	return requestURL.Scheme == configuredURL.Scheme &&
		requestURL.Port() == configuredURL.Port() &&
		requestURL.User == nil && configuredURL.User == nil &&
		(requestURL.Path == "" || requestURL.Path == "/") &&
		(configuredURL.Path == "" || configuredURL.Path == "/") &&
		isLoopback(requestURL.Hostname()) &&
		isLoopback(configuredURL.Hostname())
}

func (s *server) requireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		const prefix = "Bearer "
		header := r.Header.Get("Authorization")
		if !strings.HasPrefix(header, prefix) {
			http.Error(w, "authentication required", http.StatusUnauthorized)
			return
		}
		token, err := jwt.Parse(strings.TrimPrefix(header, prefix), s.jwks.Keyfunc,
			jwt.WithValidMethods([]string{"RS256"}),
			jwt.WithIssuer(strings.TrimRight(os.Getenv("CLERK_ISSUER_URL"), "/")),
			jwt.WithExpirationRequired(),
		)
		if err != nil || !token.Valid {
			http.Error(w, "invalid authentication token", http.StatusUnauthorized)
			return
		}
		subject, err := token.Claims.GetSubject()
		if err != nil || subject == "" || len(subject) > 128 {
			http.Error(w, "invalid token subject", http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), userIDKey{}, subject)))
	})
}

type userIDKey struct{}

type clerkEmailAddress struct {
	ID           string `json:"id"`
	EmailAddress string `json:"email_address"`
}

type clerkUser struct {
	ID                    string              `json:"id"`
	Username              string              `json:"username"`
	FirstName             string              `json:"first_name"`
	LastName              string              `json:"last_name"`
	ImageURL              string              `json:"image_url"`
	PrimaryEmailAddressID string              `json:"primary_email_address_id"`
	EmailAddresses        []clerkEmailAddress `json:"email_addresses"`
	UnsafeMetadata        map[string]any      `json:"unsafe_metadata"`
	PublicMetadata        map[string]any      `json:"public_metadata"`
}

type authSessionState struct {
	ClerkID    string `json:"clerk_id"`
	Email      string `json:"email"`
	Role       string `json:"role"`
	Onboarded  bool   `json:"onboarded"`
	RedirectTo string `json:"redirect_to"`
}

func normalizeAccountRole(value any) string {
	role, ok := value.(string)
	if !ok {
		return ""
	}
	switch strings.ToUpper(strings.TrimSpace(role)) {
	case "PLAYER":
		return "PLAYER"
	case "COACH":
		return "COACH"
	default:
		return ""
	}
}

func resolveNewAccountRole(user clerkUser, fallbackRole string) (string, error) {
	requestedRole := normalizeAccountRole(user.UnsafeMetadata["requestedRole"])
	if requestedRole == "" {
		requestedRole = normalizeAccountRole(fallbackRole)
	}
	publicRole := normalizeAccountRole(user.PublicMetadata["role"])
	if requestedRole != "" && publicRole != "" && requestedRole != publicRole {
		return "", fmt.Errorf("Clerk role metadata conflicts")
	}
	if requestedRole == "" {
		requestedRole = publicRole
	}
	if requestedRole == "" {
		return "", fmt.Errorf("new Clerk account has no requested role")
	}
	return requestedRole, nil
}

func fallbackUsername(clerkID string, attempt int) string {
	base := "elevn_" + strings.ToLower(strings.ReplaceAll(clerkID, "_", ""))
	suffix := ""
	if attempt > 0 {
		suffix = fmt.Sprintf("_%d", attempt)
	}
	maxBaseLength := 80 - len(suffix)
	if len(base) > maxBaseLength {
		base = base[:maxBaseLength]
	}
	return base + suffix
}

func roleRedirect(role string, onboarded bool) string {
	switch role {
	case "PLAYER":
		if onboarded {
			return "/feed"
		}
		return "/player"
	case "COACH":
		if onboarded {
			return "/coach/squad"
		}
		return "/coach/onboarding"
	default:
		return "/account"
	}
}

func (s *server) clerkUserByID(ctx context.Context, clerkID string) (clerkUser, error) {
	var user clerkUser
	endpoint := "https://api.clerk.com/v1/users/" + url.PathEscape(clerkID)
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return user, err
	}
	request.Header.Set("Authorization", "Bearer "+s.clerkSecretKey)
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return user, fmt.Errorf("request Clerk user: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return user, fmt.Errorf("Clerk user lookup returned HTTP %d", response.StatusCode)
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&user); err != nil {
		return user, fmt.Errorf("decode Clerk user: %w", err)
	}
	if user.ID != clerkID {
		return user, fmt.Errorf("Clerk returned a different user")
	}
	return user, nil
}

func (s *server) setClerkPublicMetadata(
	ctx context.Context,
	clerkID string,
	role string,
	onboarded bool,
) error {
	payload, err := json.Marshal(map[string]any{
		"public_metadata": map[string]any{
			"role":      role,
			"onboarded": onboarded,
		},
	})
	if err != nil {
		return err
	}
	endpoint := "https://api.clerk.com/v1/users/" + url.PathEscape(clerkID) + "/metadata"
	request, err := http.NewRequestWithContext(
		ctx, http.MethodPatch, endpoint, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	request.Header.Set("Authorization", "Bearer "+s.clerkSecretKey)
	request.Header.Set("Content-Type", "application/json")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return fmt.Errorf("update Clerk public metadata: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return fmt.Errorf("Clerk metadata update returned HTTP %d", response.StatusCode)
	}
	return nil
}

func normalizePreRegisteredPlayerUUID(value string) (string, error) {
	value = strings.ToUpper(strings.TrimSpace(value))
	if len(value) != 35 || !strings.HasPrefix(value, "ELE") {
		return "", fmt.Errorf("invalid pre-registered player ELE UUID")
	}
	for _, character := range value[3:] {
		if (character < '0' || character > '9') && (character < 'A' || character > 'F') {
			return "", fmt.Errorf("invalid pre-registered player ELE UUID")
		}
	}
	return value, nil
}

func (s *server) claimPreRegisteredPlayer(
	ctx context.Context,
	user clerkUser,
	playerUUID string,
) (string, bool, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return "", false, fmt.Errorf("begin player identity claim: %w", err)
	}
	defer tx.Rollback(ctx)

	email := ""
	for _, address := range user.EmailAddresses {
		if address.ID == user.PrimaryEmailAddressID {
			email = strings.TrimSpace(address.EmailAddress)
			break
		}
	}
	if email == "" && len(user.EmailAddresses) > 0 {
		email = strings.TrimSpace(user.EmailAddresses[0].EmailAddress)
	}

	var role string
	var onboarded bool
	err = tx.QueryRow(ctx, `
		UPDATE users
		SET clerk_id = $1,
			email = CASE
				WHEN NULLIF($2, '') IS NULL OR EXISTS (
					SELECT 1 FROM users other
					WHERE other.email = $2 AND other.clerk_id <> $1
				) THEN email
				ELSE $2
			END,
			avatar_url = CASE WHEN $3 <> '' THEN $3 ELSE avatar_url END,
			is_roster_placeholder = FALSE,
			updated_at = NOW()
		WHERE player_uuid = $4
		  AND role = 'PLAYER'
		  AND is_roster_placeholder = TRUE
		RETURNING role, onboarded
	`, user.ID, email, user.ImageURL, playerUUID).Scan(&role, &onboarded)
	if errors.Is(err, pgx.ErrNoRows) {
		var existingUUID string
		err = tx.QueryRow(ctx, `
			SELECT player_uuid, role, onboarded
			FROM users
			WHERE clerk_id = $1
		`, user.ID).Scan(&existingUUID, &role, &onboarded)
		if err == nil && strings.EqualFold(existingUUID, playerUUID) && role == "PLAYER" {
			return role, onboarded, nil
		}
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return "", false, fmt.Errorf("check existing player identity claim: %w", err)
		}
		return "", false, fmt.Errorf("ELE UUID is invalid or has already been claimed")
	}
	if err != nil {
		return "", false, fmt.Errorf("bind Clerk account to pre-registered player: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return "", false, fmt.Errorf("commit player identity claim: %w", err)
	}
	return role, onboarded, nil
}

func (s *server) syncClerkIdentity(ctx context.Context, user clerkUser) (authSessionState, error) {
	return s.syncClerkIdentityWithFallback(ctx, user, "", "")
}

func (s *server) syncClerkIdentityWithFallback(
	ctx context.Context,
	user clerkUser,
	fallbackRole string,
	fallbackPlayerUUID string,
) (authSessionState, error) {
	var state authSessionState
	if user.ID == "" {
		return state, fmt.Errorf("Clerk user ID is missing")
	}

	email := ""
	for _, address := range user.EmailAddresses {
		if address.ID == user.PrimaryEmailAddressID {
			email = strings.TrimSpace(address.EmailAddress)
			break
		}
	}
	if email == "" && len(user.EmailAddresses) > 0 {
		email = strings.TrimSpace(user.EmailAddresses[0].EmailAddress)
	}
	if email == "" {
		return state, fmt.Errorf("Clerk user has no email address")
	}

	var role string
	var onboarded bool
	err := s.db.QueryRow(ctx, `
		SELECT role, onboarded
		FROM users
		WHERE clerk_id = $1
	`, user.ID).Scan(&role, &onboarded)
	if errors.Is(err, pgx.ErrNoRows) {
		role, err = resolveNewAccountRole(user, fallbackRole)
		if err != nil {
			return state, err
		}

		preRegisteredUUID, _ := user.UnsafeMetadata["playerUuid"].(string)
		if strings.TrimSpace(preRegisteredUUID) == "" {
			preRegisteredUUID = fallbackPlayerUUID
		}
		if strings.TrimSpace(preRegisteredUUID) != "" {
			if role != "PLAYER" {
				return state, fmt.Errorf("only player accounts can claim a pre-registered player identity")
			}
			preRegisteredUUID, err = normalizePreRegisteredPlayerUUID(preRegisteredUUID)
			if err != nil {
				return state, err
			}
			role, onboarded, err = s.claimPreRegisteredPlayer(ctx, user, preRegisteredUUID)
			if err != nil {
				return state, err
			}
		} else {
			username := strings.TrimSpace(user.Username)
			if username == "" {
				username = fallbackUsername(user.ID, 0)
			} else if len(username) > 80 {
				username = username[:80]
			}
			insertEmail := email
			displayName := strings.TrimSpace(strings.Join([]string{user.FirstName, user.LastName}, " "))
			if displayName == "" {
				displayName = strings.Split(email, "@")[0]
			}
			created := false
			lastConflict := "player UUID"
			for attempt := 0; attempt < 12; attempt++ {
				var playerUUID any
				if role == "PLAYER" {
					var numberBytes [8]byte
					if _, err := rand.Read(numberBytes[:]); err != nil {
						return state, fmt.Errorf("generate player UUID: %w", err)
					}
					playerUUID = fmt.Sprintf("ELE%d", 30000+int(binary.LittleEndian.Uint64(numberBytes[:])%70000))
				}
				_, err = s.db.Exec(ctx, `
				INSERT INTO users (
					clerk_id, email, role, onboarded, player_uuid, username,
					display_name, avatar_url
				)
				VALUES ($1, NULLIF($2, ''), $3, FALSE, $4, $5, $6, NULLIF($7, ''))
				ON CONFLICT DO NOTHING
			`, user.ID, insertEmail, role, playerUUID, username, displayName, user.ImageURL)
				if err != nil {
					return state, fmt.Errorf("create Neon user: %w", err)
				}
				err = s.db.QueryRow(ctx, `
				SELECT role, onboarded
				FROM users
				WHERE clerk_id = $1
			`, user.ID).Scan(&role, &onboarded)
				if err == nil {
					created = true
					break
				}
				if !errors.Is(err, pgx.ErrNoRows) {
					return state, fmt.Errorf("load created Neon role: %w", err)
				}

				var conflict bool
				if insertEmail != "" {
					err = s.db.QueryRow(ctx, `
					SELECT EXISTS (
						SELECT 1 FROM users
						WHERE email = $1 AND clerk_id <> $2
					)
				`, insertEmail, user.ID).Scan(&conflict)
					if err != nil {
						return state, fmt.Errorf("check Neon email uniqueness: %w", err)
					}
					if conflict {
						insertEmail = ""
						lastConflict = "email"
						log.Printf("sync Clerk account: email already belongs to another Neon account; storing no email")
						continue
					}
				}

				err = s.db.QueryRow(ctx, `
				SELECT EXISTS (
					SELECT 1 FROM users
					WHERE username = $1 AND clerk_id <> $2
				)
			`, username, user.ID).Scan(&conflict)
				if err != nil {
					return state, fmt.Errorf("check Neon username uniqueness: %w", err)
				}
				if conflict {
					username = fallbackUsername(user.ID, attempt+1)
					lastConflict = "username"
					continue
				}
			}
			if !created {
				return state, fmt.Errorf(
					"could not create a unique Neon user record after retries (last conflict: %s)",
					lastConflict,
				)
			}
		}
	} else if err == nil {
		// Do not let mutable Clerk usernames or emails block sign-in when they
		// collide with legacy Neon records; account identity is the Clerk ID.
		_, err = s.db.Exec(ctx, `
			UPDATE users
			SET display_name = CASE
					WHEN NOT onboarded AND NOT pre_registered_name AND $2 <> '' THEN $2
					ELSE display_name
				END,
				avatar_url = CASE WHEN $3 <> '' THEN $3 ELSE avatar_url END,
				updated_at = NOW()
			WHERE clerk_id = $1
		`, user.ID,
			strings.TrimSpace(strings.Join([]string{user.FirstName, user.LastName}, " ")),
			user.ImageURL)
	}
	if err != nil {
		return state, fmt.Errorf("load synchronized Neon role: %w", err)
	}
	if role != "PLAYER" && role != "COACH" {
		return state, fmt.Errorf("Neon account role is invalid")
	}
	publicOnboarded, hasPublicOnboarded := user.PublicMetadata["onboarded"].(bool)
	if normalizeAccountRole(user.PublicMetadata["role"]) != role ||
		!hasPublicOnboarded || publicOnboarded != onboarded {
		if err := s.setClerkPublicMetadata(ctx, user.ID, role, onboarded); err != nil {
			return state, err
		}
	}
	state = authSessionState{
		ClerkID:    user.ID,
		Email:      email,
		Role:       role,
		Onboarded:  onboarded,
		RedirectTo: roleRedirect(role, onboarded),
	}
	return state, nil
}

func (s *server) syncAuthSession(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var input struct {
		RequestedRole string `json:"requestedRole"`
		PlayerUUID    string `json:"playerUuid"`
	}
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil && err != io.EOF {
		http.Error(w, "invalid account sync request", http.StatusBadRequest)
		return
	}
	var extra any
	if err := decoder.Decode(&extra); err != io.EOF {
		http.Error(w, "account sync request must contain one JSON object", http.StatusBadRequest)
		return
	}
	if strings.TrimSpace(input.RequestedRole) != "" &&
		normalizeAccountRole(input.RequestedRole) == "" {
		http.Error(w, "invalid requested account role", http.StatusBadRequest)
		return
	}
	playerUUID := ""
	if strings.TrimSpace(input.PlayerUUID) != "" {
		var err error
		playerUUID, err = normalizePreRegisteredPlayerUUID(input.PlayerUUID)
		if err != nil {
			http.Error(w, "invalid pre-registered player ELE UUID", http.StatusBadRequest)
			return
		}
	}
	clerkID := r.Context().Value(userIDKey{}).(string)
	user, err := s.clerkUserByID(r.Context(), clerkID)
	if err != nil {
		log.Printf("load Clerk user for auth sync: %v", err)
		http.Error(w, "Account setup could not be synchronized. Please try again.", http.StatusBadGateway)
		return
	}
	state, err := s.syncClerkIdentityWithFallback(
		r.Context(),
		user,
		input.RequestedRole,
		playerUUID,
	)
	if err != nil {
		log.Printf("sync Clerk account: %v", err)
		http.Error(w, "Account setup could not be synchronized. Please try again.", http.StatusServiceUnavailable)
		return
	}
	writeJSON(w, http.StatusOK, state)
}

func (s *server) getAuthSessionState(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	clerkID := r.Context().Value(userIDKey{}).(string)
	if _, err := s.db.Exec(r.Context(), `
		UPDATE users AS u
		SET onboarded = TRUE, updated_at = NOW()
		WHERE u.clerk_id = $1
		  AND u.role = 'PLAYER'
		  AND u.onboarded = FALSE
		  AND EXISTS (
			SELECT 1 FROM player_profiles AS p WHERE p.user_id = u.clerk_id
		  )
	`, clerkID); err != nil {
		log.Printf("reconcile player onboarding state: %v", err)
		http.Error(w, "Account state could not be loaded.", http.StatusInternalServerError)
		return
	}
	var state authSessionState
	err := s.db.QueryRow(r.Context(), `
		SELECT clerk_id, COALESCE(email, ''), role, onboarded
		FROM users
		WHERE clerk_id = $1
	`, clerkID).Scan(&state.ClerkID, &state.Email, &state.Role, &state.Onboarded)
	if errors.Is(err, pgx.ErrNoRows) {
		http.Error(w, "Account setup is still syncing. Please try again.", http.StatusConflict)
		return
	}
	if err != nil {
		log.Printf("load auth session state: %v", err)
		http.Error(w, "Account state could not be loaded.", http.StatusInternalServerError)
		return
	}
	state.RedirectTo = roleRedirect(state.Role, state.Onboarded)
	writeJSON(w, http.StatusOK, state)
}

func (s *server) profile(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		s.getProfile(w, r)
	case http.MethodPut:
		s.upsertProfile(w, r)
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func (s *server) getProfile(w http.ResponseWriter, r *http.Request) {
	userID, ok := r.Context().Value(userIDKey{}).(string)
	if !ok {
		http.Error(w, "authentication required", http.StatusUnauthorized)
		return
	}

	var profile playerProfile
	err := s.db.QueryRow(r.Context(), `
		SELECT full_name, COALESCE(nickname, ''), COALESCE(date_of_birth::TEXT, ''),
			COALESCE(phone_number, ''), COALESCE(guardian_name, ''), COALESCE(guardian_phone, ''),
			guardian_consent, age_group, country, city, gender,
			primary_position, COALESCE(position_detail, ''), preferred_foot, playing_level, years_playing,
			COALESCE(bio, ''), playing_style, strengths, COALESCE(ambitions, ''),
			languages, COALESCE(avatar_key, '')
		FROM player_profiles
		WHERE user_id = $1
	`, userID).Scan(
		&profile.FullName, &profile.Nickname, &profile.DateOfBirth, &profile.PhoneNumber,
		&profile.GuardianName, &profile.GuardianPhone, &profile.GuardianConsent,
		&profile.AgeGroup, &profile.Country,
		&profile.City, &profile.Gender, &profile.PrimaryPosition, &profile.PositionDetail, &profile.PreferredFoot,
		&profile.PlayingLevel, &profile.YearsPlaying, &profile.Bio, &profile.PlayingStyle,
		&profile.Strengths, &profile.Ambitions, &profile.Languages, &profile.AvatarKey,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		http.Error(w, "profile not found", http.StatusNotFound)
		return
	}
	if err != nil {
		log.Printf("load player profile: %v", err)
		http.Error(w, "profile could not be loaded", http.StatusInternalServerError)
		return
	}

	response := profileResponse{playerProfile: profile}
	if profile.AvatarKey != "" && s.storage != nil {
		response.AvatarURL, err = s.storage.avatarURL(r.Context(), profile.AvatarKey)
		if err != nil {
			log.Printf("create player avatar URL: %v", err)
			http.Error(w, "profile avatar could not be loaded", http.StatusInternalServerError)
			return
		}
	}
	writeJSON(w, http.StatusOK, response)
}

type profileResponse struct {
	playerProfile
	AvatarURL string `json:"avatarUrl"`
}

func (s *server) lookupPreRegisteredPlayer(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	rawUUID := strings.TrimPrefix(r.URL.Path, "/api/player/pre-registration/")
	playerUUID, err := normalizePreRegisteredPlayerUUID(rawUUID)
	if err != nil {
		http.Error(w, "Enter a valid ELE UUID.", http.StatusBadRequest)
		return
	}

	var displayName, position, squadName string
	err = s.db.QueryRow(r.Context(), `
		SELECT u.display_name, COALESCE(u.position, ''), s.name
		FROM users u
		JOIN squad_memberships sm ON sm.user_id = u.id
		JOIN squads s ON s.id = sm.squad_id
		WHERE u.player_uuid = $1
		  AND u.role = 'PLAYER'
		  AND u.is_roster_placeholder = TRUE
		  AND sm.status = 'ACTIVE'
		  AND sm.role IN ('PLAYER', 'CAPTAIN')
		ORDER BY sm.joined_at
		LIMIT 1
	`, playerUUID).Scan(&displayName, &position, &squadName)
	if errors.Is(err, pgx.ErrNoRows) {
		http.Error(w, "No unclaimed player was found with that ELE UUID.", http.StatusNotFound)
		return
	}
	if err != nil {
		log.Printf("look up pre-registered player: %v", err)
		http.Error(w, "Player identity could not be checked.", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{
		"playerUuid":  playerUUID,
		"displayName": displayName,
		"position":    position,
		"squadName":   squadName,
	})
}

func (s *server) lookupRosterClaim(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var input struct {
		ClaimCode string `json:"claimCode"`
	}
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil {
		http.Error(w, "invalid claim code request", http.StatusBadRequest)
		return
	}
	var extra any
	if decoder.Decode(&extra) != io.EOF {
		http.Error(w, "request body must contain one JSON object", http.StatusBadRequest)
		return
	}
	claimCode := strings.TrimSpace(input.ClaimCode)
	if len(claimCode) < 20 || len(claimCode) > 100 {
		http.Error(w, "enter a valid player claim code", http.StatusBadRequest)
		return
	}
	clerkID, ok := r.Context().Value(userIDKey{}).(string)
	if !ok {
		http.Error(w, "authentication required", http.StatusUnauthorized)
		return
	}

	var role string
	var onboarded bool
	err := s.db.QueryRow(r.Context(), `
		SELECT role, onboarded FROM users WHERE clerk_id = $1
	`, clerkID).Scan(&role, &onboarded)
	if errors.Is(err, pgx.ErrNoRows) {
		http.Error(w, "account setup is still syncing", http.StatusConflict)
		return
	}
	if err != nil {
		log.Printf("verify player claim account: %v", err)
		http.Error(w, "player claim could not be checked", http.StatusInternalServerError)
		return
	}
	if role != "PLAYER" {
		http.Error(w, "only player accounts can use a player claim code", http.StatusForbidden)
		return
	}
	if onboarded {
		http.Error(w, "player onboarding is already complete", http.StatusConflict)
		return
	}

	var claim struct {
		FullName        string `json:"fullName"`
		PrimaryPosition string `json:"primaryPosition"`
		PositionDetail  string `json:"positionDetail"`
		SquadID         string `json:"squadId"`
		SquadName       string `json:"squadName"`
		SquadCode       string `json:"squadCode"`
	}
	err = s.db.QueryRow(r.Context(), `
		SELECT c.display_name, c.primary_position, c.position_detail,
		       c.squad_id::text, s.name, s.squad_code
		FROM squad_roster_claims c
		JOIN squads s ON s.id = c.squad_id
		WHERE c.claim_code_hash = $1
		  AND c.status = 'PENDING'
		  AND c.expires_at > NOW()
	`, rosterClaimCodeHash(claimCode)).Scan(
		&claim.FullName, &claim.PrimaryPosition, &claim.PositionDetail,
		&claim.SquadID, &claim.SquadName, &claim.SquadCode,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		http.Error(w, "player claim code is invalid, expired, or already used", http.StatusNotFound)
		return
	}
	if err != nil {
		log.Printf("lookup player roster claim: %v", err)
		http.Error(w, "player claim could not be checked", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, claim)
}

func rosterClaimCodeHash(code string) string {
	hash := sha256.Sum256([]byte(strings.TrimSpace(code)))
	return hex.EncodeToString(hash[:])
}

func transferPreRegisteredPlayerData(
	ctx context.Context,
	tx pgx.Tx,
	accountID string,
	placeholderID string,
) error {
	updates := []struct {
		name  string
		query string
	}{
		{name: "squad membership", query: `UPDATE squad_memberships SET user_id = $1 WHERE user_id = $2`},
		{name: "match statistics", query: `UPDATE player_match_ratings SET player_id = $1, user_id = $1 WHERE player_id = $2`},
		{name: "career history", query: `UPDATE career_history SET player_id = $1 WHERE player_id = $2`},
		{name: "transfer offers", query: `UPDATE squad_transfer_offers SET player_id = $1 WHERE player_id = $2`},
	}
	for _, update := range updates {
		if _, err := tx.Exec(ctx, update.query, accountID, placeholderID); err != nil {
			return fmt.Errorf("transfer %s: %w", update.name, err)
		}
	}

	if _, err := tx.Exec(ctx, `
		UPDATE training_attendance AS account_attendance
		SET player_rsvp = CASE
				WHEN account_attendance.player_rsvp IN ('NO_RESPONSE', 'NOT_RESPONDED')
				 AND placeholder_attendance.player_rsvp NOT IN ('NO_RESPONSE', 'NOT_RESPONDED')
				THEN placeholder_attendance.player_rsvp
				ELSE account_attendance.player_rsvp
			END,
			player_reason = COALESCE(account_attendance.player_reason, placeholder_attendance.player_reason),
			rsvp_updated_at = GREATEST(
				account_attendance.rsvp_updated_at,
				placeholder_attendance.rsvp_updated_at
			),
			coach_status = CASE
				WHEN account_attendance.coach_status = 'UNVERIFIED'
				THEN placeholder_attendance.coach_status
				ELSE account_attendance.coach_status
			END,
			verified_by_coach_id = CASE
				WHEN account_attendance.coach_status = 'UNVERIFIED'
				THEN placeholder_attendance.verified_by_coach_id
				ELSE account_attendance.verified_by_coach_id
			END,
			verified_at = GREATEST(
				account_attendance.verified_at,
				placeholder_attendance.verified_at
			)
		FROM training_attendance AS placeholder_attendance
		WHERE account_attendance.user_id = $1
		  AND placeholder_attendance.user_id = $2
		  AND account_attendance.session_id = placeholder_attendance.session_id
	`, accountID, placeholderID); err != nil {
		return fmt.Errorf("merge training attendance: %w", err)
	}
	if _, err := tx.Exec(ctx, `
		DELETE FROM training_attendance AS placeholder_attendance
		USING training_attendance AS account_attendance
		WHERE placeholder_attendance.user_id = $2
		  AND account_attendance.user_id = $1
		  AND account_attendance.session_id = placeholder_attendance.session_id
	`, accountID, placeholderID); err != nil {
		return fmt.Errorf("remove duplicate training attendance: %w", err)
	}
	if _, err := tx.Exec(ctx, `
		UPDATE training_attendance SET user_id = $1 WHERE user_id = $2
	`, accountID, placeholderID); err != nil {
		return fmt.Errorf("transfer training attendance: %w", err)
	}

	if _, err := tx.Exec(ctx, `
		DELETE FROM squad_invites AS placeholder_invite
		USING squad_invites AS account_invite
		WHERE placeholder_invite.player_user_id = $2
		  AND account_invite.player_user_id = $1
		  AND placeholder_invite.squad_id = account_invite.squad_id
		  AND placeholder_invite.status = 'PENDING'
		  AND account_invite.status = 'PENDING'
	`, accountID, placeholderID); err != nil {
		return fmt.Errorf("remove duplicate pending squad invites: %w", err)
	}
	if _, err := tx.Exec(ctx, `
		UPDATE squad_invites SET player_user_id = $1 WHERE player_user_id = $2
	`, accountID, placeholderID); err != nil {
		return fmt.Errorf("transfer squad invites: %w", err)
	}
	return nil
}

func decodePlayerProfile(body io.Reader) (playerProfile, error) {
	var profile playerProfile
	decoder := json.NewDecoder(body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&profile); err != nil {
		return profile, fmt.Errorf("decode profile JSON: %w", err)
	}
	var extra any
	if err := decoder.Decode(&extra); err != io.EOF {
		if err == nil {
			return profile, errors.New("request body must contain one JSON object")
		}
		return profile, fmt.Errorf("decode trailing profile data: %w", err)
	}
	return profile, nil
}

func (s *server) upsertProfile(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
	profile, err := decodePlayerProfile(r.Body)
	if err != nil {
		var maxBytesErr *http.MaxBytesError
		if errors.As(err, &maxBytesErr) {
			http.Error(w, "profile request exceeds the 16 KB limit", http.StatusRequestEntityTooLarge)
			return
		}
		http.Error(w, "invalid profile request: "+err.Error(), http.StatusBadRequest)
		return
	}
	profile.ClaimCode = strings.TrimSpace(profile.ClaimCode)
	profile.PlayerUUID = strings.TrimSpace(profile.PlayerUUID)
	if profile.PlayerUUID != "" {
		normalizedPlayerUUID, normalizeErr := normalizePreRegisteredPlayerUUID(profile.PlayerUUID)
		if normalizeErr != nil {
			http.Error(w, "enter a valid coach-issued ELE UUID", http.StatusUnprocessableEntity)
			return
		}
		profile.PlayerUUID = normalizedPlayerUUID
	}
	if profile.PlayerUUID != "" && profile.ClaimCode != "" {
		http.Error(w, "use either a coach-issued ELE UUID or a squad claim code, not both", http.StatusUnprocessableEntity)
		return
	}
	if err := validateProfile(profile); err != nil {
		http.Error(w, err.Error(), http.StatusUnprocessableEntity)
		return
	}

	userID, ok := r.Context().Value(userIDKey{}).(string)
	if !ok {
		http.Error(w, "authentication required", http.StatusUnauthorized)
		return
	}
	tx, err := s.db.Begin(r.Context())
	if err != nil {
		log.Printf("begin player onboarding transaction: %v", err)
		http.Error(w, "profile could not be saved", http.StatusInternalServerError)
		return
	}
	defer tx.Rollback(r.Context())

	var internalUserID string
	var role string
	var onboarded bool
	var currentPlayerUUID *string
	var currentIsPlaceholder bool
	err = tx.QueryRow(r.Context(), `
		SELECT id::text, role, onboarded, player_uuid, is_roster_placeholder
		FROM users WHERE clerk_id = $1 FOR UPDATE
	`, userID).Scan(&internalUserID, &role, &onboarded, &currentPlayerUUID, &currentIsPlaceholder)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && role != "PLAYER") {
		http.Error(w, "Only player accounts can create a player profile", http.StatusForbidden)
		return
	}
	if err != nil {
		log.Printf("verify player onboarding role: %v", err)
		http.Error(w, "profile could not be saved", http.StatusInternalServerError)
		return
	}

	if profile.PlayerUUID != "" {
		alreadyClaimed := !currentIsPlaceholder &&
			currentPlayerUUID != nil &&
			strings.EqualFold(*currentPlayerUUID, profile.PlayerUUID)
		if !alreadyClaimed {
			if onboarded {
				http.Error(w, "player onboarding is already complete", http.StatusConflict)
				return
			}

			var placeholderID string
			err = tx.QueryRow(r.Context(), `
				SELECT id::text
				FROM users
				WHERE player_uuid = $1
				  AND role = 'PLAYER'
				  AND is_roster_placeholder = TRUE
				FOR UPDATE
			`, profile.PlayerUUID).Scan(&placeholderID)
			if errors.Is(err, pgx.ErrNoRows) {
				http.Error(w, "coach-issued ELE UUID is invalid or already claimed", http.StatusConflict)
				return
			}
			if err != nil {
				log.Printf("load pre-registered player during onboarding: %v", err)
				http.Error(w, "player identity could not be linked", http.StatusInternalServerError)
				return
			}

			var hasActiveMembership bool
			err = tx.QueryRow(r.Context(), `
				SELECT EXISTS (
					SELECT 1 FROM squad_memberships
					WHERE user_id = $1::uuid AND status = 'ACTIVE'
				)
			`, internalUserID).Scan(&hasActiveMembership)
			if err != nil {
				log.Printf("check current player squad membership: %v", err)
				http.Error(w, "player identity could not be linked", http.StatusInternalServerError)
				return
			}
			if hasActiveMembership {
				http.Error(w, "account already has an active squad membership", http.StatusConflict)
				return
			}

			if err := transferPreRegisteredPlayerData(r.Context(), tx, internalUserID, placeholderID); err != nil {
				log.Printf("transfer coach-created player data: %v", err)
				http.Error(w, "player squad and statistics could not be linked", http.StatusConflict)
				return
			}
			tag, err := tx.Exec(r.Context(), `
				DELETE FROM users WHERE id = $1::uuid AND is_roster_placeholder = TRUE
			`, placeholderID)
			if err != nil {
				log.Printf("remove claimed player placeholder: %v", err)
				http.Error(w, "player identity could not be linked", http.StatusConflict)
				return
			}
			if tag.RowsAffected() != 1 {
				http.Error(w, "coach-issued ELE UUID is invalid or already claimed", http.StatusConflict)
				return
			}
			if _, err := tx.Exec(r.Context(), `
				UPDATE users
				SET player_uuid = $2, updated_at = NOW()
				WHERE id = $1::uuid AND clerk_id = $3 AND role = 'PLAYER'
			`, internalUserID, profile.PlayerUUID, userID); err != nil {
				log.Printf("assign coach-issued player UUID: %v", err)
				http.Error(w, "player identity could not be linked", http.StatusConflict)
				return
			}
		}
	}

	claimID := ""
	claimSquadID := ""
	claimMembershipType := ""
	claimAlreadyUsedByPlayer := false
	if profile.ClaimCode != "" {
		var claimStatus string
		var claimedByUserID string
		var claimIsUnexpired bool
		err = tx.QueryRow(r.Context(), `
			SELECT id::text, squad_id::text, membership_type, status,
			       COALESCE(claimed_by_user_id::text, ''), expires_at > NOW()
			FROM squad_roster_claims
			WHERE claim_code_hash = $1
			FOR UPDATE
		`, rosterClaimCodeHash(profile.ClaimCode)).Scan(
			&claimID, &claimSquadID, &claimMembershipType, &claimStatus,
			&claimedByUserID, &claimIsUnexpired,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			http.Error(w, "player claim code is invalid or has expired", http.StatusConflict)
			return
		}
		if err != nil {
			log.Printf("load player roster claim: %v", err)
			http.Error(w, "profile could not be saved", http.StatusInternalServerError)
			return
		}
		claimAlreadyUsedByPlayer = claimStatus == "CLAIMED" && claimedByUserID == internalUserID
		if !claimAlreadyUsedByPlayer && (claimStatus != "PENDING" || !claimIsUnexpired) {
			http.Error(w, "player claim code is invalid, expired, or already used", http.StatusConflict)
			return
		}
		if onboarded && !claimAlreadyUsedByPlayer {
			http.Error(w, "player onboarding is already complete", http.StatusConflict)
			return
		}
		if !claimAlreadyUsedByPlayer {
			var hasActiveMembership bool
			err = tx.QueryRow(r.Context(), `
				SELECT EXISTS (
					SELECT 1 FROM squad_memberships
					WHERE user_id = $1::uuid
					  AND membership_type = $2
					  AND status = 'ACTIVE'
				)
			`, internalUserID, claimMembershipType).Scan(&hasActiveMembership)
			if err != nil {
				log.Printf("check existing player squad membership: %v", err)
				http.Error(w, "profile could not be saved", http.StatusInternalServerError)
				return
			}
			if hasActiveMembership {
				http.Error(w, "player already has an active squad in this membership category", http.StatusConflict)
				return
			}
		}
	}

	_, err = tx.Exec(r.Context(), `
		INSERT INTO player_profiles
			(user_id, full_name, nickname, age_group, country, city, gender, primary_position, position_detail,
			 preferred_foot, playing_level, years_playing, bio, playing_style, strengths, ambitions, languages, avatar_key,
			 date_of_birth, phone_number, guardian_name, guardian_phone, guardian_consent)
		VALUES ($1, $2, NULLIF($3, ''), $4, $5, $6, $7, $8, NULLIF($9, ''), $10, $11, $12, NULLIF($13, ''), $14, $15, NULLIF($16, ''), $17, NULLIF($18, ''),
			NULLIF($19, '')::DATE, NULLIF($20, ''), NULLIF($21, ''), NULLIF($22, ''), $23)
		ON CONFLICT (user_id) DO UPDATE SET
			full_name = EXCLUDED.full_name, nickname = EXCLUDED.nickname, age_group = EXCLUDED.age_group,
			country = EXCLUDED.country, city = EXCLUDED.city, gender = EXCLUDED.gender,
			primary_position = EXCLUDED.primary_position, position_detail = EXCLUDED.position_detail,
			preferred_foot = EXCLUDED.preferred_foot,
			playing_level = EXCLUDED.playing_level, years_playing = EXCLUDED.years_playing,
			bio = EXCLUDED.bio, playing_style = EXCLUDED.playing_style, strengths = EXCLUDED.strengths,
			ambitions = EXCLUDED.ambitions, languages = EXCLUDED.languages, avatar_key = EXCLUDED.avatar_key,
			date_of_birth = EXCLUDED.date_of_birth,
			phone_number = EXCLUDED.phone_number,
			guardian_name = EXCLUDED.guardian_name, guardian_phone = EXCLUDED.guardian_phone,
			guardian_consent = EXCLUDED.guardian_consent, updated_at = NOW()
	`, userID, profile.FullName, profile.Nickname, profile.AgeGroup, profile.Country, profile.City,
		profile.Gender, profile.PrimaryPosition, profile.PositionDetail, profile.PreferredFoot, profile.PlayingLevel,
		profile.YearsPlaying, profile.Bio, profile.PlayingStyle, profile.Strengths, profile.Ambitions,
		profile.Languages, profile.AvatarKey, profile.DateOfBirth, profile.PhoneNumber,
		profile.GuardianName, profile.GuardianPhone, profile.GuardianConsent)
	if err != nil {
		log.Printf("save player profile: %v", err)
		http.Error(w, "profile could not be saved", http.StatusInternalServerError)
		return
	}
	position := profile.PositionDetail
	if position == "" {
		position = profile.PrimaryPosition
	}
	if _, err := tx.Exec(r.Context(), `
		UPDATE users
		SET onboarded = TRUE, display_name = $2, position = $3,
			pre_registered_name = FALSE, updated_at = NOW()
		WHERE clerk_id = $1 AND role = 'PLAYER'
	`, userID, profile.FullName, position); err != nil {
		log.Printf("mark player onboarding complete: %v", err)
		http.Error(w, "profile could not be saved", http.StatusInternalServerError)
		return
	}
	if profile.ClaimCode != "" && !claimAlreadyUsedByPlayer {
		if _, err := tx.Exec(r.Context(), `
			INSERT INTO squad_memberships (
				user_id, squad_id, role, membership_type, status, joined_at
			)
			VALUES ($1::uuid, $2::uuid, 'PLAYER', $3, 'ACTIVE', NOW())
		`, internalUserID, claimSquadID, claimMembershipType); err != nil {
			log.Printf("create claimed player squad membership: %v", err)
			http.Error(w, "player could not be added to the squad", http.StatusConflict)
			return
		}
		if _, err := tx.Exec(r.Context(), `
			UPDATE squad_roster_claims
			SET status = 'CLAIMED', claimed_by_user_id = $2::uuid, claimed_at = NOW()
			WHERE id = $1::uuid AND status = 'PENDING'
		`, claimID, internalUserID); err != nil {
			log.Printf("mark player roster claim as used: %v", err)
			http.Error(w, "player claim could not be completed", http.StatusInternalServerError)
			return
		}
	}
	if err := tx.Commit(r.Context()); err != nil {
		log.Printf("commit player onboarding: %v", err)
		http.Error(w, "profile could not be saved", http.StatusInternalServerError)
		return
	}
	if err := s.setClerkPublicMetadata(r.Context(), userID, "PLAYER", true); err != nil {
		log.Printf("sync player onboarding metadata: %v", err)
		http.Error(w, "Profile saved, but account status could not be synchronized. Please retry.", http.StatusBadGateway)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"message": "profile saved"})
}

func (s *server) uploadAvatar(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.storage == nil {
		http.Error(w, "object storage is not configured", http.StatusServiceUnavailable)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 5<<20)
	if err := r.ParseMultipartForm(5 << 20); err != nil {
		http.Error(w, "image must be 5 MB or smaller", http.StatusBadRequest)
		return
	}
	file, header, err := r.FormFile("avatar")
	if err != nil {
		http.Error(w, "avatar image is required", http.StatusBadRequest)
		return
	}
	defer file.Close()
	if header.Size > 5<<20 {
		http.Error(w, "image must be 5 MB or smaller", http.StatusRequestEntityTooLarge)
		return
	}
	body, contentType, err := imageContentType(file)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	userID, ok := r.Context().Value(userIDKey{}).(string)
	if !ok {
		http.Error(w, "authentication required", http.StatusUnauthorized)
		return
	}
	key, err := s.storage.uploadAvatar(r.Context(), userID, body, contentType)
	if err != nil {
		log.Printf("upload player avatar: %v", err)
		http.Error(w, "avatar could not be uploaded", http.StatusInternalServerError)
		return
	}
	url, err := s.storage.avatarURL(r.Context(), key)
	if err != nil {
		log.Printf("create player avatar URL: %v", err)
		http.Error(w, "avatar URL could not be created", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"key": key, "url": url})
}

func validateProfile(p playerProfile) error {
	if len(p.FullName) < 2 || len(p.FullName) > 80 || !utf8.ValidString(p.FullName) {
		return fmt.Errorf("fullName must be between 2 and 80 characters")
	}
	if len(p.PhoneNumber) > 30 {
		return fmt.Errorf("phoneNumber is too long")
	}
	if p.DateOfBirth != "" {
		dob, err := time.Parse("2006-01-02", p.DateOfBirth)
		if err != nil {
			return fmt.Errorf("dateOfBirth must use YYYY-MM-DD")
		}
		if dob.After(time.Now()) {
			return fmt.Errorf("dateOfBirth cannot be in the future")
		}
		adultAt := time.Date(dob.Year()+18, dob.Month(), dob.Day(), 0, 0, 0, 0, time.UTC)
		if time.Now().Before(adultAt) && (!p.GuardianConsent || len(p.GuardianName) < 2 || len(p.GuardianPhone) < 7) {
			return fmt.Errorf("guardian consent and guardian details are required for users under 18")
		}
	}
	if len(p.City) < 1 || len(p.City) > 80 || !utf8.ValidString(p.City) {
		return fmt.Errorf("city must be between 1 and 80 characters")
	}
	for field, value := range map[string]string{"ageGroup": p.AgeGroup, "gender": p.Gender, "primaryPosition": p.PrimaryPosition, "positionDetail": p.PositionDetail, "preferredFoot": p.PreferredFoot, "playingLevel": p.PlayingLevel, "yearsPlaying": p.YearsPlaying} {
		if !allowedValues[field][value] {
			return fmt.Errorf("invalid %s", field)
		}
	}
	if len(p.ClaimCode) > 100 {
		return fmt.Errorf("claimCode is too long")
	}
	if len(p.Nickname) > 40 || len(p.Country) > 60 || len(p.Bio) > 200 || len(p.Ambitions) > 320 {
		return fmt.Errorf("one or more profile fields are too long")
	}
	if len(p.PlayingStyle) > 6 || len(p.Strengths) > 6 || len(p.Languages) > 10 {
		return fmt.Errorf("too many profile options")
	}
	return nil
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func init() {
	// Keep the default HTTP server from accepting slow, unbounded connections.
	http.DefaultClient.Timeout = 10 * time.Second
}

type postMediaInput struct {
	Key             string `json:"key"`
	MediaType       string `json:"mediaType"`
	DurationSeconds int    `json:"durationSeconds"`
}

type createPostInput struct {
	Caption    string           `json:"caption"`
	Visibility string           `json:"visibility"`
	PostType   string           `json:"postType"`
	Media      []postMediaInput `json:"media"`
}

func (s *server) posts(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 32<<10)
	var input createPostInput
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil || decoder.Decode(&struct{}{}) != io.EOF {
		http.Error(w, "invalid post", http.StatusBadRequest)
		return
	}
	if len(input.Caption) > 1000 || len(input.Media) > 10 {
		http.Error(w, "caption or media limit exceeded", http.StatusUnprocessableEntity)
		return
	}
	if input.Visibility != "public" && input.Visibility != "followers" {
		input.Visibility = "public"
	}
	if input.PostType != "CLIP" {
		input.PostType = "STANDARD"
	}
	userID := r.Context().Value(userIDKey{}).(string)
	keys := make([]string, 0, len(input.Media))
	for _, media := range input.Media {
		if media.MediaType != "image" && media.MediaType != "video" {
			http.Error(w, "invalid media type", http.StatusBadRequest)
			return
		}
		if media.MediaType == "video" && (media.DurationSeconds < 0 || media.DurationSeconds > 300) {
			http.Error(w, "videos must be five minutes or shorter", http.StatusBadRequest)
			return
		}
		if len(media.Key) == 0 || len(media.Key) > 500 || !strings.HasPrefix(media.Key, "posts/"+userID+"/") {
			http.Error(w, "invalid media key", http.StatusBadRequest)
			return
		}
		if s.storage == nil {
			http.Error(w, "object storage is not configured", http.StatusServiceUnavailable)
			return
		}
		if err := s.storage.objectExists(r.Context(), media.Key); err != nil {
			http.Error(w, "uploaded media could not be found", http.StatusBadRequest)
			return
		}
		keys = append(keys, media.Key)
	}
	tx, err := s.db.Begin(r.Context())
	if err != nil {
		http.Error(w, "could not create post", http.StatusInternalServerError)
		return
	}
	defer tx.Rollback(r.Context())
	if err := lockMediaQuota(r.Context(), tx, userID); err != nil {
		http.Error(w, "could not check daily post limit", http.StatusInternalServerError)
		return
	}
	for _, media := range input.Media {
		var contentType string
		err := tx.QueryRow(r.Context(), `
			SELECT content_type FROM media_upload_reservations
			WHERE user_id = $1 AND upload_type = 'post' AND object_key = $2 AND expires_at > NOW()
		`, userID, media.Key).Scan(&contentType)
		if err == nil && !strings.HasPrefix(contentType, media.MediaType+"/") {
			http.Error(w, "post media type does not match uploaded file", http.StatusBadRequest)
			return
		}
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			http.Error(w, "could not verify media upload", http.StatusInternalServerError)
			return
		}
	}
	var postCount, reservationCount int
	if err := tx.QueryRow(r.Context(), `
		SELECT COUNT(*) FROM posts
		WHERE author_id = $1 AND created_at > NOW() - INTERVAL '24 hours'
	`, userID).Scan(&postCount); err != nil {
		http.Error(w, "could not check daily post limit", http.StatusInternalServerError)
		return
	}
	if err := tx.QueryRow(r.Context(), `
		SELECT COUNT(*) FROM media_upload_reservations
		WHERE user_id = $1 AND upload_type = 'post' AND expires_at > NOW()
		  AND NOT (object_key = ANY($2::TEXT[]))
	`, userID, keys).Scan(&reservationCount); err != nil {
		http.Error(w, "could not check daily post limit", http.StatusInternalServerError)
		return
	}
	if postCount+reservationCount >= 3 {
		writeQuotaError(w, http.StatusTooManyRequests, "DAILY_POST_LIMIT_REACHED",
			"You can only create 3 posts every 24 hours.", postCount+reservationCount, 3)
		return
	}
	var postID string
	if err := tx.QueryRow(r.Context(), `
		INSERT INTO posts(author_id, caption, visibility, post_type, created_at, expires_at)
		VALUES($1, NULLIF($2, ''), $3, $4, NOW(), NOW() + INTERVAL '24 hours')
		RETURNING id::TEXT
	`, userID, input.Caption, input.Visibility, input.PostType).Scan(&postID); err != nil {
		http.Error(w, "could not create post", http.StatusInternalServerError)
		return
	}
	for index, media := range input.Media {
		if _, err := tx.Exec(r.Context(), `
			INSERT INTO post_media(post_id, media_type, object_key, duration_seconds, sort_order)
			VALUES($1::UUID, $2, $3, NULLIF($4, 0), $5)
		`, postID, media.MediaType, media.Key, media.DurationSeconds, index); err != nil {
			http.Error(w, "could not save post media", http.StatusInternalServerError)
			return
		}
	}
	if len(keys) > 0 {
		if _, err := tx.Exec(r.Context(), `
			DELETE FROM media_upload_reservations
			WHERE user_id = $1 AND upload_type = 'post' AND object_key = ANY($2::TEXT[])
		`, userID, keys); err != nil {
			http.Error(w, "could not confirm media upload", http.StatusInternalServerError)
			return
		}
	}
	if err := tx.Commit(r.Context()); err != nil {
		http.Error(w, "could not publish post", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]string{"id": postID})
}

func (s *server) uploadPostMedia(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost || s.storage == nil {
		http.Error(w, "post media upload unavailable", http.StatusServiceUnavailable)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 100<<20)
	if err := r.ParseMultipartForm(100 << 20); err != nil {
		http.Error(w, "media must be 100 MB or smaller", http.StatusBadRequest)
		return
	}
	file, header, err := r.FormFile("media")
	if err != nil {
		http.Error(w, "media file is required", http.StatusBadRequest)
		return
	}
	defer file.Close()
	if header.Size > 100<<20 {
		http.Error(w, "media must be 100 MB or smaller", http.StatusRequestEntityTooLarge)
		return
	}
	durationSeconds := 0
	fmt.Sscanf(r.FormValue("durationSeconds"), "%d", &durationSeconds)
	mediaType := r.FormValue("mediaType")
	if mediaType == "video" && durationSeconds > 300 {
		http.Error(w, "videos must be five minutes or shorter", http.StatusBadRequest)
		return
	}
	headerBytes := make([]byte, 512)
	count, readErr := file.Read(headerBytes)
	if readErr != nil && readErr != io.EOF {
		http.Error(w, "could not read media", http.StatusBadRequest)
		return
	}
	contentType := http.DetectContentType(headerBytes[:count])
	body := io.MultiReader(bytes.NewReader(headerBytes[:count]), file)
	if mediaType == "image" && !strings.HasPrefix(contentType, "image/") {
		http.Error(w, "invalid image", http.StatusBadRequest)
		return
	}
	if mediaType == "video" && contentType != "video/mp4" && contentType != "video/webm" {
		http.Error(w, "videos must be MP4 or WebM", http.StatusBadRequest)
		return
	}
	userID := r.Context().Value(userIDKey{}).(string)
	key, err := s.storage.uploadPostMedia(r.Context(), userID, body, contentType)
	if err != nil {
		http.Error(w, "media could not be uploaded", http.StatusInternalServerError)
		return
	}
	url, err := s.storage.mediaURL(r.Context(), key)
	if err != nil {
		http.Error(w, "media URL could not be created", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"key": key, "url": url, "mediaType": mediaType, "durationSeconds": durationSeconds})
}

func (s *server) postFeed(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	userID := r.Context().Value(userIDKey{}).(string)
	cursor := strings.TrimSpace(r.URL.Query().Get("cursor"))
	var cursorTime time.Time
	var cursorID string
	hasCursor := false
	if cursor != "" {
		parts := strings.SplitN(cursor, "|", 2)
		if len(parts) == 2 {
			if parsed, err := time.Parse(time.RFC3339Nano, parts[0]); err == nil && len(parts[1]) > 0 {
				cursorTime, cursorID, hasCursor = parsed, parts[1], true
			}
		}
	}
	query := `
		SELECT p.id::TEXT, p.author_id, pp.full_name, COALESCE(pp.nickname, ''),
			p.caption, p.visibility, p.created_at, p.post_type,
			COALESCE(u.player_uuid, p.author_id),
			(SELECT COUNT(*) FROM post_likes l WHERE l.post_id = p.id),
			EXISTS(SELECT 1 FROM post_likes l WHERE l.post_id = p.id AND l.user_id = $1),
			(SELECT COUNT(*) FROM post_comments c WHERE c.post_id = p.id)
		FROM posts p
		JOIN player_profiles pp ON pp.user_id = p.author_id
		LEFT JOIN users u ON u.clerk_id = p.author_id
		WHERE p.expires_at > NOW()
		  AND (p.visibility = 'public'
		   OR p.author_id = $1
		   OR EXISTS(SELECT 1 FROM follows f WHERE f.follower_id = $1 AND f.following_id = p.author_id))
	`
	args := []any{userID}
	if hasCursor {
		query += ` AND (p.created_at, p.id) < ($2::TIMESTAMPTZ, $3::UUID)`
		args = append(args, cursorTime, cursorID)
	}
	query += ` ORDER BY p.created_at DESC, p.id DESC LIMIT 20`
	rows, err := s.db.Query(r.Context(), query, args...)
	if err != nil {
		http.Error(w, "could not load feed", http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	feed := []map[string]any{}
	var nextCursor string
	for rows.Next() {
		var id, authorID, authorName, nickname, caption, visibility, postType, authorUuid string
		var created time.Time
		var likeCount, commentCount int
		var liked bool
		if err := rows.Scan(&id, &authorID, &authorName, &nickname, &caption, &visibility, &created, &postType, &authorUuid, &likeCount, &liked, &commentCount); err != nil {
			http.Error(w, "could not load feed", http.StatusInternalServerError)
			return
		}
		mediaRows, err := s.db.Query(r.Context(), `
			SELECT media_type, object_key, COALESCE(duration_seconds, 0), sort_order
			FROM post_media WHERE post_id = $1::UUID ORDER BY sort_order
		`, id)
		if err != nil {
			http.Error(w, "could not load post media", http.StatusInternalServerError)
			return
		}
		media := []map[string]any{}
		for mediaRows.Next() {
			var mediaType, key string
			var duration, sortOrder int
			if err := mediaRows.Scan(&mediaType, &key, &duration, &sortOrder); err != nil {
				mediaRows.Close()
				http.Error(w, "could not load post media", http.StatusInternalServerError)
				return
			}
			url := ""
			if s.storage == nil {
				mediaRows.Close()
				http.Error(w, "object storage is not configured", http.StatusServiceUnavailable)
				return
			}
			url, err = s.storage.mediaURL(r.Context(), key)
			if err != nil {
				mediaRows.Close()
				http.Error(w, "could not create post media URL", http.StatusInternalServerError)
				return
			}
			media = append(media, map[string]any{"type": mediaType, "url": url, "durationSeconds": duration, "sortOrder": sortOrder})
		}
		mediaRows.Close()
		feed = append(feed, map[string]any{
			"id": id, "authorId": authorID, "authorName": authorName, "nickname": nickname,
			"caption": caption, "visibility": visibility, "createdAt": created,
			"postType": postType, "likeCount": likeCount, "liked": liked, "commentCount": commentCount, "media": media,
			"authorUuid": authorUuid,
		})
		nextCursor = created.Format(time.RFC3339Nano) + "|" + id
	}
	if len(feed) == 20 {
		w.Header().Set("X-Next-Cursor", nextCursor)
	}
	writeJSON(w, http.StatusOK, feed)
}

func (s *server) toggleLike(w http.ResponseWriter, r *http.Request) {
	postID := strings.TrimPrefix(r.URL.Path, "/api/posts/like/")
	postID = strings.Trim(postID, "/")
	userID := r.Context().Value(userIDKey{}).(string)
	if r.Method == http.MethodPost {
		_, err := s.db.Exec(r.Context(), `INSERT INTO post_likes(post_id, user_id) VALUES($1::UUID, $2) ON CONFLICT DO NOTHING`, postID, userID)
		if err != nil {
			http.Error(w, "could not like post", http.StatusInternalServerError)
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"liked": true})
		return
	}
	if r.Method == http.MethodDelete {
		_, err := s.db.Exec(r.Context(), `DELETE FROM post_likes WHERE post_id=$1::UUID AND user_id=$2`, postID, userID)
		if err != nil {
			http.Error(w, "could not unlike post", http.StatusInternalServerError)
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"liked": false})
		return
	}
	http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
}

func (s *server) comments(w http.ResponseWriter, r *http.Request) {
	postID := strings.TrimPrefix(r.URL.Path, "/api/posts/comment/")
	postID = strings.Trim(postID, "/")
	userID := r.Context().Value(userIDKey{}).(string)
	if r.Method == http.MethodPost {
		r.Body = http.MaxBytesReader(w, r.Body, 4096)
		var input struct {
			Body string `json:"body"`
		}
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil || len(input.Body) < 1 || len(input.Body) > 500 {
			http.Error(w, "comment must be between 1 and 500 characters", http.StatusBadRequest)
			return
		}
		var id string
		err := s.db.QueryRow(r.Context(), `
			INSERT INTO post_comments(post_id, user_id, body) VALUES($1::UUID, $2, $3) RETURNING id::TEXT
		`, postID, userID, input.Body).Scan(&id)
		if err != nil {
			http.Error(w, "could not add comment", http.StatusInternalServerError)
			return
		}
		writeJSON(w, http.StatusCreated, map[string]string{"id": id})
		return
	}
	if r.Method == http.MethodGet {
		rows, err := s.db.Query(r.Context(), `
			SELECT c.id::TEXT, c.user_id, pp.full_name, c.body, c.created_at
			FROM post_comments c JOIN player_profiles pp ON pp.user_id=c.user_id
			WHERE c.post_id=$1::UUID ORDER BY c.created_at ASC
		`, postID)
		if err != nil {
			http.Error(w, "could not load comments", http.StatusInternalServerError)
			return
		}
		defer rows.Close()
		result := []map[string]any{}
		for rows.Next() {
			var id, authorID, authorName, body string
			var created time.Time
			if err := rows.Scan(&id, &authorID, &authorName, &body, &created); err != nil {
				http.Error(w, "could not load comments", http.StatusInternalServerError)
				return
			}
			result = append(result, map[string]any{"id": id, "authorId": authorID, "authorName": authorName, "body": body, "createdAt": created})
		}
		writeJSON(w, http.StatusOK, result)
		return
	}
	http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
}

func (s *server) follow(w http.ResponseWriter, r *http.Request) {
	followingID := strings.TrimPrefix(r.URL.Path, "/api/follows/")
	followingID = strings.Trim(followingID, "/")
	followerID := r.Context().Value(userIDKey{}).(string)
	if r.Method == http.MethodPost {
		_, err := s.db.Exec(r.Context(), `INSERT INTO follows(follower_id, following_id) VALUES($1,$2) ON CONFLICT DO NOTHING`, followerID, followingID)
		if err != nil {
			http.Error(w, "could not follow user", http.StatusInternalServerError)
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"following": true})
		return
	}
	if r.Method == http.MethodDelete {
		_, err := s.db.Exec(r.Context(), `DELETE FROM follows WHERE follower_id=$1 AND following_id=$2`, followerID, followingID)
		if err != nil {
			http.Error(w, "could not unfollow user", http.StatusInternalServerError)
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"following": false})
		return
	}
	http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
}

func (s *server) publicPlayer(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	playerUUID := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/player/"), "/")
	var userID, clerkID, displayName, username, position, avatarURL, statsPrivacy string
	var followersCount, followingCount int64
	err := s.db.QueryRow(r.Context(), `
		SELECT id::TEXT, clerk_id, display_name, username, COALESCE(position,''),
			COALESCE(avatar_url,''), stats_privacy, followers_count, following_count
		FROM users WHERE player_uuid=$1 AND is_roster_placeholder = FALSE
	`, playerUUID).Scan(&userID, &clerkID, &displayName, &username, &position, &avatarURL, &statsPrivacy, &followersCount, &followingCount)
	if errors.Is(err, pgx.ErrNoRows) {
		http.Error(w, "player not found", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, "player could not be loaded", http.StatusInternalServerError)
		return
	}
	clips, err := s.profileClips(r.Context(), clerkID)
	if err != nil {
		log.Printf("load player profile clips: %v", err)
		http.Error(w, "player clips could not be loaded", http.StatusInternalServerError)
		return
	}
	isOwner := r.Context().Value(userIDKey{}).(string) == clerkID
	if statsPrivacy != "EVERYONE" {
		writeJSON(w, http.StatusOK, map[string]any{
			"playerUuid": playerUUID, "displayName": displayName, "username": username,
			"position": position, "avatarUrl": avatarURL, "followersCount": followersCount,
			"followingCount": followingCount, "statsPrivacy": statsPrivacy, "statsVisible": false,
			"clips": clips, "isOwner": isOwner,
		})
		return
	}
	var matches, goals, assists int
	var rating *float64
	_ = s.db.QueryRow(r.Context(), `
		SELECT COALESCE(SUM(matches_played),0), COALESCE(SUM(goals),0),
			COALESCE(SUM(assists),0), AVG(rating)
		FROM player_match_ratings WHERE player_id=$1::UUID
	`, userID).Scan(&matches, &goals, &assists, &rating)
	writeJSON(w, http.StatusOK, map[string]any{
		"playerUuid": playerUUID, "displayName": displayName, "username": username,
		"position": position, "avatarUrl": avatarURL, "followersCount": followersCount,
		"followingCount": followingCount, "statsPrivacy": statsPrivacy, "statsVisible": true,
		"clips": clips, "isOwner": isOwner,
		"metrics": map[string]any{"matches": matches, "goals": goals, "assists": assists, "rating": rating},
	})
}

func (s *server) statsMe(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	clerkID := r.Context().Value(userIDKey{}).(string)
	var userID, playerUUID, username, displayName, position, avatarURL, statsPrivacy string
	var followersCount, followingCount int64
	var userRoleRow = s.db.QueryRow(r.Context(), `
		SELECT id::TEXT, player_uuid, username, display_name,
			COALESCE(position,''), COALESCE(avatar_url,''), stats_privacy,
			followers_count, following_count
		FROM users WHERE clerk_id=$1
	`, clerkID)
	if err := userRoleRow.Scan(&userID, &playerUUID, &username, &displayName, &position, &avatarURL, &statsPrivacy, &followersCount, &followingCount); err != nil {
		http.Error(w, "player not found", http.StatusNotFound)
		return
	}
	rows, err := s.db.Query(r.Context(), `
		SELECT sm.membership_type, s.squad_code, s.name, s.squad_category,
			sm.role, sm.is_top_eleven, sm.loan_end_date
		FROM squad_memberships sm
		JOIN squads s ON s.id=sm.squad_id
		WHERE sm.user_id=$1::UUID AND sm.status='ACTIVE'
		ORDER BY CASE sm.membership_type WHEN 'PRIMARY' THEN 1 WHEN 'LOAN' THEN 2 ELSE 3 END
	`, userID)
	if err != nil {
		http.Error(w, "could not load squads", http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	slots := map[string]any{}
	for rows.Next() {
		var membershipType, squadCode, squadName, category, role string
		var topEleven bool
		var loanEnd *time.Time
		if err := rows.Scan(&membershipType, &squadCode, &squadName, &category, &role, &topEleven, &loanEnd); err != nil {
			http.Error(w, "could not load squads", http.StatusInternalServerError)
			return
		}
		slots[membershipType] = map[string]any{
			"code": squadCode, "name": squadName, "category": category,
			"role": role, "topEleven": topEleven, "loanEndDate": loanEnd,
		}
	}
	metrics := map[string]any{"matches": 0, "goals": 0, "assists": 0, "rating": nil}
	var matches, goals, assists int
	var rating *float64
	_ = s.db.QueryRow(r.Context(), `
		SELECT COALESCE(SUM(matches_played),0), COALESCE(SUM(goals),0), COALESCE(SUM(assists),0),
			AVG(rating)
		FROM player_match_ratings WHERE player_id=$1::UUID
	`, userID).Scan(&matches, &goals, &assists, &rating)
	metrics = map[string]any{"matches": matches, "goals": goals, "assists": assists, "rating": rating}
	careerRows, err := s.db.Query(r.Context(), `
		SELECT ch.membership_type, COALESCE(s.name,''), COALESCE(ch.matches,0),
			COALESCE(ch.goals,0), COALESCE(ch.assists,0), ch.average_rating,
			ch.joined_at, ch.ended_at
		FROM career_history ch LEFT JOIN squads s ON s.id=ch.squad_id
		WHERE ch.player_id=$1::UUID ORDER BY ch.joined_at DESC
	`, userID)
	career := []map[string]any{}
	if err == nil {
		defer careerRows.Close()
		for careerRows.Next() {
			var membershipType, squadName string
			var matches, goals, assists int
			var averageRating *float64
			var joined time.Time
			var ended *time.Time
			if careerRows.Scan(&membershipType, &squadName, &matches, &goals, &assists, &averageRating, &joined, &ended) == nil {
				career = append(career, map[string]any{
					"membershipType": membershipType, "squadName": squadName,
					"matches": matches, "goals": goals, "assists": assists,
					"averageRating": averageRating, "joinedAt": joined, "endedAt": ended,
				})
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"playerUuid": playerUUID, "username": username, "displayName": displayName,
		"position": position, "avatarUrl": avatarURL, "statsPrivacy": statsPrivacy,
		"followersCount": followersCount, "followingCount": followingCount,
		"slots": slots, "metrics": metrics, "careerHistory": career,
	})
}

func (s *server) squadSearch(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(query) < 2 || len(query) > 80 {
		writeJSON(w, http.StatusOK, []any{})
		return
	}
	pattern := "%" + strings.ToLower(query) + "%"
	rows, err := s.db.Query(r.Context(), `
		SELECT squad_code, name, squad_category, COALESCE(region_state,'')
		FROM squads
		WHERE LOWER(name) LIKE $1 OR LOWER(squad_code) LIKE $1
		ORDER BY name LIMIT 30
	`, pattern)
	if err != nil {
		http.Error(w, "squad search failed", http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	result := []map[string]string{}
	for rows.Next() {
		var code, name, category, region string
		if err := rows.Scan(&code, &name, &category, &region); err != nil {
			http.Error(w, "squad search failed", http.StatusInternalServerError)
			return
		}
		result = append(result, map[string]string{"code": code, "name": name, "category": category, "region": region})
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *server) training(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	clerkID := r.Context().Value(userIDKey{}).(string)
	var userID string
	if err := s.db.QueryRow(r.Context(), `SELECT id::TEXT FROM users WHERE clerk_id=$1`, clerkID).Scan(&userID); err != nil {
		http.Error(w, "player not found", http.StatusNotFound)
		return
	}
	rows, err := s.db.Query(r.Context(), `
		SELECT ts.id::TEXT, ts.title, COALESCE(ts.location,''), ts.starts_at,
			COALESCE(ta.player_rsvp,'NOT_RESPONDED'), COALESCE(ta.player_reason,''),
			COALESCE(ta.coach_status,'UNVERIFIED'), COALESCE(s.name,'')
		FROM training_sessions ts
		JOIN squad_memberships sm ON sm.squad_id=ts.squad_id
			AND sm.user_id=$1::UUID AND sm.status='ACTIVE'
		JOIN squads s ON s.id=ts.squad_id
		LEFT JOIN training_attendance ta ON ta.session_id=ts.id AND ta.user_id=$1::UUID
		WHERE ts.starts_at >= NOW()-INTERVAL '30 days'
		ORDER BY ts.starts_at ASC LIMIT 50
	`, userID)
	if err != nil {
		http.Error(w, "could not load training", http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	result := []map[string]any{}
	for rows.Next() {
		var id, title, location, playerRSVP, reason, coachStatus, squadName string
		var starts time.Time
		if err := rows.Scan(&id, &title, &location, &starts, &playerRSVP, &reason, &coachStatus, &squadName); err != nil {
			http.Error(w, "could not load training", http.StatusInternalServerError)
			return
		}
		result = append(result, map[string]any{
			"id": id, "title": title, "location": location, "startsAt": starts,
			"playerRsvp": playerRSVP, "playerReason": reason,
			"coachStatus": coachStatus, "squadName": squadName,
		})
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *server) trainingRSVP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	sessionID := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/training/rsvp/"), "/")
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var input struct {
		RSVP   string `json:"rsvp"`
		Reason string `json:"reason"`
	}
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		http.Error(w, "invalid RSVP", http.StatusBadRequest)
		return
	}
	if input.RSVP != "ATTENDING" && input.RSVP != "RUNNING_LATE" && input.RSVP != "NOT_ATTENDING" {
		http.Error(w, "invalid RSVP", http.StatusBadRequest)
		return
	}
	if (input.RSVP == "RUNNING_LATE" || input.RSVP == "NOT_ATTENDING") && strings.TrimSpace(input.Reason) == "" {
		http.Error(w, "a reason is required", http.StatusBadRequest)
		return
	}
	clerkID := r.Context().Value(userIDKey{}).(string)
	var userID string
	if err := s.db.QueryRow(r.Context(), `SELECT id::TEXT FROM users WHERE clerk_id=$1`, clerkID).Scan(&userID); err != nil {
		http.Error(w, "player not found", http.StatusNotFound)
		return
	}
	_, err := s.db.Exec(r.Context(), `
		INSERT INTO training_attendance(session_id, user_id, player_rsvp, player_reason, rsvp_updated_at)
		VALUES($1::UUID,$2::UUID,$3,NULLIF($4,''),NOW())
		ON CONFLICT(session_id,user_id) DO UPDATE SET
			player_rsvp=EXCLUDED.player_rsvp,
			player_reason=EXCLUDED.player_reason,
			rsvp_updated_at=NOW(),
			coach_status='UNVERIFIED',
			verified_by_coach_id=NULL,
			verified_at=NULL
	`, sessionID, userID, input.RSVP, strings.TrimSpace(input.Reason))
	if err != nil {
		http.Error(w, "RSVP could not be saved", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"coachStatus": "UNVERIFIED", "playerRsvp": input.RSVP})
}

func (s *server) coachTrainings(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 8192)
	var input struct {
		SquadID  string `json:"squadId"`
		Title    string `json:"title"`
		Location string `json:"location"`
		StartsAt string `json:"startsAt"`
		EndsAt   string `json:"endsAt"`
	}
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		http.Error(w, "invalid training", http.StatusBadRequest)
		return
	}
	start, err := time.Parse(time.RFC3339, input.StartsAt)
	if err != nil || strings.TrimSpace(input.Title) == "" {
		http.Error(w, "title and valid startsAt are required", http.StatusBadRequest)
		return
	}
	var end *time.Time
	if input.EndsAt != "" {
		parsed, err := time.Parse(time.RFC3339, input.EndsAt)
		if err == nil {
			end = &parsed
		}
	}
	clerkID := r.Context().Value(userIDKey{}).(string)
	var coachID string
	if err := s.db.QueryRow(r.Context(), `SELECT id::TEXT FROM users WHERE clerk_id=$1`, clerkID).Scan(&coachID); err != nil {
		http.Error(w, "coach not found", http.StatusForbidden)
		return
	}
	var authorized bool
	if err := s.db.QueryRow(r.Context(), `
		SELECT EXISTS(
			SELECT 1 FROM squad_memberships sm
			WHERE sm.squad_id=$1::UUID AND sm.user_id=$2::UUID
				AND sm.status='ACTIVE' AND sm.role IN ('COACH','ASSISTANT_COACH')
		)
	`, input.SquadID, coachID).Scan(&authorized); err != nil || !authorized {
		http.Error(w, "coach role required", http.StatusForbidden)
		return
	}
	var id string
	err = s.db.QueryRow(r.Context(), `
		INSERT INTO training_sessions(squad_id,title,location,starts_at,ends_at)
		VALUES($1::UUID,$2,NULLIF($3,''),$4,$5)
		RETURNING id::TEXT
	`, input.SquadID, strings.TrimSpace(input.Title), strings.TrimSpace(input.Location), start, end).Scan(&id)
	if err != nil {
		http.Error(w, "training could not be created", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]string{"id": id})
}

func (s *server) messages(w http.ResponseWriter, r *http.Request) {
	clerkID := r.Context().Value(userIDKey{}).(string)
	var userID string
	if err := s.db.QueryRow(r.Context(), `SELECT id::TEXT FROM users WHERE clerk_id=$1`, clerkID).Scan(&userID); err != nil {
		http.Error(w, "player not found", http.StatusNotFound)
		return
	}
	switch r.Method {
	case http.MethodGet:
		rows, err := s.db.Query(r.Context(), `
			SELECT c.id::TEXT, c.kind,
				CASE
					WHEN c.kind = 'SQUAD_GROUP' THEN COALESCE(s.name, 'Squad Group')
					ELSE COALESCE((
						SELECT u.display_name
						FROM conversation_members cm2
						JOIN users u ON u.id = cm2.user_id
						WHERE cm2.conversation_id = c.id AND cm2.user_id <> $1::UUID
						LIMIT 1
					), 'Direct Message')
				END AS title,
				COALESCE((SELECT body FROM messages m WHERE m.conversation_id=c.id ORDER BY created_at DESC LIMIT 1),''),
				COALESCE((SELECT created_at::TEXT FROM messages m WHERE m.conversation_id=c.id ORDER BY created_at DESC LIMIT 1),'')
			FROM conversations c
			JOIN conversation_members cm ON cm.conversation_id=c.id AND cm.user_id=$1::UUID
			LEFT JOIN squads s ON s.id=c.squad_id
			ORDER BY COALESCE((SELECT created_at FROM messages m WHERE m.conversation_id=c.id ORDER BY created_at DESC LIMIT 1),c.created_at) DESC
			LIMIT 50
		`, userID)
		if err != nil {
			http.Error(w, "could not load conversations", http.StatusInternalServerError)
			return
		}
		defer rows.Close()
		result := []map[string]any{}
		for rows.Next() {
			var id, kind, title, preview, updated string
			if err := rows.Scan(&id, &kind, &title, &preview, &updated); err != nil {
				http.Error(w, "could not load conversations", http.StatusInternalServerError)
				return
			}
			result = append(result, map[string]any{"id": id, "kind": kind, "title": title, "preview": preview, "updatedAt": updated})
		}
		writeJSON(w, http.StatusOK, result)
	case http.MethodPost:
		r.Body = http.MaxBytesReader(w, r.Body, 4096)
		var input struct {
			ConversationID string `json:"conversationId"`
			PlayerUUID     string `json:"playerUuid"`
			Body           string `json:"body"`
		}
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
			http.Error(w, "invalid message", http.StatusBadRequest)
			return
		}
		body := strings.TrimSpace(input.Body)
		if len(body) < 1 || len(body) > 4000 {
			http.Error(w, "message must be between 1 and 4000 characters", http.StatusBadRequest)
			return
		}
		conversationID := input.ConversationID
		if conversationID == "" && input.PlayerUUID != "" {
			var targetID string
			if err := s.db.QueryRow(r.Context(), `
				SELECT id::TEXT FROM users
				WHERE player_uuid=$1 OR clerk_id=$1 OR id::TEXT=$1
				LIMIT 1
			`, input.PlayerUUID).Scan(&targetID); err != nil {
				http.Error(w, "player not found", http.StatusNotFound)
				return
			}
			// Reuse existing DIRECT conversation if one already exists
			err := s.db.QueryRow(r.Context(), `
				SELECT c.id::TEXT
				FROM conversations c
				JOIN conversation_members m1 ON m1.conversation_id=c.id AND m1.user_id=$1::UUID
				JOIN conversation_members m2 ON m2.conversation_id=c.id AND m2.user_id=$2::UUID
				WHERE c.kind='DIRECT'
				LIMIT 1
			`, userID, targetID).Scan(&conversationID)
			if err != nil {
				if err := s.db.QueryRow(r.Context(), `
					INSERT INTO conversations(kind) VALUES('DIRECT') RETURNING id::TEXT
				`).Scan(&conversationID); err != nil {
					http.Error(w, "conversation could not be created", http.StatusInternalServerError)
					return
				}
				if _, err := s.db.Exec(r.Context(), `
					INSERT INTO conversation_members(conversation_id,user_id)
					SELECT $1::UUID, id FROM users WHERE id=$2::UUID OR id=$3::UUID
					ON CONFLICT DO NOTHING
				`, conversationID, userID, targetID); err != nil {
					http.Error(w, "conversation could not be created", http.StatusInternalServerError)
					return
				}
			}
		}
		if conversationID == "" {
			http.Error(w, "conversationId or playerUuid is required", http.StatusBadRequest)
			return
		}
		var kind string
		var squadID *string
		if err := s.db.QueryRow(r.Context(), `SELECT kind, squad_id::TEXT FROM conversations WHERE id=$1::UUID`, conversationID).Scan(&kind, &squadID); err != nil {
			http.Error(w, "conversation not found", http.StatusNotFound)
			return
		}
		var member bool
		if err := s.db.QueryRow(r.Context(), `SELECT EXISTS(SELECT 1 FROM conversation_members WHERE conversation_id=$1::UUID AND user_id=$2::UUID)`, conversationID, userID).Scan(&member); err != nil || !member {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		if kind == "SQUAD_GROUP" {
			if squadID == nil {
				http.Error(w, "squad group invalid", http.StatusForbidden)
				return
			}
			var role string
			if err := s.db.QueryRow(r.Context(), `SELECT role FROM squad_memberships WHERE squad_id=$1::UUID AND user_id=$2::UUID AND status='ACTIVE'`, *squadID, userID).Scan(&role); err != nil ||
				(role != "COACH" && role != "ASSISTANT_COACH" && role != "CAPTAIN") {
				http.Error(w, "only coaches, assistant coaches, and captains can post in squad groups", http.StatusForbidden)
				return
			}
		}
		var messageID string
		if err := s.db.QueryRow(r.Context(), `
			INSERT INTO messages(conversation_id,sender_id,body) VALUES($1::UUID,$2::UUID,$3)
			RETURNING id::TEXT
		`, conversationID, userID, body).Scan(&messageID); err != nil {
			http.Error(w, "message could not be sent", http.StatusInternalServerError)
			return
		}
		writeJSON(w, http.StatusCreated, map[string]string{"id": messageID, "conversationId": conversationID})
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func (s *server) messagesThread(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	conversationID := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/messages/"), "/")
	clerkID := r.Context().Value(userIDKey{}).(string)
	var userID string
	if err := s.db.QueryRow(r.Context(), `SELECT id::TEXT FROM users WHERE clerk_id=$1`, clerkID).Scan(&userID); err != nil {
		http.Error(w, "player not found", http.StatusNotFound)
		return
	}
	var member bool
	if err := s.db.QueryRow(r.Context(), `SELECT EXISTS(SELECT 1 FROM conversation_members WHERE conversation_id=$1::UUID AND user_id=$2::UUID)`, conversationID, userID).Scan(&member); err != nil || !member {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	cursor := r.URL.Query().Get("cursor")
	query := `
		SELECT m.id::TEXT, m.sender_id::TEXT, u.player_uuid, u.display_name, m.body, m.created_at
		FROM messages m JOIN users u ON u.id=m.sender_id
		WHERE m.conversation_id=$1::UUID
	`
	args := []any{conversationID}
	if cursor != "" {
		query += ` AND m.created_at < $2::TIMESTAMPTZ`
		if parsed, err := time.Parse(time.RFC3339Nano, cursor); err == nil {
			args = append(args, parsed)
		} else {
			args = append(args, time.Now())
		}
	}
	query += ` ORDER BY m.created_at DESC LIMIT 30`
	rows, err := s.db.Query(r.Context(), query, args...)
	if err != nil {
		http.Error(w, "could not load messages", http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	result := []map[string]any{}
	for rows.Next() {
		var id, senderID, playerUUID, displayName, body string
		var created time.Time
		if err := rows.Scan(&id, &senderID, &playerUUID, &displayName, &body, &created); err != nil {
			http.Error(w, "could not load messages", http.StatusInternalServerError)
			return
		}
		result = append(result, map[string]any{"id": id, "senderId": senderID, "playerUuid": playerUUID, "displayName": displayName, "body": body, "createdAt": created})
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *server) coachTrainingDetail(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/coach/trainings/"), "/"), "/")
	if len(parts) < 2 {
		http.Error(w, "invalid coach training route", http.StatusBadRequest)
		return
	}
	sessionID := parts[0]
	if len(parts) >= 2 && parts[1] == "attendance" {
		if r.Method == http.MethodGet {
			rows, err := s.db.Query(r.Context(), `
				SELECT u.player_uuid, ta.player_rsvp, COALESCE(ta.player_reason,''),
					ta.rsvp_updated_at, ta.coach_status
				FROM training_attendance ta JOIN users u ON u.id=ta.user_id
				WHERE ta.session_id=$1::UUID ORDER BY ta.rsvp_updated_at DESC NULLS LAST
			`, sessionID)
			if err != nil {
				http.Error(w, "attendance could not be loaded", http.StatusInternalServerError)
				return
			}
			defer rows.Close()
			result := []map[string]any{}
			for rows.Next() {
				var playerUUID, rsvp, reason, coachStatus string
				var updated *time.Time
				if err := rows.Scan(&playerUUID, &rsvp, &reason, &updated, &coachStatus); err == nil {
					result = append(result, map[string]any{"player_uuid": playerUUID, "player_rsvp": rsvp, "player_reason": reason, "rsvp_updated_at": updated, "coach_status": coachStatus})
				}
			}
			writeJSON(w, http.StatusOK, result)
			return
		}
		if r.Method == http.MethodPatch && len(parts) == 4 {
			var input struct {
				CoachStatus string `json:"coachStatus"`
			}
			if err := json.NewDecoder(r.Body).Decode(&input); err != nil ||
				(input.CoachStatus != "VERIFIED_PRESENT" && input.CoachStatus != "VERIFIED_LATE" && input.CoachStatus != "VERIFIED_ABSENT") {
				http.Error(w, "invalid coach status", http.StatusBadRequest)
				return
			}
			clerkID := r.Context().Value(userIDKey{}).(string)
			var coachID string
			_ = s.db.QueryRow(r.Context(), `SELECT id::TEXT FROM users WHERE clerk_id=$1`, clerkID).Scan(&coachID)
			var userID string
			if err := s.db.QueryRow(r.Context(), `SELECT id::TEXT FROM users WHERE player_uuid=$1 OR id::TEXT=$1 LIMIT 1`, parts[3]).Scan(&userID); err != nil {
				http.Error(w, "player not found", http.StatusNotFound)
				return
			}
			_, err := s.db.Exec(r.Context(), `
				UPDATE training_attendance SET coach_status=$3, verified_by_coach_id=$4::UUID, verified_at=NOW()
				WHERE session_id=$1::UUID AND user_id=$2::UUID
			`, sessionID, userID, "VERIFIED_"+strings.TrimPrefix(input.CoachStatus, "VERIFIED_"), coachID)
			if err != nil {
				http.Error(w, "attendance could not be updated", http.StatusInternalServerError)
				return
			}
			writeJSON(w, http.StatusOK, map[string]string{"coachStatus": input.CoachStatus})
			return
		}
	}
	http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
}

func (s *server) coachSquadActions(w http.ResponseWriter, r *http.Request) {
	path := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/coach/squads/"), "/")
	parts := strings.Split(path, "/")
	if len(parts) != 2 {
		http.Error(w, "invalid squad action", http.StatusBadRequest)
		return
	}
	squadID := parts[0]
	action := parts[1]
	if r.Method == http.MethodPost && action == "ratings" {
		r.Body = http.MaxBytesReader(w, r.Body, 8192)
		var input struct {
			PlayerUUID string  `json:"playerUuid"`
			Matches    int     `json:"matches"`
			Goals      int     `json:"goals"`
			Assists    int     `json:"assists"`
			Rating     float64 `json:"rating"`
			CoachNotes string  `json:"coachNotes"`
		}
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
			http.Error(w, "invalid rating", http.StatusBadRequest)
			return
		}
		var playerID string
		if err := s.db.QueryRow(r.Context(), `SELECT id::TEXT FROM users WHERE player_uuid=$1`, input.PlayerUUID).Scan(&playerID); err != nil {
			http.Error(w, "player not found", http.StatusNotFound)
			return
		}
		var squadUUID string
		if err := s.db.QueryRow(r.Context(), `SELECT id::TEXT FROM squads WHERE id::TEXT=$1 OR squad_code=$1`, squadID).Scan(&squadUUID); err != nil {
			http.Error(w, "squad not found", http.StatusNotFound)
			return
		}
		_, err := s.db.Exec(r.Context(), `
			INSERT INTO player_match_ratings(player_id,squad_id,matches_played,goals,assists,rating,coach_notes,played_at)
			VALUES($1::UUID,$2::UUID,$3,$4,$5,$6,NULLIF($7,''),NOW())
		`, playerID, squadUUID, input.Matches, input.Goals, input.Assists, input.Rating, strings.TrimSpace(input.CoachNotes))
		if err != nil {
			http.Error(w, "rating could not be saved", http.StatusInternalServerError)
			return
		}
		writeJSON(w, http.StatusCreated, map[string]bool{"saved": true})
		return
	}
	if r.Method == http.MethodPatch && action == "top-eleven" {
		r.Body = http.MaxBytesReader(w, r.Body, 4096)
		var input struct {
			PlayerUUID string `json:"playerUuid"`
			TopEleven  bool   `json:"topEleven"`
		}
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
			http.Error(w, "invalid top-eleven request", http.StatusBadRequest)
			return
		}
		var squadUUID string
		_ = s.db.QueryRow(r.Context(), `SELECT id::TEXT FROM squads WHERE id::TEXT=$1 OR squad_code=$1`, squadID).Scan(&squadUUID)
		var playerID string
		_ = s.db.QueryRow(r.Context(), `SELECT id::TEXT FROM users WHERE player_uuid=$1`, input.PlayerUUID).Scan(&playerID)
		_, err := s.db.Exec(r.Context(), `UPDATE squad_memberships SET is_top_eleven=$3 WHERE squad_id=$1::UUID AND user_id=$2::UUID AND status='ACTIVE'`, squadUUID, playerID, input.TopEleven)
		if err != nil {
			http.Error(w, "top-eleven could not be updated", http.StatusInternalServerError)
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"saved": true})
		return
	}
	http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
}

func (s *server) coachOffers(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 8192)
	var input struct {
		PlayerUUID  string `json:"playerUuid"`
		FromSquadID string `json:"fromSquadId"`
		ToSquadID   string `json:"toSquadId"`
		OfferType   string `json:"offerType"`
		LoanEndDate string `json:"loanEndDate"`
	}
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		http.Error(w, "invalid offer", http.StatusBadRequest)
		return
	}
	if input.OfferType != "INVITE" && input.OfferType != "LOAN" && input.OfferType != "PERMANENT_TRANSFER" && input.OfferType != "UNIVERSITY_INVITE" {
		http.Error(w, "invalid offer type", http.StatusBadRequest)
		return
	}
	var playerID, toID string
	var fromID any
	if err := s.db.QueryRow(r.Context(), `SELECT id::TEXT FROM users WHERE player_uuid=$1`, input.PlayerUUID).Scan(&playerID); err != nil {
		http.Error(w, "player not found", http.StatusNotFound)
		return
	}
	if err := s.db.QueryRow(r.Context(), `SELECT id::TEXT FROM squads WHERE id::TEXT=$1 OR squad_code=$1`, input.ToSquadID).Scan(&toID); err != nil {
		http.Error(w, "destination squad not found", http.StatusNotFound)
		return
	}
	if input.FromSquadID != "" {
		if err := s.db.QueryRow(r.Context(), `SELECT id::TEXT FROM squads WHERE id::TEXT=$1 OR squad_code=$1`, input.FromSquadID).Scan(&fromID); err != nil {
			http.Error(w, "source squad not found", http.StatusNotFound)
			return
		}
	} else {
		fromID = nil
	}
	var loanEnd any
	if input.LoanEndDate != "" {
		if parsed, err := time.Parse("2006-01-02", input.LoanEndDate); err == nil {
			loanEnd = parsed
		}
	} else {
		loanEnd = nil
	}
	var id string
	err := s.db.QueryRow(r.Context(), `
		INSERT INTO squad_transfer_offers(player_id,from_squad_id,to_squad_id,offer_type,loan_end_date)
		VALUES($1::UUID,$2::UUID,$3::UUID,$4,$5)
		RETURNING id::TEXT
	`, playerID, fromID, toID, input.OfferType, loanEnd).Scan(&id)
	if err != nil {
		http.Error(w, "offer could not be created", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]string{"id": id})
}

func (s *server) coachOfferDetail(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPatch {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	offerID := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/coach/offers/"), "/")
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var input struct {
		ParentCoachStatus string `json:"parentCoachStatus"`
	}
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil ||
		(input.ParentCoachStatus != "APPROVED" && input.ParentCoachStatus != "DECLINED") {
		http.Error(w, "invalid parent approval status", http.StatusBadRequest)
		return
	}
	_, err := s.db.Exec(r.Context(), `UPDATE squad_transfer_offers SET parent_coach_status=$2 WHERE id=$1::UUID`, offerID, input.ParentCoachStatus)
	if err != nil {
		http.Error(w, "offer could not be updated", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"parentCoachStatus": input.ParentCoachStatus})
}

func (s *server) teams(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 8192)
	var input struct {
		Name    string `json:"name"`
		City    string `json:"city"`
		Country string `json:"country"`
	}
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil || decoder.Decode(&struct{}{}) != io.EOF {
		http.Error(w, "invalid team details", http.StatusBadRequest)
		return
	}
	input.Name = strings.TrimSpace(input.Name)
	input.City = strings.TrimSpace(input.City)
	input.Country = strings.TrimSpace(input.Country)
	if len(input.Name) < 2 || len(input.Name) > 80 || len(input.City) > 80 || len(input.Country) > 60 {
		http.Error(w, "team name and location are invalid", http.StatusUnprocessableEntity)
		return
	}
	userID := r.Context().Value(userIDKey{}).(string)
	var teamID string
	err := s.db.QueryRow(r.Context(), `
		INSERT INTO teams(owner_id, name, city, country)
		VALUES($1, $2, NULLIF($3, ''), NULLIF($4, ''))
		RETURNING id::TEXT
	`, userID, input.Name, input.City, input.Country).Scan(&teamID)
	if err != nil {
		http.Error(w, "team could not be created", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]string{"id": teamID, "name": input.Name})
}

func (s *server) userFollow(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, "/api/users/")
	parts := strings.Split(strings.Trim(path, "/"), "/")
	if len(parts) != 2 || parts[1] != "follow" {
		http.Error(w, "route not found", http.StatusNotFound)
		return
	}
	targetUUID := strings.TrimSpace(parts[0])
	clerkID := r.Context().Value(userIDKey{}).(string)
	var followerID, followingID string
	if err := s.db.QueryRow(r.Context(), `SELECT id::TEXT FROM users WHERE clerk_id=$1`, clerkID).Scan(&followerID); err != nil {
		http.Error(w, "current player not found", http.StatusNotFound)
		return
	}
	if err := s.db.QueryRow(r.Context(), `SELECT id::TEXT FROM users WHERE player_uuid=$1`, targetUUID).Scan(&followingID); err != nil {
		http.Error(w, "player not found", http.StatusNotFound)
		return
	}
	tx, err := s.db.Begin(r.Context())
	if err != nil {
		http.Error(w, "could not update follow", http.StatusInternalServerError)
		return
	}
	defer tx.Rollback(r.Context())
	switch r.Method {
	case http.MethodPost:
		tag, err := tx.Exec(r.Context(), `
			INSERT INTO user_follows(follower_id, following_id)
			VALUES($1::UUID,$2::UUID)
			ON CONFLICT DO NOTHING
		`, followerID, followingID)
		if err != nil {
			http.Error(w, "could not follow player", http.StatusInternalServerError)
			return
		}
		if tag.RowsAffected() > 0 {
			if _, err := tx.Exec(r.Context(), `UPDATE users SET following_count=following_count+1 WHERE id=$1::UUID`, followerID); err != nil {
				http.Error(w, "could not update follower count", http.StatusInternalServerError)
				return
			}
			if _, err := tx.Exec(r.Context(), `UPDATE users SET followers_count=followers_count+1 WHERE id=$1::UUID`, followingID); err != nil {
				http.Error(w, "could not update follower count", http.StatusInternalServerError)
				return
			}
		}
	case http.MethodDelete:
		tag, err := tx.Exec(r.Context(), `DELETE FROM user_follows WHERE follower_id=$1::UUID AND following_id=$2::UUID`, followerID, followingID)
		if err != nil {
			http.Error(w, "could not unfollow player", http.StatusInternalServerError)
			return
		}
		if tag.RowsAffected() > 0 {
			if _, err := tx.Exec(r.Context(), `UPDATE users SET following_count=GREATEST(following_count-1,0) WHERE id=$1::UUID`, followerID); err != nil {
				http.Error(w, "could not update follower count", http.StatusInternalServerError)
				return
			}
			if _, err := tx.Exec(r.Context(), `UPDATE users SET followers_count=GREATEST(followers_count-1,0) WHERE id=$1::UUID`, followingID); err != nil {
				http.Error(w, "could not update follower count", http.StatusInternalServerError)
				return
			}
		}
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		http.Error(w, "could not save follow", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *server) profileViews(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var input struct {
		PlayerUUID string `json:"playerUuid"`
	}
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil || strings.TrimSpace(input.PlayerUUID) == "" {
		http.Error(w, "playerUuid is required", http.StatusBadRequest)
		return
	}
	clerkID := r.Context().Value(userIDKey{}).(string)
	var viewerID, viewedID, privacy string
	if err := s.db.QueryRow(r.Context(), `SELECT id::TEXT FROM users WHERE clerk_id=$1`, clerkID).Scan(&viewerID); err != nil {
		http.Error(w, "current player not found", http.StatusNotFound)
		return
	}
	if err := s.db.QueryRow(r.Context(), `SELECT id::TEXT, stats_privacy FROM users WHERE player_uuid=$1`, input.PlayerUUID).Scan(&viewedID, &privacy); err != nil {
		http.Error(w, "player not found", http.StatusNotFound)
		return
	}
	if viewerID != viewedID {
		_, _ = s.db.Exec(r.Context(), `INSERT INTO profile_views(viewer_id, viewed_user_id) VALUES($1::UUID,$2::UUID)`, viewerID, viewedID)
	}
	writeJSON(w, http.StatusCreated, map[string]string{"playerUuid": input.PlayerUUID, "statsPrivacy": privacy})
}

func (s *server) profileViewsMe(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	clerkID := r.Context().Value(userIDKey{}).(string)
	rows, err := s.db.Query(r.Context(), `
		SELECT u.player_uuid, u.display_name, pv.created_at
		FROM profile_views pv
		JOIN users u ON u.id=pv.viewer_id
		JOIN users me ON me.id=pv.viewed_user_id
		WHERE me.clerk_id=$1
		ORDER BY pv.created_at DESC LIMIT 50
	`, clerkID)
	if err != nil {
		http.Error(w, "profile viewers could not be loaded", http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	result := []map[string]any{}
	for rows.Next() {
		var playerUUID, displayName string
		var viewedAt time.Time
		if err := rows.Scan(&playerUUID, &displayName, &viewedAt); err != nil {
			http.Error(w, "profile viewers could not be loaded", http.StatusInternalServerError)
			return
		}
		result = append(result, map[string]any{"playerUuid": playerUUID, "displayName": displayName, "viewedAt": viewedAt})
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *server) ensureElevenUser(w http.ResponseWriter, r *http.Request) {
	clerkID := r.Context().Value(userIDKey{}).(string)
	if r.Method == http.MethodPatch {
		r.Body = http.MaxBytesReader(w, r.Body, 8192)
		var input struct {
			Username     string `json:"username"`
			DisplayName  string `json:"displayName"`
			Position     string `json:"position"`
			AvatarURL    string `json:"avatarUrl"`
			DarkMode     *bool  `json:"darkMode"`
			StatsPrivacy string `json:"statsPrivacy"`
		}
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
			http.Error(w, "invalid settings", http.StatusBadRequest)
			return
		}
		input.Username = strings.TrimSpace(input.Username)
		input.DisplayName = strings.TrimSpace(input.DisplayName)
		if len(input.Username) < 3 || len(input.Username) > 80 || len(input.DisplayName) > 100 {
			http.Error(w, "invalid profile settings", http.StatusBadRequest)
			return
		}
		if input.StatsPrivacy != "EVERYONE" && input.StatsPrivacy != "SQUAD_ONLY" && input.StatsPrivacy != "FRIENDS_ONLY" {
			http.Error(w, "invalid stats privacy", http.StatusBadRequest)
			return
		}
		darkMode := true
		if input.DarkMode != nil {
			darkMode = *input.DarkMode
		}
		result, err := s.db.Exec(r.Context(), `
			UPDATE users SET username=$2, display_name=$3,
				position=NULLIF($4,''),
				avatar_url=CASE WHEN $5 <> '' THEN $5 ELSE avatar_url END,
				dark_mode=$6, stats_privacy=$7, updated_at=NOW()
			WHERE clerk_id=$1 AND role='PLAYER'
		`, clerkID, input.Username, input.DisplayName, strings.TrimSpace(input.Position), strings.TrimSpace(input.AvatarURL), darkMode, input.StatsPrivacy)
		if err != nil {
			http.Error(w, "settings could not be saved", http.StatusUnprocessableEntity)
			return
		}
		if result.RowsAffected() == 0 {
			http.Error(w, "Player account not found", http.StatusForbidden)
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"saved": true})
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var id, username, displayName, position, avatarURL, role string
	var playerUUID *string
	var onboarded bool
	var followersCount, followingCount int64
	var darkMode bool
	var statsPrivacy string
	err := s.db.QueryRow(r.Context(), `
		SELECT id::TEXT, player_uuid, username, display_name,
			COALESCE(position, ''), COALESCE(avatar_url, ''),
			followers_count, following_count, dark_mode, stats_privacy,
			role, onboarded
		FROM users WHERE clerk_id=$1
	`, clerkID).Scan(&id, &playerUUID, &username, &displayName, &position, &avatarURL,
		&followersCount, &followingCount, &darkMode, &statsPrivacy, &role, &onboarded)
	if errors.Is(err, pgx.ErrNoRows) {
		http.Error(w, "Account setup is still syncing. Please try again.", http.StatusConflict)
		return
	}
	if err != nil {
		http.Error(w, "Eleven profile could not be loaded", http.StatusInternalServerError)
		return
	}
	if role != "PLAYER" {
		http.Error(w, "This account does not have a player profile", http.StatusForbidden)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"id": id, "clerkId": clerkID, "playerUuid": playerUUID, "username": username,
		"displayName": displayName, "position": position, "avatarUrl": avatarURL,
		"followersCount": followersCount, "followingCount": followingCount,
		"darkMode": darkMode, "statsPrivacy": statsPrivacy,
		"role": role, "onboarded": onboarded,
	})
}

func (s *server) clerkWebhook(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	body, err := io.ReadAll(r.Body)
	if err != nil {
		http.Error(w, "invalid webhook body", http.StatusBadRequest)
		return
	}
	if !verifyClerkWebhook(r, body) {
		http.Error(w, "invalid webhook signature", http.StatusUnauthorized)
		return
	}
	var event struct {
		Type string    `json:"type"`
		Data clerkUser `json:"data"`
	}
	if err := json.Unmarshal(body, &event); err != nil {
		http.Error(w, "invalid webhook event", http.StatusBadRequest)
		return
	}
	switch event.Type {
	case "user.created", "user.updated":
		if _, err := s.syncClerkIdentity(r.Context(), event.Data); err != nil {
			log.Printf("sync Clerk user: %v", err)
			http.Error(w, "user could not be synchronized", http.StatusServiceUnavailable)
			return
		}
	case "user.deleted":
		_, _ = s.db.Exec(r.Context(), `DELETE FROM users WHERE clerk_id=$1`, event.Data.ID)
	}
	writeJSON(w, http.StatusOK, map[string]bool{"received": true})
}

func verifyClerkWebhook(r *http.Request, body []byte) bool {
	secret := strings.TrimSpace(os.Getenv("CLERK_WEBHOOK_SIGNING_SECRET"))
	if secret == "" {
		return false
	}
	if strings.HasPrefix(secret, "whsec_") {
		decoded, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(secret, "whsec_"))
		if err == nil {
			secretBytes := decoded
			return verifySvixSignature(r, body, secretBytes)
		}
	}
	return verifySvixSignature(r, body, []byte(secret))
}

func verifySvixSignature(r *http.Request, body, secret []byte) bool {
	id := r.Header.Get("svix-id")
	timestamp := r.Header.Get("svix-timestamp")
	signatureHeader := r.Header.Get("svix-signature")
	if id == "" || timestamp == "" || signatureHeader == "" {
		return false
	}
	mac := hmac.New(sha256.New, secret)
	_, _ = mac.Write([]byte(id + "." + timestamp + "."))
	_, _ = mac.Write(body)
	expected := base64.StdEncoding.EncodeToString(mac.Sum(nil))
	for _, signature := range strings.Fields(signatureHeader) {
		signature = strings.TrimPrefix(signature, "v1,")
		if hmac.Equal([]byte(signature), []byte(expected)) {
			return true
		}
	}
	return false
}

func (s *server) search(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(query) < 1 || len(query) > 80 {
		writeJSON(w, http.StatusOK, []any{})
		return
	}
	pattern := "%" + strings.ToLower(query) + "%"
	rows, err := s.db.Query(r.Context(), `
		SELECT 'player'::TEXT, user_id, full_name, COALESCE(nickname, ''), primary_position
		FROM player_profiles
		WHERE LOWER(full_name) LIKE $1 OR LOWER(COALESCE(nickname, '')) LIKE $1 OR LOWER(primary_position) LIKE $1
		UNION ALL
		SELECT 'team'::TEXT, id::TEXT, name, '', COALESCE(city, '')
		FROM teams
		WHERE LOWER(name) LIKE $1 OR LOWER(COALESCE(city, '')) LIKE $1
		LIMIT 50
	`, pattern)
	if err != nil {
		http.Error(w, "search failed", http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	result := []map[string]string{}
	for rows.Next() {
		var kind, id, name, nickname, detail string
		if err := rows.Scan(&kind, &id, &name, &nickname, &detail); err != nil {
			http.Error(w, "search failed", http.StatusInternalServerError)
			return
		}
		result = append(result, map[string]string{"kind": kind, "id": id, "name": name, "nickname": nickname, "detail": detail})
	}
	writeJSON(w, http.StatusOK, result)
}
