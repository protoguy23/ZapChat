const $ = id => document.getElementById(id);

let currentUser = null;
let conversations = [];
let activeConversationId = null;
let socket = null;
let authMode = "login";
let searchTimer = null;

function initials(name) {
  return String(name || "?").slice(0, 1).toUpperCase();
}

function formatTime(value) {
  if (!value) return "";
  const date = new Date(
    value.includes("T") ? value : value.replace(" ", "T") + "Z"
  );
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit"
  });
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    },
    ...options
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || "Something went wrong.");
  }

  return data;
}

// -------------------- PUSH NOTIFICATIONS --------------------

function urlBase64ToUint8Array(value) {
  const padding = "=".repeat((4 - value.length % 4) % 4);
  const base64 = (value + padding)
    .replace(/-/g, "+")
    .replace(/_/g, "/");

  const raw = atob(base64);

  return Uint8Array.from(
    [...raw].map(char => char.charCodeAt(0))
  );
}

async function registerPushServiceWorker() {
  if (!("serviceWorker" in navigator)) {
    console.warn("Service workers are unavailable.");
    return;
  }

  try {
    const registration = await navigator.serviceWorker.register("/sw.js", {
      scope: "/"
    });

    await navigator.serviceWorker.ready;

    console.log("Service worker registered:", registration.scope);
  } catch (error) {
    console.error("Service worker registration failed:", error);
  }
}

async function enablePushNotifications() {
  const button = $("pushBtn");
  if (!button) return;

  button.disabled = true;
  button.textContent = "Enabling...";

  try {
    if (!("serviceWorker" in navigator) ||
        !("PushManager" in window) ||
        !("Notification" in window)) {
      throw new Error("Push is not supported on this device.");
    }

    const permission = await Notification.requestPermission();

    if (permission !== "granted") {
      throw new Error("Notification permission was not granted.");
    }

    const registration = await navigator.serviceWorker.register("/sw.js", {
      scope: "/"
    });

    await navigator.serviceWorker.ready;

    const keyData = await api("/api/push/key");

    let subscription = await registration.pushManager.getSubscription();

    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(keyData.publicKey)
      });
    }

    const saveResult = await api("/api/push/subscribe", {
      method: "POST",
      body: JSON.stringify({
        subscription: subscription.toJSON()
      })
    });

    if (!saveResult.ok) {
      throw new Error("The server did not confirm the subscription.");
    }

    const status = await api("/api/push/status");

    if (status.savedSubscriptions < 1) {
      throw new Error("Subscription was not saved to the database.");
    }

    button.textContent = "Notifications enabled";
    alert("Notifications saved successfully!");

  } catch (error) {
    console.error("ZapChat push setup failed:", error);
    button.textContent = "Enable notifications";
    alert("Push setup failed: " + error.message);

  } finally {
    button.disabled = false;
  }
}

    button.disabled = true;
    button.textContent = "Enabling...";

    const permission = await Notification.requestPermission();

    if (permission !== "granted") {
      throw new Error("Notification permission was not granted.");
    }

    await registerPushServiceWorker();

    const registration = await navigator.serviceWorker.ready;

    const keyData = await api("/api/push/key");

    if (!keyData.publicKey) {
      throw new Error("The push public key is missing.");
    }

    let subscription =
      await registration.pushManager.getSubscription();

    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey:
          urlBase64ToUint8Array(keyData.publicKey)
      });
    }

    await api("/api/push/subscribe", {
      method: "POST",
      body: JSON.stringify({
        subscription: subscription.toJSON()
      })
    });

    button.textContent = "Notifications enabled";
    alert("ZapChat notifications enabled!");

  } catch (error) {
    console.error("Push error:", error);
    alert(error.message || "Could not enable notifications.");
    button.textContent = "Enable notifications";

  } finally {
    button.disabled = false;
  }
}

// -------------------- AUTHENTICATION --------------------

