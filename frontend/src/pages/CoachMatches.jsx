import { useEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/clerk-react";
import { coachApi } from "../services/elevnApi";
import { downloadFixtureCardAsImage } from "../utils/fixtureImageExport";

function FixtureGraphicCard({ title, badge, home, away, kickoff, venue, score }) {
  const cardRef = useRef(null);
  return (
    <div className="rounded-xl border border-emerald-500/20 bg-[#121a16] p-4">
      <div ref={cardRef} className="rounded-lg bg-[#0B1117] p-5 border border-emerald-500/30">
        <div className="flex items-center justify-between text-xs uppercase tracking-widest text-emerald-400">
          <span>{title}</span>
          <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 font-semibold">{badge}</span>
        </div>
        <div className="my-5 flex items-center justify-between gap-3 text-center">
          <div className="flex-1 text-lg font-bold text-white">{home}</div>
          <div className="rounded-md bg-emerald-500/15 px-3 py-1 text-sm font-extrabold text-emerald-300">
            {score || "VS"}
          </div>
          <div className="flex-1 text-lg font-bold text-white">{away}</div>
        </div>
        <div className="flex items-center justify-between border-t border-white/10 pt-3 text-xs text-slate-400">
          <span>{kickoff ? new Date(kickoff).toLocaleString() : "TBD"} • {venue || "Venue TBD"}</span>
          <span className="font-bold tracking-widest text-emerald-400">ELEVN</span>
        </div>
      </div>
      <div className="mt-3 flex justify-end">
        <button
          onClick={() => downloadFixtureCardAsImage(cardRef, `${home}-vs-${away}`)}
          className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20"
        >
          Download Fixture Image
        </button>
      </div>
    </div>
  );
}

export default function CoachMatches() {
  const { getToken } = useAuth();
  const [tab, setTab] = useState("friendly");
  const [squads, setSquads] = useState([]);
  const [friendlies, setFriendlies] = useState([]);
  const [form, setForm] = useState({ homeSquadId: "", awaySquadCode: "", opponentName: "", kickoffAt: "", venue: "" });
  const [error, setError] = useState("");

  useEffect(() => {
    (async () => {
      try {
        const [sq, fr] = await Promise.all([
          coachApi.get("/api/coach/squads", getToken),
          coachApi.get("/api/coach/matches/friendly", getToken),
        ]);
        setSquads(sq.items || []);
        setFriendlies(fr.items || []);
        if (sq.items?.[0]) setForm((f) => ({ ...f, homeSquadId: sq.items[0].id }));
      } catch (e) {
        setError(e.message);
      }
    })();
  }, [getToken]);

  async function createFriendly(e) {
    e.preventDefault();
    setError("");
    try {
      const created = await coachApi.post("/api/coach/matches/friendly", form, getToken);
      setFriendlies((prev) => [created, ...prev]);
      setForm((f) => ({ ...f, awaySquadCode: "", opponentName: "", kickoffAt: "", venue: "" }));
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="space-y-6 text-slate-100">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs uppercase tracking-widest text-slate-400">Coach Workspace / Matches</p>
          <h1 className="text-3xl font-bold">Matches</h1>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => setTab("friendly")}
            className={`rounded-lg px-4 py-2 text-sm font-semibold ${tab === "friendly" ? "bg-emerald-500 text-slate-950" : "bg-[#1a221d] text-slate-300"}`}
          >
            Friendly Matches
          </button>
          <button
            onClick={() => setTab("tournament")}
            className={`rounded-lg px-4 py-2 text-sm font-semibold ${tab === "tournament" ? "bg-emerald-500 text-slate-950" : "bg-[#1a221d] text-slate-300"}`}
          >
            Tournament Matches
          </button>
        </div>
      </div>

      {error && <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300">{error}</div>}

      {tab === "friendly" ? (
        <>
          <form onSubmit={createFriendly} className="grid gap-3 rounded-xl border border-[#2a352e] bg-[#1a221d] p-4 md:grid-cols-5">
            <select
              value={form.homeSquadId}
              onChange={(e) => setForm({ ...form, homeSquadId: e.target.value })}
              className="rounded-lg border border-[#354239] bg-[#141b16] px-3 py-2 text-sm"
              required
            >
              {squads.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.squadCode})</option>)}
            </select>
            <input
              placeholder="Opponent Squad ID (SE-xxxx)"
              value={form.awaySquadCode}
              onChange={(e) => setForm({ ...form, awaySquadCode: e.target.value })}
              className="rounded-lg border border-[#354239] bg-[#141b16] px-3 py-2 text-sm"
            />
            <input
              placeholder="Or External Team Name"
              value={form.opponentName}
              onChange={(e) => setForm({ ...form, opponentName: e.target.value })}
              className="rounded-lg border border-[#354239] bg-[#141b16] px-3 py-2 text-sm"
            />
            <input
              type="datetime-local"
              value={form.kickoffAt}
              onChange={(e) => setForm({ ...form, kickoffAt: e.target.value })}
              className="rounded-lg border border-[#354239] bg-[#141b16] px-3 py-2 text-sm"
              required
            />
            <div className="flex gap-2">
              <input
                placeholder="Venue"
                value={form.venue}
                onChange={(e) => setForm({ ...form, venue: e.target.value })}
                className="w-full rounded-lg border border-[#354239] bg-[#141b16] px-3 py-2 text-sm"
                required
              />
              <button type="submit" className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-bold text-slate-950">
                Add
              </button>
            </div>
          </form>

          <div className="grid gap-4 md:grid-cols-2">
            {friendlies.map((m) => (
              <FixtureGraphicCard
                key={m.id}
                title="Friendly Match"
                badge={m.status}
                home={m.homeSquadName || "My Squad"}
                away={m.opponentName}
                kickoff={m.kickoffAt}
                venue={m.venue}
                score={m.status === "COMPLETED" ? `${m.homeScore} - ${m.awayScore}` : null}
              />
            ))}
          </div>
        </>
      ) : (
        <div className="rounded-xl border border-[#2a352e] bg-[#1a221d] p-6 text-sm text-slate-300">
          Tournament fixtures automatically sync from your active <span className="font-semibold text-emerald-400">Tournaments (ELV-xxxx)</span> workspace. Open any published tournament to generate, swap, or download matchday graphics.
        </div>
      )}
    </div>
  );
}