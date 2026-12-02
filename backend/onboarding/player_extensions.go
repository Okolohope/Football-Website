package main

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

type PlayerExtHandler struct {
	DB *pgxpool.Pool
}

// RegisterPlayerExtensions wires Player Invites, Two-Stage RSVP, Matches/Tournaments, and Shared Messaging.
// Pass your existing Clerk JWT middleware wrapper (withAuth) that puts the user's clerk_id in context.
func RegisterPlayerExtensions(
	mux *http.ServeMux,
	db *pgxpool.Pool,
	withAuth func(http.HandlerFunc) http.HandlerFunc,
) {
	h := &PlayerExtHandler{DB: db}

	// Squad Invites
	mux.HandleFunc("GET /api/player/invites", withAuth(h.ListInvites))
	mux.HandleFunc("PATCH /api/player/invites/{inviteId}", withAuth(h.RespondInvite))

	// Two-Stage Training Attendance (Player RSVP ONLY — never touches coach_status)
	mux.HandleFunc("GET /api/player/trainings", withAuth(h.ListTrainings))
	mux.HandleFunc("POST /api/player/trainings/{sessionId}/rsvp", withAuth(h.SubmitRSVP))

	// Player Friendly Matches, Tournaments & Opponent Rosters
	mux.HandleFunc("GET /api/player/matches/friendly", withAuth(h.ListFriendlyMatches))
	mux.HandleFunc("GET /api/player/tournaments", withAuth(h.ListTournaments))
	mux.HandleFunc("GET /api/player/tournaments/fixtures/{fixtureId}/rosters", withAuth(h.GetFixtureRosters))

	// Shared Messaging (Search-to-DM Fix + Role-Gated Squad Groups)
	mux.HandleFunc("GET /api/messages/search-users", withAuth(h.SearchMessageUsers))
	mux.HandleFunc("POST /api/messages/conversations/dm", withAuth(h.FindOrCreateDM))
	mux.HandleFunc("POST /api/messages/conversations/{conversationId}", withAuth(h.SendMessage))
}

func (h *PlayerExtHandler) resolveUserID(ctx context.Context, clerkID string) (string, error) {
	var userID string
	err := h.DB.QueryRow(ctx, `SELECT id::text FROM users WHERE clerk_id = $1`, clerkID).Scan(&userID)
	return userID, err
}

