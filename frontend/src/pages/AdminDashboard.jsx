import { useCallback, useEffect, useState } from "react";
import { SignIn, UserButton, useAuth, useUser } from "@clerk/clerk-react";
import { COACH_API_BASE } from "../services/apiBase";

const API_URL = COACH_API_BASE;

export default function AdminDashboard() {
  const { isLoaded, isSignedIn, sessionId, getToken } = useAuth();
  const { user } = useUser();

  // Security Gate State: null = checking, true = verified admin, false = unauthorized
  const [isAdminVerified, setIsAdminVerified] = useState(null);
  const [verifiedSessionId, setVerifiedSessionId] = useState(null);

  const [ads, setAds] = useState([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // New Ad Form
  const [title, setTitle] = useState("");
  const [placement, setPlacement] = useState("SPLASH_POPUP");
  const [targetUrl, setTargetUrl] = useState("");
  const [isAdultOnly, setIsAdultOnly] = useState(false);
  const [imageFile, setImageFile] = useState(null);
  const [uploading, setUploading] = useState(false);

  const fetchWithAuth = useCallback(
    async (url, options = {}) => {
      const token = await getToken();
      if (!token) {
        throw new Error("NO_TOKEN");
      }
      return fetch(url, {
        ...options,
        headers: {
          ...(options.headers || {}),
          Authorization: `Bearer ${token}`,
        },
      });
    },
    [getToken]
  );

  const loadAll = useCallback(async () => {
    setError("");
    try {
      const adsRes = await fetchWithAuth(`${API_URL}/api/admin/ads`);

      if (adsRes.status === 401 || adsRes.status === 403) {
        setIsAdminVerified(false);
        setVerifiedSessionId(sessionId);
        return;
      }

      if (!adsRes.ok) throw new Error(`Could not load ads (${adsRes.status}).`);

      setAds(await adsRes.json());
      setIsAdminVerified(true);
      setVerifiedSessionId(sessionId);
    } catch (e) {
      if (e.message === "NO_TOKEN") {
        setIsAdminVerified(false);
        setVerifiedSessionId(sessionId);
      } else {
        setError(e.message);
      }
    }
  }, [fetchWithAuth, sessionId]);

  useEffect(() => {
    if (!isLoaded) return;
    if (!isSignedIn || !sessionId) {
      return;
    }
    let active = true;
    Promise.resolve().then(() => {
      if (active) loadAll();
    });
    return () => { active = false; };
  }, [isLoaded, isSignedIn, sessionId, loadAll]);

  // 1. Wait for Clerk SDK
  if (!isLoaded) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#07111a] text-sm text-slate-400">
        Initializing security session...
      </div>
    );
  }

  // 2. If signed out, let admin sign in directly on /admin without needing a player/coach profile
  if (!isSignedIn) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#07111a] p-6 text-white">
        <p className="mb-4 text-xs font-bold uppercase tracking-widest text-emerald-400">
          ELEVN Restricted Admin Portal
        </p>
        <SignIn routing="hash" />
      </div>
    );
  }

  // 3. Signed in, but not whitelisted in ELEVN_ADMIN_CLERK_IDS
  if (isAdminVerified === false && verifiedSessionId === sessionId) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#07111a] p-6 text-center text-white">
        <div className="max-w-md space-y-4 rounded-2xl border border-red-500/40 bg-[#0d1c29] p-6">
          <h1 className="text-xl font-bold text-red-400">403 — Unauthorized Access</h1>
          <p className="text-sm text-slate-300">
            Your account is not whitelisted as an ELEVN Administrator.
          </p>
          <div className="rounded-lg bg-slate-950 p-3 text-left text-xs text-slate-400">
            <p className="font-semibold text-slate-200">Your Clerk User ID:</p>
            <code className="mt-1 block select-all break-all text-emerald-400">{user?.id}</code>
          </div>
          <div className="flex justify-center gap-3 pt-2">
            <a
              href="/"
              className="rounded-lg bg-slate-800 px-4 py-2 text-xs font-bold text-white hover:bg-slate-700"
            >
              Return Home
            </a>
            <UserButton />
          </div>
        </div>
      </div>
    );
  }

  // 4. Checking clearance with backend
  if (isAdminVerified !== true || verifiedSessionId !== sessionId) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#07111a] p-6 text-sm text-slate-400">
        {error ? (
          <>
            <p role="alert" className="text-center text-red-300">{error}</p>
            <button type="button" onClick={loadAll} className="rounded-lg bg-slate-800 px-4 py-2 text-white">
              Retry
            </button>
          </>
        ) : "Verifying admin clearance..."}
      </div>
    );
  }

  async function createAd(e) {
    e.preventDefault();
    if (!imageFile || !title.trim()) return setError("Ad title and image are required.");
    setUploading(true);
    setError("");
    try {
      const formData = new FormData();
      formData.append("title", title);
      formData.append("placement", placement);
      formData.append("targetUrl", targetUrl);
      formData.append("isAdultOnly", String(isAdultOnly));
      formData.append("image", imageFile);

      const res = await fetchWithAuth(`${API_URL}/api/admin/ads`, {
        method: "POST",
        body: formData,
      });
      if (!res.ok) throw new Error("Failed to publish ad.");
      setTitle("");
      setTargetUrl("");
      setIsAdultOnly(false);
      setImageFile(null);
      setNotice("Ad published live and logged to audit trail!");
      await loadAll();
    } catch (e) {
      setError(e.message);
    } finally {
      setUploading(false);
    }
  }

  async function toggleAd(id) {
    try {
      const response = await fetchWithAuth(`${API_URL}/api/admin/ads/${id}/toggle`, { method: "PATCH" });
      if (!response.ok) throw new Error(`Could not update ad (${response.status}).`);
      await loadAll();
    } catch (e) {
      setError(e.message);
    }
  }

  async function deleteAd(id) {
    try {
      const response = await fetchWithAuth(`${API_URL}/api/admin/ads/${id}`, { method: "DELETE" });
      if (!response.ok) throw new Error(`Could not delete ad (${response.status}).`);
      await loadAll();
    } catch (e) {
      setError(e.message);
    }
  }

  return (
    <div className="min-h-screen bg-[#07111a] p-6 text-white">
      <div className="mx-auto max-w-5xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-widest text-emerald-400">ELEVN Control Center</p>
            <h1 className="text-2xl font-bold">Admin Dashboard</h1>
            <p className="text-xs text-slate-400">Signed in as: {user?.primaryEmailAddress?.emailAddress || user?.id}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-bold text-slate-950">
              Splash Screen & Ads ({ads.length})
            </span>
            <UserButton />
          </div>
        </div>

        {error && <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200">{error}</div>}
        {notice && <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm text-emerald-200">{notice}</div>}

        <div className="grid gap-6 lg:grid-cols-2">
            <form onSubmit={createAd} className="space-y-4 rounded-2xl border border-slate-800 bg-[#0d1c29] p-5">
              <h2 className="text-lg font-bold">Launch New Ad / Splash Screen</h2>
              <input
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
                placeholder="Campaign Name (e.g. Monster Energy / Bet9ja Promo)"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
              <select
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
                value={placement}
                onChange={(e) => setPlacement(e.target.value)}
              >
                <option value="SPLASH_POPUP">Loading / Splash Pop-up Screen</option>
                <option value="PLAYER_BANNER">Player Feed Banner</option>
                <option value="COACH_BANNER">Coach Workspace Banner</option>
              </select>
              <input
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
                placeholder="Destination URL (optional, e.g. https://...)"
                value={targetUrl}
                onChange={(e) => setTargetUrl(e.target.value)}
              />
              <input
                type="file"
                accept="image/*"
                onChange={(e) => setImageFile(e.target.files?.[0] || null)}
                className="block w-full text-xs text-slate-300"
              />
              <label className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                <input
                  type="checkbox"
                  checked={isAdultOnly}
                  onChange={(e) => setIsAdultOnly(e.target.checked)}
                />
                <span>
                  <strong>18+ Age-Restricted Ad (Betting / Energy Drinks):</strong> Automatically hides this ad from all players under 18 and logged-out visitors.
                </span>
              </label>
              <button
                type="submit"
                disabled={uploading}
                className="w-full rounded-xl bg-emerald-500 py-2.5 text-sm font-bold text-slate-950 hover:bg-emerald-400"
              >
                {uploading ? "Uploading..." : "Publish Ad Now"}
              </button>
            </form>

            <div className="space-y-3">
              <h2 className="text-lg font-bold">Active & Paused Ads</h2>
              {ads.map((ad) => (
                <div key={ad.id} className="flex items-center gap-4 rounded-xl border border-slate-800 bg-[#0d1c29] p-3">
                  <img src={ad.imageUrl} alt={ad.title} className="h-16 w-24 rounded-lg object-cover" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-bold text-sm">{ad.title}</p>
                    <p className="text-xs text-slate-400">
                      {ad.placement} • {ad.isAdultOnly ? "🔞 18+ Only" : "All Ages"}
                    </p>
                    {ad.createdBy && <p className="truncate text-[10px] text-slate-500">By: {ad.createdBy}</p>}
                  </div>
                  <button
                    onClick={() => toggleAd(ad.id)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-bold ${ad.isActive ? "bg-emerald-500/20 text-emerald-300" : "bg-slate-700 text-slate-300"}`}
                  >
                    {ad.isActive ? "Live" : "Paused"}
                  </button>
                  <button onClick={() => deleteAd(ad.id)} className="text-xs text-red-400 hover:underline">
                    Delete
                  </button>
                </div>
              ))}
            </div>
          </div>
      </div>
    </div>
  );
}