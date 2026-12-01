import { useEffect, useMemo, useState } from "react";
import { useAuth } from "@clerk/clerk-react";
import { coachApi } from "../services/elevnApi";

const EMPTY_ROSTER = [];

function formatRsvp(rsvp) {
  const statuses = {
    ATTENDING: {
      label: "Attending",
      className: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
    },
    LATE: {
      label: "Running Late",
      className: "bg-amber-500/15 text-amber-300 border-amber-500/30",
    },
    RUNNING_LATE: {
      label: "Running Late",
      className: "bg-amber-500/15 text-amber-300 border-amber-500/30",
    },
    NOT_ATTENDING: {
      label: "Not Attending",
      className: "bg-red-500/15 text-red-300 border-red-500/30",
    },
  };
  return statuses[rsvp] || {
    label: "No Response",
    className: "bg-white/5 text-slate-400 border-white/10",
  };
}

function getInitials(name) {
  return (name || "PL")
    .split(" ")
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

export default function CoachAttendance() {
  const { getToken } = useAuth();
  const [squads, setSquads] = useState([]);
  const [squadId, setSquadId] = useState("");
  const [sessions, setSessions] = useState([]);
  const [sessionId, setSessionId] = useState("");
  const [attendance, setAttendance] = useState(null);
  const [busyUserId, setBusyUserId] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await coachApi.get("/api/coach/squads", getToken);
        const list = res.items || [];
        if (!active) return;
        setSquads(list);
        if (list[0]) setSquadId(list[0].id);
      } catch (caught) {
        if (active) setError(caught.message);
      }
    })();
    return () => { active = false; };
  }, [getToken]);

  useEffect(() => {
    if (!squadId) return undefined;
    let active = true;
    (async () => {
      try {
        const res = await coachApi.get(`/api/coach/trainings?squadId=${squadId}`, getToken);
        if (!active) return;
        const list = res.items || [];
        setSessions(list);
        setSessionId((current) => list.some((session) => session.id === current)
          ? current
          : list[0]?.id || "");
        if (!list.length) setAttendance(null);
      } catch (caught) {
        if (active) setError(caught.message);
      }
    })();
    return () => { active = false; };
  }, [squadId, getToken]);

  useEffect(() => {
    if (!sessionId) return undefined;
    let active = true;
    (async () => {
      try {
        const data = await coachApi.get(
          `/api/coach/trainings/${sessionId}/attendance`,
          getToken
        );
        if (active) setAttendance(data);
      } catch (caught) {
        if (active) setError(caught.message);
      }
    })();
    return () => { active = false; };
  }, [sessionId, getToken]);

  async function verifyPlayer(userId, coachStatus) {
    if (!sessionId) return;
    setBusyUserId(userId);
    setError("");
    try {
      await coachApi.patch(
        `/api/coach/trainings/${sessionId}/attendance/${userId}`,
        { coachStatus },
        getToken
      );
      const updated = await coachApi.get(
        `/api/coach/trainings/${sessionId}/attendance`,
        getToken
      );
      setAttendance(updated);
    } catch (caught) {
      setError(caught.message);
    } finally {
      setBusyUserId(null);
    }
  }

  const roster = attendance?.roster || EMPTY_ROSTER;
  const summary = useMemo(() => {
    const attending = roster.filter((row) => row.playerRsvp === "ATTENDING").length;
    const late = roster.filter(
      (row) => row.playerRsvp === "LATE" || row.playerRsvp === "RUNNING_LATE"
    ).length;
    const notAttending = roster.filter((row) => row.playerRsvp === "NOT_ATTENDING").length;
    const verified = roster.filter(
      (row) => row.coachStatus && row.coachStatus !== "UNVERIFIED"
    ).length;
    return { attending, late, notAttending, verified, total: roster.length };
  }, [roster]);

  return (
    <div className="mx-auto max-w-4xl space-y-5 text-slate-100">
      <div>
        <p className="text-[11px] font-bold uppercase tracking-widest text-emerald-400">
          Coach Workspace / Attendance
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-white sm:text-3xl">
          Attendance Verification
        </h1>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200">
          {error}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <select
          value={squadId}
          onChange={(event) => {
            setSquadId(event.target.value);
            setSessionId("");
            setSessions([]);
            setAttendance(null);
            setError("");
          }}
          className="w-full rounded-xl border border-[#2f3d34] bg-[#141b16] px-3.5 py-2.5 text-sm text-white outline-none focus:border-emerald-400"
        >
          {squads.length === 0 ? (
            <option value="">No squads available</option>
          ) : (
            squads.map((squad) => (
              <option key={squad.id} value={squad.id}>
                {squad.name} ({squad.squadCode})
              </option>
            ))
          )}
        </select>

        <select
          value={sessionId}
          onChange={(event) => {
            setSessionId(event.target.value);
            setAttendance(null);
            setError("");
          }}
          disabled={!sessions.length}
          className="w-full rounded-xl border border-[#2f3d34] bg-[#141b16] px-3.5 py-2.5 text-sm text-white outline-none focus:border-emerald-400 disabled:opacity-60"
        >
          {sessions.length === 0 ? (
            <option value="">No training sessions yet</option>
          ) : (
            sessions.map((session) => (
              <option key={session.id} value={session.id}>
                {session.title} — {new Date(session.scheduledAt).toLocaleString()}
              </option>
            ))
          )}
        </select>
      </div>

      {attendance && (
        <>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-xl border border-emerald-500/25 bg-[#141b16] p-3.5">
              <p className="text-[11px] uppercase tracking-wider text-slate-400">Attending</p>
              <p className="mt-1 text-2xl font-bold text-emerald-400">{summary.attending}</p>
            </div>
            <div className="rounded-xl border border-amber-500/25 bg-[#141b16] p-3.5">
              <p className="text-[11px] uppercase tracking-wider text-slate-400">Running Late</p>
              <p className="mt-1 text-2xl font-bold text-amber-400">{summary.late}</p>
            </div>
            <div className="rounded-xl border border-red-500/25 bg-[#141b16] p-3.5">
              <p className="text-[11px] uppercase tracking-wider text-slate-400">Not Attending</p>
              <p className="mt-1 text-2xl font-bold text-red-400">{summary.notAttending}</p>
            </div>
            <div className="rounded-xl border border-white/10 bg-[#141b16] p-3.5">
              <p className="text-[11px] uppercase tracking-wider text-slate-400">Verified</p>
              <p className="mt-1 text-2xl font-bold text-white">
                {summary.verified} <span className="text-sm font-normal text-slate-400">/ {summary.total}</span>
              </p>
            </div>
          </div>

          <div className="space-y-3">
            {roster.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[#2f3d34] bg-[#141b16] p-8 text-center text-sm text-slate-400">
                No active players in this squad yet.
              </div>
            ) : (
              roster.map((row) => {
                const rsvp = formatRsvp(row.playerRsvp);
                const isBusy = busyUserId === row.userId;
                return (
                  <div
                    key={row.userId}
                    className="space-y-3 rounded-2xl border border-[#2a352e] bg-[#141b16] p-4"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-emerald-500/40 bg-emerald-500/10 text-xs font-bold text-emerald-300">
                          {getInitials(row.displayName || row.username)}
                        </div>
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-white">
                            {row.displayName || row.username}
                          </p>
                          <p className="text-xs text-slate-400">{row.playerUuid}</p>
                        </div>
                      </div>
                      <span className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${rsvp.className}`}>
                        {rsvp.label}
                      </span>
                    </div>

                    {row.playerReason && (
                      <div className="rounded-xl border border-white/5 bg-[#0B1117] px-3 py-2 text-xs text-slate-300">
                        <span className="font-semibold text-slate-400">Reason: </span>
                        {row.playerReason}
                      </div>
                    )}

                    <div className="grid grid-cols-3 gap-2 pt-1">
                      {[
                        ["VERIFIED_PRESENT", "Present", "emerald"],
                        ["VERIFIED_LATE", "Late", "amber"],
                        ["VERIFIED_ABSENT", "Absent", "red"],
                      ].map(([status, label, color]) => (
                        <button
                          key={status}
                          type="button"
                          disabled={isBusy}
                          onClick={() => verifyPlayer(row.userId, status)}
                          className={`rounded-xl py-2 text-xs font-bold transition disabled:cursor-wait disabled:opacity-50 ${
                            row.coachStatus === status
                              ? color === "emerald"
                                ? "bg-emerald-500 text-slate-950 ring-2 ring-emerald-300/60"
                                : color === "amber"
                                  ? "bg-amber-400 text-slate-950 ring-2 ring-amber-200/60"
                                  : "bg-red-500 text-white ring-2 ring-red-300/60"
                              : color === "emerald"
                                ? "border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                                : color === "amber"
                                  ? "border border-amber-500/30 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"
                                  : "border border-red-500/30 bg-red-500/10 text-red-300 hover:bg-red-500/20"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </>
      )}
    </div>
  );
}
