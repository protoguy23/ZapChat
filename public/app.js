
"use strict";

/* =========================================
   ZAPCHAT — MAIN APP + WELCOME SCREEN
   + VOICE CALLS + RINGTONE + PUSH
========================================= */

const $ = id => document.getElementById(id);

let currentUser = null;
let conversations = [];
let activeConversationId = null;
let socket = null;
let authMode = "login";
let searchTimer = null;
let pushBusy = false;

let activeCall = null;
let localStream = null;
let peerConnection = null;
let remoteAudio = null;
let pendingCandidates = [];
let callUi = null;
let callTimer = null;
let callStartedAt = null;
let isMuted = false;
let callMessageTimer = null;

let ringtoneContext = null;
let ringtoneInterval = null;
let welcomeScreen = null;

const ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" }
];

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

function makeId() {
  if (crypto.randomUUID) return crypto.randomUUID();

  return "call-" + Date.now() + "-" +
    Math.random().toString(36).slice(2);
}

/* =========================================
   WELCOME SCREEN
========================================= */

function createWelcomeScreen() {
  if (welcomeScreen) return welcomeScreen;

  const screen = document.createElement("div");
  screen.id = "zapWelcomeScreen";

  screen.style.cssText = `
    position:fixed;
    inset:0;
    z-index:90000;
    display:none;
    align-items:center;
    justify-content:center;
    padding:24px;
    background:
      radial-gradient(ellipse at top, #173c32 0%, transparent 55%),
      #080d12;
    font-family:inherit;
    color:#f4f7fa;
  `;

  const panel = document.createElement("div");

  panel.style.cssText = `
    width:min(100%,430px);
    padding:45px 30px;
    text-align:center;
    border:1px solid #263d37;
    border-radius:25px;
    background:linear-gradient(145deg,#14231f,#101720);
    box-shadow:0 25px 90px rgba(0,0,0,.45);
    animation:zapWelcomeAppear .45s ease both;
  `;

  const style = document.createElement("style");
  style.textContent = `
    @keyframes zapWelcomeAppear {
      from { opacity:0; transform:translateY(18px) scale(.98); }
      to { opacity:1; transform:translateY(0) scale(1); }
    }

    #zapWelcomeEnter:hover {
      filter:brightness(1.12);
      transform:translateY(-2px);
    }

    #zapWelcomeEnter:active {
      transform:scale(.98);
    }
  `;
  document.head.append(style);

  const logo = document.createElement("div");
  logo.textContent = "⚡";
  logo.style.cssText = `
    width:76px;
    height:76px;
    margin:0 auto 20px;
    display:grid;
    place-items:center;
    border-radius:23px;
    background:#193d35;
    color:#58e6b5;
    font-size:39px;
    box-shadow:0 0 35px rgba(32,201,120,.12);
  `;

  const title = document.createElement("h1");
  title.textContent = "Welcome to ZapChat";
  title.style.cssText = `
    margin:0 0 10px;
    font-size:28px;
    letter-spacing:-.7px;
  `;

  const subtitle = document.createElement("p");
  subtitle.id = "zapWelcomeSubtitle";
  subtitle.textContent = "You're logged in and ready to chat.";
  subtitle.style.cssText = `
    margin:0 0 30px;
    color:#9ba9b8;
    font-size:14px;
    line-height:1.6;
  `;

  const enter = document.createElement("button");
  enter.id = "zapWelcomeEnter";
  enter.type = "button";
  enter.textContent = "Enter ZapChat →";

  enter.style.cssText = `
    width:100%;
    border:0;
    border-radius:14px;
    padding:16px 20px;
    background:#20c878;
    color:#07180f;
    font-size:15px;
    font-weight:800;
    cursor:pointer;
    transition:transform .2s,filter .2s;
  `;

  enter.onclick = enterZapChat;

  const footer = document.createElement("p");
  footer.textContent = "Your conversations are waiting.";
  footer.style.cssText = `
    margin:22px 0 0;
    color:#65766f;
    font-size:12px;
  `;

  panel.append(logo, title, subtitle, enter, footer);
  screen.append(panel);
  document.body.append(screen);

  welcomeScreen = screen;
  return screen;
}

