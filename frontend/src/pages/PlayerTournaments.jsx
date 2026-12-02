import { useEffect, useState } from "react";
import { useAuth } from "@clerk/clerk-react";
import { useNavigate } from "react-router-dom";
import { playerApi } from "../services/elevnApi";

export default function PlayerTournaments() {
  const { getToken } = useAuth();
  const navigate = useNavigate();
  const [fixtures, setFixtures] = useState([]);
  const [friendlies, setFriendlies] = useState([]);
  const [selectedRosters, setSelectedRosters] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [tRes, fRes] = await Promise.all([
          playerApi.get("/api/player/tournaments", getToken),
          playerApi.get("/api/player/matches/friendly", getToken),
        ]);
        if (active) {
          setFixtures(tRes.items || []);
          setFriendlies(fRes.items || []);
        }
      } catch (caught) {
        if (active) setError(caught.message);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [getToken]);

  async function openRosters(fixtureId) {
    setError("");
    try {
      const data = await playerApi.get(`/api/player/tournaments/fixtures/${fixtureId}/rosters`, getToken);
      setSelectedRosters(data);
    } catch (caught) {
      setError(caught.message);
    }
  }

  async function startDM(targetUserId) {
    setError("");
    try {
      const { conversationId } = await playerApi.post(
        "/api/messages/conversations/dm",
        { targetUserId },
        getToken
      );
      navigate(`/messages/${conversationId}`);
    } catch (caught) {
      setError(caught.message);
    }
  }

  return (
    <div className="mx-auto max-w-md space-y-5 pb-24 px-4 pt-4 text-slate-100">
      <h1 className="text-xl font-bold">My Matches & Tournaments</h1>
      {error && <p role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">{error}</p>}
      {loading && <p className="text-sm text-slate-400">Loading matches…</p>}

      <section className="space-y-3">
        <h2 className="text-xs font-semibold uppercase tracking-widest text-emerald-400">Tournaments</h2>
        {!loading && fixtures.length === 0 ? (
          <p className="rounded-xl border border-white/10 bg-[#121a16] p-4 text-sm text-slate-400">
            No active tournament fixtures yet.
          </p>
        ) : (
          fixtures.map((f) => (
            <div key={f.fixtureId} className="rounded-xl border border-emerald-500/20 bg-[#121a16] p-4 space-y-2">
              <div className="flex justify-between text-xs text-emerald-400 font-semibold">
                <span>{f.tournamentName}</span>
                <span>{f.tournamentCode}</span>
              </div>
              <div className="text-base font-bold">{f.homeTeam} vs {f.awayTeam}</div>
              <div className="text-xs text-slate-400">
                {f.kickoffAt ? new Date(f.kickoffAt).toLocaleString() : "Kickoff TBD"} • {f.venue}
              </div>
              <button
                onClick={() => openRosters(f.fixtureId)}
                className="w-full rounded-lg bg-emerald-500/15 py-2 text-xs font-semibold text-emerald-300"
              >
                View Teammates & Opponents
              </button>
            </div>
          ))
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-xs font-semibold uppercase tracking-widest text-slate-400">Friendly Matches</h2>
        {friendlies.map((m) => (
          <div key={m.id} className="rounded-xl border border-white/10 bg-[#121a16] p-4">
            <div className="text-sm font-bold">{m.homeTeam} vs {m.awayTeam}</div>
            <div className="text-xs text-slate-400">{new Date(m.kickoffAt).toLocaleString()} • {m.venue}</div>
          </div>
        ))}
      </section>

      {selectedRosters && (
        <div className="fixed inset-0 z-50 flex items-end bg-black/70 p-4">
          <div className="max-h-[75vh] w-full overflow-y-auto rounded-2xl border border-emerald-500/30 bg-[#0B1117] p-4 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold">Match Players</h3>
              <button onClick={() => setSelectedRosters(null)} className="text-xs text-slate-400">Close</button>
            </div>
            {["home", "away"].map((side) => (
              <div key={side} className="space-y-2">
                <p className="text-xs uppercase tracking-wider text-emerald-400">{side} Squad</p>
                {(selectedRosters[side] || []).map((p) => (
                  <div key={p.userId} className="flex items-center justify-between rounded-lg bg-[#121a16] p-2.5">
                    <div>
                      <div className="text-sm font-semibold">{p.displayName || p.username}</div>
                      <div className="text-xs text-slate-400">{p.playerUuid}</div>
                    </div>
                    <button
                      onClick={() => startDM(p.userId)}
                      className="rounded-lg bg-emerald-500 px-3 py-1 text-xs font-bold text-slate-950"
                    >
                      Message
                    </button>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}