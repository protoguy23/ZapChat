const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: true,
    credentials: true
  }
});
const { rateLimit } = require("express-rate-limit");
function requireAuth(req, res, next) {
  const token = req.cookies?.zapchat_token;

  if (!token) {
    return res.status(401).json({ error: "Not signed in." });
  }

  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch (error) {
    return res.status(401).json({ error: "Invalid session." });
  }
}
const express = require("express");
const app = express();
app.post("/api/push/subscribe", requireAuth, async (req, res) => {
  try {
    const subscription = req.body;

    if (!subscription?.endpoint || !subscription?.keys) {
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
    res.status(500).json({ error: "Could not enable notifications." });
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
    res.status(500).json({ error: "Could not check push status." });
  }
});

app.post("/api/push/test", requireAuth, async (req, res) => {
  try {
    const sent = await sendPushToUser(req.user.id);
    res.json({ ok: true, sent, message: "Push test completed." });
  } catch (error) {
    console.error("Push test error:", error);
    res.status(500).json({ error: "Push test failed." });
  }
});

app.post("/api/push/unsubscribe", requireAuth, async (req, res) => {
  try {
    const endpoint = String(req.body?.endpoint || "");

    if (!endpoint) {
      return res.status(400).json({ error: "Missing subscription endpoint." });
    }

    await db.execute({
      sql: `DELETE FROM push_subscriptions
            WHERE endpoint = ? AND user_id = ?`,
      args: [endpoint, req.user.id]
    });

    res.json({ ok: true });
  } catch (error) {
    console.error("Push unsubscribe error:", error);
    res.status(500).json({ error: "Could not disable notifications." });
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
  message: { error: "Too many attempts. Please try again later." }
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
      return res.status(409).json({ error: "That username is already taken." });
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
      return res.status(409).json({ error: "That username is already taken." });
    }

    console.error("Registration error:", error);
    res.status(500).json({ error: "Could not create your account." });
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
      return res.status(401).json({ error: "Incorrect username or password." });
    }

    const user = { id: row.id, username: row.username };
    setAuthCookie(res, user);
    res.json({ user });
  } catch (error) {
    console.error("Login error:", error);
    res.status(500).json({ error: "Could not sign in." });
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

    if (q.length < 2) return res.json({ users: [] });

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
    res.status(500).json({ error: "Could not search users." });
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
      args: [req.user.id, req.user.id, req.user.id, req.user.id]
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
        lastMessageMine: last ? last.sender_id === req.user.id : false
      });
    }

    res.json({ conversations });
  } catch (error) {
    console.error("Conversation list error:", error);
    res.status(500).json({ error: "Could not load conversations." });
  }
});

app.post("/api/conversations/:userId", requireAuth, async (req, res) => {
  try {
    const otherId = String(req.params.userId);

    if (otherId === req.user.id) {
      return res.status(400).json({ error: "You cannot start a chat with yourself." });
    }

    const other = await db.execute({
      sql: "SELECT id, username FROM users WHERE id = ?",
      args: [otherId]
    });

    if (!other.rows.length) {
      return res.status(404).json({ error: "User not found." });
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
    res.status(500).json({ error: "Could not open that conversation." });
  }
});

/* =========================================
   MESSAGE HISTORY
========================================= */

app.get("/api/conversations/:id/messages", requireAuth, async (req, res) => {
  try {
    if (!(await isConversationMember(req.params.id, req.user.id))) {
      return res.status(404).json({ error: "Conversation not found." });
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
    res.status(500).json({ error: "Could not load messages." });
  }
});

/* =========================================
   SOCKET.IO AUTHENTICATION
========================================= */

io.use((socket, next) => {
  try {
    const cookies = cookie.parse(socket.handshake.headers.cookie || "");
    const token = cookies.zapchat_token;

    if (!token) return next(new Error("Not signed in"));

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
