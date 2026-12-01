package main

import (
	"strings"
	"testing"
)

func TestRosterClaimCodeHashIsStableAndOneWay(t *testing.T) {
	code := "test-roster-claim-code-that-is-long-enough"
	if got, want := rosterClaimCodeHash(" "+code+" "), rosterClaimCodeHash(code); got != want {
		t.Fatal("roster claim hash should ignore surrounding whitespace")
	}
	if got := rosterClaimCodeHash(code); len(got) != 64 || strings.Contains(got, code) {
		t.Fatal("roster claim hash should be a fixed-length digest, not the code")
	}
}

func TestValidateProfileAcceptsAndRejectsPositionDetails(t *testing.T) {
	profile := playerProfile{
		FullName:        "Player Example",
		City:            "Lagos",
		AgeGroup:        "18-21",
		Gender:          "Male",
		PrimaryPosition: "Forward",
		PreferredFoot:   "Right",
		PlayingLevel:    "Academy",
		YearsPlaying:    "3",
		PositionDetail:  "LW",
	}
	if err := validateProfile(profile); err != nil {
		t.Fatalf("valid position detail rejected: %v", err)
	}
	profile.PositionDetail = "WING"
	if err := validateProfile(profile); err == nil {
		t.Fatal("invalid position detail should be rejected")
	}
}

func TestDecodePlayerProfileAcceptsOnboardingPayload(t *testing.T) {
	payload := `{
		"fullName":"Player Example",
		"nickname":"",
		"dateOfBirth":"",
		"phoneNumber":"",
		"guardianName":"",
		"guardianPhone":"",
		"guardianConsent":false,
		"ageGroup":"18-21",
		"country":"Nigeria",
		"city":"Lagos",
		"gender":"Male",
		"primaryPosition":"Midfielder",
		"positionDetail":"CM",
		"preferredFoot":"Right",
		"playingLevel":"Academy",
		"yearsPlaying":"3",
		"bio":"A short player bio",
		"playingStyle":["Passing"],
		"strengths":["Positioning"],
		"ambitions":"",
		"languages":["English"],
		"avatarKey":""
	}`

	profile, err := decodePlayerProfile(strings.NewReader(payload))
	if err != nil {
		t.Fatalf("valid onboarding payload rejected: %v", err)
	}
	if profile.FullName != "Player Example" || profile.City != "Lagos" || len(profile.PlayingStyle) != 1 {
		t.Fatalf("decoded profile does not match payload: %#v", profile)
	}
}

func TestDecodePlayerProfileRejectsUnknownFieldsAndTrailingJSON(t *testing.T) {
	for _, test := range []struct {
		name    string
		payload string
	}{
		{name: "unknown field", payload: `{"fullName":"Player","unrecognized":true}`},
		{name: "multiple values", payload: `{} {}`},
	} {
		t.Run(test.name, func(t *testing.T) {
			if _, err := decodePlayerProfile(strings.NewReader(test.payload)); err == nil {
				t.Fatal("invalid profile JSON should be rejected")
			}
		})
	}
}

func TestNormalizeAccountRole(t *testing.T) {
	tests := []struct {
		name  string
		input any
		want  string
	}{
		{name: "player", input: "player", want: "PLAYER"},
		{name: "coach", input: "COACH", want: "COACH"},
		{name: "invalid string", input: "admin", want: ""},
		{name: "non-string", input: true, want: ""},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got := normalizeAccountRole(test.input); got != test.want {
				t.Fatalf("normalizeAccountRole(%v) = %q, want %q", test.input, got, test.want)
			}
		})
	}
}

