import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@clerk/clerk-react";
import { playerApi } from "../services/elevnApi";

export default function PlayerSquad() {
  const { getToken } = useAuth();
  const [invites, setInvites] = useState([]);
  const [squads, setSquads] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState(null);

  const loadSquadData = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [inviteRes, statsRes] = await Promise.all([
        playerApi.get("/api/player/invites", getToken),
        playerApi.get("/api/stats/me", getToken),
      ]);
      setInvites(inviteRes?.items || []);
      const slotList = Object.entries(statsRes?.slots || {}).map(([slot, sq]) => ({
        slot,
        ...sq,
      }));
      setSquads(slotList);
    } catch (err) {
      setError(err.message || "Could not load squad details.");
    } finally {
      setLoading(false);
    }
  }, [getToken]);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) loadSquadData();
    });
    return () => { active = false; };
  }, [loadSquadData]);

  async function handleInviteAction(inviteId, status) {
    setBusyId(inviteId);
    setError("");
    try {
      await playerApi.patch(`/api/player/invites/${inviteId}`, { status }, getToken);
      await loadSquadData();
    } catch (err) {
      setError(err.message || "Failed to respond to invite.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4 text-slate-100 md:p-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-widest text-emerald-400">
          Player Workspace / My Squad
        </p>
        <h1 className="mt-1 text-2xl font-bold text-white">My Squad & Invites</h1>
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/40 bg-red-950/30 p-3 text-sm text-red-200">
          {error}
        </div>
      )}

      {/* Pending Squad Invites */}
      <section className="rounded-2xl border border-[#2a352e] bg-[#141b16] p-5">
        <h2 className="text-sm font-bold uppercase tracking-wider text-emerald-400">
          Pending Invites ({invites.length})
        </h2>

        {loading ? (
          <p className="mt-3 text-sm text-slate-400">Loading invites...</p>
        ) : invites.length === 0 ? (
          <p className="mt-3 text-sm text-slate-400">No pending squad invitations.</p>
        ) : (
          <div className="mt-4 space-y-3">
            {invites.map((inv) => (
              <div
                key={inv.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#0B1117] p-4"
              >
                <div>
                  <p className="font-semibold text-white">{inv.squadName}</p>
                  <p className="text-xs text-slate-400">
                    Code: {inv.squadCode} • {inv.ageCategory || "Open"} • {inv.membershipType}
                  </p>
                </div>
                <div className="flex gap-2">
                  <button
                    disabled={busyId === inv.id}
                    onClick={() => handleInviteAction(inv.id, "ACCEPTED")}
                    className="rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-bold text-black hover:bg-emerald-400 disabled:opacity-50"
                  >
                    Accept
                  </button>
                  <button
                    disabled={busyId === inv.id}
                    onClick={() => handleInviteAction(inv.id, "DECLINED")}
                    className="rounded-lg border border-white/15 px-3.5 py-1.5 text-xs font-semibold text-slate-300 hover:bg-white/5 disabled:opacity-50"
                  >
                    Decline
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Active Squads */}
      <section className="rounded-2xl border border-[#2a352e] bg-[#141b16] p-5">
        <h2 className="text-sm font-bold uppercase tracking-wider text-emerald-400">
          My Squad ({squads.length})
        </h2>

        {loading ? (
          <p className="mt-3 text-sm text-slate-400">Loading squads...</p>
        ) : squads.length === 0 ? (
          <p className="mt-3 text-sm text-slate-400">
            You haven&apos;t joined a squad yet. Ask your coach to invite you using your Player ID.
          </p>
        ) : (
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {squads.map((sq) => (
              <div
                key={`${sq.slot}-${sq.code}`}
                className="rounded-xl border border-white/10 bg-[#0B1117] p-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-lg font-bold text-white">{sq.name}</p>
                  <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[10px] font-bold text-emerald-300">
                    {sq.slot}
                  </span>
                </div>
                <p className="mt-1 text-xs text-emerald-400">{sq.code}</p>
                <p className="mt-2 text-xs text-slate-400">
                  Role: {sq.role || "PLAYER"} • {sq.category || "Club"}
                </p>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}