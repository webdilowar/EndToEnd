import "dotenv/config";
import crypto from "crypto";
import express from "express";
import fs from "fs";
import http from "http";
import path from "path";
import { fileURLToPath } from "url";
import { GoogleGenAI } from "@google/genai";
import { WebSocket, WebSocketServer } from "ws";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === "production";

// Dedicated v1beta client for Nano Banana 3 layered SVG capabilities
const imageBetaAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: {
    timeout: 300_000,
    headers: { "User-Agent": "aistudio-build" },
  },
});

const app = express();
app.use(express.json({ limit: "2mb" }));

// Health check
app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

// Server-side Nano Banana 3 Layered SVG generation
const ALLOWED_ASPECT_RATIOS = new Set(["1:1", "4:3", "3:4", "16:9"]);

app.post("/api/svg/generate", async (req, res) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    return res.status(503).json({
      error:
        "A paid Gemini API key is required for Nano Banana 3 layered SVG generation. Configure GEMINI_API_KEY in Settings > Secrets.",
      code: "MISSING_API_KEY",
    });
  }

  const rawPrompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
  const rawAspect = typeof req.body?.aspectRatio === "string" ? req.body.aspectRatio : "1:1";
  const aspectRatio = ALLOWED_ASPECT_RATIOS.has(rawAspect) ? rawAspect : "1:1";

  if (rawPrompt.length < 3 || rawPrompt.length > 500) {
    return res.status(400).json({
      error: "Prompt must be between 3 and 500 characters.",
      code: "INVALID_PROMPT",
    });
  }

  try {
    const interaction = await imageBetaAi.interactions.create({
      model: "gemini-nano-banana-3",
      input: rawPrompt,
      generation_config: {
        image_config: { task: "svg_layering" },
        thinking_level: "medium",
      },
      response_format: {
        type: "image",
        aspect_ratio: aspectRatio as "1:1" | "4:3" | "3:4" | "16:9",
      },
      store: false,
    });

    let svgMarkup = "";
    let previewDataUrl: string | null = null;

    for (const step of interaction.steps ?? []) {
      if (step.type === "model_output") {
        for (const block of step.content ?? []) {
          if (block.type === "image" && block.data) {
            if (block.mime_type === "image/svg+xml") {
              svgMarkup = Buffer.from(block.data, "base64").toString("utf-8");
            } else {
              const mime = block.mime_type || "image/png";
              previewDataUrl = `data:${mime};base64,${block.data}`;
            }
          }
        }
      }
    }

    if (!svgMarkup && interaction.output_image?.data) {
      if (interaction.output_image.mime_type === "image/svg+xml") {
        svgMarkup = Buffer.from(interaction.output_image.data, "base64").toString("utf-8");
      } else {
        const mime = interaction.output_image.mime_type || "image/png";
        previewDataUrl = `data:${mime};base64,${interaction.output_image.data}`;
      }
    }

    if (!svgMarkup) {
      return res.status(502).json({
        error: "Nano Banana 3 did not return an SVG layer payload for this prompt.",
        code: "EMPTY_SVG_OUTPUT",
      });
    }

    return res.json({ svg: svgMarkup, previewDataUrl });
  } catch (err: unknown) {
    const errorObj = err as { status?: number; message?: string };
    const status = typeof errorObj?.status === "number" ? errorObj.status : 500;
    const rawMsg = errorObj?.message || "Failed to generate layered SVG.";

    if (status === 403 || status === 400) {
      return res.status(status).json({
        error: `Gemini API rejected the request (${status}). Ensure a valid paid API key is selected in Settings > Secrets. Details: ${rawMsg}`,
        code: "API_AUTH_OR_REQUEST_ERROR",
      });
    }
    if (status === 429) {
      return res.status(429).json({
        error:
          "Quota exceeded or free-tier key used with Nano Banana 3. Select a billing-enabled API key in Settings > Secrets.",
        code: "RESOURCE_EXHAUSTED",
      });
    }

    return res.status(status).json({
      error: rawMsg,
      code: "GENERATION_FAILED",
    });
  }
});

// HTTP Server + WebSocket Matchmaking Engine
const server = http.createServer(app);
const wss = new WebSocketServer({
  server,
  path: "/ws",
  maxPayload: 1024 * 1024, // 1 MiB max message frame
});

interface PublicEcJwk {
  kty: "EC";
  crv: "P-256";
  x: string;
  y: string;
  ext?: boolean;
  key_ops?: string[];
}

interface ClientSession {
  id: string;
  ws: WebSocket;
  status: "idle" | "searching" | "matched";
  partnerId: string | null;
  roomId: string | null;
  publicKey: PublicEcJwk | null;
  interests: string[];
  matchMode: "instant" | "interests_only";
  queuedAt: number;
  isAlive: boolean;
}

const clients = new Map<string, ClientSession>();
const waitingQueue: string[] = [];