func TestResolveNewAccountRoleUsesFrontendFallbackOnlyWhenClerkMetadataIsMissing(t *testing.T) {
	role, err := resolveNewAccountRole(clerkUser{}, "player")
	if err != nil || role != "PLAYER" {
		t.Fatalf("fallback role = %q, err = %v; want PLAYER", role, err)
	}

	role, err = resolveNewAccountRole(clerkUser{
		UnsafeMetadata: map[string]any{"requestedRole": "COACH"},
	}, "PLAYER")
	if err != nil || role != "COACH" {
		t.Fatalf("Clerk role = %q, err = %v; want COACH", role, err)
	}

	if _, err := resolveNewAccountRole(clerkUser{}, "admin"); err == nil {
		t.Fatal("invalid fallback role should be rejected")
	}
}

func TestNormalizePreRegisteredPlayerUUID(t *testing.T) {
	tests := []struct {
		name    string
		input   string
		want    string
		wantErr bool
	}{
		{
			name:  "normalizes lowercase UUID",
			input: " eleabcdef1234567890abcdef1234567890 ",
			want:  "ELEABCDEF1234567890ABCDEF1234567890",
		},
		{name: "rejects legacy numeric UUID", input: "ELE30015", wantErr: true},
		{name: "rejects invalid character", input: "ELEABCDEF1234567890ABCDEF123456789G", wantErr: true},
		{name: "rejects short UUID", input: "ELEABCDEF", wantErr: true},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			got, err := normalizePreRegisteredPlayerUUID(test.input)
			if test.wantErr {
				if err == nil {
					t.Fatal("expected invalid player UUID to be rejected")
				}
				return
			}
			if err != nil {
				t.Fatalf("valid player UUID rejected: %v", err)
			}
			if got != test.want {
				t.Fatalf("normalized UUID = %q, want %q", got, test.want)
			}
		})
	}
}

func TestFallbackUsernameIsClerkSpecificAndBounded(t *testing.T) {
	first := fallbackUsername("user_abc123", 1)
	second := fallbackUsername("user_abc123", 2)
	longID := fallbackUsername("user_01234567890123456789012345678901234567890123456789012345678901234567890", 12)

	if first == second {
		t.Fatal("fallbackUsername should vary across collision retries")
	}
	if len(first) > 80 || len(second) > 80 {
		t.Fatal("fallback usernames must fit the Neon username limit")
	}
	if len(longID) > 80 {
		t.Fatal("long Clerk IDs must still produce a bounded fallback username")
	}
	if got := fallbackUsername("user_abc123", 0); got != "elevn_userabc123" {
		t.Fatalf("fallbackUsername without retry = %q", got)
	}
}

func TestRoleRedirect(t *testing.T) {
	tests := []struct {
		role      string
		onboarded bool
		want      string
	}{
		{role: "PLAYER", want: "/player"},
		{role: "PLAYER", onboarded: true, want: "/feed"},
		{role: "COACH", want: "/coach/onboarding"},
		{role: "COACH", onboarded: true, want: "/coach/squad"},
		{role: "UNKNOWN", want: "/account"},
	}

	for _, test := range tests {
		t.Run(test.role+test.want, func(t *testing.T) {
			if got := roleRedirect(test.role, test.onboarded); got != test.want {
				t.Fatalf("roleRedirect(%q, %t) = %q, want %q", test.role, test.onboarded, got, test.want)
			}
		})
	}
}

func TestFrontendOriginAllowed(t *testing.T) {
	tests := []struct {
		name       string
		origin     string
		configured string
		want       bool
	}{
		{
			name:       "configured origin",
			origin:     "https://elevn.example",
			configured: "https://elevn.example",
			want:       true,
		},
		{
			name:       "local host alias",
			origin:     "http://127.0.0.1:5173",
			configured: "http://localhost:5173",
			want:       true,
		},
		{
			name:       "different local port",
			origin:     "http://127.0.0.1:5174",
			configured: "http://localhost:5173",
			want:       false,
		},
		{
			name:       "different production origin",
			origin:     "https://attacker.example",
			configured: "https://elevn.example",
			want:       false,
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got := frontendOriginAllowed(test.origin, test.configured); got != test.want {
				t.Fatalf("frontendOriginAllowed(%q, %q) = %t, want %t",
					test.origin, test.configured, got, test.want)
			}
		})
	}
}
