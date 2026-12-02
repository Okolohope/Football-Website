import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@clerk/clerk-react";
import { useParams } from "react-router-dom";
import { GO_API_BASE } from "../services/apiBase";

const API_URL = GO_API_BASE;

export default function ElevenMessages() {
  const { getToken } = useAuth();
  const { conversationId } = useParams();
  const [threads, setThreads] = useState([]);
  const [activeThread, setActiveThread] = useState(null);
  const [messages, setMessages] = useState([]);
  const [body, setBody] = useState("");
  const [search, setSearch] = useState("");
  const [players, setPlayers] = useState([]);
  const [error, setError] = useState("");

  const auth = useCallback(async (json = false) => {
    const token = await getToken();
    const value = token ? { Authorization: "Bearer " + token } : {};
    return json ? { ...value, "Content-Type": "application/json" } : value;
  }, [getToken]);

  const loadThreads = useCallback(async () => {
    const response = await fetch(`${API_URL}/api/messages`, { headers: await auth() });
    if (response.ok) setThreads(await response.json());
  }, [auth]);

  const openThread = useCallback(async (thread) => {
    setActiveThread(thread);
    setError("");
    const response = await fetch(`${API_URL}/api/messages/${thread.id}`, { headers: await auth() });
    if (response.ok) setMessages((await response.json()).reverse());
  }, [auth]);

  useEffect(() => {
    let active = true;
    (async () => {
      const response = await fetch(`${API_URL}/api/messages`, { headers: await auth() });
      if (response.ok) {
        const result = await response.json();
        if (active) setThreads(result);
      }
    })();
    return () => { active = false; };
  }, [auth]);

  useEffect(() => {
    const thread = threads.find((item) => item.id === conversationId);
    if (!thread || activeThread?.id === thread.id) return undefined;
    let active = true;
    (async () => {
      const response = await fetch(`${API_URL}/api/messages/${thread.id}`, { headers: await auth() });
      if (response.ok && active) {
        setActiveThread(thread);
        setMessages((await response.json()).reverse());
      }
    })();
    return () => { active = false; };
  }, [activeThread?.id, auth, conversationId, threads]);

  useEffect(() => {
    if (search.trim().length < 2) return undefined;
    let active = true;
    const timer = setTimeout(async () => {
      const response = await fetch(
        `${API_URL}/api/messages/search-users?q=${encodeURIComponent(search.trim())}`,
        { headers: await auth() }
      );
      if (response.ok) {
        const result = await response.json();
        if (active) setPlayers(result.items || []);
      }
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [auth, search]);

  const send = async (event) => {
    event.preventDefault();
    if (!body.trim()) return;
    if (!activeThread) {
      setError("Open or search for a player before sending.");
      return;
    }
    const response = await fetch(`${API_URL}/api/messages`, {
      method: "POST",
      headers: await auth(true),
      body: JSON.stringify({ conversationId: activeThread.id, body: body.trim() }),
    });
    if (response.status === 403) {
      setError("Only coaches, assistant coaches, and captains can post in Squad Groups.");
      return;
    }
    if (!response.ok) {
      setError(await response.text());
      return;
    }
    setBody("");
    await openThread(activeThread);
    await loadThreads();
  };

  const startDm = async (player) => {
    setError("");
    try {
      const response = await fetch(`${API_URL}/api/messages`, {
        method: "POST",
        headers: await auth(true),
        body: JSON.stringify({ playerUuid: player.userId || player.code, body: "Hi" }),
      });
      if (!response.ok) {
        setError((await response.text()) || "Could not start conversation.");
        return;
      }
      const data = await response.json();
      setSearch("");
      setPlayers([]);
      await loadThreads();
      await openThread({
        id: data.conversationId || data.id,
        title: player.displayName || player.username,
        kind: "DIRECT",
      });
    } catch (caught) {
      setError(caught.message);
    }
  };

  return (
    <section className={`eleven-messages-page ${activeThread ? "chat-open" : ""}`}>
      <aside className="eleven-inbox">
        <header><p>ELEVEN</p><h1>Messages</h1></header>
        <input
          className="eleven-message-search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search ELE UUID, name, or username"
        />
        {search.trim().length >= 2 && players.length > 0 && (
          <div className="eleven-player-search-results">
            {players.map((player) => (
              <button type="button" key={player.userId} onClick={() => startDm(player)}>
                <strong>{player.displayName || player.username}</strong>
                <small>{player.code || player.role}</small>
              </button>
            ))}
          </div>
        )}
        {threads.length === 0 && (
          <div className="eleven-pinned-empty">
            <strong>Pinned Squad Group</strong>
            <p>No squad conversation yet.</p>
          </div>
        )}
        {threads.map((thread) => (
          <button
            type="button"
            key={thread.id}
            className={`eleven-thread ${activeThread?.id === thread.id ? "active" : ""}`}
            onClick={() => openThread(thread)}
          >
            <b>{thread.kind === "SQUAD_GROUP" ? "SG" : thread.title?.charAt(0)}</b>
            <span>
              <strong>{thread.title}</strong>
              <small>{thread.preview || "Start a conversation"}</small>
            </span>
          </button>
        ))}
      </aside>

      <section className="eleven-chat">
        {activeThread ? (
          <>
            <header>
              <button type="button" className="eleven-chat-back" onClick={() => setActiveThread(null)}>‹</button>
              <div>
                <strong>{activeThread.title}</strong>
                <small>{activeThread.kind === "SQUAD_GROUP" ? "Official squad group" : "Direct message"}</small>
              </div>
            </header>
            <div className="eleven-chat-messages">
              {messages.map((message) => (
                <article key={message.id}>
                  <strong>{message.displayName}</strong>
                  <p>{message.body}</p>
                </article>
              ))}
              {messages.length === 0 && <p className="eleven-muted-copy">No messages yet.</p>}
            </div>
            {activeThread.kind === "SQUAD_GROUP" ? (
              <footer className="eleven-chat-locked">
                <span>🔒</span>
                <strong>Only coaches, assistant coaches, and captains can post</strong>
              </footer>
            ) : (
              <form className="eleven-chat-composer" onSubmit={send}>
                <input
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                  maxLength={4000}
                  placeholder="Message…"
                />
                <button type="submit">➤</button>
              </form>
            )}
          </>
        ) : (
          <div className="eleven-chat-empty"><span>11</span><p>Select a conversation</p></div>
        )}
      </section>
      {error && <div className="eleven-toast" role="status">{error}</div>}
    </section>
  );
}