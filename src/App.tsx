import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CheckCheck,
  Download,
  Layers,
  Lock,
  Moon,
  Plus,
  Send,
  ShieldCheck,
  Shuffle,
  Sun,
  X,
} from "lucide-react";
import { LayeredSvgStudio } from "./components/LayeredSvgStudio";
import { SecurityModal } from "./components/SecurityModal";
import {
  deriveSessionSecurity,
  decryptPayload,
  encryptPayload,
  type EphemeralIdentity,
  generateEphemeralIdentity,
} from "./lib/crypto";
import { sanitizeSvgMarkup, STARTER_LAYERED_SVGS } from "./lib/svgUtils";
import type { ChatMessage, MatchMode, MatchStatus, PresenceStats } from "./types/chat";

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function App() {
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return localStorage.getItem("twostranger:theme") === "dark";
  });

  const [activeTab, setActiveTab] = useState<"chat" | "studio">("chat");
  const [studioOpenDesktop, setStudioOpenDesktop] = useState<boolean>(false);
  const [securityModalOpen, setSecurityModalOpen] = useState<boolean>(false);

  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [status, setStatus] = useState<MatchStatus>("disconnected");
  const [stats, setStats] = useState<PresenceStats>({ online: 0, searching: 0, activeChats: 0 });
  const [interests, setInterests] = useState<string[]>([]);
  const [interestDraft, setInterestDraft] = useState<string>("");
  const [matchMode, setMatchMode] = useState<MatchMode>("instant");
  const [sharedInterests, setSharedInterests] = useState<string[]>([]);

  const [roomId, setRoomId] = useState<string | null>(null);
  const [ownFingerprint, setOwnFingerprint] = useState<string>("");
  const [peerFingerprint, setPeerFingerprint] = useState<string | null>(null);
  const [safetyCode, setSafetyCode] = useState<string | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState<string>("");
  const [strangerTyping, setStrangerTyping] = useState<boolean>(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);

  const [studioSvg, setStudioSvg] = useState<string>(() =>
    sanitizeSvgMarkup(STARTER_LAYERED_SVGS[0].svg)
  );

  const wsRef = useRef<WebSocket | null>(null);
  const identityRef = useRef<EphemeralIdentity | null>(null);
  const aesKeyRef = useRef<CryptoKey | null>(null);
  const activeRoomIdRef = useRef<string | null>(null);
  const statusRef = useRef<MatchStatus>("disconnected");
  const typingTimeoutRef = useRef<number | null>(null);
  const localTypingActiveRef = useRef<boolean>(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const interestsRef = useRef(interests);
  interestsRef.current = interests;
  const matchModeRef = useRef(matchMode);
  matchModeRef.current = matchMode;

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add("dark");
      localStorage.setItem("twostranger:theme", "dark");
    } else {
      root.classList.remove("dark");
      localStorage.setItem("twostranger:theme", "light");
    }
  }, [darkMode]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, strangerTyping]);

  const sendWs = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }, []);

  const ensureFreshIdentity = useCallback(async (): Promise<EphemeralIdentity> => {
    const fresh = await generateEphemeralIdentity();
    identityRef.current = fresh;
    setOwnFingerprint(fresh.fingerprint);
    return fresh;
  }, []);

  const startSearching = useCallback(
    async (rotateKey = true) => {
      setConnectionError(null);
      aesKeyRef.current = null;
      activeRoomIdRef.current = null;
      setRoomId(null);
      setPeerFingerprint(null);
      setSafetyCode(null);
      setSharedInterests([]);
      setStrangerTyping(false);
      setMessages([]);

      const identity =
        rotateKey || !identityRef.current
          ? await ensureFreshIdentity()
          : identityRef.current;

      const sent = sendWs({
        type: "queue:join",
        publicKey: identity.publicJwk,
        interests: interestsRef.current,
        matchMode: matchModeRef.current,
      });

      if (sent) {
        setStatus("searching");
      }
    },
    [ensureFreshIdentity, sendWs]
  );

  const handleNextStranger = useCallback(async () => {
    setConnectionError(null);
    aesKeyRef.current = null;
    activeRoomIdRef.current = null;
    setRoomId(null);
    setPeerFingerprint(null);
    setSafetyCode(null);
    setSharedInterests([]);
    setStrangerTyping(false);
    setMessages([]);

    const fresh = await ensureFreshIdentity();
    if (statusRef.current === "matched") {
      sendWs({
        type: "chat:leave",
        requeue: true,
        publicKey: fresh.publicJwk,
        interests: interestsRef.current,
        matchMode: matchModeRef.current,
      });
    } else {
      sendWs({
        type: "queue:join",
        publicKey: fresh.publicJwk,
        interests: interestsRef.current,
        matchMode: matchModeRef.current,
      });
    }
    setStatus("searching");
  }, [ensureFreshIdentity, sendWs]);

  const handleCancelSearch = useCallback(() => {
    sendWs({ type: "queue:leave" });
    setStatus("idle");
  }, [sendWs]);

  const handleDisconnectChat = useCallback(() => {
    aesKeyRef.current = null;
    activeRoomIdRef.current = null;
    setStrangerTyping(false);
    sendWs({ type: "chat:leave", requeue: false });
    setStatus("idle");
    setMessages((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        sender: "system",
        kind: "notice",
        body: "You ended the conversation. Ephemeral session keys have been cleared.",
        sentAt: Date.now(),
      },
    ]);
  }, [sendWs]);

  // Real-time WebSocket lifecycle
  useEffect(() => {
    let disposed = false;
    let reconnectTimer: number | null = null;
    let retryDelay = 1000;

    async function connect() {
      if (disposed) return;
      if (!identityRef.current) {
        await ensureFreshIdentity();
      }

      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed) {
          ws.close();
          return;
        }
        retryDelay = 1000;
        setWsConnected(true);
        setConnectionError(null);
      };

      ws.onmessage = async (event) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(event.data)) as Record<string, unknown>;
        } catch {
          return;
        }

        const type = typeof msg.type === "string" ? msg.type : "";

        switch (type) {
          case "session:ready": {
            setStatus((curr) => (curr === "disconnected" ? "idle" : curr));
            break;
          }

          case "presence:stats": {
            setStats({
              online: typeof msg.online === "number" ? msg.online : 0,
              searching: typeof msg.searching === "number" ? msg.searching : 0,
              activeChats: typeof msg.activeChats === "number" ? msg.activeChats : 0,
            });
            break;
          }

          case "queue:waiting": {
            setStatus("searching");
            break;
          }

          case "queue:cancelled": {
            setStatus("idle");
            break;
          }

          case "match:found": {
            const matchedRoomId = typeof msg.roomId === "string" ? msg.roomId : "";
            const peerKey = msg.peerPublicKey as JsonWebKey | undefined;
            const shared = Array.isArray(msg.sharedInterests)
              ? (msg.sharedInterests.filter((s) => typeof s === "string") as string[])
              : [];

            if (!matchedRoomId || !peerKey || !identityRef.current) return;

            try {
              const sec = await deriveSessionSecurity(
                identityRef.current.keyPair.privateKey,
                identityRef.current.publicJwk,
                peerKey,
                matchedRoomId
              );

              aesKeyRef.current = sec.aesKey;
              activeRoomIdRef.current = matchedRoomId;
              setRoomId(matchedRoomId);
              setPeerFingerprint(sec.peerFingerprint);
              setSafetyCode(sec.safetyCode);
              setSharedInterests(shared);
              setStrangerTyping(false);
              setStatus("matched");
              setMessages([
                {
                  id: crypto.randomUUID(),
                  sender: "system",
                  kind: "notice",
                  body:
                    shared.length > 0
                      ? `Connected with a stranger on ${shared.join(", ")}. Messages are end-to-end encrypted.`
                      : "Connected with a random stranger. Messages are end-to-end encrypted.",
                  sentAt: Date.now(),
                },
              ]);
            } catch {
              setConnectionError("Failed to establish encrypted session keys with peer.");
            }
            break;
          }

          case "match:partner_left": {
            if (msg.roomId && msg.roomId !== activeRoomIdRef.current) return;
            aesKeyRef.current = null;
            activeRoomIdRef.current = null;
            setStrangerTyping(false);
            setStatus("partner_left");
            setMessages((prev) => [
              ...prev,
              {
                id: crypto.randomUUID(),
                sender: "system",
                kind: "notice",
                body:
                  typeof msg.reason === "string"
                    ? `${msg.reason}. Session keys wiped.`
                    : "Stranger disconnected. Session keys wiped.",
                sentAt: Date.now(),
              },
            ]);
            break;
          }

          case "chat:message": {
            if (msg.roomId !== activeRoomIdRef.current || !aesKeyRef.current) return;
            const id = typeof msg.id === "string" ? msg.id : crypto.randomUUID();
            const iv = typeof msg.iv === "string" ? msg.iv : "";
            const ciphertext = typeof msg.ciphertext === "string" ? msg.ciphertext : "";
            if (!iv || !ciphertext) return;

            try {
              const decrypted = await decryptPayload(aesKeyRef.current, iv, ciphertext);
              const safeBody =
                decrypted.kind === "svg" ? sanitizeSvgMarkup(decrypted.body) : decrypted.body;
              if (!safeBody) return;

              setStrangerTyping(false);
              setMessages((prev) => {
                if (prev.some((m) => m.id === id)) return prev;
                return [
                  ...prev,
                  {
                    id,
                    sender: "stranger",
                    kind: decrypted.kind,
                    body: safeBody,
                    sentAt: decrypted.sentAt || Date.now(),
                    wirePreview: { iv, ciphertext },
                  },
                ];
              });
            } catch {
              setMessages((prev) => [
                ...prev,
                {
                  id: crypto.randomUUID(),
                  sender: "system",
                  kind: "notice",
                  body: "Received a packet that failed cryptographic authentication.",
                  sentAt: Date.now(),
                },
              ]);
            }
            break;
          }

          case "chat:ack": {
            const id = typeof msg.id === "string" ? msg.id : "";
            if (!id) return;
            setMessages((prev) =>
              prev.map((m) => (m.id === id ? { ...m, delivered: true } : m))
            );
            break;
          }

          case "chat:typing": {
            if (msg.roomId !== activeRoomIdRef.current) return;
            setStrangerTyping(Boolean(msg.isTyping));
            break;
          }

          case "error": {
            if (typeof msg.message === "string") {
              setConnectionError(msg.message);
            }
            break;
          }
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        setWsConnected(false);
        if (statusRef.current === "matched") {
          aesKeyRef.current = null;
          activeRoomIdRef.current = null;
          setStatus("partner_left");
        } else {
          setStatus("disconnected");
        }
        reconnectTimer = window.setTimeout(() => {
          retryDelay = Math.min(retryDelay * 1.5, 8000);
          connect();
        }, retryDelay);
      };
    }

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (typingTimeoutRef.current) window.clearTimeout(typingTimeoutRef.current);
      wsRef.current?.close();
    };
  }, [ensureFreshIdentity]);

  const sendEncryptedMessage = useCallback(
    async (kind: "text" | "svg", body: string) => {
      if (statusRef.current !== "matched" || !aesKeyRef.current || !activeRoomIdRef.current) {
        return;
      }

      const cleanBody = kind === "svg" ? sanitizeSvgMarkup(body) : body.trim();
      if (!cleanBody) return;

      const id = crypto.randomUUID();
      const sentAt = Date.now();
      const encrypted = await encryptPayload(aesKeyRef.current, {
        kind,
        body: cleanBody,
        sentAt,
      });

      setMessages((prev) => [
        ...prev,
        {
          id,
          sender: "me",
          kind,
          body: cleanBody,
          sentAt,
          delivered: false,
          wirePreview: encrypted,
        },
      ]);

      sendWs({
        type: "chat:message",
        id,
        iv: encrypted.iv,
        ciphertext: encrypted.ciphertext,
        sentAt,
      });

      if (localTypingActiveRef.current) {
        localTypingActiveRef.current = false;
        sendWs({ type: "chat:typing", isTyping: false });
      }
    },
    [sendWs]
  );

  async function handleSendText(e?: React.FormEvent) {
    if (e) e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    await sendEncryptedMessage("text", text);
  }

  function handleDraftChange(val: string) {
    setDraft(val);
    if (status !== "matched") return;

    if (val.trim().length > 0 && !localTypingActiveRef.current) {
      localTypingActiveRef.current = true;
      sendWs({ type: "chat:typing", isTyping: true });
    }

    if (typingTimeoutRef.current) {
      window.clearTimeout(typingTimeoutRef.current);
    }

    typingTimeoutRef.current = window.setTimeout(() => {
      if (localTypingActiveRef.current) {
        localTypingActiveRef.current = false;
        sendWs({ type: "chat:typing", isTyping: false });
      }
    }, 2000);
  }

  function handleAddInterest(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = interestDraft
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9\-_ ]/g, "")
      .slice(0, 24);
    if (!cleaned || interests.includes(cleaned) || interests.length >= 5) return;
    setInterests((prev) => [...prev, cleaned]);
    setInterestDraft("");
  }

  function handleRemoveInterest(tag: string) {
    setInterests((prev) => prev.filter((t) => t !== tag));
  }

  function handleExportTranscript() {
    const lines = messages
      .filter((m) => m.kind === "text" || m.kind === "notice")
      .map((m) => {
        const who = m.sender === "me" ? "You" : m.sender === "stranger" ? "Stranger" : "System";
        return `[${formatTime(m.sentAt)}] ${who}: ${m.body}`;
      })
      .join("\n");
    const blob = new Blob([lines], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `twostranger-chat-${Date.now()}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  const latestEncryptedMessage = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].wirePreview) return messages[i];
    }
    return null;
  }, [messages]);

  const primaryCtaLabel =
    status === "matched"
      ? "Next Stranger"
      : status === "searching"
      ? "Cancel"
      : "Connect";

  const handlePrimaryCta = () => {
    if (status === "matched") {
      void handleNextStranger();
    } else if (status === "searching") {
      handleCancelSearch();
    } else {
      void startSearching(true);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900 dark:bg-[#0B0F17] dark:text-slate-100">
      {/* Three-zone Top Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-xs dark:border-slate-800 dark:bg-[#0F1521]/95">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-8 px-4 py-3.5 sm:px-6">
          {/* Zone 1: Single text element wordmark */}
          <a
            href="#chat"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab("chat");
            }}
            className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0"
          >
            TwoStranger
          </a>

          {/* Zone 2: Concise single-line navigation links */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-300">
            <button
              type="button"
              onClick={() => setActiveTab("chat")}
              className={`transition-colors hover:text-slate-900 dark:hover:text-white whitespace-nowrap shrink-0 ${
                activeTab === "chat"
                  ? "text-slate-900 underline decoration-blue-600 decoration-2 underline-offset-6 dark:text-white"
                  : ""
              }`}
            >
              Chat Room
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("studio")}
              className={`transition-colors hover:text-slate-900 dark:hover:text-white whitespace-nowrap shrink-0 ${
                activeTab === "studio"
                  ? "text-slate-900 underline decoration-blue-600 decoration-2 underline-offset-6 dark:text-white"
                  : ""
              }`}
            >
              Layer Studio
            </button>
            <button
              type="button"
              onClick={() => setSecurityModalOpen(true)}
              className="transition-colors hover:text-slate-900 dark:hover:text-white whitespace-nowrap shrink-0"
            >
              Safety Code
            </button>
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              className="inline-flex items-center gap-1.5 transition-colors hover:text-slate-900 dark:hover:text-white whitespace-nowrap shrink-0"
            >
              {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              <span>{darkMode ? "Light" : "Dark"}</span>
            </button>
          </nav>

          {/* Zone 3: 1 Primary Action */}
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={handlePrimaryCta}
              disabled={!wsConnected}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                status === "searching"
                  ? "border border-slate-300 bg-white text-slate-800 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                  : "bg-blue-600 text-white hover:bg-blue-700"
              }`}
            >
              <Shuffle className="h-3.5 w-3.5" />
              <span>{primaryCtaLabel}</span>
            </button>
          </div>
        </div>

        {/* Mobile secondary view switcher */}
        <div className="flex items-center justify-between border-t border-slate-200 px-4 py-2 text-xs font-medium md:hidden dark:border-slate-800">
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => setActiveTab("chat")}
              className={
                activeTab === "chat"
                  ? "text-blue-600 dark:text-blue-400"
                  : "text-slate-600 dark:text-slate-400"
              }
            >
              Chat Room
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("studio")}
              className={
                activeTab === "studio"
                  ? "text-blue-600 dark:text-blue-400"
                  : "text-slate-600 dark:text-slate-400"
              }
            >
              Layer Studio
            </button>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSecurityModalOpen(true)}
              className="text-slate-600 dark:text-slate-400"
            >
              Safety Code
            </button>
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              aria-label="Toggle color theme"
              className="text-slate-600 dark:text-slate-400"
            >
              {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </header>

      {/* Main Workspace */}
      <main className="mx-auto flex w-full max-w-[1440px] flex-1 flex-col gap-6 p-4 sm:p-6 lg:flex-row">
        {activeTab === "studio" ? (
          <section className="flex-1 rounded-xl border border-slate-200 bg-white p-5 sm:p-6 dark:border-slate-800 dark:bg-slate-900">
            <LayeredSvgStudio
              svgMarkup={studioSvg}
              onChangeSvg={setStudioSvg}
              onSendSvgToChat={async (svg) => {
                await sendEncryptedMessage("svg", svg);
                setActiveTab("chat");
              }}
              isMatched={status === "matched"}
            />
          </section>
        ) : (
          <>
            {/* Primary Chat & Matchmaking Workspace */}
            <section className="flex min-h-[calc(100vh-140px)] flex-1 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
              {/* Session Bar inside Chat Container */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
                <div className="flex flex-wrap items-center gap-2.5 text-sm">
                  {status === "matched" ? (
                    <>
                      <span className="h-2 w-2 rounded-full bg-emerald-600 dark:bg-emerald-400" />
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        Connected to Stranger
                      </span>
                      {sharedInterests.length > 0 && (
                        <>
                          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
                            ·
                          </span>
                          <span className="text-xs text-slate-500 dark:text-slate-400">
                            Shared: {sharedInterests.join(", ")}
                          </span>
                        </>
                      )}
                    </>
                  ) : status === "searching" ? (
                    <>
                      <span className="h-2 w-2 rounded-full bg-blue-600 animate-pulse dark:bg-blue-400" />
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        Searching for a waiting stranger…
                      </span>
                    </>
                  ) : status === "partner_left" ? (
                    <span className="font-semibold text-slate-700 dark:text-slate-300">
                      Conversation Ended
                    </span>
                  ) : (
                    <span className="font-semibold text-slate-700 dark:text-slate-300">
                      {wsConnected ? "Ready to Connect" : "Connecting to Relay…"}
                    </span>
                  )}
                  <span aria-hidden="true" className="hidden sm:inline text-slate-300 dark:text-slate-700">
                    ·
                  </span>
                  <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                    {stats.online} online · {stats.searching} waiting · {stats.activeChats} chatting
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {safetyCode && (
                    <button
                      type="button"
                      onClick={() => setSecurityModalOpen(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-100 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300 whitespace-nowrap shrink-0"
                    >
                      <Lock className="h-3.5 w-3.5" />
                      <span className="font-mono">{safetyCode}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setStudioOpenDesktop((o) => !o)}
                    className={`hidden lg:inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      studioOpenDesktop
                        ? "border-blue-600 bg-blue-50 text-blue-700 dark:border-blue-500 dark:bg-blue-950/40 dark:text-blue-300"
                        : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
                    }`}
                  >
                    <Layers className="h-3.5 w-3.5" />
                    <span>Layer Studio</span>
                  </button>

                  {status === "matched" && (
                    <button
                      type="button"
                      onClick={handleDisconnectChat}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                    >
                      End Chat
                    </button>
                  )}
                </div>
              </div>

              {connectionError && (
                <div
                  role="alert"
                  className="border-b border-rose-200 bg-rose-50 px-5 py-2.5 text-xs text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-200"
                >
                  {connectionError}
                </div>
              )}

              {/* Idle or Searching State View */}
              {(status === "idle" || status === "searching" || status === "disconnected") &&
              messages.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center p-6 sm:p-10">
                  <div className="w-full max-w-xl space-y-8">
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
                          <ShieldCheck className="h-3.5 w-3.5" />
                          ECDH P-256 + AES-256-GCM
                        </span>
                      </div>

                      <h1 className="text-balance text-2xl font-bold tracking-tight text-slate-900 sm:text-4xl dark:text-white">
                        {status === "searching"
                          ? "Searching for another person waiting to connect."
                          : "Talk to a random stranger, end-to-end encrypted."}
                      </h1>

                      <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                        {status === "searching"
                          ? "You are now in the live queue with a fresh ephemeral P-256 keypair. You will pair automatically as soon as another person clicks Connect."
                          : "Click Connect when you are ready. You will be paired immediately with another user who also clicked Connect, with zero message history stored on the server."}
                      </p>

                      {/* Live Online Stats Strip */}
                      <div className="grid grid-cols-3 divide-x divide-slate-200 rounded-lg border border-slate-200 bg-slate-50/70 dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-950/50">
                        <div className="px-4 py-3">
                          <div className="font-mono text-xl font-semibold text-slate-900 dark:text-white">
                            {stats.online}
                          </div>
                          <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                            People Online
                          </div>
                        </div>
                        <div className="px-4 py-3">
                          <div className="font-mono text-xl font-semibold text-blue-600 dark:text-blue-400">
                            {stats.searching}
                          </div>
                          <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                            Waiting to Match
                          </div>
                        </div>
                        <div className="px-4 py-3">
                          <div className="font-mono text-xl font-semibold text-slate-900 dark:text-white">
                            {stats.activeChats}
                          </div>
                          <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                            Active Chats
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Optional Interest Tags & Match Mode */}
                    <div className="space-y-4 border-t border-slate-200 pt-6 dark:border-slate-800">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                          Optional Shared Interests (max 5)
                        </label>
                        <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800">
                          <button
                            type="button"
                            onClick={() => setMatchMode("instant")}
                            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                              matchMode === "instant"
                                ? "bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-white"
                                : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                            }`}
                          >
                            Instant Fallback
                          </button>
                          <button
                            type="button"
                            onClick={() => setMatchMode("interests_only")}
                            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                              matchMode === "interests_only"
                                ? "bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-white"
                                : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                            }`}
                          >
                            Interests Only
                          </button>
                        </div>
                      </div>

                      <form onSubmit={handleAddInterest} className="flex gap-2">
                        <input
                          type="text"
                          value={interestDraft}
                          onChange={(e) => setInterestDraft(e.target.value)}
                          placeholder="Add topic (e.g. music, coding, dhaka)..."
                          maxLength={24}
                          disabled={interests.length >= 5}
                          className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100"
                        />
                        <button
                          type="submit"
                          disabled={!interestDraft.trim() || interests.length >= 5}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-40 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          <span>Add</span>
                        </button>
                      </form>

                      {interests.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2">
                          {interests.map((tag) => (
                            <button
                              key={tag}
                              type="button"
                              onClick={() => handleRemoveInterest(tag)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                            >
                              <span>{tag}</span>
                              <X className="h-3 w-3 opacity-60" />
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Controls & Fingerprint */}
                    <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 pt-6 dark:border-slate-800">
                      <div className="space-y-1">
                        <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                          {status === "searching"
                            ? "Waiting for another user to click Connect…"
                            : "Manual connect mode · Ready when you are"}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          Ephemeral Key: {ownFingerprint || "Generating…"}
                        </div>
                      </div>

                      <div className="flex items-center gap-2.5">
                        {status === "searching" ? (
                          <button
                            type="button"
                            onClick={handleCancelSearch}
                            className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                          >
                            Cancel Search
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void startSearching(true)}
                            disabled={!wsConnected}
                            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-50"
                          >
                            <Shuffle className="h-3.5 w-3.5" />
                            <span>Connect</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                /* Active / Ended Encrypted Conversation View */
                <>
                  <div className="flex-1 space-y-4 overflow-y-auto p-5">
                    {messages.map((msg) => {
                      if (msg.kind === "notice") {
                        return (
                          <div
                            key={msg.id}
                            className="flex items-center justify-center py-1 text-center text-xs text-slate-500 dark:text-slate-400"
                          >
                            <span>{msg.body}</span>
                          </div>
                        );
                      }

                      const isMe = msg.sender === "me";
                      return (
                        <div
                          key={msg.id}
                          className={`flex flex-col ${isMe ? "items-end" : "items-start"}`}
                        >
                          <div
                            className={`max-w-[82%] sm:max-w-[70%] rounded-xl px-4 py-2.5 text-sm leading-relaxed ${
                              isMe
                                ? "bg-blue-600 text-white"
                                : "border border-slate-200 bg-slate-50 text-slate-900 dark:border-slate-800 dark:bg-slate-800/70 dark:text-slate-100"
                            }`}
                          >
                            {msg.kind === "svg" ? (
                              <div className="space-y-2">
                                <div
                                  className="overflow-hidden rounded-lg bg-white/95 p-2 dark:bg-slate-950/90 [&>svg]:max-h-64 [&>svg]:w-full [&>svg]:h-auto"
                                  dangerouslySetInnerHTML={{
                                    __html: sanitizeSvgMarkup(msg.body),
                                  }}
                                />
                                <div className="flex items-center justify-between gap-3 text-[11px] opacity-90">
                                  <span>Layered SVG Graphic</span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setStudioSvg(sanitizeSvgMarkup(msg.body));
                                      setStudioOpenDesktop(true);
                                    }}
                                    className="underline underline-offset-2 hover:opacity-100"
                                  >
                                    Edit Layers
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <p className="whitespace-pre-wrap break-words">{msg.body}</p>
                            )}
                          </div>

                          <div className="mt-1 flex items-center gap-1.5 px-1 font-mono text-[11px] text-slate-400 dark:text-slate-500">
                            <span>{formatTime(msg.sentAt)}</span>
                            {isMe &&
                              (msg.delivered ? (
                                <CheckCheck className="h-3 w-3 text-blue-500" />
                              ) : (
                                <Check className="h-3 w-3" />
                              ))}
                          </div>
                        </div>
                      );
                    })}

                    {strangerTyping && (
                      <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <span>Stranger is typing…</span>
                      </div>
                    )}

                    <div ref={messagesEndRef} />
                  </div>

                  {/* Composer or Post-Chat Action Bar */}
                  {status === "matched" ? (
                    <form
                      onSubmit={handleSendText}
                      className="border-t border-slate-200 bg-white p-3.5 sm:p-4 dark:border-slate-800 dark:bg-slate-900"
                    >
                      <div className="flex items-end gap-2.5">
                        <button
                          type="button"
                          onClick={() => {
                            if (window.innerWidth < 1024) {
                              setActiveTab("studio");
                            } else {
                              setStudioOpenDesktop((o) => !o);
                            }
                          }}
                          title="Open Editable Layered SVG Studio"
                          aria-label="Open Editable Layered SVG Studio"
                          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300 dark:hover:bg-slate-800"
                        >
                          <Layers className="h-4 w-4" />
                        </button>

                        <textarea
                          rows={1}
                          value={draft}
                          onChange={(e) => handleDraftChange(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.shiftKey) {
                              e.preventDefault();
                              void handleSendText();
                            }
                          }}
                          placeholder="Write an encrypted message…"
                          className="max-h-32 min-h-[40px] min-w-0 flex-1 resize-none rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100"
                        />

                        <button
                          type="submit"
                          disabled={!draft.trim()}
                          className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-xs font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-40 whitespace-nowrap shrink-0"
                        >
                          <Send className="h-3.5 w-3.5" />
                          <span className="hidden sm:inline">Send</span>
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-800 dark:bg-slate-950/60">
                      <span className="text-xs text-slate-600 dark:text-slate-400">
                        Keys wiped from memory. Ready for a new conversation.
                      </span>
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          onClick={handleExportTranscript}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>Save Transcript</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleNextStranger()}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-700 whitespace-nowrap shrink-0"
                        >
                          <Shuffle className="h-3.5 w-3.5" />
                          <span>Connect Next Stranger</span>
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </section>

            {/* Optional Side-by-Side Layered SVG Studio on Desktop */}
            {studioOpenDesktop && (
              <aside className="hidden w-full flex-col rounded-xl border border-slate-200 bg-white p-5 lg:flex lg:w-[430px] xl:w-[460px] dark:border-slate-800 dark:bg-slate-900">
                <LayeredSvgStudio
                  svgMarkup={studioSvg}
                  onChangeSvg={setStudioSvg}
                  onSendSvgToChat={async (svg) => {
                    await sendEncryptedMessage("svg", svg);
                  }}
                  isMatched={status === "matched"}
                  compact
                />
              </aside>
            )}
          </>
        )}
      </main>

      <SecurityModal
        open={securityModalOpen}
        onClose={() => setSecurityModalOpen(false)}
        ownFingerprint={ownFingerprint}
        peerFingerprint={peerFingerprint}
        safetyCode={safetyCode}
        roomId={roomId}
        latestEncryptedMessage={latestEncryptedMessage}
      />
    </div>
  );
}