function showWelcomeScreen() {
  const screen = createWelcomeScreen();

  const subtitle = $("zapWelcomeSubtitle");

  if (subtitle && currentUser) {
    subtitle.textContent =
      "Welcome back, " + currentUser.username +
      ". You're logged in and ready to chat.";
  }

  $("authScreen").hidden = true;

  const app = $("app");
  if (app) app.hidden = true;

  screen.style.display = "flex";
}

function enterZapChat() {
  if (!currentUser) return;

  if (welcomeScreen) {
    welcomeScreen.style.display = "none";
  }

  const app = $("app");

  if (app) {
    app.hidden = false;
    app.classList.remove("chat-open");
  }

  renderChats();
}

function hideWelcomeScreen() {
  if (welcomeScreen) {
    welcomeScreen.style.display = "none";
  }
}

/* =========================================
   ZAPCHAT CUSTOM RINGTONE
========================================= */

function playZapChatRingtone() {
  stopZapChatRingtone();

  const AudioContextClass =
    window.AudioContext || window.webkitAudioContext;

  if (!AudioContextClass) return;

  try {
    ringtoneContext = new AudioContextClass();

    const ctx = ringtoneContext;

    function tone(frequency, start, duration, volume = 0.12) {
      if (!ringtoneContext || ctx.state === "closed") return;

      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();

      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(frequency, start);

      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(volume, start + 0.035);
      gain.gain.setValueAtTime(volume, start + duration - 0.04);
      gain.gain.linearRampToValueAtTime(0, start + duration);

      oscillator.connect(gain);
      gain.connect(ctx.destination);

      oscillator.start(start);
      oscillator.stop(start + duration);
    }

    function ringPattern() {
      if (!ringtoneContext || ctx.state === "closed") return;

      const now = ctx.currentTime;

      tone(880, now, 0.20);
      tone(1175, now + 0.24, 0.20);
      tone(880, now + 0.50, 0.20);
      tone(1175, now + 0.75, 0.32);
    }

    ctx.resume().catch(error => {
      console.warn("Ringtone audio could not start:", error);
    });

    ringPattern();
    ringtoneInterval = setInterval(ringPattern, 2300);

  } catch (error) {
    console.error("Ringtone error:", error);
  }
}

function stopZapChatRingtone() {
  if (ringtoneInterval) {
    clearInterval(ringtoneInterval);
    ringtoneInterval = null;
  }

  if (ringtoneContext) {
    const ctx = ringtoneContext;
    ringtoneContext = null;

    if (ctx.state !== "closed") {
      ctx.close().catch(console.error);
    }
  }
}

/* =========================================
   WEB PUSH — VAPID KEY AUTO-SYNC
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

  await navigator.serviceWorker.register("/sw.js", {
    scope: "/"
  });

  return navigator.serviceWorker.ready;
}

async function getServerPushKey() {
  const data = await api("/api/push/key");

  if (!data.publicKey) {
    throw new Error("The server did not provide a VAPID key.");
  }

  return urlBase64ToUint8Array(data.publicKey);
}

function pushKeysMatch(subscription, expectedKey) {
  const existingKey =
    subscription?.options?.applicationServerKey;

  if (!existingKey) return false;

  const existing = new Uint8Array(existingKey);

  return (
    existing.length === expectedKey.length &&
    expectedKey.every(
      (byte, index) => byte === existing[index]
    )
  );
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

async function ensureCorrectPushSubscription(registration) {
  const expectedKey = await getServerPushKey();

  let subscription =
    await registration.pushManager.getSubscription();

  if (
    subscription &&
    !pushKeysMatch(subscription, expectedKey)
  ) {
    console.log("Old VAPID subscription detected.");

    try {
      await api("/api/push/unsubscribe", {
        method: "POST",
        body: JSON.stringify({
          endpoint: subscription.endpoint
        })
      });
    } catch (error) {
      console.warn("Could not remove old subscription:", error);
    }

    await subscription.unsubscribe();
    subscription = null;
  }

  if (!subscription) {
    console.log("Creating a new push subscription.");

    subscription =
      await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: expectedKey
      });
  }

  await savePushSubscription(subscription);

  console.log("Correct push subscription saved.");

  return subscription;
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
    await ensureCorrectPushSubscription(registration);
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

  pushBusy = true;
  button.disabled = true;
  button.textContent = "Enabling...";

  try {
    let permission = Notification.permission;

    if (permission === "default") {
      permission = await Notification.requestPermission();
    }

    if (permission !== "granted") {
      throw new Error("Notification permission was not granted.");
    }

    const registration = await registerPushServiceWorker();

    await ensureCorrectPushSubscription(registration);

    alert("ZapChat notifications are enabled!");

  } catch (error) {
    console.error("Enable notifications error:", error);
    alert(error.message || "Could not enable notifications.");

  } finally {
    pushBusy = false;
    await updatePushButton();
  }
}

if ($("pushBtn")) {
  $("pushBtn").addEventListener("click", enablePushNotifications);
}

/* =========================================
   AUTHENTICATION
========================================= */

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
      authMode === "login" ? "Log in" : "Create account";
  }
};

