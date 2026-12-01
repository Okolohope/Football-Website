import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth, useUser } from "@clerk/clerk-react";
import { listPublicTournaments } from "../services/coach";
import { coachApi } from "../services/elevnApi";

export default function PublicTournaments() {
  const { isSignedIn, getToken } = useAuth();
  const { user } = useUser();
  const navigate = useNavigate();

  const role = String(user?.publicMetadata?.role || "").toUpperCase();
  const isCoach = isSignedIn && role === "COACH";

  const [tournaments, setTournaments] = useState([]);
  const [squads, setSquads] = useState([]);
  const [selectedSquadId, setSelectedSquadId] = useState("");
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    (async () => {
      try {
        const list = await listPublicTournaments();
        setTournaments(list);
      } catch (e) {
        setError(e.message);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  useEffect(() => {
    if (!isCoach) return;
    (async () => {
      try {
        const res = await coachApi.get("/api/coach/squads", getToken);
        const list = res.items || [];
        setSquads(list);
        if (list[0]) setSelectedSquadId(list[0].id);
      } catch {
        // Coach has not created a squad yet
      }
    })();
  }, [isCoach, getToken]);

  async function handleRegister(tournament) {
    setError("");
    setNotice("");

    if (!isSignedIn) {
      navigate("/account");
      return;
    }
    if (!isCoach) {
      setError("Only coaches can register a squad. Share this page with your coach!");
      return;
    }
    if (!selectedSquadId) {
      setError("Create a squad in your Coach Workspace before registering.");
      return;
    }

    try {
      await coachApi.post(
        `/api/coach/tournaments/${tournament.id}/join`,
        { squadId: selectedSquadId },
        getToken,
      );
      setNotice(`Application sent for ${tournament.name}! Waiting for organizer approval.`);
    } catch (e) {
      setError(e.message);
    }
  }

  return (
    <div className="min-h-screen bg-[#0B1117] px-4 py-8 text-slate-100 sm:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <Link to="/" className="text-xs font-semibold text-emerald-400 hover:underline">
              ← Back to Home
            </Link>
            <h1 className="mt-1 text-3xl font-bold">ELEVN Tournaments</h1>
            <p className="text-sm text-slate-400">
              Browse open competitions. Coaches can register their squads directly.
            </p>
          </div>
          <Link
            to="/account"
            className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-bold text-slate-950"
          >
            {isSignedIn ? "Go to Workspace" : "Coach Sign In / Host"}
          </Link>
        </div>

        {isCoach && squads.length > 0 && (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-emerald-500/20 bg-[#141b16] p-4">
            <span className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
              Registering with Squad:
            </span>
            <select
              value={selectedSquadId}
              onChange={(e) => setSelectedSquadId(e.target.value)}
              className="rounded-lg border border-[#354239] bg-[#0B1117] px-3 py-1.5 text-sm"
            >
              {squads.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.ageCategory || "Squad"})
                </option>
              ))}
            </select>
          </div>
        )}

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

        {loading ? (
          <p className="text-sm text-slate-400">Loading tournaments...</p>
        ) : tournaments.length === 0 ? (
          <div className="rounded-xl border border-[#2a352e] bg-[#141b16] p-8 text-center text-sm text-slate-400">
            No published tournaments yet. Check back soon!
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {tournaments.map((t) => (
              <article
                key={t.id}
                className="flex flex-col justify-between rounded-xl border border-emerald-500/20 bg-[#141b16] p-5 space-y-4"
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs font-bold text-emerald-400">
                    <span>{t.ageCategory}</span>
                    <span>{t.format}</span>
                  </div>
                  <h2 className="text-xl font-bold text-white">{t.name}</h2>
                  <p className="text-xs text-slate-400">
                    {t.location} • {t.startDate} to {t.endDate}
                  </p>
                  {t.description && (
                    <p className="text-sm text-slate-300 line-clamp-2">{t.description}</p>
                  )}
                  <p className="text-xs text-slate-400">
                    Teams: <strong className="text-white">{t.approvedTeams || 0}/{t.maxTeams}</strong>
                  </p>
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-white/10 pt-3">
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(window.location.href);
                      setNotice("Tournament link copied — share it with your coach!");
                    }}
                    className="rounded-lg border border-white/15 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:text-white"
                  >
                    Share Link
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRegister(t)}
                    className="rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                  >
                    {isCoach ? "Register Squad" : "Register as Coach"}
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}