import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/clerk-react";
import { useNavigate } from "react-router-dom";
import { ElevnAdSlot } from "../components/ElevnAdSlot";
import { GO_API_BASE } from "../services/apiBase";
import { uploadMedia } from "../services/mediaUpload";

const API_URL = GO_API_BASE;

export default function ElevenFeed() {
  const { getToken } = useAuth();
  const navigate = useNavigate();
  const [mode, setMode] = useState("CLIP");
  const [posts, setPosts] = useState([]);
  const [cursor, setCursor] = useState("");
  const [loading, setLoading] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const [toast, setToast] = useState("");
  const [postsUsed, setPostsUsed] = useState(0);
  const sentinel = useRef(null);
  const loadingRequest = useRef(false);

  const headers = useCallback(async (json = false) => {
    const token = await getToken();
    const value = token ? { Authorization: "Bearer " + token } : {};
    return json ? { ...value, "Content-Type": "application/json" } : value;
  }, [getToken]);

  const refreshQuota = useCallback(async () => {
    const response = await fetch(`${API_URL}/api/posts/quota`, { headers: await headers() });
    if (!response.ok) throw new Error("Could not load your post limit.");
    const quota = await response.json();
    setPostsUsed(quota.used);
  }, [headers]);

  const load = useCallback(async (nextCursor = "") => {
    if (loadingRequest.current) return;
    loadingRequest.current = true;
    try {
      const auth = await headers();
      setLoading(true);
      const query = nextCursor ? `?cursor=${encodeURIComponent(nextCursor)}` : "";
      const response = await fetch(`${API_URL}/api/posts/feed${query}`, { headers: auth });
      if (!response.ok) throw new Error("Could not load the feed.");
      const data = await response.json();
      setPosts((current) => nextCursor ? [...current, ...data] : data);
      setCursor(response.headers.get("X-Next-Cursor") || "");
    } catch (error) {
      setToast(error.message);
    } finally {
      loadingRequest.current = false;
      setLoading(false);
    }
  }, [headers]);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) load();
    });
    return () => { active = false; };
  }, [load]);
  useEffect(() => {
    let active = true;
    const updateQuota = () => {
      if (active) refreshQuota().catch((error) => setToast(error.message));
    };
    Promise.resolve().then(updateQuota);
    const interval = window.setInterval(updateQuota, 60_000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [refreshQuota]);
  useEffect(() => {
    if (!sentinel.current || !cursor) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting) load(cursor);
    }, { rootMargin: "300px" });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [cursor, load]);

  const follow = async (post) => {
    if (!post.authorUuid || post.authorUuid === "ELE") return;
    const auth = await headers();
    await fetch(`${API_URL}/api/users/${encodeURIComponent(post.authorUuid)}/follow`, {
      method: "POST",
      headers: auth,
    });
  };

  const share = async (post) => {
    const url = `${window.location.origin}/post/${post.id}`;
    const data = { title: "ELEVEN post", text: post.caption || "View this ELEVEN post", url };
    if (navigator.share && window.matchMedia("(max-width: 1023px)").matches) {
      await navigator.share(data);
    } else {
      await navigator.clipboard.writeText(url);
      setToast("Link copied!");
      setTimeout(() => setToast(""), 2200);
    }
  };

  const seeStats = async (post) => {
    await fetch(`${API_URL}/api/profile-views`, {
      method: "POST",
      headers: await headers(true),
      body: JSON.stringify({ playerUuid: post.authorUuid }),
    }).catch(() => {});
    navigate(`/player/${post.authorUuid}`);
  };

  const visiblePosts = posts.filter((post) => mode === "CLIP"
    ? post.postType === "CLIP"
    : post.postType !== "CLIP");

  return (
    <section className="eleven-feed-page">
      <header className="eleven-feed-header">
        <div>
          <p>ELEVEN</p>
          <h1>Home</h1>
        </div>
        <button type="button" onClick={() => setComposerOpen(true)} aria-label="Create clip or post">＋</button>
      </header>

      <ElevnAdSlot placement="PLAYER_BANNER" />

      <div className="eleven-feed-toggle" role="tablist" aria-label="Feed type">
        <button type="button" className={mode === "CLIP" ? "active" : ""} onClick={() => setMode("CLIP")}>Clips</button>
        <button type="button" className={mode === "STANDARD" ? "active" : ""} onClick={() => setMode("STANDARD")}>Posts</button>
      </div>

      {mode === "CLIP" ? (
        <div className="eleven-clips">
          {visiblePosts.map((post) => (
            <article className="eleven-clip" key={post.id}>
              {post.media?.[0]?.type === "video"
                ? <video src={post.media[0].url} controls playsInline muted loop />
                : post.media?.[0]?.url
                  ? <img src={post.media[0].url} alt="" />
                  : <div className="eleven-clip-empty">ELEVEN</div>}
              <div className="eleven-clip-overlay">
                <div className="eleven-clip-author">
                  <strong>{post.authorName}</strong>
                  <button type="button" onClick={() => follow(post)}>+ Follow</button>
                </div>
                {post.caption && <p>{post.caption}</p>}
              </div>
              <div className="eleven-clip-actions">
                <button type="button" onClick={() => share(post)}>↗<span>Share</span></button>
                <button type="button" onClick={() => seeStats(post)}>▥<span>Stats</span></button>
              </div>
            </article>
          ))}
          {visiblePosts.length === 0 && <p className="eleven-feed-empty">No clips yet. Create the first Eleven highlight.</p>}
        </div>
      ) : (
        <div className="eleven-posts">
          {visiblePosts.map((post) => (
            <article className="eleven-post" key={post.id}>
              <header>
                <div className="eleven-post-avatar">{post.authorName?.charAt(0)}</div>
                <div><strong>{post.authorName}</strong><small>{post.authorUuid}</small></div>
                <button type="button" onClick={() => follow(post)}>+ Follow</button>
              </header>
              {post.caption && <p>{post.caption}</p>}
              {post.media?.map((media, index) => media.type === "video"
                ? <video key={index} src={media.url} controls />
                : <img key={index} src={media.url} alt="" />)}
              <footer>
                <button type="button" onClick={() => share(post)}>↗ Share</button>
                <button type="button" onClick={() => seeStats(post)}>▥ See Stats</button>
              </footer>
            </article>
          ))}
          {visiblePosts.length === 0 && <p className="eleven-feed-empty">No posts yet. Share the first Eleven update.</p>}
        </div>
      )}
      <div ref={sentinel} className="eleven-feed-sentinel" />
      {loading && <p className="eleven-feed-loading">Loading…</p>}
      {composerOpen && <UploadComposer postsUsed={postsUsed} onQuotaChange={setPostsUsed} onClose={() => setComposerOpen(false)} onPublished={() => { setComposerOpen(false); setPosts([]); setCursor(""); load(); refreshQuota().catch((error) => setToast(error.message)); }} />}
      {toast && <div className="eleven-toast" role="status">{toast}</div>}
    </section>
  );
}

