"use strict";

require("dotenv").config();

const express = require("express");
const http = require("http");
const path = require("path");
const helmet = require("helmet");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const cookie = require("cookie");
const crypto = require("crypto");
const { rateLimit } = require("express-rate-limit");
const { Server } = require("socket.io");
const { createClient } = require("@libsql/client");
const webpush = require("web-push");

/* =========================================
   CONFIGURATION
========================================= */

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET;
const isProduction = process.env.NODE_ENV === "production";

const pushEnabled = Boolean(
  process.env.VAPID_PUBLIC_KEY &&
  process.env.VAPID_PRIVATE_KEY &&
  process.env.VAPID_SUBJECT
);

if (!process.env.TURSO_DATABASE_URL || !process.env.TURSO_AUTH_TOKEN) {
  console.error("Missing Turso environment variables.");
  process.exit(1);
}

if (!JWT_SECRET || JWT_SECRET.length < 32) {
  console.error("JWT_SECRET must be at least 32 characters.");
  process.exit(1);
}

if (pushEnabled) {
  try {
    const publicKey = process.env.VAPID_PUBLIC_KEY.trim();
    const privateKey = process.env.VAPID_PRIVATE_KEY.trim();
    const subject = process.env.VAPID_SUBJECT.trim();

    console.log("VAPID public key length:", publicKey.length);
    console.log("VAPID private key length:", privateKey.length);

    webpush.setVapidDetails(
      subject,
      publicKey,
      privateKey
    );

    console.log("Web Push is configured.");
  } catch (error) {
    console.error("VAPID configuration error:", error.message);
    process.exit(1);
  }
} else {
  console.log("Web Push is disabled: VAPID keys missing.");
}

/* =========================================
   DATABASE AND SERVER
========================================= */

const db = createClient({
  url: process.env.TURSO_DATABASE_URL,
  authToken: process.env.TURSO_AUTH_TOKEN
});

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  maxHttpBufferSize: 1e6,
  cors: {
    origin: true,
    credentials: true
  }
});

const onlineUsers = new Map();
const activeCalls = new Map();

app.disable("x-powered-by");
app.set("trust proxy", 1);

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", "https://cdn.socket.io"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "blob:"],
      connectSrc: ["'self'", "ws:", "wss:"],
      mediaSrc: ["'self'", "blob:"]
    }
  }
}));

app.use(express.json({ limit: "20kb" }));
app.use(express.static(path.join(__dirname, "public")));

/* =========================================
   AUTHENTICATION HELPERS
========================================= */

const authCookieOptions = {
  httpOnly: true,
  secure: isProduction,
  sameSite: "lax",
  path: "/",
  maxAge: 7 * 24 * 60 * 60 * 1000
};

function makeToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      username: user.username
    },
    JWT_SECRET,
    { expiresIn: "7d" }
  );
}

function setAuthCookie(res, user) {
  res.cookie(
    "zapchat_token",
    makeToken(user),
    authCookieOptions
  );
}

function clearAuthCookie(res) {
  res.clearCookie("zapchat_token", {
    httpOnly: true,
    secure: isProduction,
    sameSite: "lax",
    path: "/"
  });
}

function getTokenFromRequest(req) {
  const raw = req.headers.cookie || "";
  return cookie.parse(raw).zapchat_token;
}

function requireAuth(req, res, next) {
  try {
    const token = getTokenFromRequest(req);

    if (!token) {
      return res.status(401).json({
        error: "Please sign in."
      });
    }

    const payload = jwt.verify(token, JWT_SECRET);

    req.user = {
      id: payload.sub,
      username: payload.username
    };

    next();
  } catch {
    return res.status(401).json({
      error: "Your session expired. Please sign in again."
    });
  }
}

function cleanUsername(value) {
  return String(value || "").trim().replace(/^@/, "");
}

function validUsername(value) {
  return /^[a-zA-Z0-9_]{3,20}$/.test(value);
}

/* =========================================
   DATABASE INITIALIZATION
========================================= */