/* =========================================
   APP STARTUP
========================================= */

async function startApp() {
  createWelcomeScreen();

  $("authScreen").hidden = true;

  const app = $("app");
  if (app) app.hidden = true;

  registerPushServiceWorker().catch(error => {
    console.error("Service worker setup failed:", error);
  });

  await loadConversations();
  connectSocket();
  await syncExistingPushSubscription();

  // Show the welcome screen instead of opening chats immediately.
  showWelcomeScreen();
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
      socket.emit("join_conversation", conversation.id);
    });
  }
}

function renderChats() {
  const search = $("searchChats");
  const list = $("chatList");

  if (!search || !list) return;

  const query = search.value.trim().toLowerCase();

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

if ($("searchChats")) {
  $("searchChats").oninput = renderChats;
}

/* =========================================
   SOCKET.IO
========================================= */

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

      if (box) {
        const alreadyExists = [...box.children].some(
          element => element.dataset.messageId === message.id
        );

        if (!alreadyExists) {
          appendMessage(message);
          box.scrollTop = box.scrollHeight;
        }
      }
    }
  });

  socket.on("call:incoming", handleIncomingCall);

  socket.on("call:accepted", async data => {
    if (!activeCall || data.callId !== activeCall.callId) return;

    stopZapChatRingtone();
    updateCallScreen("Connecting...");

    try {
      await createPeerConnection();

      const offer = await peerConnection.createOffer();
      await peerConnection.setLocalDescription(offer);

      sendCallSignal({
        type: "offer",
        sdp: peerConnection.localDescription.sdp
      });

    } catch (error) {
      console.error("Offer creation failed:", error);
      endCallWithMessage("Could not start the call.");
    }
  });

  socket.on("call:declined", data => {
    if (!activeCall || data.callId !== activeCall.callId) return;
    endCallWithMessage("Call declined");
  });

  socket.on("call:ended", data => {
    if (!activeCall || data.callId !== activeCall.callId) return;

    const messages = {
      declined: "Call declined",
      busy: "This person is busy",
      disconnected: "The other person disconnected",
      ended: "Call ended"
    };

    endCallWithMessage(messages[data.reason] || "Call ended");
  });

  socket.on("call:error", data => {
    if (
      activeCall &&
      data.callId &&
      data.callId !== activeCall.callId
    ) return;

    endCallWithMessage(data.error || "Call error");
  });

  socket.on("call:signal", handleCallSignal);
}

function updateHeaderPresence(conversation) {
  const status = $("chatStatus");

  if (status) {
    status.textContent =
      conversation.otherUser.online ? "● Online" : "Offline";
  }
}

/* =========================================
   VOICE CALL UI
========================================= */

