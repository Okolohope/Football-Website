import { useEffect, useMemo, useState } from "react";
import { useAuth } from "@clerk/clerk-react";
import { coachApi } from "../services/elevnApi";

const FORMATIONS = {
  "4-3-3": ["GK", "LB", "LCB", "RCB", "RB", "LCM", "CDM", "RCM", "LW", "ST", "RW"],
  "4-4-2": ["GK", "LB", "LCB", "RCB", "RB", "LM", "LCM", "RCM", "RM", "LST", "RST"],
  "3-5-2": ["GK", "LCB", "CB", "RCB", "LWB", "LCM", "CDM", "RCM", "RWB", "LST", "RST"],
  "4-2-3-1": ["GK", "LB", "LCB", "RCB", "RB", "LDM", "RDM", "LAM", "CAM", "RAM", "ST"],
};

// Pitch coordinates: [left %, top %] attacking upwards
const FORMATION_COORDS = {
  "4-3-3": {
    LW: [18, 15], ST: [50, 10], RW: [82, 15],
    LCM: [27, 40], CDM: [50, 48], RCM: [73, 40],
    LB: [14, 69], LCB: [37, 73], RCB: [63, 73], RB: [86, 69],
    GK: [50, 89],
  },
  "4-4-2": {
    LST: [35, 13], RST: [65, 13],
    LM: [14, 41], LCM: [38, 44], RCM: [62, 44], RM: [86, 41],
    LB: [14, 69], LCB: [37, 73], RCB: [63, 73], RB: [86, 69],
    GK: [50, 89],
  },
  "3-5-2": {
    LST: [36, 13], RST: [64, 13],
    LWB: [12, 41], LCM: [33, 43], CDM: [50, 51], RCM: [67, 43], RWB: [88, 41],
    LCB: [25, 72], CB: [50, 74], RCB: [75, 72],
    GK: [50, 89],
  },
  "4-2-3-1": {
    ST: [50, 10],
    LAM: [20, 30], CAM: [50, 31], RAM: [80, 30],
    LDM: [36, 50], RDM: [64, 50],
    LB: [14, 70], LCB: [37, 74], RCB: [63, 74], RB: [86, 70],
    GK: [50, 89],
  },
};

const SLOT_ZONE = {
  GK: "GK",
  LB: "DEF", LCB: "DEF", CB: "DEF", RCB: "DEF", RB: "DEF", LWB: "DEF", RWB: "DEF",
  CDM: "MID", LDM: "MID", RDM: "MID", LCM: "MID", RCM: "MID", LM: "MID", RM: "MID", CAM: "MID", LAM: "MID", RAM: "MID",
  LW: "FWD", RW: "FWD", ST: "FWD", LST: "FWD", RST: "FWD",
};

const getPlayerId = (player) => player?.userId || player?.user_id || player?.id || "";

const getPlayerAvatar = (player) =>
  player?.avatarUrl ||
  player?.avatar_url ||
  player?.profileImageUrl ||
  player?.profile_image_url ||
  player?.imageUrl ||
  player?.image_url ||
  player?.photoUrl ||
  "";