function showAuth(mode = "login") {
  authMode = mode;

  $("loginTab").classList.toggle("active", mode === "login");
  $("registerTab").classList.toggle("active", mode === "register");

  $("authTitle").textContent =
    mode === "login" ? "Welcome back" : "Join ZapChat";

  $("authSubtitle").textContent =
    mode === "login"
      ? "Sign in to continue your conversations."
      : "Create an account and start chatting.";

  $("authSubmit").textContent =
    mode === "login" ? "Log in" : "Create account";

  $("password").autocomplete =
    mode === "login" ? "current-password" : "new-password";

  $("authError").textContent = "";
}

$("loginTab").onclick = () => showAuth("login");
$("registerTab").onclick = () => showAuth("register");

$("authForm").onsubmit = async event => {
  event.preventDefault();

  const button = $("authSubmit");

  button.disabled = true;
  button.textContent = "Please wait...";
  $("authError").textContent = "";

  try {
    const data = await api("/api/" + authMode, {
      method: "POST",
      body: JSON.stringify({
        username: $("username").value.trim(),
        password: $("password").value
      })
    });

    currentUser = data.user;
    await startApp();

  } catch (error) {
    $("authError").textContent = error.message;

  } finally {
    button.disabled = false;
    button.textContent =
      authMode === "login" ? "Log in" : "Create account";
  }
};

// -------------------- START APP --------------------

async function startApp() {
  $("authScreen").hidden = true;

  $("myName").textContent = currentUser.username;
  $("myAvatar").textContent = initials(currentUser.username);

  await registerPushServiceWorker();
  await loadConversations();

  connectSocket();
}

async function loadConversations() {
  const data = await api("/api/conversations");

  conversations = data.conversations || [];

  renderChats();

  if (socket) {
    conversations.forEach(conversation => {
      socket.emit("join_conversation", conversation.id);
    });
  }
}

// -------------------- CHAT LIST --------------------

function renderChats() {
  const query = $("searchChats").value.trim().toLowerCase();
  const list = $("chatList");

  list.replaceChildren();

  const filtered = conversations.filter(conversation =>
    conversation.otherUser.username.toLowerCase().includes(query)
  );

  if (!filtered.length) {
    const empty = document.createElement("div");

    empty.style.cssText =
      "padding:25px 18px;color:#8993a5;font-size:13px;line-height:1.6";

    empty.textContent = query
      ? "No matching conversations."
      : "No chats yet. Press + to find someone.";

    list.append(empty);
    return;
  }

  filtered.forEach(conversation => {
    const item = document.createElement("div");

    item.className =
      "chat" +
      (activeConversationId === conversation.id ? " active" : "");

    const wrap = document.createElement("div");
    wrap.className = "avatar-wrap";

    const avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.textContent = initials(conversation.otherUser.username);

    wrap.append(avatar);

    if (conversation.otherUser.online) {
      const dot = document.createElement("span");
      dot.className = "online-dot";
      wrap.append(dot);
    }

    const info = document.createElement("div");
    info.className = "chat-info";

    const top = document.createElement("div");
    top.className = "chat-top";

    const name = document.createElement("span");
    name.className = "chat-name";
    name.textContent = conversation.otherUser.username;

    const time = document.createElement("span");
    time.className = "time";
    time.textContent = formatTime(conversation.lastMessageAt);

    top.append(name, time);

    const preview = document.createElement("div");
    preview.className = "preview";

    preview.textContent =
      (conversation.lastMessageMine ? "You: " : "") +
      (conversation.lastMessage || "Start a conversation");

    info.append(top, preview);
    item.append(wrap, info);

    item.onclick = () => openConversation(conversation.id);

    list.append(item);
  });
}

$("searchChats").oninput = renderChats;

// -------------------- SOCKET.IO --------------------

