"use strict";

/* =========================================
   ZAPCHAT — MAIN APP
   ========================================= */

const $ = id => document.getElementById(id);

let currentUser = null;
let conversations = [];
let activeConversationId = null;
let socket = null;
let authMode = "login";
let searchTimer = null;
let pushBusy = false;

/* =========================================
   HELPERS
   ========================================= */

function escapeText(value) {
  return String(value ?? "");
}

function initials(name) {
  return escapeText(name).slice(0, 1).toUpperCase() || "?";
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
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || "Something went wrong.");
  }

  return data;
}

/* =========================================
   WEB PUSH NOTIFICATIONS
   ========================================= */

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat(
    (4 - base64String.length % 4) % 4
  );

  const base64 = (base64String + padding)
    .replace(/-/g, "+")
    .replace(/_/g, "/");

  const raw = atob(base64);

  return Uint8Array.from(
    [...raw].map(char => char.charCodeAt(0))
  );
}

async function registerPushServiceWorker() {
  if (!("serviceWorker" in navigator)) {
    throw new Error("Service workers are not supported.");
  }

  const registration = await navigator.serviceWorker.register(
    "/sw.js",
    { scope: "/" }
  );

  const readyRegistration = await navigator.serviceWorker.ready;

  return readyRegistration || registration;
}

async function updatePushButton() {
  const button = $("pushBtn");
  if (!button) return;

  if (
    !("Notification" in window) ||
    !("serviceWorker" in navigator) ||
    !("PushManager" in window)
  ) {
    button.textContent = "Notifications unavailable";
    button.disabled = true;
    return;
  }

  if (pushBusy) {
    button.disabled = true;
    button.textContent = "Enabling...";
    return;
  }

  try {
    const registration =
      await navigator.serviceWorker.getRegistration("/");

    const subscription = registration
      ? await registration.pushManager.getSubscription()
      : null;

    const enabled =
      Notification.permission === "granted" &&
      !!subscription;

    button.textContent = enabled
      ? "Notifications enabled"
      : "Enable notifications";

    button.classList.toggle("enabled", enabled);

  } catch (error) {
    console.error("Push state check failed:", error);
    button.textContent = "Enable notifications";
  }

  button.disabled = false;
}

async function savePushSubscription(subscription) {
  if (!subscription) {
    throw new Error("No push subscription was found.");
  }

  await api("/api/push/subscribe", {
    method: "POST",
    body: JSON.stringify({
      subscription: subscription.toJSON()
    })
  });
}

async function syncExistingPushSubscription() {
  if (
    !currentUser ||
    !("Notification" in window) ||
    Notification.permission !== "granted"
  ) {
    await updatePushButton();
    return;
  }

  try {
    const registration = await registerPushServiceWorker();

    const subscription =
      await registration.pushManager.getSubscription();

    if (subscription) {
      await savePushSubscription(subscription);
    }

  } catch (error) {
    console.error("Push subscription sync failed:", error);
  }

  await updatePushButton();
}

async function enablePushNotifications() {
  const button = $("pushBtn");

  if (!button || pushBusy) return;

  if (
    !("Notification" in window) ||
    !("serviceWorker" in navigator) ||
    !("PushManager" in window)
  ) {
    alert("Push notifications are not supported here.");
    return;
  }

  if (!currentUser) {
    alert("Please sign in first.");
    return;
  }

  /*
    Request permission immediately.
    Do not await another operation before this call.
  */

  let permissionPromise = Promise.resolve(
    Notification.permission
  );

  if (Notification.permission === "default") {
    permissionPromise = Notification.requestPermission();
  }

  pushBusy = true;
  button.disabled = true;
  button.textContent = "Enabling...";

  try {
    const permission = await permissionPromise;

    if (permission !== "granted") {
      throw new Error(
        "Notification permission is " + permission +
        ". Check Settings → Notifications → ZapChat."
      );
    }

    const registration =
      await registerPushServiceWorker();

    const keyData = await api("/api/push/key");

    if (!keyData.publicKey) {
      throw new Error("The server did not provide a push key.");
    }

    const expectedKey =
      urlBase64ToUint8Array(keyData.publicKey);

    let subscription =
      await registration.pushManager.getSubscription();

    /*
      Check whether the existing subscription uses
      the server's current VAPID public key.
    */

    if (subscription) {
      const existingKey =
        subscription.options.applicationServerKey;

      const keysMatch =
        existingKey &&
        expectedKey.length === existingKey.byteLength &&
        expectedKey.every(
          (byte, index) => byte === existingKey[index]
        );

      if (!keysMatch) {
        await subscription.unsubscribe();
        subscription = null;
      }
    }

    if (!subscription) {
      subscription =
        await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: expectedKey
        });
    }

    await savePushSubscription(subscription);

    alert("ZapChat notifications are enabled!");

  } catch (error) {
    console.error("Enable notifications error:", error);

    alert(
      error.message ||
      "Could not enable notifications."
    );

  } finally {
    pushBusy = false;
    await updatePushButton();
  }
}

