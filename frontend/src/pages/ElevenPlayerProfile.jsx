import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@clerk/clerk-react";
import { useNavigate, useParams } from "react-router-dom";
import { GO_API_BASE } from "../services/apiBase";
import { uploadMedia } from "../services/mediaUpload";

const API_URL = GO_API_BASE;

export default function ElevenPlayerProfile() {
  const { uuid } = useParams();
  const { getToken } = useAuth();
  const navigate = useNavigate();
  const [profile, setProfile] = useState(null);
  const [error, setError] = useState("");
  const [clipFile, setClipFile] = useState(null);
  const [clipTitle, setClipTitle] = useState("");
  const [clipError, setClipError] = useState("");
  const [clipBusy, setClipBusy] = useState(false);

  const loadProfile = useCallback(async () => {
    try {
      const token = await getToken();
      const response = await fetch(`${API_URL}/api/player/${encodeURIComponent(uuid)}`, {
        headers: token ? { Authorization: "Bearer " + token } : {},
      });
      if (!response.ok) { setError("Player profile could not be loaded."); return; }
      setProfile(await response.json());
    } catch {
      setError("Player profile could not be loaded.");
    }
  }, [uuid, getToken]);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) loadProfile();
    });
    return () => { active = false; };
  }, [loadProfile]);

  const follow = async () => {
    const token = await getToken();
    await fetch(`${API_URL}/api/users/${encodeURIComponent(uuid)}/follow`, {
      method: "POST",
      headers: token ? { Authorization: "Bearer " + token } : {},
    });
  };

  const messagePlayer = async () => {
    const token = await getToken();
    const response = await fetch(`${API_URL}/api/messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      body: JSON.stringify({ playerUuid: uuid, body: "Hey!" }),
    });
    if (response.ok) {
      const data = await response.json();
      navigate(`/messages/${data.conversationId || data.id}`);
    }
  };

  const uploadClip = async () => {
    if (!clipFile) return;
    setClipBusy(true);
    setClipError("");
    try {
      const uploaded = await uploadMedia(clipFile, "clip", getToken);
      const token = await getToken();
      const response = await fetch(`${API_URL}/api/clips`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: "Bearer " + token } : {}),
        },
        body: JSON.stringify({
          objectKey: uploaded.objectKey,
          title: clipTitle.trim(),
          mediaType: uploaded.mediaType,
        }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        const failure = new Error(result.message || result.error || "Could not save profile clip.");
        failure.code = result.error;
        throw failure;
      }
      setClipFile(null);
      setClipTitle("");
      await loadProfile();
    } catch (caught) {
      setClipError(caught.code === "CLIP_LIMIT_REACHED"
        ? "5/5 profile clips are in use. Delete one of your clips below before retrying."
        : caught.message);
    } finally {
      setClipBusy(false);
    }
  };

  const deleteClip = async (clipId) => {
    setClipError("");
    try {
      const token = await getToken();
      const response = await fetch(`${API_URL}/api/clips/${encodeURIComponent(clipId)}`, {
        method: "DELETE",
        headers: token ? { Authorization: "Bearer " + token } : {},
      });
      if (!response.ok) throw new Error("Could not delete profile clip.");
      await loadProfile();
    } catch (caught) {
      setClipError(caught.message);
    }
  };

  if (error) return <section className="eleven-stats-page"><p className="eleven-feed-error">{error}</p></section>;
  if (!profile) return <section className="eleven-stats-page"><p className="eleven-feed-loading">Loading player…</p></section>;

  return (
    <section className="eleven-stats-page">
      <header className="eleven-page-header">
        <div className="eleven-profile-avatar">{profile.avatarUrl ? <img src={profile.avatarUrl} alt="" /> : profile.displayName?.charAt(0)}</div>
        <div><h1>{profile.displayName}</h1><p>{uuid} · @{profile.username}</p>{profile.position && <p>{profile.position}</p>}</div>
        <div style={{ display: "flex", gap: "0.5rem" }}>
          <button type="button" className="eleven-share-profile" onClick={follow}>+ Follow</button>
          <button type="button" className="eleven-share-profile" onClick={messagePlayer}>Message</button>
        </div>
      </header>
      <div className="eleven-follow-counts"><button type="button"><strong>{profile.followersCount}</strong><span>Followers</span></button><button type="button"><strong>{profile.followingCount}</strong><span>Following</span></button></div>
      {profile.statsVisible
        ? <div className="eleven-stats-grid"><article><strong>{profile.metrics?.matches || 0}</strong><span>Matches</span></article><article><strong>{profile.metrics?.goals || 0}</strong><span>Goals</span></article><article><strong>{profile.metrics?.assists || 0}</strong><span>Assists</span></article><article><strong>{profile.metrics?.rating ? Number(profile.metrics.rating).toFixed(1) : "0.0"}</strong><span>Avg Rating</span></article></div>
        : <div className="eleven-no-squad"><strong>Private stats</strong><p>This player's stats privacy is set to {profile.statsPrivacy.replace("_", " ").toLowerCase()}.</p></div>}
      <section className="eleven-profile-clips">
        <header><h2>Profile clips</h2><span>{profile.clips?.length || 0}/5</span></header>
        {profile.isOwner && (profile.clips?.length || 0) >= 5
          && <p className="eleven-feed-error">5/5 profile clips used. Delete one below before uploading another.</p>}
        {clipError && <p className="eleven-feed-error" role="alert">{clipError}</p>}
        <div className="eleven-profile-clips-grid">
          {(profile.clips || []).map((clip) => (
            <article key={clip.id}>
              {clip.mediaType === "video"
                ? <video src={clip.url} controls playsInline />
                : <img src={clip.url} alt={clip.title || "Player highlight"} />}
              {(clip.title || clip.caption) && <p>{clip.title || clip.caption}</p>}
              {profile.isOwner && <button type="button" onClick={() => deleteClip(clip.id)}>Delete</button>}
            </article>
          ))}
          {profile.clips?.length === 0 && <p>No profile clips yet.</p>}
        </div>
        {profile.isOwner && (
          <div className="eleven-profile-clip-upload">
            <label className="eleven-media-picker">
              Choose highlight
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,video/mp4,video/webm"
                disabled={(profile.clips?.length || 0) >= 5 || clipBusy}
                onChange={(event) => setClipFile(event.target.files?.[0] || null)}
              />
            </label>
            {clipFile && <p className="eleven-selected-file">{clipFile.name}</p>}
            <input
              value={clipTitle}
              onChange={(event) => setClipTitle(event.target.value)}
              maxLength={100}
              placeholder="Highlight title (optional)"
              disabled={(profile.clips?.length || 0) >= 5 || clipBusy}
            />
            <button
              type="button"
              className="eleven-publish"
              onClick={uploadClip}
              disabled={!clipFile || clipBusy || (profile.clips?.length || 0) >= 5}
            >
              {clipBusy ? "Uploading…" : "Add profile clip"}
            </button>
          </div>
        )}
      </section>
    </section>
  );
}