function connectSocket() {
  if (socket) socket.disconnect();

  socket = io();

  socket.on("connect", () => {
    conversations.forEach(conversation => {
      socket.emit("join_conversation", conversation.id);
    });
  });

  socket.on("connect_error", error => {
    console.error("Socket connection error:", error.message);
  });

  socket.on("presence", ({ userId, online }) => {
    conversations.forEach(conversation => {
      if (conversation.otherUser.id === userId) {
        conversation.otherUser.online = online;
      }
    });

    renderChats();

    if (activeConversationId) {
      const conversation = conversations.find(
        item => item.id === activeConversationId
      );

      if (conversation) updateHeaderPresence(conversation);
    }
  });

  socket.on("new_message", message => {
    const conversation = conversations.find(
      item => item.id === message.conversationId
    );

    if (!conversation) return;

    conversation.lastMessage = message.body;
    conversation.lastMessageAt = message.createdAt;
    conversation.lastMessageMine =
      message.senderId === currentUser.id;

    renderChats();

    if (activeConversationId === message.conversationId) {
      const box = $("messages");

      if (box && !document.querySelector(
        '[data-message-id="' + CSS.escape(message.id) + '"]'
      )) {
        appendMessage(message);
        box.scrollTop = box.scrollHeight;
      }
    }
  });
}

function updateHeaderPresence(conversation) {
  const status = $("chatStatus");

  if (status) {
    status.textContent =
      conversation.otherUser.online ? "● Online" : "Offline";
  }
}

// -------------------- OPEN CONVERSATION --------------------

async function openConversation(id) {
  activeConversationId = id;

  $("app").classList.add("chat-open");
  renderChats();

  const conversation = conversations.find(item => item.id === id);

  if (!conversation) return;

  const main = $("main");
  main.replaceChildren();

  const header = document.createElement("div");
  header.className = "header";

  const back = document.createElement("button");
  back.className = "icon-btn mobile-back";
  back.textContent = "←";

  back.onclick = () => {
    $("app").classList.remove("chat-open");
  };

  const avatar = document.createElement("div");
  avatar.className = "avatar";
  avatar.textContent = initials(conversation.otherUser.username);

  const info = document.createElement("div");
  info.className = "header-info";

  const name = document.createElement("strong");
  name.textContent = conversation.otherUser.username;

  const status = document.createElement("small");
  status.id = "chatStatus";

  info.append(name, status);

  const actions = document.createElement("div");
  actions.className = "header-actions";

  header.append(back, avatar, info, actions);

  const messages = document.createElement("div");
  messages.className = "messages";
  messages.id = "messages";

  const composer = document.createElement("form");
  composer.className = "composer";

  const input = document.createElement("input");
  input.id = "messageInput";
  input.maxLength = 4000;
  input.placeholder = "Type a message...";
  input.autocomplete = "off";

  const send = document.createElement("button");
  send.className = "send";
  send.type = "submit";
  send.textContent = "➤";

  composer.append(input, send);
  main.append(header, messages, composer);

  updateHeaderPresence(conversation);

  composer.onsubmit = sendMessage;

  try {
    const data = await api(
      "/api/conversations/" +
      encodeURIComponent(id) +
      "/messages"
    );

    if (activeConversationId !== id) return;

    messages.replaceChildren();

    const day = document.createElement("div");
    day.className = "day";
    day.textContent = "MESSAGES";

    messages.append(day);

    data.messages.forEach(message => {
      appendMessage({
        id: message.id,
        senderId: message.senderId,
        body: message.body,
        createdAt: message.createdAt
      });
    });

    messages.scrollTop = messages.scrollHeight;

    if (socket) socket.emit("join_conversation", id);

    input.focus();

  } catch (error) {
    messages.textContent = error.message;
  }
}

// -------------------- MESSAGES --------------------