async function initializeDatabase() {
  await db.batch([
    `CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL COLLATE NOCASE UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,

    `CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      user1_id TEXT NOT NULL REFERENCES users(id),
      user2_id TEXT NOT NULL REFERENCES users(id),
      pair_key TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      CHECK (user1_id <> user2_id)
    )`,

    `CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id),
      sender_id TEXT NOT NULL REFERENCES users(id),
      body TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,

    `CREATE INDEX IF NOT EXISTS idx_messages_conversation
      ON messages(conversation_id, created_at)`,

    `CREATE INDEX IF NOT EXISTS idx_conversations_users
      ON conversations(user1_id, user2_id)`,

    `CREATE TABLE IF NOT EXISTS push_subscriptions (
      endpoint TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      subscription_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,

    `CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user
      ON push_subscriptions(user_id)`
  ], "write");

  console.log("Turso database is ready.");
}

/* =========================================
   CONVERSATION HELPERS
========================================= */

async function isConversationMember(conversationId, userId) {
  const result = await db.execute({
    sql: `SELECT id FROM conversations
          WHERE id = ? AND (user1_id = ? OR user2_id = ?)`,
    args: [conversationId, userId, userId]
  });

  return result.rows.length > 0;
}

async function getConversationParticipants(conversationId) {
  const result = await db.execute({
    sql: `SELECT user1_id, user2_id
          FROM conversations
          WHERE id = ?`,
    args: [conversationId]
  });

  return result.rows[0] || null;
}

/* =========================================
   VOICE CALL HELPERS
========================================= */

function getCallForUser(userId) {
  for (const call of activeCalls.values()) {
    if (
      call.callerId === userId ||
      call.recipientId === userId
    ) {
      return call;
    }
  }

  return null;
}

function getOtherCallParticipant(call, userId) {
  return call.callerId === userId
    ? call.recipientId
    : call.callerId;
}

function finishCall(callId, reason = "ended") {
  const call = activeCalls.get(callId);

  if (!call) return false;

  activeCalls.delete(callId);

  if (call.timer) {
    clearTimeout(call.timer);
    call.timer = null;
  }

  const eventData = {
    callId,
    reason
  };

  io.to(`user:${call.callerId}`).emit("call:ended", eventData);
  io.to(`user:${call.recipientId}`).emit("call:ended", eventData);

  console.log("Voice call finished:", callId, reason);

  return true;
}

/* =========================================
   WEB PUSH DELIVERY
========================================= */


async function sendPushToUser(userId, notification = {}) {
  if (!pushEnabled) {
    console.log("Push disabled: VAPID keys missing.");
    return 0;
  }

  try {
    const result = await db.execute({
      sql: `SELECT endpoint, subscription_json
            FROM push_subscriptions
            WHERE user_id = ?`,
      args: [userId]
    });

    console.log("Push subscriptions found:", result.rows.length);

    let sent = 0;

    for (const row of result.rows) {
      try {
        const subscription = JSON.parse(row.subscription_json);

        if (
          !subscription.endpoint ||
          !subscription.keys?.p256dh ||
          !subscription.keys?.auth
        ) {
          throw new Error("Saved subscription is incomplete.");
        }

        await webpush.sendNotification(
          subscription,
          JSON.stringify({
            title: notification.title || "ZapChat",
            body: notification.body || "You received a new message!",
            tag: notification.tag || "zapchat-message",
            url: notification.url || "/"
          })
        );

        sent++;
        console.log("Push notification sent successfully.");

      } catch (error) {
        let endpointHost = "unknown";

        try {
          endpointHost = new URL(row.endpoint).hostname;
        } catch {}

        console.error("Push delivery error:", {
          message: error.message,
          statusCode: error.statusCode,
          responseBody: error.body,
          responseHeaders: error.headers,
          endpointHost
        });

        if (error.statusCode === 404 || error.statusCode === 410) {
          await db.execute({
            sql: `DELETE FROM push_subscriptions
                  WHERE endpoint = ?`,
            args: [row.endpoint]
          });

          console.log("Expired push subscription removed.");
        }
      }
    }

    return sent;
  } catch (error) {
    console.error("Push lookup error:", error.message);
    return 0;
  }
}

  try {
    const result = await db.execute({
      sql: `SELECT endpoint, subscription_json
            FROM push_subscriptions
            WHERE user_id = ?`,
      args: [userId]
    });

    console.log("Push subscriptions found:", result.rows.length);

    let sent = 0;

    for (const row of result.rows) {
      try {
        await webpush.sendNotification(
          JSON.parse(row.subscription_json),
          JSON.stringify({
            title: notification.title || "ZapChat",
            body: notification.body || "You received a new message!",
            tag: notification.tag || "zapchat-message",
            url: notification.url || "/"
          })
        );

        sent++;
        console.log("Push notification sent successfully.");
      } catch (error) {
        console.error("Push delivery error:", {
          message: error.message,
          statusCode: error.statusCode
        });

        if (error.statusCode === 404 || error.statusCode === 410) {
          await db.execute({
            sql: `DELETE FROM push_subscriptions
                  WHERE endpoint = ?`,
            args: [row.endpoint]
          });

          console.log("Expired push subscription removed.");
        }
      }
    }

    return sent;
  } catch (error) {
    console.error("Push lookup error:", error);
    return 0;
  }
}

/* =========================================
   PUSH ROUTES
========================================= */

app.get("/api/push/key", requireAuth, (_req, res) => {
  if (!pushEnabled) {
    return res.status(503).json({
      error: "Push notifications are not configured."
    });
  }

  res.json({
    publicKey: process.env.VAPID_PUBLIC_KEY.trim()
  });
});

app.post("/api/push/subscribe", requireAuth, async (req, res) => {
  try {
    if (!pushEnabled) {
      return res.status(503).json({
        error: "Push notifications are not configured."
      });
    }

    const subscription = req.body?.subscription;

    if (
      !subscription ||
      typeof subscription.endpoint !== "string" ||
      !subscription.keys ||
      typeof subscription.keys.p256dh !== "string" ||
      typeof subscription.keys.auth !== "string"
    ) {
      return res.status(400).json({
        error: "Invalid push subscription."
      });
    }

    await db.execute({
      sql: `INSERT INTO push_subscriptions
            (endpoint, user_id, subscription_json)
            VALUES (?, ?, ?)
            ON CONFLICT(endpoint) DO UPDATE SET
              user_id = excluded.user_id,
              subscription_json = excluded.subscription_json`,
      args: [
        subscription.endpoint,
        req.user.id,
        JSON.stringify(subscription)
      ]
    });

    console.log("Push subscription saved for:", req.user.username);

    res.json({ ok: true });
  } catch (error) {
    console.error("Push subscription error:", error);

    res.status(500).json({
      error: "Could not enable notifications."
    });
  }
});

app.get("/api/push/status", requireAuth, async (req, res) => {
  try {
    const result = await db.execute({
      sql: `SELECT COUNT(*) AS total
            FROM push_subscriptions
            WHERE user_id = ?`,
      args: [req.user.id]
    });

    res.json({
      pushEnabled,
      savedSubscriptions: Number(result.rows[0].total)
    });
  } catch (error) {
    console.error("Push status error:", error);

    res.status(500).json({
      error: "Could not check push status."
    });
  }
});

app.post("/api/push/test", requireAuth, async (req, res) => {
  try {
    const sent = await sendPushToUser(req.user.id);

    res.json({
      ok: true,
      sent,
      message: "Push test completed."
    });
  } catch (error) {
    console.error("Push test error:", error);

    res.status(500).json({
      error: "Push test failed."
    });
  }
});

app.post("/api/push/unsubscribe", requireAuth, async (req, res) => {
  try {
    const endpoint = String(req.body?.endpoint || "");

    if (!endpoint) {
      return res.status(400).json({
        error: "Missing subscription endpoint."
      });
    }

    await db.execute({
      sql: `DELETE FROM push_subscriptions
            WHERE endpoint = ? AND user_id = ?`,
      args: [endpoint, req.user.id]
    });

    res.json({ ok: true });
  } catch (error) {
    console.error("Push unsubscribe error:", error);

    res.status(500).json({
      error: "Could not disable notifications."
    });
  }
});

/* =========================================
   HEALTH CHECK
========================================= */

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    app: "ZapChat",
    pushEnabled,
    voiceCallsEnabled: true
  });
});

/* =========================================
   AUTHENTICATION ROUTES
========================================= */

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: {
    error: "Too many attempts. Please try again later."
  }
});

app.post("/api/register", authLimiter, async (req, res) => {
  try {
    const username = cleanUsername(req.body.username);
    const password = String(req.body.password || "");

    if (!validUsername(username)) {
      return res.status(400).json({
        error: "Username must be 3–20 characters using letters, numbers or underscores."
      });
    }

    if (password.length < 8 || password.length > 72) {
      return res.status(400).json({
        error: "Password must be between 8 and 72 characters."
      });
    }

    const existing = await db.execute({
      sql: "SELECT id FROM users WHERE username = ? COLLATE NOCASE",
      args: [username]
    });

    if (existing.rows.length) {
      return res.status(409).json({
        error: "That username is already taken."
      });
    }

    const id = crypto.randomUUID();
    const passwordHash = await bcrypt.hash(password, 12);

    await db.execute({
      sql: `INSERT INTO users (id, username, password_hash)
            VALUES (?, ?, ?)`,
      args: [id, username, passwordHash]
    });

    const user = { id, username };

    setAuthCookie(res, user);

    res.status(201).json({ user });
  } catch (error) {
    if (String(error.message).toLowerCase().includes("unique")) {
      return res.status(409).json({
        error: "That username is already taken."
      });
    }

    console.error("Registration error:", error);

    res.status(500).json({
      error: "Could not create your account."
    });
  }
});

app.post("/api/login", authLimiter, async (req, res) => {
  try {
    const username = cleanUsername(req.body.username);
    const password = String(req.body.password || "");

    const result = await db.execute({
      sql: `SELECT id, username, password_hash
            FROM users
            WHERE username = ? COLLATE NOCASE`,
      args: [username]
    });

    const row = result.rows[0];

    if (!row || !(await bcrypt.compare(password, row.password_hash))) {
      return res.status(401).json({
        error: "Incorrect username or password."
      });
    }

    const user = {
      id: row.id,
      username: row.username
    };

    setAuthCookie(res, user);

    res.json({ user });
  } catch (error) {
    console.error("Login error:", error);

    res.status(500).json({
      error: "Could not sign in."
    });
  }
});

app.post("/api/logout", (_req, res) => {
  clearAuthCookie(res);
  res.json({ ok: true });
});

app.get("/api/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});

/* =========================================
   USER SEARCH
========================================= */

app.get("/api/users", requireAuth, async (req, res) => {
  try {
    const q = String(req.query.q || "")
      .trim()
      .replace(/^@/, "")
      .slice(0, 20);

    if (q.length < 2) {
      return res.json({ users: [] });
    }

    const result = await db.execute({
      sql: `SELECT id, username
            FROM users
            WHERE username LIKE ? COLLATE NOCASE
            AND id <> ?
            ORDER BY username
            LIMIT 20`,
      args: [`%${q}%`, req.user.id]
    });

    res.json({
      users: result.rows.map(row => ({
        id: row.id,
        username: row.username,
        online: (onlineUsers.get(row.id) || 0) > 0
      }))
    });
  } catch (error) {
    console.error("User search error:", error);

    res.status(500).json({
      error: "Could not search users."
    });
  }
});

/* =========================================
   CONVERSATIONS
========================================= */

app.get("/api/conversations", requireAuth, async (req, res) => {
  try {
    const result = await db.execute({
      sql: `SELECT c.id, c.user1_id, c.user2_id, c.created_at,
                   CASE WHEN c.user1_id = ?
                   THEN c.user2_id ELSE c.user1_id END AS other_id,
                   u.username AS other_username
            FROM conversations c
            JOIN users u ON u.id =
              CASE WHEN c.user1_id = ?
              THEN c.user2_id ELSE c.user1_id END
            WHERE c.user1_id = ? OR c.user2_id = ?
            ORDER BY c.created_at DESC`,
      args: [
        req.user.id,
        req.user.id,
        req.user.id,
        req.user.id
      ]
    });

    const conversations = [];

    for (const row of result.rows) {
      const latest = await db.execute({
        sql: `SELECT body, sender_id, created_at
              FROM messages
              WHERE conversation_id = ?
              ORDER BY created_at DESC, rowid DESC
              LIMIT 1`,
        args: [row.id]
      });

      const last = latest.rows[0];

      conversations.push({
        id: row.id,
        otherUser: {
          id: row.other_id,
          username: row.other_username,
          online: (onlineUsers.get(row.other_id) || 0) > 0
        },
        lastMessage: last ? last.body : "",
        lastMessageAt: last ? last.created_at : row.created_at,
        lastMessageMine: last
          ? last.sender_id === req.user.id
          : false
      });
    }

    res.json({ conversations });
  } catch (error) {
    console.error("Conversation list error:", error);

    res.status(500).json({
      error: "Could not load conversations."
    });
  }
});

app.post("/api/conversations/:userId", requireAuth, async (req, res) => {
  try {
    const otherId = String(req.params.userId);

    if (otherId === req.user.id) {
      return res.status(400).json({
        error: "You cannot start a chat with yourself."
      });
    }

    const other = await db.execute({
      sql: "SELECT id, username FROM users WHERE id = ?",
      args: [otherId]
    });

    if (!other.rows.length) {
      return res.status(404).json({
        error: "User not found."
      });
    }

    const [a, b] = [req.user.id, otherId].sort();
    const pairKey = `${a}:${b}`;

    let found = await db.execute({
      sql: "SELECT id FROM conversations WHERE pair_key = ?",
      args: [pairKey]
    });

    let id;

    if (found.rows.length) {
      id = found.rows[0].id;
    } else {
      id = crypto.randomUUID();

      await db.execute({
        sql: `INSERT OR IGNORE INTO conversations
              (id, user1_id, user2_id, pair_key)
              VALUES (?, ?, ?, ?)`,
        args: [id, a, b, pairKey]
      });

      found = await db.execute({
        sql: "SELECT id FROM conversations WHERE pair_key = ?",
        args: [pairKey]
      });

      id = found.rows[0].id;
    }

    res.json({
      conversation: {
        id,
        otherUser: {
          id: other.rows[0].id,
          username: other.rows[0].username,
          online: (onlineUsers.get(otherId) || 0) > 0
        }
      }
    });
  } catch (error) {
    console.error("Create conversation error:", error);

    res.status(500).json({
      error: "Could not open that conversation."
    });
  }
});

/* =========================================
   MESSAGE HISTORY
========================================= */

app.get("/api/conversations/:id/messages", requireAuth, async (req, res) => {
  try {
    if (!(await isConversationMember(req.params.id, req.user.id))) {
      return res.status(404).json({
        error: "Conversation not found."
      });
    }

    const result = await db.execute({
      sql: `SELECT id, sender_id, body, created_at
            FROM messages
            WHERE conversation_id = ?
            ORDER BY created_at DESC, rowid DESC
            LIMIT 100`,
      args: [req.params.id]
    });

    const messages = result.rows.reverse().map(row => ({
      id: row.id,
      senderId: row.sender_id,
      body: row.body,
      createdAt: row.created_at
    }));

    res.json({ messages });
  } catch (error) {
    console.error("Message history error:", error);

    res.status(500).json({
      error: "Could not load messages."
    });
  }
});

/* =========================================
   SOCKET.IO AUTHENTICATION
========================================= */

io.use((socket, next) => {
  try {
    const cookies = cookie.parse(
      socket.handshake.headers.cookie || ""
    );

    const token = cookies.zapchat_token;

    if (!token) {
      return next(new Error("Not signed in"));
    }

    const payload = jwt.verify(token, JWT_SECRET);

    socket.user = {
      id: payload.sub,
      username: payload.username
    };

    next();
  } catch {
    next(new Error("Not signed in"));
  }
});

/* =========================================
   REAL-TIME CHAT AND VOICE CALLS
========================================= */

io.on("connection", socket => {
  const userId = socket.user.id;

  socket.join(`user:${userId}`);

  onlineUsers.set(
    userId,
    (onlineUsers.get(userId) || 0) + 1
  );

  console.log("Socket connected:", socket.user.username);

  io.emit("presence", {
    userId,
    online: true
  });

  // A push notification only wakes/opens the app. The actual call invite
  // is delivered here when the recipient's authenticated socket reconnects.
  for (const call of activeCalls.values()) {
    if (call.recipientId === userId && !call.accepted) {
      io.to(`user:${userId}`).emit("call:incoming", {
        callId: call.callId,
        conversationId: call.conversationId,
        caller: {
          id: call.callerId,
          username: call.callerUsername
        }
      });
    }
  }

  /* JOIN CONVERSATION */

  socket.on("join_conversation", async conversationId => {
    try {
      if (typeof conversationId !== "string") return;

      if (await isConversationMember(conversationId, userId)) {
        socket.join(`conversation:${conversationId}`);
      }
    } catch (error) {
      console.error("Join conversation error:", error);
    }
  });

  /* SEND MESSAGE */

  socket.on("send_message", async (data, acknowledge) => {
    const ack = typeof acknowledge === "function"
      ? acknowledge
      : () => {};

    try {
      const conversationId = String(data?.conversationId || "");
      const body = String(data?.body || "").trim();

      if (!conversationId || !body) {
        return ack({
          ok: false,
          error: "Write a message first."
        });
      }

      if (body.length > 4000) {
        return ack({
          ok: false,
          error: "Messages can be up to 4,000 characters."
        });
      }

      if (!(await isConversationMember(conversationId, userId))) {
        return ack({
          ok: false,
          error: "Conversation not found."
        });
      }

      const id = crypto.randomUUID();
      const createdAt = new Date().toISOString();

      await db.execute({
        sql: `INSERT INTO messages
              (id, conversation_id, sender_id, body, created_at)
              VALUES (?, ?, ?, ?, ?)`,
        args: [id, conversationId, userId, body, createdAt]
      });

      const message = {
        id,
        conversationId,
        senderId: userId,
        senderUsername: socket.user.username,
        body,
        createdAt
      };

      io.to(`conversation:${conversationId}`).emit(
        "new_message",
        message
      );

      const participant =
        await getConversationParticipants(conversationId);

      if (participant) {
        const recipientId =
          participant.user1_id === userId
            ? participant.user2_id
            : participant.user1_id;

        void sendPushToUser(recipientId);
      }

      ack({
        ok: true,
        message
      });
    } catch (error) {
      console.error("Send message error:", error);

      ack({
        ok: false,
        error: "Message could not be sent. Please try again."
      });
    }
  });

  /* VOICE CALL: INVITE */

  socket.on("call:invite", async (data, acknowledge) => {
    const ack = typeof acknowledge === "function"
      ? acknowledge
      : () => {};

    try {
      const conversationId = String(data?.conversationId || "");
      const callId = String(data?.callId || "");

      if (!conversationId || !callId || callId.length > 100) {
        return ack({
          ok: false,
          error: "Invalid call information."
        });
      }

      if (!(await isConversationMember(conversationId, userId))) {
        return ack({
          ok: false,
          error: "Conversation not found."
        });
      }

      const participants =
        await getConversationParticipants(conversationId);

      if (!participants) {
        return ack({
          ok: false,
          error: "Conversation not found."
        });
      }

      const recipientId =
        participants.user1_id === userId
          ? participants.user2_id
          : participants.user1_id;

      if (activeCalls.has(callId)) {
        return ack({
          ok: false,
          error: "This call already exists."
        });
      }

      if (getCallForUser(userId) || getCallForUser(recipientId)) {
        return ack({
          ok: false,
          error: "One of the users is already in a call."
        });
      }

      const recipientOnline = (onlineUsers.get(recipientId) || 0) > 0;

      const call = {
        callId,
        conversationId,
        callerId: userId,
        callerUsername: socket.user.username,
        recipientId,
        accepted: false,
        timer: null
      };

      // Ring for 45 seconds, then mark it as missed.
      call.timer = setTimeout(() => {
        finishCall(callId, "missed");
      }, 45000);

      activeCalls.set(callId, call);

      console.log("Sending incoming call to:", recipientId);

      if (recipientOnline) {
        io.to(`user:${recipientId}`).emit("call:incoming", {
          callId,
          conversationId,
          caller: {
            id: userId,
            username: socket.user.username
          }
        });
      } else {
        // Notify an offline recipient. Their socket receives the pending
        // call:incoming event when they open ZapChat and reconnect.
        void sendPushToUser(recipientId, {
          title: "Incoming voice call",
          body: `${socket.user.username} is calling you`,
          tag: `zapchat-call-${callId}`,
          url: "/"
        });
      }

      ack({
        ok: true,
        callId,
        pending: !recipientOnline
      });

      console.log("Voice call invited:", callId, recipientOnline ? "online" : "pending");
    } catch (error) {
      console.error("Call invite error:", error);

      ack({
        ok: false,
        error: "Could not start the call."
      });
    }
  });

  /* VOICE CALL: ACCEPT */

  socket.on("call:accept", (data, acknowledge) => {
    const ack = typeof acknowledge === "function"
      ? acknowledge
      : () => {};

    const callId = String(data?.callId || "");
    const call = activeCalls.get(callId);

    if (!call || call.recipientId !== userId) {
      return ack({
        ok: false,
        error: "This call is no longer available."
      });
    }

    call.accepted = true;

    io.to(`user:${call.callerId}`).emit("call:accepted", {
      callId,
      userId
    });

    ack({ ok: true });

    console.log("Voice call accepted:", callId);
  });

  /* VOICE CALL: DECLINE */

  socket.on("call:decline", (data, acknowledge) => {
    const ack = typeof acknowledge === "function"
      ? acknowledge
      : () => {};

    const callId = String(data?.callId || "");
    const call = activeCalls.get(callId);

    if (!call || call.recipientId !== userId) {
      return ack({
        ok: false,
        error: "This call is no longer available."
      });
    }

    finishCall(callId, "declined");
    ack({ ok: true });
  });

  /* VOICE CALL: BUSY */

  socket.on("call:busy", (data, acknowledge) => {
    const ack = typeof acknowledge === "function"
      ? acknowledge
      : () => {};

    const callId = String(data?.callId || "");
    const call = activeCalls.get(callId);

    if (!call || call.recipientId !== userId) {
      return ack({
        ok: false,
        error: "This call is no longer available."
      });
    }

    finishCall(callId, "busy");
    ack({ ok: true });
  });

  /* VOICE CALL: WEBRTC SIGNALING */

  socket.on("call:signal", (data, acknowledge) => {
    const ack = typeof acknowledge === "function"
      ? acknowledge
      : () => {};

    const callId = String(data?.callId || "");
    const signal = data?.signal;

    const call = activeCalls.get(callId);

    if (
      !call ||
      !call.accepted ||
      (call.callerId !== userId &&
       call.recipientId !== userId)
    ) {
      return ack({
        ok: false,
        error: "Call is not active."
      });
    }

    if (
      !signal ||
      !["offer", "answer", "ice"].includes(signal.type)
    ) {
      return ack({
        ok: false,
        error: "Invalid call signal."
      });
    }

    let signalSize;

    try {
      signalSize = JSON.stringify(signal).length;
    } catch {
      return ack({
        ok: false,
        error: "Invalid call signal."
      });
    }

    if (signalSize > 64000) {
      return ack({
        ok: false,
        error: "Call signal is too large."
      });
    }

    const recipientId =
      getOtherCallParticipant(call, userId);

    io.to(`user:${recipientId}`).emit("call:signal", {
      callId,
      from: userId,
      signal
    });

    ack({ ok: true });
  });

  /* VOICE CALL: END */

  socket.on("call:end", (data, acknowledge) => {
    const ack = typeof acknowledge === "function"
      ? acknowledge
      : () => {};

    const callId = String(data?.callId || "");
    const call = activeCalls.get(callId);

    if (
      !call ||
      (call.callerId !== userId &&
       call.recipientId !== userId)
    ) {
      return ack({
        ok: false,
        error: "Call not found."
      });
    }

    finishCall(callId, "ended");
    ack({ ok: true });
  });

  /* DISCONNECT */

  socket.on("disconnect", () => {
    const count = Math.max(
      0,
      (onlineUsers.get(userId) || 1) - 1
    );

    if (count === 0) {
      onlineUsers.delete(userId);

      for (const call of [...activeCalls.values()]) {
        if (call.callerId === userId) {
          finishCall(call.callId, "disconnected");
        } else if (call.recipientId === userId && call.accepted) {
          finishCall(call.callId, "disconnected");
        }
        // If the recipient disconnects before accepting, leave the invite
        // pending until they reconnect or the 45-second ring timer expires.
      }
    } else {
      onlineUsers.set(userId, count);
    }

    io.emit("presence", {
      userId,
      online: count > 0
    });

    console.log("Socket disconnected:", socket.user.username);
  });
});

/* =========================================
   SERVE THE APP
========================================= */

// Regex fallback works with Express 4 and Express 5.
app.get(/.*/, (req, res, next) => {
  if (req.path.startsWith("/api/")) {
    return next();
  }

  res.sendFile(
    path.join(__dirname, "public", "index.html")
  );
});

app.use((err, _req, res, _next) => {
  console.error("Server error:", err);

  res.status(500).json({
    error: "Something went wrong."
  });
});

/* =========================================
   START SERVER
========================================= */

initializeDatabase()
  .then(() => {
    server.listen(PORT, "0.0.0.0", () => {
      console.log(`ZapChat is running on port ${PORT}`);
      console.log("Voice call signaling is enabled.");
    });
  })
  .catch(error => {
    console.error("Could not initialize Turso:", error);
    process.exit(1);
  });
