/* global lobby */

// Shared state schema demonstrating all four Lobby consistency primitives:
//  - orderedList: strictly ordered chat messages (append-safe across concurrent senders)
//  - lww:         last-write-wins room topic anchored to server time (HLC)
//  - counterMap:  additive/commutative emoji reaction counters
//  - transient:   ephemeral typing indicators sent over an unreliable WebRTC channel
const CHAT_SCHEMA = {
  messages: lobby.State.orderedList([]),
  topic: lobby.State.lww('General'),
  reactions: lobby.State.counterMap(),
  presence: lobby.State.transient(),
};

const serverUrlInput = document.getElementById('server-url');
const errorBanner = document.getElementById('error-banner');
const authView = document.getElementById('auth-view');
const lobbyView = document.getElementById('lobby-view');
const chatView = document.getElementById('chat-view');

const SERVER_STORAGE_KEY = 'lobby-chat-example:serverUrl';
const savedServer = sessionStorage.getItem(SERVER_STORAGE_KEY);
if (savedServer) {
  serverUrlInput.value = savedServer;
}

let client = null;
let activeRoom = null;
let activeState = null;
let typingTimer = null;

function showError(message) {
  errorBanner.textContent = message || '';
}

function showSection(section) {
  authView.classList.toggle('hidden', section !== 'auth');
  lobbyView.classList.toggle('hidden', section !== 'lobby');
  chatView.classList.toggle('hidden', section !== 'chat');
}

function createClient() {
  const serverUrl = serverUrlInput.value.trim().replace(/\/$/, '');
  sessionStorage.setItem(SERVER_STORAGE_KEY, serverUrl);
  client = new lobby.LobbyClient({ serverUrl });
  return client;
}

async function onAuthenticated(auth) {
  showError('');
  document.getElementById('user-badge').textContent =
    `${auth.user.alias} (@${auth.user.username})`;
  showSection('lobby');
  await refreshRoomList();
}

async function refreshRoomList() {
  const rooms = await client.listRooms();
  const listEl = document.getElementById('room-list');
  listEl.innerHTML = '';
  if (rooms.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'muted';
    empty.textContent = 'No open rooms yet — create one above!';
    listEl.appendChild(empty);
    return;
  }
  for (const room of rooms) {
    const li = document.createElement('li');
    const info = document.createElement('span');
    info.textContent = `${room.name} (${room.visibility}, ${room.persistence_mode})`;
    const joinBtn = document.createElement('button');
    joinBtn.textContent = 'Join';
    joinBtn.addEventListener('click', () => {
      void enterRoom({ roomId: room.id });
    });
    li.appendChild(info);
    li.appendChild(joinBtn);
    listEl.appendChild(li);
  }
}

function renderMessages(messages) {
  const listEl = document.getElementById('messages');
  listEl.innerHTML = '';
  for (const msg of messages) {
    const li = document.createElement('li');
    const author = document.createElement('span');
    author.className = 'msg-author';
    author.textContent = `${msg.alias}:`;
    const body = document.createElement('span');
    body.textContent = msg.text;
    li.appendChild(author);
    li.appendChild(body);
    listEl.appendChild(li);
  }
  listEl.scrollTop = listEl.scrollHeight;
}

function renderReactions(reactions) {
  for (const span of document.querySelectorAll('[data-count]')) {
    const emoji = span.getAttribute('data-count');
    span.textContent = String(reactions[emoji] || 0);
  }
}

function renderTyping(presenceMap) {
  const typingAliases = Object.entries(presenceMap)
    .filter(([clientId, p]) => clientId !== activeRoom?.clientId && p?.typing)
    .map(([, p]) => p.alias);
  const el = document.getElementById('typing-indicator');
  if (typingAliases.length === 0) {
    el.textContent = '';
  } else {
    el.textContent = `${typingAliases.join(', ')} ${typingAliases.length === 1 ? 'is' : 'are'} typing...`;
  }
}

function updateRoleBadge() {
  if (!activeRoom) return;
  document.getElementById('chat-role-badge').textContent =
    activeRoom.isBroadcaster
      ? `Broadcaster (epoch ${activeRoom.epoch})`
      : `Peer (epoch ${activeRoom.epoch})`;
}