function createCallUI() {
  if (callUi) return callUi;

  const overlay = document.createElement("div");
  overlay.id = "zapCallOverlay";

  overlay.style.cssText = `
    position:fixed;
    inset:0;
    z-index:99999;
    display:none;
    align-items:center;
    justify-content:center;
    padding:20px;
    background:rgba(3,7,12,.88);
    backdrop-filter:blur(14px);
    font-family:inherit;
  `;

  const panel = document.createElement("div");

  panel.style.cssText = `
    width:min(100%,370px);
    padding:34px 25px;
    border:1px solid #293746;
    border-radius:24px;
    background:#101720;
    color:#f4f7fa;
    text-align:center;
    box-shadow:0 25px 90px rgba(0,0,0,.5);
  `;

  const avatar = document.createElement("div");
  avatar.id = "zapCallAvatar";

  avatar.style.cssText = `
    width:90px;
    height:90px;
    margin:0 auto 20px;
    display:grid;
    place-items:center;
    border-radius:50%;
    background:#193d35;
    color:#58e6b5;
    font-size:34px;
    font-weight:700;
  `;

  const name = document.createElement("h2");
  name.id = "zapCallName";
  name.style.cssText = "margin:0 0 9px;font-size:23px";

  const status = document.createElement("p");
  status.id = "zapCallStatus";
  status.style.cssText =
    "margin:0 0 28px;color:#9ba9b8;font-size:14px";

  const timer = document.createElement("p");
  timer.id = "zapCallTimer";
  timer.style.cssText =
    "display:none;margin:-15px 0 25px;color:#58e6b5;font-variant-numeric:tabular-nums";

  const controls = document.createElement("div");
  controls.style.cssText =
    "display:flex;justify-content:center;gap:13px;flex-wrap:wrap";

  function makeButton(id, text, background) {
    const button = document.createElement("button");
    button.id = id;
    button.type = "button";
    button.textContent = text;

    button.style.cssText = `
      min-width:105px;
      border:0;
      border-radius:14px;
      padding:14px 18px;
      background:${background};
      color:white;
      font-size:14px;
      font-weight:700;
      cursor:pointer;
    `;

    return button;
  }

  const accept = makeButton("zapCallAccept", "Accept", "#20b982");
  const decline = makeButton("zapCallDecline", "Decline", "#d94b5b");
  const mute = makeButton("zapCallMute", "Mute", "#263543");
  const hangup = makeButton("zapCallHangup", "End call", "#d94b5b");

  accept.onclick = acceptCall;
  decline.onclick = declineCall;
  mute.onclick = toggleMute;
  hangup.onclick = endCall;

  controls.append(accept, decline, mute, hangup);
  panel.append(avatar, name, status, timer, controls);
  overlay.append(panel);
  document.body.append(overlay);

  callUi = {
    overlay,
    avatar,
    name,
    status,
    timer,
    accept,
    decline,
    mute,
    hangup
  };

  return callUi;
}

function showCallScreen({
  name,
  status,
  incoming = false,
  connected = false
}) {
  const ui = createCallUI();

  clearTimeout(callMessageTimer);

  ui.overlay.style.display = "flex";
  ui.name.textContent = name || "ZapChat user";
  ui.avatar.textContent = initials(name || "?");
  ui.status.textContent = status;

  ui.accept.style.display = incoming ? "inline-block" : "none";
  ui.decline.style.display = incoming ? "inline-block" : "none";

  ui.mute.style.display = connected ? "inline-block" : "none";
  ui.hangup.style.display = incoming ? "none" : "inline-block";

  ui.timer.style.display = connected ? "block" : "none";

  if (!connected) {
    clearInterval(callTimer);
    ui.timer.textContent = "";
  }
}

function updateCallScreen(status) {
  if (callUi) {
    callUi.overlay.style.display = "flex";
    callUi.status.textContent = status;
  }
}

function endCallWithMessage(message) {
  cleanupCall();

  const ui = createCallUI();

  ui.overlay.style.display = "flex";
  ui.status.textContent = message;
  ui.accept.style.display = "none";
  ui.decline.style.display = "none";
  ui.mute.style.display = "none";
  ui.hangup.style.display = "none";
  ui.timer.style.display = "none";

  clearTimeout(callMessageTimer);

  callMessageTimer = setTimeout(() => {
    if (!activeCall && callUi) {
      callUi.overlay.style.display = "none";
    }
  }, 2500);
}

