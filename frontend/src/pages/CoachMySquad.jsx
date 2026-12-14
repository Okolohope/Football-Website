import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/clerk-react";
import { coachApi } from "../services/elevnApi";
import { idempotencyKeyFor, runGuardedSubmission } from "../services/guardedSubmission";

const AGE_CATEGORIES = ["U9", "U12", "U13", "U15", "U17", "U21", "OPEN_SENIOR"];
const PLAYER_POSITIONS = ["GK", "LB", "CB", "RB", "LWB", "RWB", "CDM", "CM", "CAM", "LM", "RM", "LW", "RW", "SS", "CF", "ST"];

export default function CoachMySquad() {
  const { getToken } = useAuth();
  const [squads, setSquads] = useState([]);
  const [archivedSquads, setArchivedSquads] = useState([]);
  const [loadingSquads, setLoadingSquads] = useState(true);
  const [activeSquadId, setActiveSquadId] = useState("");
  const [roster, setRoster] = useState([]);
  const [selectedPlayer, setSelectedPlayer] = useState(null);
  const [showArchiveConfirm, setShowArchiveConfirm] = useState(false);
  const [archivingSquadId, setArchivingSquadId] = useState("");
  const [restoringSquadId, setRestoringSquadId] = useState("");
  const [viewingArchivedSquadId, setViewingArchivedSquadId] = useState("");
  const [archivedRoster, setArchivedRoster] = useState([]);
  const [loadingArchivedRosterId, setLoadingArchivedRosterId] = useState("");
  const [creatingSquad, setCreatingSquad] = useState(false);
  const [creatingPlayer, setCreatingPlayer] = useState(false);
  const createSquadInFlight = useRef(false);
  const createPlayerInFlight = useRef(false);
  const squadIdempotency = useRef(null);
  const playerIdempotency = useRef(null);

  // Create Squad Modal
  const [showCreate, setShowCreate] = useState(false);
  const [showCreatePlayer, setShowCreatePlayer] = useState(false);
  const [newPlayer, setNewPlayer] = useState({ fullName: "", positionDetail: "CM" });
  const [issuedPlayerUuid, setIssuedPlayerUuid] = useState("");
  const [newSquad, setNewSquad] = useState({
    name: "",
    ageCategory: "U17",
    squadCategory: "REGULATED_CLUB",
    logoUrl: "",
    regionState: "",
  });

  // Invite Player Search
  const [searchQ, setSearchQ] = useState("");
  const [searchRegion, setSearchRegion] = useState("");
  const [searchResults, setSearchResults] = useState([]);

  // Stats Form
  const [statsForm, setStatsForm] = useState({
    matchesPlayed: 0,
    goals: 0,
    assists: 0,
    matchRating: 7.0,
    isTopEleven: false,
  });

  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const activeSquad = squads.find((s) => s.id === activeSquadId);

  const fetchAllArchivedSquads = useCallback(async () => {
    const items = [];
    let cursor = null;
    do {
      const params = new URLSearchParams({ archived: "true", limit: "100" });
      if (cursor) params.set("cursor", cursor);
      const response = await coachApi.get(
        `/api/coach/squads?${params.toString()}`,
        getToken,
      );
      items.push(...(response.items || []));
      cursor = response.nextCursor || null;
    } while (cursor);
    return { items };
  }, [getToken]);

  const fetchSquadLists = useCallback(() => Promise.all([
    coachApi.get("/api/coach/squads", getToken),
    fetchAllArchivedSquads(),
  ]), [fetchAllArchivedSquads, getToken]);

  const applySquadLists = useCallback(([activeResponse, archivedResponse]) => {
    const activeItems = activeResponse.items || [];
    setSquads(activeItems);
    setArchivedSquads(archivedResponse.items || []);
    setActiveSquadId((current) =>
      activeItems.some((squad) => squad.id === current)
        ? current
        : activeItems[0]?.id || "",
    );
  }, []);

  const refreshSquadLists = useCallback(async () => {
    applySquadLists(await fetchSquadLists());
  }, [applySquadLists, fetchSquadLists]);

  useEffect(() => {
    fetchSquadLists()
      .then(applySquadLists)
      .catch((e) => setError(e.message))
      .finally(() => setLoadingSquads(false));
  }, [applySquadLists, fetchSquadLists]);

  useEffect(() => {
    if (!activeSquadId) return;
    (async () => {
      try {
        const res = await coachApi.get(`/api/coach/squads/${activeSquadId}/roster`, getToken);
        setRoster(res.items || []);
        setSelectedPlayer(null);
      } catch (e) {
        setError(e.message);
      }
    })();
  }, [activeSquadId, getToken]);

async function handleCreateSquad(e) {
    e.preventDefault();
    await runGuardedSubmission(createSquadInFlight, setCreatingSquad, async () => {
      setError("");
      try {
        const clubLogo =
          activeSquad?.logoUrl ||
          activeSquad?.logo_url ||
          squads.find((s) => s.logoUrl || s.logo_url)?.logoUrl ||
          squads.find((s) => s.logoUrl || s.logo_url)?.logo_url ||
          null;

        const payload = {
          ...newSquad,
          name: newSquad.name.trim(),
          logoUrl: clubLogo,
          regionState: newSquad.regionState.trim() || null,
        };
        const idempotencyKey = idempotencyKeyFor(squadIdempotency, payload);
        const created = await coachApi.post(
          "/api/coach/squads",
          payload,
          getToken,
          { "Idempotency-Key": idempotencyKey },
        );
        squadIdempotency.current = null;
        setSquads((prev) => [created, ...prev]);
        setActiveSquadId(created.id);
        setShowCreate(false);
        setNewSquad({ name: "", ageCategory: "U17", squadCategory: "REGULATED_CLUB", logoUrl: "", regionState: "" });
        setNotice(`Squad created! Squad ID: ${created.squadCode}`);
      } catch (e) {
        setError(e.message);
      }
    });
  }

  async function handleArchiveSquad() {
    if (!activeSquad) return;
    const squadName = activeSquad.name;
    setArchivingSquadId(activeSquad.id);
    setError("");
    try {
      await coachApi.patch(
        `/api/coach/squads/${activeSquad.id}/archive`,
        {},
        getToken,
      );
      setShowArchiveConfirm(false);
      setSelectedPlayer(null);
      setRoster([]);
      setNotice(`${squadName} has been archived. Its history is preserved.`);
      await refreshSquadLists();
    } catch (e) {
      setError(e.message);
    } finally {
      setArchivingSquadId("");
    }
  }

  async function handleRestoreSquad(squad) {
    setRestoringSquadId(squad.id);
    setError("");
    try {
      await coachApi.patch(
        `/api/coach/squads/${squad.id}/restore`,
        {},
        getToken,
      );
      setViewingArchivedSquadId("");
      setArchivedRoster([]);
      setNotice(`${squad.name} has been restored to active squads.`);
      await refreshSquadLists();
    } catch (e) {
      setError(e.message);
    } finally {
      setRestoringSquadId("");
    }
  }

  async function handleViewArchivedRoster(squadId) {
    if (viewingArchivedSquadId === squadId) {
      setViewingArchivedSquadId("");
      setArchivedRoster([]);
      return;
    }
    setLoadingArchivedRosterId(squadId);
    setError("");
    try {
      const response = await coachApi.get(
        `/api/coach/squads/${squadId}/roster`,
        getToken,
      );
      setArchivedRoster(response.items || []);
      setViewingArchivedSquadId(squadId);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoadingArchivedRosterId("");
    }
  }

  async function handleSearchPlayers(e) {
    e.preventDefault();
    setError("");
    try {
      const params = new URLSearchParams();
      if (searchQ.trim()) params.set("q", searchQ.trim());
      if (searchRegion.trim()) params.set("region", searchRegion.trim());
      const res = await coachApi.get(`/api/coach/players/search?${params.toString()}`, getToken);
      setSearchResults(res.items || []);
    } catch (e) {
      setError(e.message);
    }
  }

  async function handleInvitePlayer(playerUserId) {
    setError("");
    try {
      await coachApi.post(
        `/api/coach/squads/${activeSquadId}/invite-player`,
        { userId: playerUserId, membershipType: "PRIMARY" },
        getToken
      );
      setNotice("Squad invite sent to player!");
    } catch (e) {
      setError(e.message);
    }
  }

  async function handleCreatePlayerSlot(e) {
    e.preventDefault();
    await runGuardedSubmission(createPlayerInFlight, setCreatingPlayer, async () => {
      setError("");
      setIssuedPlayerUuid("");
      try {
        const payload = {
          fullName: newPlayer.fullName.trim(),
          positionDetail: newPlayer.positionDetail,
        };
        const idempotencyKey = idempotencyKeyFor(playerIdempotency, {
          squadId: activeSquadId,
          ...payload,
        });
        const created = await coachApi.post(
          `/api/coach/squads/${activeSquadId}/players/pre-register`,
          payload,
          getToken,
          { "Idempotency-Key": idempotencyKey },
        );
        playerIdempotency.current = null;
        setIssuedPlayerUuid(created.playerUuid);
        setNewPlayer({ fullName: "", positionDetail: "CM" });
        setNotice(`ELE UUID created for ${created.displayName}. The player can enter it during signup.`);
        try {
          const rosterResponse = await coachApi.get(`/api/coach/squads/${activeSquadId}/roster`, getToken);
          setRoster(rosterResponse.items || []);
        } catch (e) {
          setError(`Player was created, but the roster could not be refreshed: ${e.message}`);
        }
      } catch (e) {
        setError(e.message);
      }
    });
  }

  async function copyPlayerUuid() {
    try {
      await navigator.clipboard.writeText(issuedPlayerUuid);
      setNotice("Player ELE UUID copied. Send it privately to the player.");
    } catch {
      setError("Could not copy the ELE UUID. Select and copy it manually.");
    }
  }

  function openPlayerPanel(player) {
    setSelectedPlayer(player);
    setStatsForm({
      matchesPlayed: player.matchesPlayed || 0,
      goals: player.goals || 0,
      assists: player.assists || 0,
      matchRating: player.matchRating || 7.0,
      isTopEleven: Boolean(player.isTopEleven),
    });
  }

const getPlayerId = (player) => player?.userId || player?.user_id || player?.id;

  async function handleSaveStats(e) {
    e.preventDefault();
    if (!selectedPlayer) return;
    setError("");
    try {
      const playerId = getPlayerId(selectedPlayer);
      await coachApi.post(
        `/api/coach/squads/${activeSquadId}/players/${playerId}/stats`,
        {
          matchesPlayed: Number(statsForm.matchesPlayed),
          goals: Number(statsForm.goals),
          assists: Number(statsForm.assists),
          matchRating: Number(statsForm.matchRating),
          isTopEleven: statsForm.isTopEleven,
        },
        getToken
      );
      setNotice(`Updated stats for ${selectedPlayer.displayName || selectedPlayer.username}`);
      const res = await coachApi.get(`/api/coach/squads/${activeSquadId}/roster`, getToken);
      setRoster(res.items || []);
      setSelectedPlayer(null);
    } catch (e) {
      setError(e.message);
    }
  }

  async function handleAssignCaptain() {
    if (!selectedPlayer) return;
    setError("");
    try {
      const playerId = getPlayerId(selectedPlayer);
      await coachApi.patch(
        `/api/coach/squads/${activeSquadId}/captain`,
        { userId: playerId },
        getToken
      );
      setNotice(`${selectedPlayer.displayName || selectedPlayer.username} is now Squad Captain!`);
      const res = await coachApi.get(`/api/coach/squads/${activeSquadId}/roster`, getToken);
      setRoster(res.items || []);
      setSelectedPlayer(null);
    } catch (e) {
      setError(e.message);
    }
  }

  function copySignupLink() {
    const base = import.meta.env.VITE_APP_URL || window.location.origin;
    navigator.clipboard.writeText(`${base}/login`);
    setNotice("Elevn signup link copied! Tell your player to register and send you their ELE ID.");
  }

  return (
    <div className="space-y-6 text-slate-100">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-widest text-slate-400">Coach Workspace / My Squad</p>
          <h1 className="text-3xl font-bold">My Squad</h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {activeSquad && (
            <span className="rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-bold text-emerald-300">
              Active
            </span>
          )}
          {activeSquad?.role === "HEAD_COACH" && (
            <button
              type="button"
              onClick={() => setShowArchiveConfirm(true)}
              className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm font-semibold text-amber-200"
            >
              Archive Squad
            </button>
          )}
          {squads.length > 0 && (
            <select
              value={activeSquadId}
              onChange={(e) => setActiveSquadId(e.target.value)}
              className="rounded-lg border border-[#354239] bg-[#141b16] px-3 py-2 text-sm"
            >
            {squads.map((s) => {
                const age = s.ageCategory || s.age_category || s.ageGroup;
                return (
                  <option key={s.id} value={s.id}>
                    {age ? `${s.name} (${age})` : s.name}
                  </option>
                );
              })}
            </select>
          )}
          {activeSquad?.squadCode && (
            <button
              onClick={() => {
                navigator.clipboard.writeText(activeSquad.squadCode);
                setNotice(`Copied Squad ID: ${activeSquad.squadCode}`);
              }}
              className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-bold text-emerald-300"
            >
              ID: {activeSquad.squadCode} (Copy)
            </button>
          )}
          <button
            onClick={() => setShowCreate(true)}
            className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-bold text-slate-950 hover:bg-emerald-400"
          >
            + Create Squad
          </button>
        </div>
      </div>

      {notice && <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm text-emerald-300">{notice}</div>}
      {error && <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300">{error}</div>}

      <section className="rounded-xl border border-amber-500/30 bg-[#141b16]">
        <details className="group">
          <summary className="flex cursor-pointer list-none items-center gap-2 rounded-xl p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
            <h2 className="text-sm font-semibold text-amber-200">
              Archived Squads ({archivedSquads.length})
            </h2>
            <span className="ml-auto text-xs text-slate-400 group-open:hidden">
              Expand
            </span>
            <span className="ml-auto hidden text-xs text-slate-400 group-open:inline">
              Collapse
            </span>
            <svg
              aria-hidden="true"
              className="h-4 w-4 text-amber-200 transition-transform group-open:rotate-180"
              viewBox="0 0 20 20"
              fill="none"
            >
              <path
                d="m5 7.5 5 5 5-5"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </summary>
          {!loadingSquads && archivedSquads.length > 0 && (
            <div className="space-y-2 border-t border-white/10 p-3">
              {archivedSquads.map((squad) => (
                <article
                  key={squad.id}
                  className="rounded-lg border border-white/10 bg-[#0B1117] px-3 py-2"
                >
                  <div className="grid gap-2 sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_auto] sm:items-center">
                    <div className="min-w-0">
                      <h3 className="truncate text-sm font-semibold text-slate-100">
                        {squad.name}
                      </h3>
                      <p className="truncate text-xs text-slate-400">
                        {squad.regionState || "Location not set"}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="text-slate-300">
                        {squad.ageCategory || "Age category not set"}
                      </span>
                      <span className="rounded-full bg-amber-500/15 px-2 py-0.5 font-bold text-amber-200">
                        Archived
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                      <button
                        type="button"
                        onClick={() => handleViewArchivedRoster(squad.id)}
                        disabled={loadingArchivedRosterId === squad.id}
                        className="rounded-lg border border-white/15 px-2.5 py-1.5 text-xs font-semibold text-slate-200 disabled:opacity-60"
                      >
                        {loadingArchivedRosterId === squad.id
                          ? "Loading..."
                          : viewingArchivedSquadId === squad.id
                            ? "Hide Roster"
                            : "View Roster"}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRestoreSquad(squad)}
                        disabled={
                          squad.role !== "HEAD_COACH" ||
                          restoringSquadId === squad.id
                        }
                        title={
                          squad.role === "HEAD_COACH"
                            ? undefined
                            : "Only the head coach can restore this squad."
                        }
                        className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {restoringSquadId === squad.id ? "Restoring..." : "Restore"}
                      </button>
                    </div>
                  </div>
                  {viewingArchivedSquadId === squad.id && (
                    <div className="mt-2 border-t border-white/10 pt-2">
                      {archivedRoster.length === 0 ? (
                        <p className="text-xs text-slate-400">
                          No active players are recorded for this squad.
                        </p>
                      ) : (
                        <ul className="divide-y divide-white/5">
                          {archivedRoster.map((player) => (
                            <li
                              key={getPlayerId(player)}
                              className="flex flex-wrap justify-between gap-x-3 gap-y-1 py-1.5 text-xs"
                            >
                              <span className="text-slate-200">
                                {player.displayName || player.username}
                              </span>
                              <span className="text-slate-400">
                                {player.playerUuid || "No ELE UUID"} • {player.position || "—"}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </details>
        {loadingSquads && (
          <p className="px-4 pb-3 text-xs text-slate-400">
            Loading archived squads...
          </p>
        )}
        {!loadingSquads && archivedSquads.length === 0 && (
          <p className="px-4 pb-3 text-xs text-slate-400">
            No archived squads.
          </p>
        )}
      </section>

      {loadingSquads && (
        <p className="text-sm text-slate-400">Loading active squads...</p>
      )}

      {/* Coach-created player identities */}
      {activeSquadId && (
        <div className="space-y-3 rounded-xl border border-emerald-500/30 bg-[#141b16] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-emerald-400">Pre-register a player</h2>
              <p className="mt-1 text-xs text-slate-400">Create the player&apos;s permanent ELE identity and squad spot now. Their UUID, squad membership, and coach-entered stats stay together when they sign up.</p>
            </div>
            <button
              type="button"
              onClick={() => setShowCreatePlayer((current) => !current)}
              className="rounded-lg border border-emerald-500/40 px-3 py-2 text-xs font-bold text-emerald-300"
            >
              {showCreatePlayer ? "Close" : "+ Create Player"}
            </button>
          </div>
          {showCreatePlayer && (
            <form onSubmit={handleCreatePlayerSlot} className="grid gap-3 md:grid-cols-[1fr_180px_auto]">
              <input
                required
                minLength={2}
                maxLength={80}
                value={newPlayer.fullName}
                onChange={(e) => setNewPlayer((current) => ({ ...current, fullName: e.target.value }))}
                placeholder="Player full name"
                className="rounded-lg border border-[#354239] bg-[#0B1117] px-3 py-2 text-sm"
              />
              <select
                value={newPlayer.positionDetail}
                onChange={(e) => setNewPlayer((current) => ({ ...current, positionDetail: e.target.value }))}
                className="rounded-lg border border-[#354239] bg-[#0B1117] px-3 py-2 text-sm"
              >
                {PLAYER_POSITIONS.map((position) => <option key={position} value={position}>{position}</option>)}
              </select>
              <button type="submit" disabled={creatingPlayer} className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-bold text-slate-950 disabled:cursor-wait disabled:opacity-70">
                {creatingPlayer ? "Creating..." : "Create Player ELE UUID"}
              </button>
            </form>
          )}
          {issuedPlayerUuid && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
              <p className="text-xs font-semibold text-amber-200">Send this ELE UUID to the player. They must enter it when creating their player account.</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <code className="min-w-0 flex-1 break-all rounded bg-black/30 px-3 py-2 text-sm text-white">{issuedPlayerUuid}</code>
                <button type="button" onClick={copyPlayerUuid} className="rounded-lg bg-amber-400 px-3 py-2 text-xs font-bold text-slate-950">Copy UUID</button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Invite-Only Player Search */}
      {activeSquadId && (
        <div className="rounded-xl border border-[#2a352e] bg-[#141b16] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-emerald-400">Invite Registered Players</h2>
            <button onClick={copySignupLink} className="text-xs text-emerald-300 underline">
              Copy Player Signup Link
            </button>
          </div>
          <form onSubmit={handleSearchPlayers} className="grid gap-3 md:grid-cols-3">
            <input
              placeholder="Search by ELE UUID (e.g. ELE30015) or username"
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              className="rounded-lg border border-[#354239] bg-[#0B1117] px-3 py-2 text-sm"
            />
            <input
              placeholder="Filter by Region / State (optional)"
              value={searchRegion}
              onChange={(e) => setSearchRegion(e.target.value)}
              className="rounded-lg border border-[#354239] bg-[#0B1117] px-3 py-2 text-sm"
            />
            <button type="submit" className="rounded-lg bg-emerald-500/20 border border-emerald-500/40 px-4 py-2 text-sm font-semibold text-emerald-300">
              Search Players
            </button>
          </form>

          {searchResults.length > 0 && (
            <div className="grid gap-2 pt-2 md:grid-cols-2">
              {searchResults.map((p) => (
                <div key={p.userId || p.id} className="flex items-center justify-between rounded-lg border border-white/10 bg-[#0B1117] p-3">
                  <div>
                    <div className="text-sm font-semibold">{p.displayName || p.username}</div>
                    <div className="text-xs text-slate-400">{p.playerUuid} • {p.regionState || "Nigeria"}</div>
                  </div>
                  <button
                    onClick={() => handleInvitePlayer(p.userId || p.id)}
                    className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950"
                  >
                    Send Invite
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Roster Table + Right-Side Player Stats & Captain Panel */}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2 rounded-xl border border-[#2a352e] bg-[#141b16] overflow-hidden">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-[#2a352e] bg-[#0B1117] text-xs uppercase text-slate-400">
              <tr>
                <th className="p-3">Player</th>
                <th className="p-3">ELE UUID</th>
                <th className="p-3">Position</th>
                <th className="p-3">Role</th>
                <th className="p-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#2a352e]">
              {roster.length === 0 ? (
                <tr>
                  <td colSpan="5" className="p-6 text-center text-slate-400">
                    No active players in this squad yet. Invite players using their ELE UUID above.
                  </td>
                </tr>
              ) : (
                roster.map((p) => (
                  <tr key={getPlayerId(p)} className="hover:bg-white/5">
                    <td className="p-3 font-medium">
                      <div className="flex flex-wrap items-center gap-1.5">
                         <span>{p.displayName || p.username}</span>
                           {p.isRosterPlaceholder && (
                         <span className="inline-flex shrink-0 whitespace-nowrap rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                             Awaiting signup
                          </span>
                          )}
                           {p.isTopEleven && (
                         <span className="inline-flex shrink-0 whitespace-nowrap rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                             TOP 11
                          </span>
                          )}
                         </div>
                    </td>
                    <td className="p-3 text-slate-400">{p.playerUuid}</td>
                    <td className="p-3 text-slate-400">{p.position || "—"}</td>
                    <td className="p-3">
                      {p.role === "CAPTAIN" ? (
                        <span className="rounded-full bg-amber-500/20 px-2.5 py-0.5 text-xs font-bold text-amber-300">
                          Captain
                        </span>
                      ) : (
                        <span className="text-xs text-slate-400">Player</span>
                      )}
                    </td>
                    <td className="p-3 text-right">
                      <button
                        onClick={() => openPlayerPanel(p)}
                        className="text-xs font-semibold text-emerald-400 hover:underline"
                      >
                        Stats & Role
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Right-Side Stats & Captain Panel */}
        <div className="rounded-xl border border-[#2a352e] bg-[#141b16] p-4">
          {!selectedPlayer ? (
            <p className="text-sm text-slate-400">Select any player from the roster to update their stats, toggle Top 11, or assign them as Captain.</p>
          ) : (
            <form onSubmit={handleSaveStats} className="space-y-4">

             <div className="flex items-start justify-between gap-2">
               <div>
                 <p className="text-xs uppercase text-emerald-400">Update Player Stats</p>
                 <h3 className="text-lg font-bold">{selectedPlayer.displayName || selectedPlayer.username}</h3>
                 <p className="text-xs text-slate-400">{selectedPlayer.playerUuid}</p>
               </div>
              <button
                 type="button"
                 onClick={() => setSelectedPlayer(null)}
                 className="rounded-lg border border-white/10 px-2.5 py-1 text-xs text-slate-400 hover:text-white">
                    Close
              </button>
             </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="text-xs text-slate-400">
                  Matches Played
                  <input type="number" min="0" value={statsForm.matchesPlayed} onChange={(e) => setStatsForm({ ...statsForm, matchesPlayed: e.target.value })} className="mt-1 w-full rounded-lg border border-[#354239] bg-[#0B1117] px-3 py-2 text-sm text-white" />
                </label>
                <label className="text-xs text-slate-400">
                  Goals
                  <input type="number" min="0" value={statsForm.goals} onChange={(e) => setStatsForm({ ...statsForm, goals: e.target.value })} className="mt-1 w-full rounded-lg border border-[#354239] bg-[#0B1117] px-3 py-2 text-sm text-white" />
                </label>
                <label className="text-xs text-slate-400">
                  Assists
                  <input type="number" min="0" value={statsForm.assists} onChange={(e) => setStatsForm({ ...statsForm, assists: e.target.value })} className="mt-1 w-full rounded-lg border border-[#354239] bg-[#0B1117] px-3 py-2 text-sm text-white" />
                </label>
                <label className="text-xs text-slate-400">
                  Match Rating (0-10)
                  <input type="number" step="0.1" min="0" max="10" value={statsForm.matchRating} onChange={(e) => setStatsForm({ ...statsForm, matchRating: e.target.value })} className="mt-1 w-full rounded-lg border border-[#354239] bg-[#0B1117] px-3 py-2 text-sm text-white" />
                </label>
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={statsForm.isTopEleven} onChange={(e) => setStatsForm({ ...statsForm, isTopEleven: e.target.checked })} />
                Include in Top 11
              </label>
              <button type="submit" className="w-full rounded-lg bg-emerald-500 py-2 text-sm font-bold text-slate-950">
                Save Stats
              </button>
              <button
                type="button"
                onClick={handleAssignCaptain}
                className="w-full rounded-lg border border-amber-500/40 bg-amber-500/10 py-2 text-sm font-semibold text-amber-300"
              >
                Assign as Squad Captain
              </button>
            </form>
          )}
        </div>
      </div>

      {/* Create Squad Modal */}
      {showArchiveConfirm && activeSquad && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="archive-squad-title"
            className="w-full max-w-md space-y-4 rounded-2xl border border-amber-500/30 bg-[#0B1117] p-6"
          >
            <div>
              <h2 id="archive-squad-title" className="text-xl font-bold">
                Archive {activeSquad.name}?
              </h2>
              <p className="mt-2 text-sm text-slate-300">
                The squad will leave active management. Its players and history
                will be preserved, and you can restore it later.
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowArchiveConfirm(false)}
                disabled={Boolean(archivingSquadId)}
                className="rounded-lg bg-white/10 px-4 py-2 text-sm disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleArchiveSquad}
                disabled={Boolean(archivingSquadId)}
                className="rounded-lg bg-amber-400 px-4 py-2 text-sm font-bold text-slate-950 disabled:opacity-60"
              >
                {archivingSquadId ? "Archiving..." : "Archive Squad"}
              </button>
            </div>
          </section>
        </div>
      )}

      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form onSubmit={handleCreateSquad} className="w-full max-w-md space-y-4 rounded-2xl border border-emerald-500/30 bg-[#0B1117] p-6">
            <h2 className="text-xl font-bold">Create New Squad</h2>
            <input required placeholder="Squad Name (e.g. Nasarawa Utd U17)" value={newSquad.name} onChange={(e) => setNewSquad({ ...newSquad, name: e.target.value })} className="w-full rounded-lg border border-[#354239] bg-[#141b16] px-3 py-2 text-sm" />
            <select value={newSquad.ageCategory} onChange={(e) => setNewSquad({ ...newSquad, ageCategory: e.target.value })} className="w-full rounded-lg border border-[#354239] bg-[#141b16] px-3 py-2 text-sm">
              {AGE_CATEGORIES.map((age) => <option key={age} value={age}>{age === "OPEN_SENIOR" ? "Open / Senior" : age}</option>)}
            </select>
            <input placeholder="Region / State (e.g. Plateau)" value={newSquad.regionState} onChange={(e) => setNewSquad({ ...newSquad, regionState: e.target.value })} className="w-full rounded-lg border border-[#354239] bg-[#141b16] px-3 py-2 text-sm" />
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowCreate(false)} className="rounded-lg bg-white/10 px-4 py-2 text-sm">Cancel</button>
              <button type="submit" disabled={creatingSquad} className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-bold text-slate-950 disabled:cursor-wait disabled:opacity-70">
                {creatingSquad ? "Creating..." : "Create Squad"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}