async function enterRoom(joinOptions) {
  activeRoom = await client.joinRoom(joinOptions);
  activeState = activeRoom.defineState(CHAT_SCHEMA);

  // Subscribe to reactive updates for each shared field.
  activeState.on('change:messages', renderMessages);
  activeState.on('change:topic', (topic) => {
    document.getElementById('topic-input').value = topic;
  });
  activeState.on('change:reactions', renderReactions);
  activeState.on('change:presence', renderTyping);
  activeRoom.onBroadcasterChange(updateRoleBadge);

  // Wait for initial hydration (from PostgreSQL in persisted mode, or broadcaster over WebRTC in p2p_only mode).
  await activeState.ready;

  document.getElementById('chat-room-title').textContent = activeRoom.room.name;
  document.getElementById('chat-room-code').textContent =
    `Code: ${activeRoom.room.code || 'none'}`;
  document.getElementById('chat-room-mode').textContent =
    activeRoom.room.persistence_mode;
  updateRoleBadge();

  renderMessages(activeState.get('messages'));
  document.getElementById('topic-input').value = activeState.get('topic');
  renderReactions(activeState.get('reactions'));
  renderTyping(activeState.get('presence'));
  showSection('chat');
}

// --- Event Wiring ---

document
  .getElementById('login-redirect-btn')
  .addEventListener('click', async () => {
    try {
      const c = createClient();
      await c.startRedirectAuth({ scopes: ['profile', 'rooms'] });
    } catch (err) {
      showError(err.message);
    }
  });

document
  .getElementById('login-popup-btn')
  .addEventListener('click', async () => {
    try {
      const c = createClient();
      const auth = await c.authenticateWithPopup({
        scopes: ['profile', 'rooms'],
      });
      await onAuthenticated(auth);
    } catch (err) {
      showError(err.message);
    }
  });

document
  .getElementById('create-room-form')
  .addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = document.getElementById('room-name').value.trim();
    const visibility = document.getElementById('room-visibility').value;
    const persistenceMode = document.getElementById('room-persistence').value;
    const room = await client.createRoom({
      name,
      visibility,
      persistenceMode,
    });
    document.getElementById('room-name').value = '';
    await enterRoom({ roomId: room.id });
  });

document
  .getElementById('join-code-form')
  .addEventListener('submit', async (event) => {
    event.preventDefault();
    const code = document.getElementById('join-code-input').value.trim();
    document.getElementById('join-code-input').value = '';
    await enterRoom({ code });
  });

document
  .getElementById('refresh-rooms-btn')
  .addEventListener('click', () => void refreshRoomList());

document
  .getElementById('leave-room-btn')
  .addEventListener('click', async () => {
    if (activeRoom) {
      await activeRoom.leave();
      activeRoom = null;
      activeState = null;
    }
    showSection('lobby');
    await refreshRoomList();
  });

document
  .getElementById('topic-form')
  .addEventListener('submit', async (event) => {
    event.preventDefault();
    const topic = document.getElementById('topic-input').value.trim();
    if (activeState && topic) {
      await activeState.set('topic', topic);
    }
  });

for (const btn of document.querySelectorAll('.reaction-btn')) {
  btn.addEventListener('click', async () => {
    const emoji = btn.getAttribute('data-emoji');
    if (activeState && emoji) {
      await activeState.add('reactions', emoji, 1);
    }
  });
}

document.getElementById('message-input').addEventListener('input', () => {
  if (!activeState || !client?.session) return;
  const alias = client.session.user.alias;
  activeState.sendTransient('presence', { alias, typing: true });
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => {
    activeState?.sendTransient('presence', { alias, typing: false });
  }, 1500);
});

document
  .getElementById('message-form')
  .addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = document.getElementById('message-input');
    const text = input.value.trim();
    if (!text || !activeState || !client?.session) return;
    input.value = '';
    clearTimeout(typingTimer);
    activeState.sendTransient('presence', {
      alias: client.session.user.alias,
      typing: false,
    });
    // Returns a confirmation Promise that resolves once ordered (and persisted in persisted rooms).
    await activeState.push('messages', {
      userId: client.session.user.id,
      alias: client.session.user.alias,
      text,
    });
  });

// On page load, check if we are returning from a Lobby OAuth redirect callback.
(async () => {
  try {
    const c = createClient();
    const auth = await c.handleRedirectCallback();
    if (auth) {
      await onAuthenticated(auth);
    }
  } catch (err) {
    showError(err.message);
  }
})();