function UploadComposer({ postsUsed, onQuotaChange, onClose, onPublished }) {
  const { getToken } = useAuth();
  const [kind, setKind] = useState("CLIP");
  const [caption, setCaption] = useState("");
  const [file, setFile] = useState(null);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState("");
  const [publishing, setPublishing] = useState(false);

  const selectFile = (event) => {
    const nextFile = event.target.files?.[0];
    if (!nextFile) return;
    if (nextFile.type.startsWith("video/")) {
      const video = document.createElement("video");
      video.preload = "metadata";
      video.onloadedmetadata = () => {
        URL.revokeObjectURL(video.src);
        setDuration(Math.ceil(video.duration));
        if (video.duration > 300) setError("Clips and videos must be five minutes or shorter.");
      };
      video.src = URL.createObjectURL(nextFile);
    }
    setFile(nextFile);
  };

  const publish = async () => {
    setPublishing(true);
    setError("");
    try {
      if (!caption.trim() && !file) throw new Error("Add a caption or media.");
      if (duration > 300) throw new Error("Clips and videos must be five minutes or shorter.");
      const token = await getToken();
      const auth = token ? { Authorization: "Bearer " + token } : {};
      let media = [];
      if (file) {
        const uploaded = await uploadMedia(file, "post", getToken);
        media = [{ key: uploaded.objectKey, mediaType: uploaded.mediaType, durationSeconds: duration }];
      }
      const response = await fetch(`${API_URL}/api/posts`, {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ caption: caption.trim(), visibility: "public", postType: kind, media }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        if (result.error === "DAILY_POST_LIMIT_REACHED") onQuotaChange(result.used || 3);
        const caught = new Error(result.message || result.error || "Could not publish post.");
        caught.code = result.error;
        caught.data = result;
        throw caught;
      }
      onPublished();
    } catch (caught) {
      if (caught.code === "DAILY_POST_LIMIT_REACHED") onQuotaChange(caught.data?.used || 3);
      setError(caught.code === "DAILY_POST_LIMIT_REACHED"
        ? `${caught.message} (${Math.min(caught.data?.used ?? postsUsed, 3)}/3 posts used in the last 24h).`
        : caught.message);
    } finally {
      setPublishing(false);
    }
  };

  return (
    <div className="eleven-composer-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="eleven-composer" role="dialog" aria-modal="true" aria-label="Create content">
        <div className="eleven-composer-grip" />
        <header><h2>Create</h2><button type="button" onClick={onClose} aria-label="Close">×</button></header>
        <div className="eleven-composer-kind">
          <button type="button" className={kind === "CLIP" ? "active" : ""} onClick={() => setKind("CLIP")}>Highlight Clip</button>
          <button type="button" className={kind === "STANDARD" ? "active" : ""} onClick={() => setKind("STANDARD")}>Standard Post</button>
        </div>
        <p className="eleven-selected-file">{Math.min(postsUsed, 3)}/3 posts used in the last 24h</p>
        <textarea value={caption} onChange={(event) => setCaption(event.target.value)} maxLength={1000} placeholder="Share your football journey…" />
        <label className="eleven-media-picker">Choose photo or video<input type="file" accept="image/*,video/mp4,video/webm" onChange={selectFile} /></label>
        {file && <p className="eleven-selected-file">{file.name}</p>}
        {error && <p className="eleven-feed-error">{error}</p>}
        <button type="button" className="eleven-publish" onClick={publish} disabled={publishing || postsUsed >= 3}>{publishing ? "Publishing…" : "Publish"}</button>
      </section>
    </div>
  );
}