function isValidPublicEcJwk(key: unknown): key is PublicEcJwk {
  if (!key || typeof key !== "object") return false;
  const k = key as Record<string, unknown>;
  if (k.kty !== "EC" || k.crv !== "P-256") return false;
  if (typeof k.x !== "string" || typeof k.y !== "string") return false;
  if (k.x.length < 16 || k.y.length < 16 || k.x.length > 128 || k.y.length > 128) return false;
  // Never accept a private key field
  if ("d" in k) return false;
  return true;
}

function sanitizeInterests(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const cleaned = item.trim().toLowerCase().replace(/[^a-z0-9\-_ ]/g, "").slice(0, 24);
    if (cleaned.length > 0 && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
      if (out.length >= 5) break;
    }
  }
  return out;
}

function sendJson(ws: WebSocket, payload: Record<string, unknown>) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function removeFromQueue(clientId: string) {
  const idx = waitingQueue.indexOf(clientId);
  if (idx !== -1) {
    waitingQueue.splice(idx, 1);
  }
}

function broadcastStats() {
  let matchedClients = 0;
  for (const session of clients.values()) {
    if (session.status === "matched") matchedClients++;
  }
  const payload = {
    type: "presence:stats",
    online: clients.size,
    searching: waitingQueue.length,
    activeChats: Math.floor(matchedClients / 2),
  };
  for (const session of clients.values()) {
    sendJson(session.ws, payload);
  }
}

function unpairClient(client: ClientSession, notifyPartnerReason?: string) {
  removeFromQueue(client.id);
  const previousPartnerId = client.partnerId;
  const previousRoomId = client.roomId;

  client.partnerId = null;
  client.roomId = null;
  client.status = "idle";

  if (previousPartnerId) {
    const partner = clients.get(previousPartnerId);
    if (partner && partner.partnerId === client.id) {
      partner.partnerId = null;
      partner.roomId = null;
      partner.status = "idle";
      sendJson(partner.ws, {
        type: "match:partner_left",
        roomId: previousRoomId,
        reason: notifyPartnerReason || "Stranger disconnected",
      });
    }
  }
}

function findSharedInterests(a: string[], b: string[]): string[] {
  if (a.length === 0 || b.length === 0) return [];
  const setB = new Set(b);
  return a.filter((tag) => setB.has(tag));
}

function pairClients(a: ClientSession, b: ClientSession, sharedInterests: string[]) {
  removeFromQueue(a.id);
  removeFromQueue(b.id);

  const roomId = crypto.randomUUID();
  a.status = "matched";
  a.partnerId = b.id;
  a.roomId = roomId;

  b.status = "matched";
  b.partnerId = a.id;
  b.roomId = roomId;

  sendJson(a.ws, {
    type: "match:found",
    roomId,
    peerPublicKey: b.publicKey,
    sharedInterests,
    initiator: true,
    matchedAt: Date.now(),
  });

  sendJson(b.ws, {
    type: "match:found",
    roomId,
    peerPublicKey: a.publicKey,
    sharedInterests,
    initiator: false,
    matchedAt: Date.now(),
  });

  broadcastStats();
}

function tryMatchFromQueue(target: ClientSession): boolean {
  if (target.status !== "searching" || !target.publicKey) return false;

  const now = Date.now();
  const targetWaitMs = now - target.queuedAt;

  // Pass 1: Look for shared-interest match first
  if (target.interests.length > 0) {
    for (const candidateId of waitingQueue) {
      if (candidateId === target.id) continue;
      const candidate = clients.get(candidateId);
      if (!candidate || candidate.status !== "searching" || !candidate.publicKey) continue;
      const shared = findSharedInterests(target.interests, candidate.interests);
      if (shared.length > 0) {
        pairClients(target, candidate, shared);
        return true;
      }
    }
  }

  // Pass 2: Instant fallback (if no interests set, or waited > 2.5s in instant mode)
  if (target.matchMode === "instant" && (target.interests.length === 0 || targetWaitMs >= 2500)) {
    for (const candidateId of waitingQueue) {
      if (candidateId === target.id) continue;
      const candidate = clients.get(candidateId);
      if (!candidate || candidate.status !== "searching" || !candidate.publicKey) continue;

      const candidateWaitMs = now - candidate.queuedAt;
      const candidateAcceptsAny =
        candidate.matchMode === "instant" &&
        (candidate.interests.length === 0 || candidateWaitMs >= 2500);

      if (candidateAcceptsAny) {
        const shared = findSharedInterests(target.interests, candidate.interests);
        pairClients(target, candidate, shared);
        return true;
      }
    }
  }

  return false;
}

// Sweep queue every 1s so interest-tag fallbacks trigger promptly without manual re-queuing
const queueSweepInterval = setInterval(() => {
  if (waitingQueue.length < 2) return;
  const snapshot = [...waitingQueue];
  for (const clientId of snapshot) {
    const client = clients.get(clientId);
    if (client && client.status === "searching") {
      tryMatchFromQueue(client);
    }
  }
}, 1000);