func writeJSONResp(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

// 1. List Pending Squad Invites
func (h *PlayerExtHandler) ListInvites(w http.ResponseWriter, r *http.Request) {
	clerkID := clerkIDFromContext(r.Context()) // replace with your existing context getter if named differently
	userID, err := h.resolveUserID(r.Context(), clerkID)
	if err != nil {
		writeJSONResp(w, http.StatusUnauthorized, map[string]string{"error": "user not synced"})
		return
	}

	rows, err := h.DB.Query(r.Context(), `
		SELECT si.id::text, si.squad_id::text, s.squad_code, s.name, COALESCE(s.logo_url, ''),
		       COALESCE(s.age_category, ''), si.membership_type, si.status, si.created_at
		FROM squad_invites si
		JOIN squads s ON s.id = si.squad_id
		WHERE si.player_user_id = $1::uuid AND si.status = 'PENDING'
		ORDER BY si.created_at DESC
	`, userID)
	if err != nil {
		writeJSONResp(w, http.StatusInternalServerError, map[string]string{"error": "failed to load invites"})
		return
	}
	defer rows.Close()

	type invite struct {
		ID             string    `json:"id"`
		SquadID        string    `json:"squadId"`
		SquadCode      string    `json:"squadCode"`
		SquadName      string    `json:"squadName"`
		LogoURL        string    `json:"logoUrl"`
		AgeCategory    string    `json:"ageCategory"`
		MembershipType string    `json:"membershipType"`
		Status         string    `json:"status"`
		CreatedAt      time.Time `json:"createdAt"`
	}
	items := []invite{}
	for rows.Next() {
		var it invite
		if err := rows.Scan(&it.ID, &it.SquadID, &it.SquadCode, &it.SquadName, &it.LogoURL, &it.AgeCategory, &it.MembershipType, &it.Status, &it.CreatedAt); err == nil {
			items = append(items, it)
		}
	}
	writeJSONResp(w, http.StatusOK, map[string]any{"items": items})
}

// 2. Accept or Decline Squad Invite (preserves career history)
func (h *PlayerExtHandler) RespondInvite(w http.ResponseWriter, r *http.Request) {
	clerkID := clerkIDFromContext(r.Context())
	userID, err := h.resolveUserID(r.Context(), clerkID)
	if err != nil {
		writeJSONResp(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	inviteID := r.PathValue("inviteId")

	var body struct {
		Status string `json:"status"` // ACCEPTED or DECLINED
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || (body.Status != "ACCEPTED" && body.Status != "DECLINED") {
		writeJSONResp(w, http.StatusBadRequest, map[string]string{"error": "status must be ACCEPTED or DECLINED"})
		return
	}

	tx, err := h.DB.Begin(r.Context())
	if err != nil {
		writeJSONResp(w, http.StatusInternalServerError, map[string]string{"error": "db error"})
		return
	}
	defer tx.Rollback(r.Context())

	var squadID, membershipType string
	err = tx.QueryRow(r.Context(), `
		UPDATE squad_invites
		SET status = $1
		WHERE id = $2::uuid AND player_user_id = $3::uuid AND status = 'PENDING'
		RETURNING squad_id::text, membership_type
	`, body.Status, inviteID, userID).Scan(&squadID, &membershipType)
	if err != nil {
		writeJSONResp(w, http.StatusNotFound, map[string]string{"error": "pending invite not found"})
		return
	}

	if body.Status == "ACCEPTED" {
		// End any previous active membership in the same slot (PRIMARY/LOAN/UNIVERSITY) without deleting history
		_, _ = tx.Exec(r.Context(), `
			UPDATE squad_memberships
			SET status = 'ENDED', ended_at = NOW()
			WHERE user_id = $1::uuid AND membership_type = $2 AND status = 'ACTIVE'
		`, userID, membershipType)

		_, err = tx.Exec(r.Context(), `
			INSERT INTO squad_memberships (user_id, squad_id, role, membership_type, status, joined_at)
			VALUES ($1::uuid, $2::uuid, 'PLAYER', $3, 'ACTIVE', NOW())
		`, userID, squadID, membershipType)
		if err != nil {
			writeJSONResp(w, http.StatusConflict, map[string]string{"error": "could not activate squad membership"})
			return
		}
	}

	if err := tx.Commit(r.Context()); err != nil {
		writeJSONResp(w, http.StatusInternalServerError, map[string]string{"error": "commit failed"})
		return
	}
	writeJSONResp(w, http.StatusOK, map[string]string{"status": body.Status, "squadId": squadID})
}

// 3. Player Trainings + Two-Stage RSVP
func (h *PlayerExtHandler) ListTrainings(w http.ResponseWriter, r *http.Request) {
	clerkID := clerkIDFromContext(r.Context())
	userID, err := h.resolveUserID(r.Context(), clerkID)
	if err != nil {
		writeJSONResp(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}

	rows, err := h.DB.Query(r.Context(), `
		SELECT ts.id::text, s.name, s.squad_code, ts.title, COALESCE(ts.drills_description, ''),
		       ts.scheduled_at, COALESCE(ts.location, ''),
		       COALESCE(ta.player_rsvp, 'NO_RESPONSE'), COALESCE(ta.player_reason, ''),
		       COALESCE(ta.coach_status, 'UNVERIFIED')
		FROM training_sessions ts
		JOIN squads s ON s.id = ts.squad_id
		JOIN squad_memberships sm ON sm.squad_id = ts.squad_id AND sm.user_id = $1::uuid AND sm.status = 'ACTIVE'
		LEFT JOIN training_attendance ta ON ta.session_id = ts.id AND ta.user_id = $1::uuid
		ORDER BY ts.scheduled_at DESC
		LIMIT 40
	`, userID)
	if err != nil {
		writeJSONResp(w, http.StatusInternalServerError, map[string]string{"error": "failed to load trainings"})
		return
	}
	defer rows.Close()

	type item struct {
		ID                string    `json:"id"`
		SquadName         string    `json:"squadName"`
		SquadCode         string    `json:"squadCode"`
		Title             string    `json:"title"`
		DrillsDescription string    `json:"drillsDescription"`
		ScheduledAt       time.Time `json:"scheduledAt"`
		Location          string    `json:"location"`
		PlayerRSVP        string    `json:"playerRsvp"`
		PlayerReason      string    `json:"playerReason"`
		CoachStatus       string    `json:"coachStatus"`
	}
	out := []item{}
	for rows.Next() {
		var it item
		if err := rows.Scan(&it.ID, &it.SquadName, &it.SquadCode, &it.Title, &it.DrillsDescription, &it.ScheduledAt, &it.Location, &it.PlayerRSVP, &it.PlayerReason, &it.CoachStatus); err == nil {
			out = append(out, it)
		}
	}
	writeJSONResp(w, http.StatusOK, map[string]any{"items": out})
}

func (h *PlayerExtHandler) SubmitRSVP(w http.ResponseWriter, r *http.Request) {
	clerkID := clerkIDFromContext(r.Context())
	userID, err := h.resolveUserID(r.Context(), clerkID)
	if err != nil {
		writeJSONResp(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	sessionID := r.PathValue("sessionId")

	var body struct {
		PlayerRSVP   string `json:"playerRsvp"`
		PlayerReason string `json:"playerReason"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeJSONResp(w, http.StatusBadRequest, map[string]string{"error": "invalid payload"})
		return
	}
	if body.PlayerRSVP != "ATTENDING" && body.PlayerRSVP != "LATE" && body.PlayerRSVP != "NOT_ATTENDING" {
		writeJSONResp(w, http.StatusBadRequest, map[string]string{"error": "invalid playerRsvp"})
		return
	}
	reason := strings.TrimSpace(body.PlayerReason)
	if (body.PlayerRSVP == "LATE" || body.PlayerRSVP == "NOT_ATTENDING") && reason == "" {
		writeJSONResp(w, http.StatusBadRequest, map[string]string{"error": "reason is required for LATE or NOT_ATTENDING"})
		return
	}

	// Strictly updates ONLY player_rsvp & player_reason; NEVER modifies coach_status
	_, err = h.DB.Exec(r.Context(), `
		INSERT INTO training_attendance (session_id, user_id, player_rsvp, player_reason, rsvp_updated_at)
		VALUES ($1::uuid, $2::uuid, $3, $4, NOW())
		ON CONFLICT (session_id, user_id) DO UPDATE
		SET player_rsvp = EXCLUDED.player_rsvp,
		    player_reason = EXCLUDED.player_reason,
		    rsvp_updated_at = NOW()
	`, sessionID, userID, body.PlayerRSVP, reason)
	if err != nil {
		writeJSONResp(w, http.StatusInternalServerError, map[string]string{"error": "failed to save RSVP"})
		return
	}
	writeJSONResp(w, http.StatusOK, map[string]string{"playerRsvp": body.PlayerRSVP, "playerReason": reason})
}

// 4. Player Friendly Matches & Tournaments + Opponent Rosters
func (h *PlayerExtHandler) ListFriendlyMatches(w http.ResponseWriter, r *http.Request) {
	clerkID := clerkIDFromContext(r.Context())
	userID, err := h.resolveUserID(r.Context(), clerkID)
	if err != nil {
		writeJSONResp(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}

	rows, err := h.DB.Query(r.Context(), `
		SELECT fm.id::text, hs.name, COALESCE(aws.name, fm.opponent_name),
		       fm.kickoff_at, fm.venue, fm.home_score, fm.away_score, fm.status
		FROM friendly_matches fm
		JOIN squads hs ON hs.id = fm.home_squad_id
		LEFT JOIN squads aws ON aws.id = fm.away_squad_id
		JOIN squad_memberships sm
		  ON (sm.squad_id = fm.home_squad_id OR sm.squad_id = fm.away_squad_id)
		 AND sm.user_id = $1::uuid AND sm.status = 'ACTIVE'
		ORDER BY fm.kickoff_at DESC
		LIMIT 30
	`, userID)
	if err != nil {
		writeJSONResp(w, http.StatusInternalServerError, map[string]string{"error": "failed to load friendlies"})
		return
	}
	defer rows.Close()

	type friendly struct {
		ID        string    `json:"id"`
		HomeTeam  string    `json:"homeTeam"`
		AwayTeam  string    `json:"awayTeam"`
		KickoffAt time.Time `json:"kickoffAt"`
		Venue     string    `json:"venue"`
		HomeScore *int      `json:"homeScore"`
		AwayScore *int      `json:"awayScore"`
		Status    string    `json:"status"`
	}
	items := []friendly{}
	for rows.Next() {
		var f friendly
		if err := rows.Scan(&f.ID, &f.HomeTeam, &f.AwayTeam, &f.KickoffAt, &f.Venue, &f.HomeScore, &f.AwayScore, &f.Status); err == nil {
			items = append(items, f)
		}
	}
	writeJSONResp(w, http.StatusOK, map[string]any{"items": items})
}

func (h *PlayerExtHandler) ListTournaments(w http.ResponseWriter, r *http.Request) {
	clerkID := clerkIDFromContext(r.Context())
	userID, err := h.resolveUserID(r.Context(), clerkID)
	if err != nil {
		writeJSONResp(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}

	rows, err := h.DB.Query(r.Context(), `
		SELECT DISTINCT f.id::text, t.id::text, COALESCE(t.tournament_code, ''), t.name,
		       COALESCE(hs.name, ht.manual_team_name),
		       COALESCE(aws.name, at.manual_team_name),
		       f.kickoff_at, COALESCE(f.venue, t.location), f.home_score, f.away_score, f.status
		FROM tournament_fixtures f
		JOIN tournaments t ON t.id = f.tournament_id
		JOIN tournament_teams ht ON ht.id = f.home_team_id
		LEFT JOIN squads hs ON hs.id = ht.squad_id
		JOIN tournament_teams at ON at.id = f.away_team_id
		LEFT JOIN squads aws ON aws.id = at.squad_id
		JOIN squad_memberships sm
		  ON (sm.squad_id = ht.squad_id OR sm.squad_id = at.squad_id)
		 AND sm.user_id = $1::uuid AND sm.status = 'ACTIVE'
		ORDER BY f.kickoff_at ASC NULLS LAST
		LIMIT 50
	`, userID)
	if err != nil {
		writeJSONResp(w, http.StatusInternalServerError, map[string]string{"error": "failed to load tournaments"})
		return
	}
	defer rows.Close()

	type fixtureItem struct {
		FixtureID      string     `json:"fixtureId"`
		TournamentID   string     `json:"tournamentId"`
		TournamentCode string     `json:"tournamentCode"`
		TournamentName string     `json:"tournamentName"`
		HomeTeam       string     `json:"homeTeam"`
		AwayTeam       string     `json:"awayTeam"`
		KickoffAt      *time.Time `json:"kickoffAt"`
		Venue          string     `json:"venue"`
		HomeScore      *int       `json:"homeScore"`
		AwayScore      *int       `json:"awayScore"`
		Status         string     `json:"status"`
	}
	items := []fixtureItem{}
	for rows.Next() {
		var f fixtureItem
		if err := rows.Scan(&f.FixtureID, &f.TournamentID, &f.TournamentCode, &f.TournamentName, &f.HomeTeam, &f.AwayTeam, &f.KickoffAt, &f.Venue, &f.HomeScore, &f.AwayScore, &f.Status); err == nil {
			items = append(items, f)
		}
	}
	writeJSONResp(w, http.StatusOK, map[string]any{"items": items})
}

func (h *PlayerExtHandler) GetFixtureRosters(w http.ResponseWriter, r *http.Request) {
	fixtureID := r.PathValue("fixtureId")
	rows, err := h.DB.Query(r.Context(), `
		SELECT CASE WHEN sm.squad_id = ht.squad_id THEN 'HOME' ELSE 'AWAY' END AS side,
		       u.id::text, COALESCE(u.player_uuid, ''), COALESCE(u.username, ''),
		       COALESCE(u.display_name, ''), COALESCE(u.avatar_url, ''), sm.role
		FROM tournament_fixtures f
		JOIN tournament_teams ht ON ht.id = f.home_team_id
		JOIN tournament_teams at ON at.id = f.away_team_id
		JOIN squad_memberships sm
		  ON (sm.squad_id = ht.squad_id OR sm.squad_id = at.squad_id)
		 AND sm.status = 'ACTIVE'
		JOIN users u ON u.id = sm.user_id
		WHERE f.id = $1::uuid
		ORDER BY side, sm.role DESC, u.display_name ASC
	`, fixtureID)
	if err != nil {
		writeJSONResp(w, http.StatusInternalServerError, map[string]string{"error": "failed to load rosters"})
		return
	}
	defer rows.Close()

	type player struct {
		Side        string `json:"side"`
		UserID      string `json:"userId"`
		PlayerUUID  string `json:"playerUuid"`
		Username    string `json:"username"`
		DisplayName string `json:"displayName"`
		AvatarURL   string `json:"avatarUrl"`
		Role        string `json:"role"`
	}
	home, away := []player{}, []player{}
	for rows.Next() {
		var p player
		if err := rows.Scan(&p.Side, &p.UserID, &p.PlayerUUID, &p.Username, &p.DisplayName, &p.AvatarURL, &p.Role); err == nil {
			if p.Side == "HOME" {
				home = append(home, p)
			} else {
				away = append(away, p)
			}
		}
	}
	writeJSONResp(w, http.StatusOK, map[string]any{"home": home, "away": away})
}

// 5. Shared Messaging: Search Users + Idempotent DM Creation + Role-Gated Squad Groups
func (h *PlayerExtHandler) SearchMessageUsers(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(q) < 2 {
		writeJSONResp(w, http.StatusOK, map[string]any{"items": []any{}})
		return
	}
	prefix := strings.ToLower(q) + "%"
	rows, err := h.DB.Query(r.Context(), `
		SELECT u.id::text, u.role, COALESCE(u.username, ''), COALESCE(u.display_name, ''),
		       COALESCE(u.avatar_url, ''), COALESCE(u.player_uuid, cp.coach_uuid, '')
		FROM users u
		LEFT JOIN coach_profiles cp ON cp.user_id = u.id
		WHERE LOWER(u.username) LIKE $1
		   OR LOWER(u.display_name) LIKE $1
		   OR LOWER(COALESCE(u.player_uuid, '')) LIKE $1
		   OR LOWER(COALESCE(cp.coach_uuid, '')) LIKE $1
		LIMIT 25
	`, prefix)
	if err != nil {
		writeJSONResp(w, http.StatusInternalServerError, map[string]string{"error": "search failed"})
		return
	}
	defer rows.Close()

	type hit struct {
		UserID      string `json:"userId"`
		Role        string `json:"role"`
		Username    string `json:"username"`
		DisplayName string `json:"displayName"`
		AvatarURL   string `json:"avatarUrl"`
		Code        string `json:"code"`
	}
	items := []hit{}
	for rows.Next() {
		var it hit
		if err := rows.Scan(&it.UserID, &it.Role, &it.Username, &it.DisplayName, &it.AvatarURL, &it.Code); err == nil {
			items = append(items, it)
		}
	}
	writeJSONResp(w, http.StatusOK, map[string]any{"items": items})
}

func (h *PlayerExtHandler) FindOrCreateDM(w http.ResponseWriter, r *http.Request) {
	clerkID := clerkIDFromContext(r.Context())
	meID, err := h.resolveUserID(r.Context(), clerkID)
	if err != nil {
		writeJSONResp(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	var body struct {
		TargetUserID string `json:"targetUserId"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.TargetUserID == "" || body.TargetUserID == meID {
		writeJSONResp(w, http.StatusBadRequest, map[string]string{"error": "valid targetUserId required"})
		return
	}

	// Find existing 1-on-1 DM between meID and targetUserID
	var convoID string
	err = h.DB.QueryRow(r.Context(), `
		SELECT c.id::text
		FROM conversations c
		JOIN conversation_participants p1 ON p1.conversation_id = c.id AND p1.user_id = $1::uuid
		JOIN conversation_participants p2 ON p2.conversation_id = c.id AND p2.user_id = $2::uuid
		WHERE c.type = 'DM'
		LIMIT 1
	`, meID, body.TargetUserID).Scan(&convoID)

	if err != nil {
		tx, txErr := h.DB.Begin(r.Context())
		if txErr != nil {
			writeJSONResp(w, http.StatusInternalServerError, map[string]string{"error": "db error"})
			return
		}
		defer tx.Rollback(r.Context())

		if err = tx.QueryRow(r.Context(), `INSERT INTO conversations (type) VALUES ('DM') RETURNING id::text`).Scan(&convoID); err != nil {
			writeJSONResp(w, http.StatusInternalServerError, map[string]string{"error": "failed to create DM"})
			return
		}
		_, _ = tx.Exec(r.Context(), `
			INSERT INTO conversation_participants (conversation_id, user_id)
			VALUES ($1::uuid, $2::uuid), ($1::uuid, $3::uuid)
			ON CONFLICT DO NOTHING
		`, convoID, meID, body.TargetUserID)

		if err = tx.Commit(r.Context()); err != nil {
			writeJSONResp(w, http.StatusInternalServerError, map[string]string{"error": "commit failed"})
			return
		}
	}
	writeJSONResp(w, http.StatusOK, map[string]string{"conversationId": convoID})
}

func (h *PlayerExtHandler) SendMessage(w http.ResponseWriter, r *http.Request) {
	clerkID := clerkIDFromContext(r.Context())
	meID, err := h.resolveUserID(r.Context(), clerkID)
	if err != nil {
		writeJSONResp(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	convoID := r.PathValue("conversationId")

	var body struct {
		Body string `json:"body"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || strings.TrimSpace(body.Body) == "" {
		writeJSONResp(w, http.StatusBadRequest, map[string]string{"error": "message body required"})
		return
	}

	var convoType string
	var squadID *string
	err = h.DB.QueryRow(r.Context(), `SELECT type, squad_id::text FROM conversations WHERE id = $1::uuid`, convoID).Scan(&convoType, &squadID)
	if err != nil {
		writeJSONResp(w, http.StatusNotFound, map[string]string{"error": "conversation not found"})
		return
	}

	// Enforce Squad Group rule: ONLY HEAD_COACH, active ASSISTANT_COACH, or CAPTAIN can post
	if convoType == "SQUAD_GROUP" && squadID != nil {
		var allowed bool
		_ = h.DB.QueryRow(r.Context(), `
			SELECT EXISTS(
				SELECT 1 FROM squad_staff
				WHERE squad_id = $1::uuid AND coach_user_id = $2::uuid AND status = 'ACTIVE'
			) OR EXISTS(
				SELECT 1 FROM squad_memberships
				WHERE squad_id = $1::uuid AND user_id = $2::uuid AND status = 'ACTIVE' AND role = 'CAPTAIN'
			)
		`, *squadID, meID).Scan(&allowed)
		if !allowed {
			writeJSONResp(w, http.StatusForbidden, map[string]string{
				"error": "Only the Head Coach, Assistant Coach, or Squad Captain can post in the Squad Group",
			})
			return
		}
	}

	var msgID string
	var createdAt time.Time
	err = h.DB.QueryRow(r.Context(), `
		INSERT INTO messages (conversation_id, sender_id, body)
		VALUES ($1::uuid, $2::uuid, $3)
		RETURNING id::text, created_at
	`, convoID, meID, strings.TrimSpace(body.Body)).Scan(&msgID, &createdAt)
	if err != nil {
		writeJSONResp(w, http.StatusInternalServerError, map[string]string{"error": "failed to send message"})
		return
	}
	writeJSONResp(w, http.StatusCreated, map[string]any{
		"id": msgID, "conversationId": convoID, "senderId": meID,
		"body": strings.TrimSpace(body.Body), "createdAt": createdAt,
	})
}
func clerkIDFromContext(ctx context.Context) string {
	v, _ := ctx.Value(userIDKey{}).(string)
	return v
}