function startCallTimer() {
  clearInterval(callTimer);
  callStartedAt = Date.now();

  if (callUi) callUi.timer.style.display = "block";

  callTimer = setInterval(() => {
    if (!callUi || !callStartedAt) return;

    const seconds = Math.floor(
      (Date.now() - callStartedAt) / 1000
    );

    callUi.timer.textContent =
      String(Math.floor(seconds / 60)).padStart(2, "0") +
      ":" +
      String(seconds % 60).padStart(2, "0");
  }, 1000);
}

/* =========================================
   OUTGOING CALL
========================================= */

async function startVoiceCall() {
  if (!activeConversationId || !socket?.connected) {
    alert("Connect to ZapChat before starting a call.");
    return;
  }

  if (activeCall) {
    alert("You already have an active call.");
    return;
  }

  const conversation = conversations.find(
    item => item.id === activeConversationId
  );

  if (!conversation) return;

  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        "Microphone access is unavailable. Open ZapChat over HTTPS."
      );
    }

    showCallScreen({
      name: conversation.otherUser.username,
      status: "Requesting microphone..."
    });

    localStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      },
      video: false
    });

    if (!socket?.connected) {
      throw new Error("Connection to ZapChat was lost.");
    }

    const callId = makeId();

    activeCall = {
      callId,
      conversationId: activeConversationId,
      peerName: conversation.otherUser.username,
      role: "caller",
      status: "ringing"
    };

    showCallScreen({
      name: activeCall.peerName,
      status: "Calling..."
    });

    socket.emit("call:invite", {
      conversationId: activeConversationId,
      callId
    }, result => {
      if (!activeCall || activeCall.callId !== callId) return;

      if (!result?.ok) {
        endCallWithMessage(
          result?.error || "Could not start the call."
        );
      }
    });

  } catch (error) {
    console.error("Start call failed:", error);

    if (activeCall) {
      endCallWithMessage(error.message);
    } else {
      cleanupCall();
      alert(error.message || "Could not access the microphone.");
    }
  }
}

/* =========================================
   INCOMING CALL
========================================= */

function handleIncomingCall(data) {
  if (!data?.callId || !data?.caller) return;

  if (activeCall) {
    socket.emit("call:busy", {
      callId: data.callId
    });
    return;
  }

  activeCall = {
    callId: data.callId,
    conversationId: data.conversationId,
    peerName: data.caller.username || "ZapChat user",
    role: "receiver",
    status: "incoming"
  };

  showCallScreen({
    name: activeCall.peerName,
    status: "Incoming voice call...",
    incoming: true
  });

  playZapChatRingtone();
}

async function acceptCall() {
  if (!activeCall || activeCall.role !== "receiver") return;

  const callId = activeCall.callId;

  stopZapChatRingtone();

  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone access requires HTTPS.");
    }

    localStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      },
      video: false
    });

    if (!activeCall || activeCall.callId !== callId) return;

    updateCallScreen("Connecting...");

    await createPeerConnection();

    socket.emit("call:accept", { callId }, result => {
      if (!activeCall || activeCall.callId !== callId) return;

      if (!result?.ok) {
        endCallWithMessage(
          result?.error || "Could not accept the call."
        );
      }
    });

  } catch (error) {
    console.error("Accept call failed:", error);
    endCallWithMessage(error.message || "Could not access microphone.");
  }
}

function declineCall() {
  if (!activeCall) return;

  stopZapChatRingtone();

  const callId = activeCall.callId;

  if (socket?.connected) {
    socket.emit("call:decline", { callId });
  }

  endCallWithMessage("Call declined");
}

/* =========================================
   WEBRTC
========================================= */

function createRemoteAudio() {
  if (!remoteAudio) {
    remoteAudio = document.createElement("audio");
    remoteAudio.autoplay = true;
    remoteAudio.playsInline = true;
    remoteAudio.setAttribute("playsinline", "");
    remoteAudio.style.display = "none";
    document.body.append(remoteAudio);
  }

  return remoteAudio;
}

