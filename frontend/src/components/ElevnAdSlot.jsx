import { useEffect, useState } from "react";
import { useAuth } from "@clerk/clerk-react";
import { COACH_API_BASE } from "../services/apiBase";

const API_URL = COACH_API_BASE;

export function ElevnAdSlot({ placement = "PLAYER_BANNER" }) {
  const { getToken, isSignedIn } = useAuth();
  const [ad, setAd] = useState(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const token = isSignedIn ? await getToken() : null;
        const headers = token ? { Authorization: `Bearer ${token}` } : {};
        const res = await fetch(`${API_URL}/api/ads/active?placement=${placement}`, { headers });
        if (!res.ok) return;
        const list = await res.json();
        if (active && list.length > 0) {
          if (placement === "SPLASH_POPUP" && sessionStorage.getItem(`seen_ad_${list[0].id}`)) {
            return;
          }
          setAd(list[0]);
        }
      } catch (error) {
        console.warn("Could not load ELEVN ad slot.", error);
      }
    })();
    return () => { active = false; };
  }, [placement, isSignedIn, getToken]);

  if (!ad || dismissed) return null;

  const closeSplash = () => {
    sessionStorage.setItem(`seen_ad_${ad.id}`, "1");
    setDismissed(true);
  };

  if (placement === "SPLASH_POPUP") {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
        <div className="relative w-full max-w-md overflow-hidden rounded-2xl border border-emerald-500/30 bg-[#0d1924] shadow-2xl">
          <div className="flex items-center justify-between bg-slate-950/90 px-4 py-2 text-xs text-slate-400">
            <span>Sponsored • {ad.isAdultOnly ? "18+ Only" : "ELEVN Partner"}</span>
            <button
              type="button"
              onClick={closeSplash}
              className="rounded-lg bg-white/10 px-2.5 py-1 font-bold text-white hover:bg-white/20"
            >
              Skip ✕
            </button>
          </div>
          {ad.targetUrl ? (
            <a href={ad.targetUrl} target="_blank" rel="noreferrer" onClick={closeSplash}>
              <img src={ad.imageUrl} alt={ad.title} className="max-h-[70vh] w-full object-cover" />
            </a>
          ) : (
            <img src={ad.imageUrl} alt={ad.title} className="max-h-[70vh] w-full object-cover" />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-xl border border-slate-700/70 bg-slate-900/60">
      <div className="flex items-center justify-between px-3 py-1 text-[10px] uppercase tracking-wider text-slate-400">
        <span>Sponsored</span>
        {ad.isAdultOnly && <span className="rounded bg-amber-500/20 px-1.5 text-amber-300">18+</span>}
      </div>
      {ad.targetUrl ? (
        <a href={ad.targetUrl} target="_blank" rel="noreferrer">
          <img src={ad.imageUrl} alt={ad.title} className="max-h-36 w-full object-cover" />
        </a>
      ) : (
        <img src={ad.imageUrl} alt={ad.title} className="max-h-36 w-full object-cover" />
      )}
    </div>
  );
}