function getInitials(name) {
  return (name || "?")
    .split(" ")
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

function normalizeZone(posText) {
  const p = String(posText || "").toUpperCase();
  if (!p) return "";
  if (p.includes("GK") || p.includes("GOAL")) return "GK";
  if (p.includes("DEF") || p.includes("CB") || p.includes("LB") || p.includes("RB") || p.includes("WB")) return "DEF";
  if (p.includes("MID") || p.includes("CM") || p.includes("DM") || p.includes("AM")) return "MID";
  if (p.includes("FWD") || p.includes("FORW") || p.includes("STR") || p.includes("ST") || p.includes("WING") || p.includes("LW") || p.includes("RW")) return "FWD";
  return "";
}

function getSlotWarning(player, slot) {
  if (!player) return null;

  // 1. Check position-specific average rating if returned by backend
  const posStats = player.positionStats || player.position_stats || {};
  const slotStat = posStats[slot];
  const slotAvg = Number(slotStat?.avgRating ?? slotStat?.avg_rating ?? 0);
  if (slotAvg > 0 && slotAvg < 6.0) {
    return {
      level: "danger",
      text: `Poor form at ${slot} (${slotAvg.toFixed(1)} avg)`,
    };
  }

  // 2. Check natural signup position vs assigned slot
  const naturalZone = normalizeZone(player.primaryPosition || player.primary_position || player.position);
  const targetZone = SLOT_ZONE[slot];
  if (naturalZone && targetZone && naturalZone !== targetZone) {
    return {
      level: "warn",
      text: `Out of pos (Natural: ${naturalZone})`,
    };
  }

  // 3. Fallback: check overall match rating if struggling
  const overall = Number(player.matchRating ?? player.match_rating ?? 0);
  if (overall > 0 && overall < 5.5) {
    return {
      level: "danger",
      text: `Low recent form (${overall.toFixed(1)} avg)`,
    };
  }

  return null;
}

function parseLineupResponse(lRes) {
  const payload = lRes?.lineup || lRes?.data || lRes || {};
  const loadedFormation = payload.formation || "4-3-3";
  const map = {};

  const rawPositions =
    payload.positions ||
    payload.slots ||
    payload.lineupPositions ||
    payload.assignments ||
    [];

  if (Array.isArray(rawPositions)) {
    rawPositions.forEach((p) => {
      const slot = p.slot || p.position || p.position_slot || p.roleSlot;
      const pid = p.userId || p.user_id || p.playerId || p.player_id || p.id;
      if (slot && pid) map[slot] = pid;
    });
  } else if (rawPositions && typeof rawPositions === "object") {
    Object.entries(rawPositions).forEach(([slot, val]) => {
      const pid = typeof val === "string" ? val : val?.userId || val?.user_id || val?.id;
      if (slot && pid) map[slot] = pid;
    });
  }

  return { loadedFormation, map };
}

export default function CoachLineupBuilder() {
  const { getToken } = useAuth();
  const [squads, setSquads] = useState([]);
  const [squadId, setSquadId] = useState("");
  const [roster, setRoster] = useState([]);
  const [formation, setFormation] = useState("4-3-3");
  const [assignments, setAssignments] = useState({});
  const [swapSlot, setSwapSlot] = useState(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    (async () => {
      try {
        const res = await coachApi.get("/api/coach/squads", getToken);
        const list = res.items || [];
        setSquads(list);
        if (list[0]) setSquadId(list[0].id);
      } catch (e) {
        setError(e.message);
      }
    })();
  }, [getToken]);

  useEffect(() => {
    if (!squadId) return;
    (async () => {
      setError("");
      setSwapSlot(null);
      try {
        const [rRes, lRes] = await Promise.all([
          coachApi.get(`/api/coach/squads/${squadId}/roster`, getToken),
          coachApi.get(`/api/coach/squads/${squadId}/lineup`, getToken),
        ]);
        setRoster(rRes.items || []);

        const { loadedFormation, map } = parseLineupResponse(lRes);

        if (Object.keys(map).length > 0) {
          setFormation(FORMATIONS[loadedFormation] ? loadedFormation : "4-3-3");
          setAssignments(map);
        } else {
          // Fallback to local cache if backend returned an empty lineup
          const cached = localStorage.getItem(`elevn_lineup_${squadId}`);
          if (cached) {
            const parsed = JSON.parse(cached);
            setFormation(FORMATIONS[parsed.formation] ? parsed.formation : "4-3-3");
            setAssignments(parsed.assignments || {});
          } else {
            setFormation(FORMATIONS[loadedFormation] ? loadedFormation : "4-3-3");
            setAssignments({});
          }
        }
      } catch (e) {
        setError(e.message);
      }
    })();
  }, [squadId, getToken]);

  const rosterById = useMemo(() => {
    const map = {};
    roster.forEach((p) => {
      const pid = getPlayerId(p);
      if (pid) map[pid] = p;
    });
    return map;
  }, [roster]);

  const slots = FORMATIONS[formation] || FORMATIONS["4-3-3"];
  const coords = FORMATION_COORDS[formation] || FORMATION_COORDS["4-3-3"];

  const lineupStats = useMemo(() => {
    const filled = slots.map((slot) => rosterById[assignments[slot]]).filter(Boolean);
    const rated = filled.filter((p) => Number(p.matchRating ?? p.match_rating) > 0);
    const avgRating = rated.length
      ? (
          rated.reduce((sum, p) => sum + Number(p.matchRating ?? p.match_rating), 0) /
          rated.length
        ).toFixed(1)
      : "—";
    const warnings = slots.filter((slot) => getSlotWarning(rosterById[assignments[slot]], slot)).length;
    return { filledCount: filled.length, avgRating, warnings };
  }, [slots, assignments, rosterById]);

  function handleSlotSelect(slot, newPlayerId) {
    setNotice("");
    setError("");
    setAssignments((prev) => {
      const next = { ...prev };
      if (!newPlayerId) {
        delete next[slot];
        return next;
      }
      // Prevent duplicate player across slots
      Object.keys(next).forEach((key) => {
        if (key !== slot && next[key] === newPlayerId) {
          delete next[key];
        }
      });
      next[slot] = newPlayerId;
      return next;
    });
  }

  function handlePitchNodeClick(slot) {
    if (!swapSlot) {
      setSwapSlot(slot);
      return;
    }
    if (swapSlot === slot) {
      setSwapSlot(null);
      return;
    }
    setAssignments((prev) => {
      const next = { ...prev };
      const a = next[swapSlot];
      const b = next[slot];
      if (b) next[swapSlot] = b;
      else delete next[swapSlot];
      if (a) next[slot] = a;
      else delete next[slot];
      return next;
    });
    setSwapSlot(null);
    setNotice(`Swapped ${swapSlot} ↔ ${slot} — click Save Lineup to publish.`);
  }

  async function saveLineup() {
    if (!squadId) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const validSlots = new Set(slots);
      const filteredAssignments = {};
      const positions = [];

      Object.entries(assignments).forEach(([slot, userId]) => {
        if (validSlots.has(slot) && userId) {
          filteredAssignments[slot] = userId;
          positions.push({ slot, userId });
        }
      });

      await coachApi.put(
        `/api/coach/squads/${squadId}/lineup`,
        { formation, positions },
        getToken
      );

      // Keep local backup synced with saved state
      localStorage.setItem(
        `elevn_lineup_${squadId}`,
        JSON.stringify({ formation, assignments: filteredAssignments })
      );

      setNotice("Lineup saved and published to your squad!");
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 text-slate-100">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-widest text-emerald-400">
            Coach Workspace / Lineup Builder
          </p>
          <h1 className="text-3xl font-bold">Lineup Builder</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <select
            value={squadId}
            onChange={(e) => setSquadId(e.target.value)}
            className="rounded-lg border border-[#354239] bg-[#141b16] px-3 py-2 text-sm"
          >
            {squads.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <select
            value={formation}
            onChange={(e) => {
              setFormation(e.target.value);
              setSwapSlot(null);
            }}
            className="rounded-lg border border-[#354239] bg-[#141b16] px-3 py-2 text-sm"
          >
            {Object.keys(FORMATIONS).map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
          <button
            onClick={saveLineup}
            disabled={saving}
            className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            {saving ? "Saving..." : "Save Lineup"}
          </button>
        </div>
      </div>

      {notice && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm text-emerald-300">
          {notice}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300">
          {error}
        </div>
      )}

      {/* Visual 2D Pitch Preview */}
      <div className="space-y-3 rounded-2xl border border-emerald-500/30 bg-[#0d1f16] p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-bold uppercase tracking-wider text-emerald-400">
              {formation} Pitch View
            </span>
            <span className="text-slate-400">• Tap any two players to swap</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full border border-white/10 bg-[#0B1117] px-2.5 py-1 text-slate-300">
              Selected: <strong className="text-white">{lineupStats.filledCount}/11</strong>
            </span>
            <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-emerald-300">
              Avg Rating: <strong>{lineupStats.avgRating}</strong>
            </span>
            {lineupStats.warnings > 0 && (
              <span className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-amber-300">
                ⚠ {lineupStats.warnings} fit alert{lineupStats.warnings > 1 ? "s" : ""}
              </span>
            )}
          </div>
        </div>

        {/* Pitch Canvas */}
        <div className="relative mx-auto aspect-[3/4] w-full max-w-md overflow-hidden rounded-xl border-2 border-emerald-400/30 bg-gradient-to-b from-[#0f3d26] via-[#134e30] to-[#0f3d26]">
          {/* Pitch Markings */}
          <div className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-white/20" />
          <div className="pointer-events-none absolute left-1/2 top-1/2 h-20 w-20 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/20" />
          <div className="pointer-events-none absolute left-1/2 top-0 h-16 w-44 -translate-x-1/2 border-x border-b border-white/20" />
          <div className="pointer-events-none absolute bottom-0 left-1/2 h-16 w-44 -translate-x-1/2 border-x border-t border-white/20" />

          {/* Player Nodes */}
          {slots.map((slot) => {
            const [x, y] = coords[slot] || [50, 50];
            const player = rosterById[assignments[slot]];
            const avatar = getPlayerAvatar(player);
            const warning = getSlotWarning(player, slot);
            const isSelectedForSwap = swapSlot === slot;

            return (
              <button
                key={slot}
                type="button"
                onClick={() => handlePitchNodeClick(slot)}
                style={{ left: `${x}%`, top: `${y}%` }}
                className="group absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center focus:outline-none"
                title={warning ? warning.text : player?.displayName || slot}
              >
                {/* Avatar Circle */}
                <div
                  className={`relative grid h-11 w-11 place-items-center overflow-hidden rounded-full border-2 text-xs font-bold shadow-lg transition ${
                    isSelectedForSwap
                      ? "scale-110 border-amber-300 bg-amber-400 text-slate-950 ring-4 ring-amber-400/30"
                      : warning?.level === "danger"
                      ? "border-red-400 bg-red-500/20 text-white ring-2 ring-red-500/40"
                      : warning?.level === "warn"
                      ? "border-amber-400 bg-amber-500/20 text-white"
                      : player
                      ? "border-emerald-300 bg-emerald-500 text-slate-950 group-hover:scale-105"
                      : "border-white/30 bg-[#0B1117]/85 text-slate-400 group-hover:border-emerald-400"
                  }`}
                >
                  {player && avatar ? (
                    <img
                      src={avatar}
                      alt={player.displayName || player.username}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <span>
                      {player ? getInitials(player.displayName || player.username) : "+"}
                    </span>
                  )}
                </div>

                {/* Position Tag Underneath Photo (e.g. CAM) */}
                <span
                  className={`-mt-2 z-10 rounded px-1.5 py-0.2 text-[9px] font-extrabold uppercase tracking-wide shadow ${
                    warning?.level === "danger"
                      ? "bg-red-500 text-white"
                      : warning?.level === "warn"
                      ? "bg-amber-400 text-slate-950"
                      : "bg-emerald-400 text-slate-950"
                  }`}
                >
                  {slot}
                </span>

                {/* Live Player Name */}
                {player && (
                  <span className="mt-0.5 max-w-[78px] truncate rounded bg-[#0B1117]/90 px-1.5 py-0.5 text-[10px] font-medium text-white">
                    {player.displayName || player.username}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Position Dropdowns */}
      <div className="grid gap-3 rounded-2xl border border-emerald-500/30 bg-[#0d1f16] p-4 sm:grid-cols-2 sm:p-6 lg:grid-cols-3">
        {slots.map((slot) => {
          const player = rosterById[assignments[slot]];
          const warning = getSlotWarning(player, slot);

          return (
            <div key={slot} className="rounded-xl border border-emerald-500/20 bg-[#0B1117]/90 p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-bold text-emerald-400">{slot}</label>
                {warning && (
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      warning.level === "danger"
                        ? "bg-red-500/20 text-red-300"
                        : "bg-amber-500/20 text-amber-300"
                    }`}
                  >
                    ⚠ {warning.text}
                  </span>
                )}
              </div>

              <select
                value={assignments[slot] || ""}
                onChange={(e) => handleSlotSelect(slot, e.target.value)}
                className="w-full rounded-lg border border-[#354239] bg-[#141b16] px-2.5 py-2 text-sm"
              >
                <option value="">— Select Player —</option>
                {roster.map((p) => {
                  const pid = getPlayerId(p);
                  const assignedElsewhere = Object.entries(assignments).find(
                    ([otherSlot, assignedId]) => otherSlot !== slot && assignedId === pid
                  );
                  return (
                    <option key={pid} value={pid} disabled={Boolean(assignedElsewhere)}>
                      {p.displayName || p.username} ({p.playerUuid})
                      {assignedElsewhere ? ` — in ${assignedElsewhere[0]}` : ""}
                    </option>
                  );
                })}
              </select>
            </div>
          );
        })}
      </div>
    </div>
  );
}