function appendMessage(message) {
  const box = $("messages");

  if (!box) return;

  const element = document.createElement("div");

  element.className =
    "message " +
    (message.senderId === currentUser.id ? "sent" : "received");

  element.dataset.messageId = message.id;

  element.textContent = message.body;

  const time = document.createElement("span");
  time.className = "msg-time";
  time.textContent = formatTime(message.createdAt);

  element.append(time);
  box.append(element);
}

function sendMessage(event) {
  event.preventDefault();

  const input = $("messageInput");
  const body = input.value.trim();

  if (!body || !activeConversationId || !socket) return;

  input.disabled = true;

  socket.emit("send_message", {
    conversationId: activeConversationId,
    body
  }, result => {
    input.disabled = false;

    if (!result?.ok) {
      alert(result?.error || "Could not send message.");
      input.focus();
      return;
    }

    input.value = "";
    input.focus();
  });
}

// -------------------- NEW CHAT --------------------

$("newChatBtn").onclick = () => {
  $("newChatModal").hidden = false;
  $("userSearch").value = "";
  $("userResults").replaceChildren();
  $("userSearch").focus();
};

$("closeModal").onclick = () => {
  $("newChatModal").hidden = true;
};

$("newChatModal").onclick = event => {
  if (event.target === $("newChatModal")) {
    $("newChatModal").hidden = true;
  }
};

$("userSearch").oninput = () => {
  clearTimeout(searchTimer);

  const query = $("userSearch").value.trim();

  $("userResults").replaceChildren();

  if (query.length < 2) return;

  searchTimer = setTimeout(async () => {
    try {
      const data = await api(
        "/api/users?q=" + encodeURIComponent(query)
      );

      const results = $("userResults");
      results.replaceChildren();

      if (!data.users.length) {
        const empty = document.createElement("p");
        empty.style.color = "#8993a5";
        empty.textContent = "No users found.";
        results.append(empty);
        return;
      }

      data.users.forEach(user => {
        const row = document.createElement("div");
        row.className = "user-result";

        const avatar = document.createElement("div");
        avatar.className = "avatar small";
        avatar.textContent = initials(user.username);

        const meta = document.createElement("div");
        meta.className = "user-meta";

        const name = document.createElement("strong");
        name.textContent = user.username;

        const status = document.createElement("small");
        status.textContent = user.online ? "Online" : "Offline";

        meta.append(name, status);
        row.append(avatar, meta);

        row.onclick = async () => {
          try {
            const result = await api(
              "/api/conversations/" + encodeURIComponent(user.id),
              {
                method: "POST",
                body: "{}"
              }
            );

            let conversation = conversations.find(
              item => item.id === result.conversation.id
            );

            if (!conversation) {
              conversation = {
                ...result.conversation,
                lastMessage: "",
                lastMessageAt: new Date().toISOString(),
                lastMessageMine: false
              };

              conversations.unshift(conversation);
            }

            $("newChatModal").hidden = true;

            if (socket) {
              socket.emit("join_conversation", conversation.id);
            }

            renderChats();
            openConversation(conversation.id);

          } catch (error) {
            alert(error.message);
          }
        };

        results.append(row);
      });

    } catch (error) {
      $("userResults").textContent = error.message;
    }
  }, 250);
};

// -------------------- LOGOUT --------------------

$("logoutBtn").onclick = async () => {
  try {
    await api("/api/logout", {
      method: "POST",
      body: "{}"
    });
  } catch (error) {
    console.error(error);
  }

  if (socket) socket.disconnect();

  currentUser = null;
  conversations = [];
  activeConversationId = null;

  $("app").classList.remove("chat-open");
  $("authScreen").hidden = false;

  showAuth("login");
};

// -------------------- PUSH BUTTON --------------------

$("pushBtn").onclick = enablePushNotifications;

// -------------------- SESSION RESTORE --------------------

(async () => {
  try {
    const data = await api("/api/me");

    currentUser = data.user;

    await startApp();

  } catch (error) {
    $("authScreen").hidden = false;
  }
})();