async function createPeerConnection() {
  if (peerConnection) return peerConnection;

  if (!localStream) {
    throw new Error("Microphone is not available.");
  }

  peerConnection = new RTCPeerConnection({
    iceServers: ICE_SERVERS
  });

  localStream.getTracks().forEach(track => {
    peerConnection.addTrack(track, localStream);
  });

  peerConnection.ontrack = event => {
    const audio = createRemoteAudio();

    audio.srcObject =
      event.streams[0] || new MediaStream([event.track]);

    audio.play().catch(error => {
      console.warn("Audio playback needs interaction:", error);
    });
  };

  peerConnection.onicecandidate = event => {
    if (event.candidate) {
      sendCallSignal({
        type: "ice",
        candidate: event.candidate.toJSON()
      });
    }
  };

  peerConnection.onconnectionstatechange = () => {
    if (!peerConnection || !activeCall) return;

    const state = peerConnection.connectionState;

    if (state === "connected") {
      activeCall.status = "connected";

      showCallScreen({
        name: activeCall.peerName,
        status: "Connected",
        connected: true
      });

      startCallTimer();
    }

    if (state === "failed") {
      endCallWithMessage("Connection failed. Try again.");
    }

    if (state === "disconnected") {
      updateCallScreen("Connection interrupted...");
    }
  };

  return peerConnection;
}

function sendCallSignal(signal) {
  if (!activeCall || !socket?.connected) return;

  socket.emit("call:signal", {
    callId: activeCall.callId,
    signal
  }, result => {
    if (!result?.ok) {
      console.error("Signal delivery failed:", result?.error);
    }
  });
}

async function handleCallSignal(data) {
  if (!activeCall || data?.callId !== activeCall.callId) return;
  if (!data.signal) return;

  try {
    if (!peerConnection) {
      await createPeerConnection();
    }

    const signal = data.signal;

    if (signal.type === "offer" || signal.type === "answer") {
      await peerConnection.setRemoteDescription({
        type: signal.type,
        sdp: signal.sdp
      });

      for (const candidate of pendingCandidates) {
        await peerConnection.addIceCandidate(
          new RTCIceCandidate(candidate)
        );
      }

      pendingCandidates = [];

      if (signal.type === "offer") {
        const answer = await peerConnection.createAnswer();

        await peerConnection.setLocalDescription(answer);

        sendCallSignal({
          type: "answer",
          sdp: peerConnection.localDescription.sdp
        });
      }

      return;
    }

    if (signal.type === "ice" && signal.candidate) {
      const candidate = signal.candidate;

      if (peerConnection.remoteDescription) {
        await peerConnection.addIceCandidate(
          new RTCIceCandidate(candidate)
        );
      } else {
        pendingCandidates.push(candidate);
      }
    }

  } catch (error) {
    console.error("WebRTC signaling error:", error);
    endCallWithMessage("Could not establish the call.");
  }
}

/* =========================================
   MUTE / END / CLEANUP
========================================= */

function toggleMute() {
  if (!localStream) return;

  isMuted = !isMuted;

  localStream.getAudioTracks().forEach(track => {
    track.enabled = !isMuted;
  });

  if (callUi) {
    callUi.mute.textContent = isMuted ? "Unmute" : "Mute";
    callUi.mute.style.background =
      isMuted ? "#8b6a35" : "#263543";
  }
}

function endCall() {
  if (!activeCall) return;

  const callId = activeCall.callId;

  stopZapChatRingtone();

  if (socket?.connected) {
    socket.emit("call:end", { callId });
  }

  endCallWithMessage("Call ended");
}

