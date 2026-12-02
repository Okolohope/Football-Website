import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@clerk/clerk-react";
import { coachApi } from "../services/elevnApi";
import "./CoachTraining.css";

const suggestedActivities = [
  { id: "dynamic-warm-up", name: "Dynamic warm-up", detail: "Mobility, movement and ball activation", durationMinutes: 10 },
  { id: "rondo", name: "Rondo", detail: "Quick decisions and close control", durationMinutes: 15 },
  { id: "passing-patterns", name: "Passing patterns", detail: "Build rhythm and movement off the ball", durationMinutes: 20 },
  { id: "small-sided-game", name: "Small-sided game", detail: "Apply the session focus under pressure", durationMinutes: 25 },
];

function formatDateTime(isoString) {
  if (!isoString) return "TBD";
  return new Date(isoString).toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function getInitials(name) {
  return (name || "PL")
    .split(" ")
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

export default function CoachTraining({ squads: propSquads = [], isLoadingSquads, squadsError, onRetrySquads }) {
  const { getToken } = useAuth();

  const [squads, setSquads] = useState(propSquads);
  const [selectedSquadId, setSelectedSquadId] = useState("");
  const [sessions, setSessions] = useState([]);
  const [loadingSessions, setLoadingSessions] = useState(false);

  // Composer state
  const [isComposerOpen, setIsComposerOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [location, setLocation] = useState("");
  const [date, setDate] = useState("");
  const [startTime, setStartTime] = useState("16:00");
  const [endTime, setEndTime] = useState("17:30");
  const [notes, setNotes] = useState("");
  const [drills, setDrills] = useState([]);
  const [customDrillName, setCustomDrillName] = useState("");
  const [customDrillMinutes, setCustomDrillMinutes] = useState("15");
  const [savingSession, setSavingSession] = useState(false);

  // Attendance state
  const [activeSession, setActiveSession] = useState(null);
  const [attendance, setAttendance] = useState(null);
  const [loadingAttendance, setLoadingAttendance] = useState(false);
  const [search, setSearch] = useState("");

  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Load real squads from API (falls back to propSquads if needed)
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await coachApi.get("/api/coach/squads", getToken);
        const list = res?.items || [];
        if (!active) return;
        const resolved = list.length > 0 ? list : propSquads;
        setSquads(resolved);
        if (resolved[0]) setSelectedSquadId((current) => current || resolved[0].id);
      } catch (err) {
        if (active && propSquads.length > 0) {
          setSquads(propSquads);
          setSelectedSquadId((current) => current || propSquads[0].id);
        } else if (active) {
          setError(err.message || "Could not load squads.");
        }
      }
    })();
    return () => { active = false; };
  }, [getToken, propSquads]);

  const loadSessions = useCallback(async (squadId) => {
    if (!squadId) return;
    setLoadingSessions(true);
    setError("");
    try {
      const res = await coachApi.get(`/api/coach/trainings?squadId=${squadId}`, getToken);
      setSessions(res?.items || []);
    } catch (err) {
      setError(err.message || "Could not load training sessions.");
    } finally {
      setLoadingSessions(false);
    }
  }, [getToken]);

  useEffect(() => {
    if (!selectedSquadId) return undefined;
    let active = true;
    Promise.resolve().then(() => {
      if (active) loadSessions(selectedSquadId);
    });
    return () => { active = false; };
  }, [selectedSquadId, loadSessions]);

  const loadAttendance = useCallback(async (session) => {
    setActiveSession(session);
    setLoadingAttendance(true);
    setError("");
    try {
      const data = await coachApi.get(`/api/coach/trainings/${session.id}/attendance`, getToken);
      setAttendance(data);
    } catch (err) {
      setError(err.message || "Could not load attendance.");
    } finally {
      setLoadingAttendance(false);
    }
  }, [getToken]);

  const addCustomDrill = () => {
    const name = customDrillName.trim();
    const durationMinutes = Math.max(1, parseInt(customDrillMinutes, 10) || 10);
    if (!name) return;
    setDrills((current) => [
      ...current,
      { id: `${Date.now()}-${Math.random()}`, name, durationMinutes },
    ]);
    setCustomDrillName("");
    setCustomDrillMinutes("15");
  };

  const addPresetDrill = (preset) => {
    setDrills((current) => [
      ...current,
      {
        id: `${preset.id}-${Date.now()}`,
        name: preset.name,
        durationMinutes: preset.durationMinutes,
      },
    ]);
  };

  const updateDrillMinutes = (id, minutes) => {
    setDrills((current) => current.map((drill) => (
      drill.id === id
        ? { ...drill, durationMinutes: Math.max(1, parseInt(minutes, 10) || 1) }
        : drill
    )));
  };

  const removeDrill = (id) => {
    setDrills((current) => current.filter((drill) => drill.id !== id));
  };

  const totalDrillMinutes = drills.reduce((total, drill) => total + drill.durationMinutes, 0);

  async function handleCreateSession(e) {
    e.preventDefault();
    setError("");
    setNotice("");

    if (!title.trim() || !date || !selectedSquadId) {
      setError("Enter a session title, date, and squad.");
      return;
    }

    const drillsList = drills.map((drill) => `${drill.name} (${drill.durationMinutes}m)`);
    const timeRange = endTime ? `${startTime}–${endTime}` : startTime;

    const drillsDescription = [
      timeRange ? `Time: ${timeRange}` : "",
      drillsList.length ? `Drills (${totalDrillMinutes}m total): ${drillsList.join(", ")}` : "",
      notes.trim(),
    ]
      .filter(Boolean)
      .join(" | ");

    const scheduledAt = new Date(`${date}T${startTime || "16:00"}:00`).toISOString();

    setSavingSession(true);
    try {
      await coachApi.post(
        "/api/coach/trainings",
        {
          squadId: selectedSquadId,
          title: title.trim(),
          location: location.trim(),
          scheduledAt,
          drillsDescription,
        },
        getToken
      );
      setTitle("");
      setLocation("");
      setDate("");
      setNotes("");
      setDrills([]);
      setCustomDrillName("");
      setCustomDrillMinutes("15");
      setIsComposerOpen(false);
      setNotice("Training session published! Players in this squad can now RSVP.");
      await loadSessions(selectedSquadId);
    } catch (err) {
      setError(err.message || "Failed to save training session.");
    } finally {
      setSavingSession(false);
    }
  }

  async function handleVerifyPlayer(userId, coachStatus) {
    if (!activeSession) return;
    setError("");
    try {
      await coachApi.patch(
        `/api/coach/trainings/${activeSession.id}/attendance/${userId}`,
        { coachStatus },
        getToken
      );
      const updated = await coachApi.get(
        `/api/coach/trainings/${activeSession.id}/attendance`,
        getToken
      );
      setAttendance(updated);
    } catch (err) {
      setError(err.message || "Could not update attendance.");
    }
  }

  const roster = attendance?.roster || [];
  const filteredRoster = roster.filter((p) => {
    const q = search.trim().toLowerCase();
    return (
      !q ||
      (p.displayName || "").toLowerCase().includes(q) ||
      (p.username || "").toLowerCase().includes(q) ||
      (p.playerUuid || "").toLowerCase().includes(q)
    );
  });

  return (
    <section className="coach-training" aria-labelledby="coach-training-title">
      <div className="coach-training__heading">
        <div>
          <p className="coach-training__eyebrow">COACH WORKSPACE / TRAINING</p>
          <h1 id="coach-training-title">Training</h1>
          <p className="coach-training__intro">
            Schedule real training sessions for your squad and verify player attendance.
          </p>
        </div>
        <button
          type="button"
          className="coach-training__new-session"
          onClick={() => {
            setActiveSession(null);
            setIsComposerOpen((open) => !open);
          }}
        >
          <span aria-hidden="true">+</span>
          {isComposerOpen ? "Close form" : "Schedule session"}
        </button>
      </div>

      {notice && (
        <div className="coach-training__preview-note" role="status">
          <span className="coach-training__preview-mark" aria-hidden="true">✓</span>
          <p><strong>{notice}</strong></p>
        </div>
      )}

      {(error || squadsError) && (
        <div className="coach-training__squad-error" role="alert">
          <span>{error || squadsError}</span>
          {squadsError && onRetrySquads && (
            <button type="button" onClick={onRetrySquads}>Try again</button>
          )}
        </div>
      )}

      {/* Create Real Training Session Form */}
      {isComposerOpen && (
        <form className="coach-training__composer" onSubmit={handleCreateSession}>
          <div className="coach-training__composer-heading">
            <div>
              <p className="coach-training__eyebrow">SESSION PLANNER</p>
              <h2>New training session</h2>
            </div>

          </div>

          <div className="coach-training__form-grid">
            <label className="coach-training__field coach-training__field--wide">
              Session title
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Build-up play and possession"
              />
            </label>

            <label className="coach-training__field">
              Squad
              <select
                value={selectedSquadId}
                onChange={(e) => setSelectedSquadId(e.target.value)}
                disabled={isLoadingSquads}
                required
              >
                {squads.length === 0 ? (
                  <option value="">No squads found</option>
                ) : (
                  squads.map((sq) => (
                    <option key={sq.id} value={sq.id}>
                      {sq.name || sq.teamName} ({sq.ageCategory || sq.ageGroup || "Open"})
                    </option>
                  ))
                )}
              </select>
            </label>

            <label className="coach-training__field">
              Location / Pitch
              <input
                type="text"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="e.g. Main Pitch, Jos"
              />
            </label>

            <label className="coach-training__field">
              Date
              <input
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </label>

            <label className="coach-training__field">
              Start time
              <input
                type="time"
                required
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
              />
            </label>

            <label className="coach-training__field">
              End time
              <input
                type="time"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
              />
            </label>

            <label className="coach-training__field coach-training__field--wide">
              Session notes
              <textarea
                rows="3"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Add session focus or instructions for players..."
              />
            </label>
          </div>

          <div className="mt-5 space-y-4 rounded-xl border border-[#2a352e] bg-[#141b16] p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-widest text-emerald-400">
                  Flexible Session Plan
                </p>
                <h3 className="text-sm font-bold text-white">Exercises &amp; Duration</h3>
              </div>
              <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-semibold text-emerald-300">
                Total: {totalDrillMinutes} min
              </span>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                aria-label="Custom exercise"
                value={customDrillName}
                onChange={(e) => setCustomDrillName(e.target.value)}
                placeholder="Custom exercise (e.g. 1v1 Finishing, Shooting Drills)"
                className="flex-1 rounded-lg border border-[#354239] bg-[#0B1117] px-3 py-2 text-xs text-white"
              />
              <div className="flex gap-2">
                <input
                  type="number"
                  min="1"
                  aria-label="Custom exercise duration in minutes"
                  value={customDrillMinutes}
                  onChange={(e) => setCustomDrillMinutes(e.target.value)}
                  className="w-20 rounded-lg border border-[#354239] bg-[#0B1117] px-2.5 py-2 text-xs text-white"
                  title="Minutes"
                />
                <button
                  type="button"
                  onClick={addCustomDrill}
                  className="rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                >
                  + Add
                </button>
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {suggestedActivities.map((activity) => (
                <button
                  key={activity.id}
                  type="button"
                  onClick={() => addPresetDrill(activity)}
                  className="rounded-full border border-[#354239] bg-[#0B1117] px-2.5 py-1 text-[11px] text-slate-300 hover:border-emerald-400 hover:text-emerald-300"
                >
                  + {activity.name} ({activity.durationMinutes}m)
                </button>
              ))}
            </div>

            {drills.length > 0 && (
              <div className="space-y-2 pt-1">
                {drills.map((drill, index) => (
                  <div
                    key={drill.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-[#0B1117] px-3 py-2 text-xs"
                  >
                    <span className="font-medium text-white">
                      {index + 1}. {drill.name}
                    </span>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        min="1"
                        aria-label={`${drill.name} duration in minutes`}
                        value={drill.durationMinutes}
                        onChange={(e) => updateDrillMinutes(drill.id, e.target.value)}
                        className="w-16 rounded border border-[#354239] bg-[#141b16] px-2 py-1 text-center text-xs text-white"
                      />
                      <span className="text-slate-400">min</span>
                      <button
                        type="button"
                        aria-label={`Remove ${drill.name}`}
                        onClick={() => removeDrill(drill.id)}
                        className="text-red-400 hover:text-red-300"
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="coach-training__composer-footer">

            <div className="coach-training__composer-actions">
              <button
                type="submit"
                disabled={savingSession}
                className="coach-training__preview-session-button"
              >
                {savingSession ? "Publishing..." : "Publish session"}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Live Attendance Verification View */}
      {activeSession ? (
        <section className="coach-training__attendance">
          <div className="coach-training__attendance-header">
            <div>
              <p className="coach-training__eyebrow">LIVE SESSION ATTENDANCE</p>
              <h2>{activeSession.title}</h2>
            </div>
            <button
              type="button"
              className="coach-training__attendance-back"
              onClick={() => setActiveSession(null)}
            >
              Back to sessions
            </button>
          </div>

          {loadingAttendance ? (
            <p className="mt-4 text-sm text-slate-400">Loading real squad roster...</p>
          ) : attendance ? (
            <>
              <div className="coach-training__attendance-summary">
                <div className="coach-training__attendance-stat">
                  <span>Roster</span>
                  <strong>{attendance.summary?.total ?? roster.length}</strong>
                </div>
                <div className="coach-training__attendance-stat coach-training__attendance-stat--present">
                  <span>RSVP Attending</span>
                  <strong>{attendance.summary?.attending ?? 0}</strong>
                </div>
                <div className="coach-training__attendance-stat coach-training__attendance-stat--late">
                  <span>RSVP Late</span>
                  <strong>{attendance.summary?.late ?? 0}</strong>
                </div>
                <div className="coach-training__attendance-stat coach-training__attendance-stat--absent">
                  <span>RSVP Absent</span>
                  <strong>{attendance.summary?.notAttending ?? 0}</strong>
                </div>
                <div className="coach-training__attendance-stat coach-training__attendance-stat--percentage">
                  <span>Verified</span>
                  <strong>{attendance.summary?.verified ?? 0}</strong>
                </div>
              </div>

              <div className="coach-training__attendance-toolbar">
                <label className="coach-training__attendance-search">
                  Search squad players
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search by player name or ELE ID..."
                  />
                </label>
              </div>

              <div className="coach-training__player-list">
                <div className="coach-training__demo-roster-heading">
                  <strong>Registered Squad Players</strong>
                  <span>{filteredRoster.length} of {roster.length} shown</span>
                </div>

                {filteredRoster.length === 0 ? (
                  <p className="coach-training__player-search-empty">
                    No players found on this squad roster.
                  </p>
                ) : (
                  filteredRoster.map((player) => (
                    <article className="coach-training__player-row" key={player.userId}>
                      <div className="coach-training__player-identity">
                        <span className="coach-training__player-avatar" aria-hidden="true">
                          {getInitials(player.displayName || player.username)}
                        </span>
                        <span className="coach-training__player-copy">
                          <strong>{player.displayName || player.username}</strong>
                          <small>
                            {player.playerUuid} • RSVP: {player.playerRsvp || "NO_RESPONSE"}
                            {player.playerReason ? ` ("${player.playerReason}")` : ""}
                          </small>
                        </span>
                      </div>
                      <span className="coach-training__player-number">
                        {player.coachStatus || "UNVERIFIED"}
                      </span>
                      <label className="coach-training__player-status">
                        <select
                          className="coach-training__attendance-select"
                          value={player.coachStatus || "UNVERIFIED"}
                          onChange={(e) => handleVerifyPlayer(player.userId, e.target.value)}
                        >
                          <option value="UNVERIFIED" disabled>Verify status...</option>
                          <option value="VERIFIED_PRESENT">Present</option>
                          <option value="VERIFIED_LATE">Late</option>
                          <option value="VERIFIED_ABSENT">Absent</option>
                        </select>
                      </label>
                    </article>
                  ))
                )}
              </div>
            </>
          ) : null}
        </section>
      ) : (
        /* Real Sessions List */
        <div className="coach-training__session-panel">
          <div className="coach-training__session-heading">
            <div>
              <p className="coach-training__eyebrow">YOUR SCHEDULE</p>
              <h2>Training sessions</h2>
            </div>
            {squads.length > 0 && (
              <select
                value={selectedSquadId}
                onChange={(e) => setSelectedSquadId(e.target.value)}
                className="rounded-lg border border-[#354239] bg-[#141b16] px-3 py-1.5 text-xs text-slate-200"
              >
                {squads.map((sq) => (
                  <option key={sq.id} value={sq.id}>
                    {sq.name || sq.teamName}
                  </option>
                ))}
              </select>
            )}
          </div>

          {loadingSessions ? (
            <p className="mt-4 text-sm text-slate-400">Loading sessions...</p>
          ) : sessions.length > 0 ? (
            <div className="coach-training__preview-sessions">
              {sessions.map((session) => (
                <article className="coach-training__preview-session" key={session.id}>
                  <div className="coach-training__preview-session-heading">
                    <div>
                      <p className="coach-training__eyebrow">SCHEDULED SESSION</p>
                      <h3>{session.title}</h3>
                    </div>
                  </div>
                  <div className="coach-training__preview-session-details">
                    <span>{formatDateTime(session.scheduledAt)}</span>
                    {session.location && <span>{session.location}</span>}
                    {session.drillsDescription && <span>{session.drillsDescription}</span>}
                  </div>
                  <div className="coach-training__preview-session-footer">
                    <span className="coach-training__attendance-record-status">
                      Live roster verification
                    </span>
                    <button
                      type="button"
                      className="coach-training__attendance-open"
                      onClick={() => loadAttendance(session)}
                    >
                      Open attendance
                    </button>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div className="coach-training__empty-state">
              <h3>No training sessions scheduled yet</h3>
              <p>Create your first session above so your squad players can RSVP.</p>
              {!isComposerOpen && (
                <button
                  type="button"
                  className="coach-training__empty-action"
                  onClick={() => setIsComposerOpen(true)}
                >
                  Schedule first session
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}