/* =========================================
   NOTIFICATION BUTTON
   ========================================= */

const pushButton = $("pushBtn");

if (pushButton) {
  pushButton.addEventListener(
    "click",
    enablePushNotifications
  );
}

/* =========================================
   AUTHENTICATION
   ========================================= */

function showAuth(mode = "login") {
  authMode = mode;

  $("loginTab").classList.toggle(
    "active",
    mode === "login"
  );

  $("registerTab").classList.toggle(
    "active",
    mode === "register"
  );

  $("authTitle").textContent =
    mode === "login"
      ? "Welcome back"
      : "Join ZapChat";

  $("authSubtitle").textContent =
    mode === "login"
      ? "Sign in to continue your conversations."
      : "Create an account and start chatting.";

  $("authSubmit").textContent =
    mode === "login"
      ? "Log in"
      : "Create account";

  $("password").autocomplete =
    mode === "login"
      ? "current-password"
      : "new-password";

  $("authError").textContent = "";
}

$("loginTab").onclick = () => showAuth("login");
$("registerTab").onclick = () => showAuth("register");

$("authForm").onsubmit = async event => {
  event.preventDefault();

  $("authSubmit").disabled = true;
  $("authSubmit").textContent = "Please wait...";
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
    $("authSubmit").disabled = false;

    $("authSubmit").textContent =
      authMode === "login"
        ? "Log in"
        : "Create account";
  }
};

/* =========================================
   APP STARTUP
   ========================================= */

async function startApp() {
  $("authScreen").hidden = true;

  $("myName").textContent = currentUser.username;
  $("myAvatar").textContent =
    initials(currentUser.username);

  registerPushServiceWorker().catch(error => {
    console.error("Service worker setup failed:", error);
  });

  await loadConversations();

  connectSocket();

  await syncExistingPushSubscription();
}

/* =========================================
   CONVERSATIONS
   ========================================= */

async function loadConversations() {
  const data = await api("/api/conversations");

  conversations = data.conversations || [];

  renderChats();

  if (socket) {
    conversations.forEach(conversation => {
      socket.emit(
        "join_conversation",
        conversation.id
      );
    });
  }
}

function renderChats() {
  const query = $("searchChats").value
    .trim()
    .toLowerCase();

  const list = $("chatList");

  list.replaceChildren();

  const filtered = conversations.filter(conversation =>
    conversation.otherUser.username
      .toLowerCase()
      .includes(query)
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
      (activeConversationId === conversation.id
        ? " active"
        : "");

    const wrap = document.createElement("div");
    wrap.className = "avatar-wrap";

    const avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.textContent =
      initials(conversation.otherUser.username);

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
    name.textContent =
      conversation.otherUser.username;

    const time = document.createElement("span");
    time.className = "time";
    time.textContent =
      formatTime(conversation.lastMessageAt);

    top.append(name, time);

    const preview = document.createElement("div");
    preview.className = "preview";

    preview.textContent =
      (conversation.lastMessageMine ? "You: " : "") +
      (conversation.lastMessage || "Start a conversation");

    info.append(top, preview);

    item.append(wrap, info);

    item.onclick = () =>
      openConversation(conversation.id);

    list.append(item);
  });
}

$("searchChats").oninput = renderChats;

/* =========================================
   SOCKET.IO
   ========================================= */