function cleanupCall() {
  stopZapChatRingtone();

  clearInterval(callTimer);
  callTimer = null;
  callStartedAt = null;

  if (peerConnection) {
    peerConnection.ontrack = null;
    peerConnection.onicecandidate = null;
    peerConnection.onconnectionstatechange = null;
    peerConnection.close();
    peerConnection = null;
  }

  if (localStream) {
    localStream.getTracks().forEach(track => track.stop());
    localStream = null;
  }

  if (remoteAudio) {
    remoteAudio.pause();
    remoteAudio.srcObject = null;
  }

  pendingCandidates = [];
  activeCall = null;
  isMuted = false;

  if (callUi) {
    callUi.mute.textContent = "Mute";
    callUi.mute.style.background = "#263543";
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
  avatar.textContent = initials(conversation.otherUser.username);

  const info = document.createElement("div");
  info.className = "header-info";

  const name = document.createElement("strong");
  name.textContent = conversation.otherUser.username;

  const status = document.createElement("small");
  status.id = "chatStatus";
  status.textContent =
    conversation.otherUser.online ? "● Online" : "Offline";

  info.append(name, status);

  const actions = document.createElement("div");
  actions.className = "header-actions";

  const callButton = document.createElement("button");
  callButton.className = "icon-btn";
  callButton.type = "button";
  callButton.textContent = "☎";
  callButton.title = "Voice call";
  callButton.setAttribute("aria-label", "Start voice call");

  callButton.style.cssText = `
    width:40px;
    height:40px;
    border:1px solid #293746;
    border-radius:12px;
    background:#17232b;
    color:#58e6b5;
    font-size:19px;
    cursor:pointer;
  `;

  callButton.onclick = startVoiceCall;
  actions.append(callButton);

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
      appendMessage(message);
    });

    messages.scrollTop = messages.scrollHeight;

    if (socket) socket.emit("join_conversation", id);

    input.focus();

  } catch (error) {
    messages.textContent = error.message;
  }
}

/* =========================================
   MESSAGES — CLICKABLE LINKS
========================================= */

function appendMessageText(container, text) {
  const value = String(text ?? "");

  const urlPattern =
    /((?:https?:\/\/|www\.)[^\s<>]+|(?:[a-z0-9-]+\.)+(?:com|org|net|edu|gov|io|app|dev|co|br|uk|me|info|biz|xyz)(?:\/[^\s<>]*)?)/gi;

  let lastIndex = 0;
  let match;

  while ((match = urlPattern.exec(value)) !== null) {
    const rawUrl = match[0];

    const trailingPunctuation =
      rawUrl.match(/[.,!?;:]+$/)?.[0] || "";

    const linkText = trailingPunctuation
      ? rawUrl.slice(0, -trailingPunctuation.length)
      : rawUrl;

    if (!linkText) continue;

    container.append(
      document.createTextNode(
        value.slice(lastIndex, match.index)
      )
    );

    const link = document.createElement("a");
    link.textContent = linkText;

    link.href = /^https?:\/\//i.test(linkText)
      ? linkText
      : "https://" + linkText;

    link.target = "_blank";
    link.rel = "noopener noreferrer";

    link.style.color = "#58e6b5";
    link.style.textDecoration = "underline";
    link.style.textUnderlineOffset = "2px";

    container.append(link);

    if (trailingPunctuation) {
      container.append(
        document.createTextNode(trailingPunctuation)
      );
    }

    lastIndex = match.index + rawUrl.length;
  }

  container.append(
    document.createTextNode(value.slice(lastIndex))
  );
}

function appendMessage(message) {
  const box = $("messages");
  if (!box) return;

  const element = document.createElement("div");

  element.className =
    "message " +
    (message.senderId === currentUser.id ? "sent" : "received");

  element.dataset.messageId = message.id;

  appendMessageText(element, message.body);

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
        small.textContent = user.online ? "Online" : "Offline";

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

/* =========================================
   LOGOUT
========================================= */

$("logoutBtn").onclick = async () => {
  if (activeCall) {
    const callId = activeCall.callId;

    if (socket?.connected) {
      socket.emit("call:end", { callId });
    }

    cleanupCall();
  }

  stopZapChatRingtone();
  hideWelcomeScreen();

  if (callUi) {
    callUi.overlay.style.display = "none";
  }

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

  const app = $("app");
  if (app) app.hidden = true;

  $("authScreen").hidden = false;

  showAuth("login");
  updatePushButton();
};

/* =========================================
   RESTORE SESSION
========================================= */

(async function initializeApp() {
  createCallUI();
  createWelcomeScreen();

  try {
    const data = await api("/api/me");

    currentUser = data.user;
    await startApp();

  } catch {
    hideWelcomeScreen();

    const app = $("app");
    if (app) app.hidden = true;

    $("authScreen").hidden = false;
    await updatePushButton();
  }
})();