// WebSocket heartbeat to prune stale sockets
const heartbeatInterval = setInterval(() => {
  for (const [id, session] of clients.entries()) {
    if (!session.isAlive) {
      unpairClient(session, "Stranger connection timed out");
      session.ws.terminate();
      clients.delete(id);
      broadcastStats();
      continue;
    }
    session.isAlive = false;
    session.ws.ping();
  }
}, 25000);

wss.on("close", () => {
  clearInterval(queueSweepInterval);
  clearInterval(heartbeatInterval);
});

wss.on("connection", (ws) => {
  const clientId = crypto.randomUUID();
  const session: ClientSession = {
    id: clientId,
    ws,
    status: "idle",
    partnerId: null,
    roomId: null,
    publicKey: null,
    interests: [],
    matchMode: "instant",
    queuedAt: 0,
    isAlive: true,
  };
  clients.set(clientId, session);

  sendJson(ws, {
    type: "session:ready",
    clientId,
  });
  broadcastStats();

  ws.on("pong", () => {
    session.isAlive = true;
  });

  ws.on("message", (raw) => {
    let data: Record<string, unknown>;
    try {
      const parsed = JSON.parse(raw.toString("utf-8"));
      if (!parsed || typeof parsed !== "object") return;
      data = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    const type = typeof data.type === "string" ? data.type : "";

    switch (type) {
      case "queue:join": {
        if (!isValidPublicEcJwk(data.publicKey)) {
          sendJson(ws, { type: "error", message: "Invalid ephemeral public key." });
          return;
        }
        unpairClient(session, "Stranger left the chat");

        session.publicKey = data.publicKey;
        session.interests = sanitizeInterests(data.interests);
        session.matchMode = data.matchMode === "interests_only" ? "interests_only" : "instant";
        session.status = "searching";
        session.queuedAt = Date.now();

        if (!waitingQueue.includes(session.id)) {
          waitingQueue.push(session.id);
        }

        if (!tryMatchFromQueue(session)) {
          sendJson(ws, {
            type: "queue:waiting",
            position: waitingQueue.indexOf(session.id) + 1,
            interests: session.interests,
          });
          broadcastStats();
        }
        break;
      }

      case "queue:leave": {
        removeFromQueue(session.id);
        if (session.status === "searching") {
          session.status = "idle";
          sendJson(ws, { type: "queue:cancelled" });
          broadcastStats();
        }
        break;
      }

      case "chat:leave": {
        const shouldRequeue = data.requeue === true;
        unpairClient(session, "Stranger ended the conversation");
        sendJson(ws, { type: "match:self_left" });

        if (shouldRequeue && isValidPublicEcJwk(data.publicKey)) {
          session.publicKey = data.publicKey;
          session.interests = sanitizeInterests(data.interests);
          session.matchMode = data.matchMode === "interests_only" ? "interests_only" : "instant";
          session.status = "searching";
          session.queuedAt = Date.now();
          if (!waitingQueue.includes(session.id)) {
            waitingQueue.push(session.id);
          }
          if (!tryMatchFromQueue(session)) {
            sendJson(ws, {
              type: "queue:waiting",
              position: waitingQueue.indexOf(session.id) + 1,
              interests: session.interests,
            });
          }
        }
        broadcastStats();
        break;
      }

      case "chat:message": {
        if (session.status !== "matched" || !session.partnerId || !session.roomId) {
          sendJson(ws, { type: "error", message: "Not connected to a stranger." });
          return;
        }
        const partner = clients.get(session.partnerId);
        if (!partner || partner.roomId !== session.roomId) return;

        const id = typeof data.id === "string" ? data.id.slice(0, 64) : crypto.randomUUID();
        const iv = typeof data.iv === "string" ? data.iv : "";
        const ciphertext = typeof data.ciphertext === "string" ? data.ciphertext : "";
        const sentAt = typeof data.sentAt === "number" ? data.sentAt : Date.now();

        if (!iv || !ciphertext || iv.length > 128 || ciphertext.length > 800_000) {
          return;
        }

        // Zero-knowledge relay: server forwards only iv + ciphertext
        sendJson(partner.ws, {
          type: "chat:message",
          id,
          roomId: session.roomId,
          iv,
          ciphertext,
          sentAt,
        });

        sendJson(ws, {
          type: "chat:ack",
          id,
          roomId: session.roomId,
        });
        break;
      }

      case "chat:typing": {
        if (session.status !== "matched" || !session.partnerId || !session.roomId) return;
        const partner = clients.get(session.partnerId);
        if (!partner || partner.roomId !== session.roomId) return;

        sendJson(partner.ws, {
          type: "chat:typing",
          roomId: session.roomId,
          isTyping: Boolean(data.isTyping),
        });
        break;
      }
    }
  });

  ws.on("close", () => {
    unpairClient(session, "Stranger disconnected");
    clients.delete(clientId);
    broadcastStats();
  });
});

async function startServer() {
  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get("/{*splat}", (_req, res) => {
        res.sendFile(path.join(distDir, "index.html"));
      });
    }
  }

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`TwoStranger server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