function connectSocket() {
  if (socket) {
    socket.disconnect();
  }

  socket = io();

  socket.on("connect", () => {
    conversations.forEach(conversation => {
      socket.emit(
        "join_conversation",
        conversation.id
      );
    });
  });

  socket.on("connect_error", error => {
    if (error.message === "Not signed in") {
      showAuth("login");
    }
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

      if (conversation) {
        updateHeaderPresence(conversation);
      }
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

      if (
        box &&
        !box.querySelector(
          '[data-message-id="' +
          CSS.escape(message.id) +
          '"]'
        )
      ) {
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
      conversation.otherUser.online
        ? "● Online"
        : "Offline";
  }
}

/* =========================================
   OPEN CONVERSATION
   ========================================= */

async function openConversation(id) {
  activeConversationId = id;

  $("app").classList.add("chat-open");

  renderChats();

  const conversation = conversations.find(
    item => item.id === id
  );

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
  avatar.textContent =
    initials(conversation.otherUser.username);

  const info = document.createElement("div");
  info.className = "header-info";

  const name = document.createElement("strong");
  name.textContent =
    conversation.otherUser.username;

  const status = document.createElement("small");
  status.id = "chatStatus";
  status.textContent =
    conversation.otherUser.online
      ? "● Online"
      : "Offline";

  info.append(name, status);

  const actions = document.createElement("div");
  actions.className = "header-actions";

  header.append(back, avatar, info, actions);

  const messages = document.createElement("div");
  messages.className = "messages";
  messages.id = "messages";

  const composer = document.createElement("form");
  composer.className = "composer";
  composer.id = "composer";

  const input = document.createElement("input");
  input.id = "messageInput";
  input.maxLength = 4000;
  input.placeholder = "Type a message...";
  input.autocomplete = "off";

  const send = document.createElement("button");
  send.className = "send";
  send.type = "submit";
  send.textContent = "➤";
  send.title = "Send message";

  composer.append(input, send);

  main.append(header, messages, composer);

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

    if (socket) {
      socket.emit("join_conversation", id);
    }

    input.focus();

  } catch (error) {
    messages.textContent = error.message;
  }
}

/* =========================================
   MESSAGE DISPLAY AND SENDING
   ========================================= */

function appendMessage(message) {
  const box = $("messages");

  if (!box) return;

  const element = document.createElement("div");

  element.className =
    "message " +
    (message.senderId === currentUser.id
      ? "sent"
      : "received");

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

  if (!body || !activeConversationId || !socket) {
    return;
  }

  input.disabled = true;

  socket.emit(
    "send_message",
    {
      conversationId: activeConversationId,
      body
    },
    result => {
      input.disabled = false;

      if (!result?.ok) {
        alert(
          result?.error ||
          "Could not send message."
        );

        input.focus();
        return;
      }

      input.value = "";
      input.focus();
    }
  );
}

/* =========================================
   NEW CHAT
   ========================================= */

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
        const paragraph = document.createElement("p");

        paragraph.style.color = "#8993a5";
        paragraph.textContent = "No users found.";

        results.append(paragraph);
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

        const strong = document.createElement("strong");
        strong.textContent = user.username;

        const small = document.createElement("small");
        small.textContent = user.online
          ? "Online"
          : "Offline";

        meta.append(strong, small);
        row.append(avatar, meta);

        row.onclick = async () => {
          try {
            const result = await api(
              "/api/conversations/" +
              encodeURIComponent(user.id),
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
              socket.emit(
                "join_conversation",
                conversation.id
              );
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

/* =========================================
   LOGOUT
   ========================================= */

$("logoutBtn").onclick = async () => {
  try {
    await api("/api/logout", {
      method: "POST",
      body: "{}"
    });
  } catch (error) {
    console.error("Logout error:", error);
  }

  if (socket) {
    socket.disconnect();
    socket = null;
  }

  currentUser = null;
  conversations = [];
  activeConversationId = null;

  $("app").classList.remove("chat-open");
  $("authScreen").hidden = false;

  showAuth("login");

  updatePushButton();
};

/* =========================================
   RESTORE SESSION
   ========================================= */

(async function initializeApp() {
  try {
    const data = await api("/api/me");

    currentUser = data.user;

    await startApp();

  } catch (error) {
    $("authScreen").hidden = false;
    await updatePushButton();
  }
})();
