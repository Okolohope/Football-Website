import { useEffect, useState } from "react";
import { useAuth } from "@clerk/clerk-react";
import { coachApi } from "../services/elevnApi";

export default function CoachTeamSettings() {
  const { getToken } = useAuth();
  const [me, setMe] = useState(null);
  const [squads, setSquads] = useState([]);
  const [squadId, setSquadId] = useState("");
  const [staffQ, setStaffQ] = useState("");
  const [staffHits, setStaffHits] = useState([]);
  const [invites, setInvites] = useState([]);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    (async () => {
      try {
        const [meRes, sqRes, invRes] = await Promise.all([
          coachApi.get("/api/coach/me", getToken),
          coachApi.get("/api/coach/squads", getToken),
          coachApi.get("/api/coach/staff-invites", getToken),
        ]);
        setMe(meRes);
        setSquads(sqRes.items || []);
        if (sqRes.items?.[0]) setSquadId(sqRes.items[0].id);
        setInvites(invRes.items || []);
      } catch (e) {
        setError(e.message);
      }
    })();
  }, [getToken]);

  async function searchStaff(e) {
    e.preventDefault();
    const res = await coachApi.get(`/api/coach/staff/search?q=${encodeURIComponent(staffQ)}`, getToken);
    setStaffHits(res.items || []);
  }

  async function inviteAssistant(coachUuid) {
    setError("");
    try {
      await coachApi.post(`/api/coach/squads/${squadId}/invite-assistant`, { coachUuid }, getToken);
      setNotice("Assistant Coach invite sent!");
    } catch (e) {
      setError(e.message);
    }
  }

  async function respondStaffInvite(inviteId, status) {
    await coachApi.patch(`/api/coach/staff-invites/${inviteId}`, { status }, getToken);
    setInvites((prev) => prev.filter((i) => i.id !== inviteId));
    setNotice(`Invite ${status.toLowerCase()}!`);
  }

  return (
    <div className="space-y-6 text-slate-100">
      <div>
        <p className="text-xs uppercase tracking-widest text-slate-400">Coach Workspace / Team Settings</p>
        <h1 className="text-3xl font-bold">Team Settings & Staff</h1>
      </div>

      {notice && <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm text-emerald-300">{notice}</div>}
      {error && <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300">{error}</div>}

      {/* Coach Profile & ELC UUID */}
      {me && (
        <div className="rounded-xl border border-emerald-500/30 bg-[#141b16] p-5 flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-xs uppercase text-slate-400">Your Coach Role</p>
            <p className="text-lg font-bold">{me.coachType === "ASSISTANT_COACH" ? "Assistant Coach" : "Head Coach"}</p>
          </div>
          <button
            onClick={() => {
              navigator.clipboard.writeText(me.coachUuid || "");
              setNotice(`Copied Coach ID: ${me.coachUuid}`);
            }}
            className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-2 text-sm font-bold text-emerald-300"
          >
            Coach UUID: {me.coachUuid || "Pending"} (Copy)
          </button>
        </div>
      )}

      {/* Pending Staff Invites (For Assistant Coaches) */}
      {invites.length > 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-[#141b16] p-5 space-y-3">
          <h2 className="text-sm font-bold text-amber-300">Pending Assistant Coach Invites</h2>
          {invites.map((inv) => (
            <div key={inv.id} className="flex items-center justify-between rounded-lg bg-[#0B1117] p-3">
              <div>
                <div className="font-semibold">{inv.squadName} ({inv.squadCode})</div>
                <div className="text-xs text-slate-400">Invited as Assistant Coach</div>
              </div>
              <div className="flex gap-2">
                <button onClick={() => respondStaffInvite(inv.id, "ACTIVE")} className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950">Accept</button>
                <button onClick={() => respondStaffInvite(inv.id, "DECLINED")} className="rounded-lg bg-white/10 px-3 py-1.5 text-xs">Decline</button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Invite Assistant Coach (For Head Coaches) */}
      {squads.length > 0 && (
        <div className="rounded-xl border border-[#2a352e] bg-[#141b16] p-5 space-y-4">
          <h2 className="text-base font-bold">Invite Assistant Coach</h2>
          <form onSubmit={searchStaff} className="grid gap-3 md:grid-cols-3">
            <select value={squadId} onChange={(e) => setSquadId(e.target.value)} className="rounded-lg border border-[#354239] bg-[#0B1117] px-3 py-2 text-sm">
              {squads.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.squadCode})</option>)}
            </select>
            <input
              placeholder="Search by ELC-xxxx UUID or username"
              value={staffQ}
              onChange={(e) => setStaffQ(e.target.value)}
              className="rounded-lg border border-[#354239] bg-[#0B1117] px-3 py-2 text-sm"
            />
            <button type="submit" className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-bold text-slate-950">
              Search Coach
            </button>
          </form>

          {staffHits.map((c) => (
            <div key={c.coachUuid} className="flex items-center justify-between rounded-lg bg-[#0B1117] p-3">
              <div>
                <div className="text-sm font-semibold">{c.displayName || c.username}</div>
                <div className="text-xs text-slate-400">{c.coachUuid} • {c.coachType}</div>
              </div>
              <button onClick={() => inviteAssistant(c.coachUuid)} className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950">
                Invite to Squad
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}