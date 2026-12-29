/* global lobby */

// Default initial values for the room's shared state dictionary.
// Any key can be updated with ordered, eventual (default), or transient consistency:
//  - state.ordered.messages.push(...)         strict broadcaster order + persisted
//  - state.topic.set(...)                     eventual P2P update (latest HLC wins)
//  - state.reactions.at(emoji).add(1)         eventual commutative addition
//  - state.transient.presence.at(id).set(...) ephemeral unreliable WebRTC update
const CHAT_DEFAULTS = {
  messages: [],
  topic: 'General',
  reactions: {},
  presence: {},
};

const serverUrlInput = document.getElementById('server-url');
const errorBanner = document.getElementById('error-banner');
const lobbyError = document.getElementById('lobby-error');
const voiceError = document.getElementById('voice-error');
const authView = document.getElementById('auth-view');
const lobbyView = document.getElementById('lobby-view');
const chatView = document.getElementById('chat-view');

const SERVER_STORAGE_KEY = 'lobby-chat-example:serverUrl';
const VOICE_SETTINGS_STORAGE_KEY = 'lobby-chat-example:voiceSettings';
const DEFAULT_VOICE_SETTINGS = {
  connected: false,
  receiveOnly: false,
  mode: 'voice-activity',
  muted: false,
  masterVolume: 1,
  vadThreshold: 0.02,
};

function loadVoiceSettings() {
  try {
    const raw = localStorage.getItem(VOICE_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_VOICE_SETTINGS };
    const parsed = JSON.parse(raw);
    const validModes = ['voice-activity', 'push-to-talk', 'open'];
    return {
      connected: Boolean(parsed.connected),
      receiveOnly: Boolean(parsed.receiveOnly),
      mode: validModes.includes(parsed.mode)
        ? parsed.mode
        : DEFAULT_VOICE_SETTINGS.mode,
      muted: Boolean(parsed.muted),
      masterVolume:
        typeof parsed.masterVolume === 'number' &&
        Number.isFinite(parsed.masterVolume)
          ? Math.min(2, Math.max(0, parsed.masterVolume))
          : DEFAULT_VOICE_SETTINGS.masterVolume,
      vadThreshold:
        typeof parsed.vadThreshold === 'number' &&
        Number.isFinite(parsed.vadThreshold)
          ? Math.min(1, Math.max(0, parsed.vadThreshold))
          : DEFAULT_VOICE_SETTINGS.vadThreshold,
    };
  } catch {
    return { ...DEFAULT_VOICE_SETTINGS };
  }
}

let voiceSettings = loadVoiceSettings();

function saveVoiceSettings(patch) {
  voiceSettings = { ...voiceSettings, ...patch };
  try {
    localStorage.setItem(
      VOICE_SETTINGS_STORAGE_KEY,
      JSON.stringify(voiceSettings)
    );
  } catch {
    // Ignore storage quota / private mode errors.
  }
}

const savedServer = localStorage.getItem(SERVER_STORAGE_KEY);
if (savedServer) {
  serverUrlInput.value = savedServer;
} else if (
  (window.location.protocol === 'http:' ||
    window.location.protocol === 'https:') &&
  !window.location.hostname.endsWith('.github.io')
) {
  serverUrlInput.value = window.location.origin;
}

let client = null;
let activeRoom = null;
let activeState = null;
let typingTimer = null;
let copyResetTimer = null;
let unsubState = [];
let unsubVoice = [];
// Per-peer UI spatial coordinates: { panX (-10..10), distance (0..20) }
const peerSpatialUi = new Map();

function getRoomCodeFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const fromQuery = params.get('room')?.trim();
  if (fromQuery) return fromQuery;
  const hashMatch = window.location.hash.match(/^#room=(.+)$/);
  return hashMatch ? decodeURIComponent(hashMatch[1]).trim() : '';
}

function setRoomCodeInUrl(code) {
  const url = new URL(window.location.href);
  if (code) {
    url.searchParams.set('room', code);
  } else {
    url.searchParams.delete('room');
  }
  if (url.hash.startsWith('#room=')) {
    url.hash = '';
  }
  window.history.replaceState({}, '', url.toString());
}

function updateInviteBanner() {
  const banner = document.getElementById('invite-banner');
  const code = getRoomCodeFromUrl();
  if (code) {
    banner.textContent = `You were invited to room ${code} — sign in to join automatically.`;
    banner.classList.remove('hidden');
  } else {
    banner.textContent = '';
    banner.classList.add('hidden');
  }
}

function showError(message) {
  errorBanner.textContent = message || '';
}

function showLobbyError(message) {
  lobbyError.textContent = message || '';
}

function showVoiceError(message) {
  voiceError.textContent = message || '';
}

function showSection(section) {
  authView.classList.toggle('hidden', section !== 'auth');
  lobbyView.classList.toggle('hidden', section !== 'lobby');
  chatView.classList.toggle('hidden', section !== 'chat');
}

function getLogLevelFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('log')?.trim().toLowerCase();
  if (
    raw === 'silent' ||
    raw === 'error' ||
    raw === 'warn' ||
    raw === 'info' ||
    raw === 'debug'
  ) {
    return raw;
  }
  return 'debug';
}

function createClient() {
  const serverUrl = serverUrlInput.value.trim().replace(/\/$/, '');
  localStorage.setItem(SERVER_STORAGE_KEY, serverUrl);
  // persistSession: true automatically stores the authenticated session in localStorage
  // so reloading the page stays signed in until the player logs out.
  client = new lobby.LobbyClient({
    serverUrl,
    persistSession: true,
    logLevel: getLogLevelFromUrl(),
  });
  return client;
}

async function onAuthenticated(auth) {
  showError('');
  showLobbyError('');
  document.getElementById('user-badge').textContent =
    `${auth.user.alias} (@${auth.user.username})`;
  showSection('lobby');

  const inviteCode = getRoomCodeFromUrl();
  if (inviteCode) {
    await enterRoom({ code: inviteCode });
    if (activeRoom) {
      return;
    }
  }
  await refreshRoomList();
}

async function handleLogout() {
  if (activeRoom) {
    await leaveActiveRoom();
  }
  setRoomCodeInUrl(null);
  if (client) {
    await client.logout();
  }
  showError('');
  showLobbyError('');
  updateInviteBanner();
  showSection('auth');
}

async function refreshRoomList() {
  try {
    showLobbyError('');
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
  } catch (err) {
    showLobbyError(err.message);
  }
}

function appendMessage(msg) {
  const listEl = document.getElementById('messages');
  const li = document.createElement('li');
  const author = document.createElement('span');
  author.className = 'msg-author';
  author.textContent = `${msg.alias}:`;
  const body = document.createElement('span');
  body.textContent = msg.text;
  li.appendChild(author);
  li.appendChild(body);
  listEl.appendChild(li);
  listEl.scrollTop = listEl.scrollHeight;
}

function renderMessages(messages) {
  const listEl = document.getElementById('messages');
  listEl.innerHTML = '';
  for (const msg of messages) {
    appendMessage(msg);
  }
}

function updateReactionCount(emoji, count) {
  const span = document.querySelector(`[data-count="${CSS.escape(emoji)}"]`);
  if (span) {
    span.textContent = String(count || 0);
  }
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

function updateConnectionBadge(event) {
  const badge = document.getElementById('reconnecting-badge');
  const text = document.getElementById('reconnecting-text');
  const spinner = badge?.querySelector('.reconnect-spinner');
  if (!badge || !text) return;
  const status = event?.status ?? activeRoom?.connectionStatus ?? 'connected';
  if (status === 'reconnecting') {
    const attemptSuffix =
      event && event.attempt > 1 ? ` (attempt ${event.attempt})` : '';
    text.textContent = `Reconnecting${attemptSuffix}...`;
    spinner?.classList.remove('hidden');
    badge.style.cursor = 'default';
    badge.title = event?.reason ? `Reason: ${event.reason}` : '';
    badge.classList.remove('hidden');
    badge.classList.remove('voice-failed');
    badge.classList.add('reconnecting');
  } else if (status === 'disconnected' && activeRoom) {
    text.textContent = 'Disconnected — click to retry';
    spinner?.classList.add('hidden');
    badge.style.cursor = 'pointer';
    badge.title = 'Click to retry connection';
    badge.classList.remove('hidden');
    badge.classList.remove('reconnecting');
    badge.classList.add('voice-failed');
  } else {
    badge.classList.add('hidden');
  }
}

function renderVoiceControls() {
  const voice = activeRoom?.voice;
  const connected = Boolean(voice?.connected);
  document
    .getElementById('voice-connect-btn')
    .classList.toggle('hidden', connected);
  document
    .getElementById('voice-listen-btn')
    .classList.toggle('hidden', connected);
  document
    .getElementById('voice-disconnect-btn')
    .classList.toggle('hidden', !connected);
  document
    .getElementById('voice-controls')
    .classList.toggle('hidden', !connected);

  if (!voice || !connected) {
    return;
  }

  const muteBtn = document.getElementById('voice-mute-btn');
  muteBtn.textContent = voice.muted ? 'Unmute Mic' : 'Mute Mic';
  muteBtn.classList.toggle('danger', voice.muted);
  muteBtn.classList.toggle('secondary', !voice.muted);

  const modeSelect = document.getElementById('voice-mode-select');
  modeSelect.value = voice.mode;

  const pttBtn = document.getElementById('voice-ptt-btn');
  pttBtn.classList.toggle('hidden', voice.mode !== 'push-to-talk');
  pttBtn.classList.toggle('active-ptt', voice.pushToTalkActive);
  pttBtn.classList.toggle('secondary', !voice.pushToTalkActive);

  document
    .getElementById('voice-vad-row')
    .classList.toggle('hidden', voice.mode !== 'voice-activity');

  document.getElementById('voice-master-vol').value = String(
    voice.masterVolume
  );
  document.getElementById('voice-master-vol-label').textContent =
    `${Math.round(voice.masterVolume * 100)}%`;

  document.getElementById('voice-vad-threshold').value = String(
    voice.vadThreshold
  );
  document.getElementById('voice-vad-threshold-label').textContent =
    voice.vadThreshold.toFixed(3);
}

function formatPanLabel(pan) {
  if (Math.abs(pan) < 0.05) return 'Center';
  return pan < 0
    ? `${Math.round(Math.abs(pan) * 100)}% L`
    : `${Math.round(pan * 100)}% R`;
}

function applyPeerSpatial(clientId) {
  if (!activeRoom) return;
  const spatial = peerSpatialUi.get(clientId) || { panX: 0, distance: 0 };
  // Place peer on a semicircle at (x = distance * sin(angle), z = -distance * cos(angle))
  // or directly at (x = panX, z = -distance) when near center so both L/R pan & distance fade work intuitively.
  if (spatial.distance === 0 && spatial.panX === 0) {
    activeRoom.voice.setPeerPosition(clientId, null);
    activeRoom.voice.setPeerAudio(clientId, { pan: 0 });
  } else if (spatial.distance === 0) {
    // Pure stereo panning at refDistance with zero fade-out.
    activeRoom.voice.setPeerPosition(clientId, null);
    activeRoom.voice.setPeerAudio(clientId, { pan: spatial.panX });
  } else {
    // Spatial 3D placement: x controls left/right angle, radius is `spatial.distance`.
    const angle = (spatial.panX * Math.PI) / 2;
    const x = Math.sin(angle) * spatial.distance;
    const z = -Math.cos(angle) * spatial.distance;
    activeRoom.voice.setPeerPosition(clientId, { x, y: 0, z });
  }
}

function renderParticipants() {
  const listEl = document.getElementById('participant-list');
  if (!activeRoom || !client?.session) {
    listEl.innerHTML = '';
    return;
  }

  const voice = activeRoom.voice;
  const participants = voice.getParticipants();
  const desiredIds = new Set(['__self__', ...participants.map((p) => p.clientId)]);

  // Remove stale rows (and empty placeholder if peers arrived)
  for (const child of Array.from(listEl.children)) {
    const id = child.getAttribute('data-participant-id');
    if (!id || !desiredIds.has(id)) {
      child.remove();
    }
  }

  // Self row
  let selfLi = listEl.querySelector('[data-participant-id="__self__"]');
  if (!selfLi) {
    selfLi = document.createElement('li');
    selfLi.setAttribute('data-participant-id', '__self__');
    const selfHeader = document.createElement('div');
    selfHeader.className = 'participant-header';
    const selfName = document.createElement('span');
    selfName.className = 'p-name';
    const selfBadge = document.createElement('span');
    selfBadge.className = 'badge p-status';
    selfHeader.appendChild(selfName);
    selfHeader.appendChild(selfBadge);
    selfLi.appendChild(selfHeader);
    listEl.prepend(selfLi);
  }
  selfLi.querySelector('.p-name').textContent =
    `${client.session.user.alias} (You)`;
  const selfBadge = selfLi.querySelector('.p-status');
  if (!voice.connected) {
    selfBadge.className = 'badge p-status';
    selfBadge.textContent = 'Text only';
  } else if (voice.isSpeaking) {
    selfBadge.className = 'badge speaking p-status';
    selfBadge.textContent = 'Speaking';
  } else if (voice.muted) {
    selfBadge.className = 'badge p-status';
    selfBadge.textContent = 'Voice (Muted)';
  } else {
    selfBadge.className = 'badge voice-on p-status';
    selfBadge.textContent = `Voice (${voice.mode})`;
  }

  if (participants.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'muted';
    empty.textContent = 'No other participants in this room yet.';
    listEl.appendChild(empty);
    return;
  }

  // Remote participants (updated in-place so dragging sliders is never interrupted)
  for (const peer of participants) {
    let li = listEl.querySelector(
      `[data-participant-id="${CSS.escape(peer.clientId)}"]`
    );
    const spatial = peerSpatialUi.get(peer.clientId) || {
      panX: peer.pan,
      distance: Math.round(peer.distance),
    };
    peerSpatialUi.set(peer.clientId, spatial);

    if (!li) {
      li = document.createElement('li');
      li.setAttribute('data-participant-id', peer.clientId);

      const header = document.createElement('div');
      header.className = 'participant-header';
      const name = document.createElement('span');
      name.className = 'p-name';
      const status = document.createElement('span');
      status.className = 'badge p-status';
      header.appendChild(name);
      header.appendChild(status);
      li.appendChild(header);

      const controls = document.createElement('div');
      controls.className = 'participant-controls p-controls';

      const volLabel = document.createElement('label');
      volLabel.textContent = 'Vol ';
      const volInput = document.createElement('input');
      volInput.type = 'range';
      volInput.className = 'p-vol';
      volInput.min = '0';
      volInput.max = '1.5';
      volInput.step = '0.05';
      const volValue = document.createElement('span');
      volValue.className = 'p-vol-val';
      volInput.addEventListener('input', () => {
        activeRoom?.voice.setPeerAudio(peer.clientId, {
          volume: Number(volInput.value),
        });
      });
      volLabel.appendChild(volInput);
      volLabel.appendChild(volValue);

      const mutePeerBtn = document.createElement('button');
      mutePeerBtn.type = 'button';
      mutePeerBtn.className = 'secondary p-mute';
      mutePeerBtn.style.padding = '0.2rem 0.5rem';
      mutePeerBtn.style.fontSize = '0.8rem';
      mutePeerBtn.addEventListener('click', () => {
        const current = activeRoom?.voice.getPeerAudioState(peer.clientId);
        if (current) {
          activeRoom?.voice.setPeerAudio(peer.clientId, {
            muted: !current.muted,
          });
        }
      });

      const panLabel = document.createElement('label');
      panLabel.textContent = 'Pan ';
      const panInput = document.createElement('input');
      panInput.type = 'range';
      panInput.className = 'p-pan';
      panInput.min = '-1';
      panInput.max = '1';
      panInput.step = '0.1';
      const panValue = document.createElement('span');
      panValue.className = 'p-pan-val';
      panInput.addEventListener('input', () => {
        const s = peerSpatialUi.get(peer.clientId) || { panX: 0, distance: 0 };
        s.panX = Number(panInput.value);
        peerSpatialUi.set(peer.clientId, s);
        applyPeerSpatial(peer.clientId);
      });
      panLabel.appendChild(panInput);
      panLabel.appendChild(panValue);

      const distLabel = document.createElement('label');
      distLabel.textContent = 'Dist ';
      const distInput = document.createElement('input');
      distInput.type = 'range';
      distInput.className = 'p-dist';
      distInput.min = '0';
      distInput.max = '20';
      distInput.step = '1';
      const distValue = document.createElement('span');
      distValue.className = 'p-dist-val';
      distInput.addEventListener('input', () => {
        const s = peerSpatialUi.get(peer.clientId) || { panX: 0, distance: 0 };
        s.distance = Number(distInput.value);
        peerSpatialUi.set(peer.clientId, s);
        applyPeerSpatial(peer.clientId);
      });
      distLabel.appendChild(distInput);
      distLabel.appendChild(distValue);

      controls.appendChild(volLabel);
      controls.appendChild(mutePeerBtn);
      controls.appendChild(panLabel);
      controls.appendChild(distLabel);
      li.appendChild(controls);
      listEl.appendChild(li);
    }

    li.querySelector('.p-name').textContent =
      peer.alias || peer.username || peer.clientId;

    const status = li.querySelector('.p-status');
    if (!peer.voiceJoined) {
      status.className = 'badge p-status';
      status.textContent = 'Text only';
    } else if (peer.connectionState === 'failed') {
      status.className = 'badge voice-failed p-status';
      status.textContent = 'Voice failed (NAT)';
    } else if (!voice.connected) {
      status.className = 'badge p-status';
      status.textContent = peer.speaking ? 'In voice (Speaking)' : 'In voice';
    } else if (!peer.connected) {
      status.className = 'badge p-status';
      status.textContent = peer.speaking
        ? 'Connecting audio (Speaking)...'
        : 'Connecting audio...';
    } else if (peer.speaking) {
      status.className = 'badge speaking p-status';
      status.textContent = 'Speaking';
    } else if (peer.remoteMuted) {
      status.className = 'badge p-status';
      status.textContent = 'Voice (Muted)';
    } else {
      status.className = 'badge voice-on p-status';
      status.textContent = 'Voice connected';
    }

    const showControls = peer.voiceJoined || voice.connected;
    const controls = li.querySelector('.p-controls');
    controls.classList.toggle('hidden', !showControls);

    if (showControls) {
      const volInput = li.querySelector('.p-vol');
      if (document.activeElement !== volInput) {
        volInput.value = String(peer.volume);
      }
      li.querySelector('.p-vol-val').textContent =
        `${Math.round(peer.volume * 100)}%`;

      const mutePeerBtn = li.querySelector('.p-mute');
      mutePeerBtn.className = `${peer.muted ? 'danger' : 'secondary'} p-mute`;
      mutePeerBtn.textContent = peer.muted ? 'Unmute' : 'Mute';

      const panInput = li.querySelector('.p-pan');
      if (document.activeElement !== panInput) {
        panInput.value = String(spatial.panX);
      }
      li.querySelector('.p-pan-val').textContent = formatPanLabel(
        peer.effectivePan
      );

      const distInput = li.querySelector('.p-dist');
      if (document.activeElement !== distInput) {
        distInput.value = String(spatial.distance);
      }
      li.querySelector('.p-dist-val').textContent =
        `${spatial.distance}m (${Math.round(peer.effectiveGain * 100)}%)`;
    }
  }
}

async function leaveActiveRoom() {
  for (const unsub of unsubState) {
    unsub();
  }
  unsubState = [];
  for (const unsub of unsubVoice) {
    unsub();
  }
  unsubVoice = [];
  peerSpatialUi.clear();
  setRoomCodeInUrl(null);
  if (activeRoom) {
    await activeRoom.leave();
    activeRoom = null;
    activeState = null;
  }
  showVoiceError('');
}

async function enterRoom(joinOptions) {
  try {
    showLobbyError('');
    showVoiceError('');
    activeRoom = await client.joinRoom(joinOptions);
    activeState = activeRoom.defineState(CHAT_DEFAULTS);

    // Subscribe directly on keys in the shared state dictionary.
    // Each .on() callback receives (node, change) and returns an unsubscribe function.
    unsubState = [
      activeState.messages.on((node, change) => {
        if (change.op === 'push' && change.relativePath.length === 0) {
          // Incremental append — avoids re-reading or re-rendering the entire message list.
          appendMessage(change.item);
        } else {
          renderMessages(node.get() || []);
        }
      }),
      activeState.topic.on((node) => {
        document.getElementById('topic-input').value = node.get() || '';
      }),
      activeState.reactions.on((node, change) => {
        if (change.relativePath.length === 1) {
          // Incremental single-emoji update — reads only the modified key.
          const emoji = change.relativePath[0];
          updateReactionCount(emoji, node.at(emoji).get());
        } else {
          renderReactions(node.get() || {});
        }
      }),
      activeState.presence.on((node) => renderTyping(node.get() || {})),
      activeRoom.onBroadcasterChange(updateRoleBadge),
      activeRoom.onConnectionChange(updateConnectionBadge),
      activeRoom.mesh.onPeerLeft((leftClientId) => {
        void activeState?.transient.presence.at(leftClientId).delete();
      }),
    ];

    // Subscribe to voice state, mic level meter, and participant list updates.
    unsubVoice = [
      activeRoom.voice.on('statechange', () => {
        renderVoiceControls();
        renderParticipants();
      }),
      activeRoom.voice.on('participants', () => {
        renderParticipants();
      }),
      activeRoom.voice.on('level', (level, speaking) => {
        const fill = document.getElementById('voice-level-fill');
        const pct = Math.min(100, Math.round(level * 400));
        fill.style.width = `${pct}%`;
        fill.classList.toggle('speaking', speaking);
      }),
    ];

    // Wait for initial hydration (from PostgreSQL in persisted mode, or broadcaster over WebRTC in p2p_only mode).
    await activeState.ready;

    document.getElementById('chat-room-title').textContent =
      activeRoom.room.name;
    document.getElementById('chat-room-code').textContent =
      `Code: ${activeRoom.room.code || 'none'}`;
    document
      .getElementById('copy-invite-btn')
      .classList.toggle('hidden', !activeRoom.room.code);
    document.getElementById('chat-room-mode').textContent =
      activeRoom.room.persistence_mode;
    updateRoleBadge();
    updateConnectionBadge({ status: activeRoom.connectionStatus, attempt: 0 });

    // Encode the room code in the URL so the address bar (or Copy Invite Link) can be shared directly.
    setRoomCodeInUrl(activeRoom.room.code || null);

    renderMessages(activeState.messages.get() || []);
    document.getElementById('topic-input').value = activeState.topic.get() || '';
    renderReactions(activeState.reactions.get() || {});
    renderTyping(activeState.presence.get() || {});
    renderVoiceControls();
    renderParticipants();
    showSection('chat');

    // Apply remembered voice preferences to the controls and auto-reconnect if previously in voice.
    document.getElementById('voice-mode-select').value = voiceSettings.mode;
    document.getElementById('voice-master-vol').value = String(
      voiceSettings.masterVolume
    );
    document.getElementById('voice-master-vol-label').textContent =
      `${Math.round(voiceSettings.masterVolume * 100)}%`;
    document.getElementById('voice-vad-threshold').value = String(
      voiceSettings.vadThreshold
    );
    document.getElementById('voice-vad-threshold-label').textContent =
      voiceSettings.vadThreshold.toFixed(3);

    if (voiceSettings.connected) {
      try {
        await connectVoiceFromSettings(voiceSettings.receiveOnly);
        // If auto-connected on page load before a user gesture, resume AudioContext on first interaction.
        const unlockAudio = () => {
          if (activeRoom?.voice.connected) {
            activeRoom.voice.setMasterVolume(activeRoom.voice.masterVolume);
          }
          window.removeEventListener('pointerdown', unlockAudio);
          window.removeEventListener('keydown', unlockAudio);
        };
        window.addEventListener('pointerdown', unlockAudio, { once: true });
        window.addEventListener('keydown', unlockAudio, { once: true });
      } catch (voiceErr) {
        showVoiceError(
          `Could not auto-rejoin voice: ${voiceErr.message} — click Join Voice to reconnect.`
        );
      }
    }
  } catch (err) {
    setRoomCodeInUrl(null);
    showLobbyError(err.message);
  }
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
  .getElementById('logout-btn')
  .addEventListener('click', () => void handleLogout());

document
  .getElementById('chat-logout-btn')
  .addEventListener('click', () => void handleLogout());

document
  .getElementById('create-room-form')
  .addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      showLobbyError('');
      const name = document.getElementById('room-name').value.trim();
      const rawVisibility = document.getElementById('room-visibility').value;
      const visibility = rawVisibility === 'friends' ? 'friends' : 'private';
      const persistenceMode = document.getElementById('room-persistence').value;
      const room = await client.createRoom({
        name,
        visibility,
        persistenceMode,
      });
      document.getElementById('room-name').value = '';
      await enterRoom({ roomId: room.id });
    } catch (err) {
      showLobbyError(err.message);
    }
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
  .getElementById('copy-invite-btn')
  .addEventListener('click', async () => {
    const btn = document.getElementById('copy-invite-btn');
    const shareUrl = window.location.href;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(shareUrl);
        btn.textContent = 'Copied!';
        clearTimeout(copyResetTimer);
        copyResetTimer = setTimeout(() => {
          btn.textContent = 'Copy Invite Link';
        }, 1500);
        return;
      }
    } catch {
      // Fallback to prompt below if clipboard permission is unavailable.
    }
    window.prompt('Share this room invite link:', shareUrl);
  });

document
  .getElementById('reconnecting-badge')
  .addEventListener('click', () => {
    if (activeRoom && activeRoom.connectionStatus === 'disconnected') {
      void activeRoom.reconnect();
    }
  });

document
  .getElementById('leave-room-btn')
  .addEventListener('click', async () => {
    await leaveActiveRoom();
    showSection('lobby');
    await refreshRoomList();
  });

document
  .getElementById('topic-form')
  .addEventListener('submit', async (event) => {
    event.preventDefault();
    const topic = document.getElementById('topic-input').value.trim();
    if (activeState && topic) {
      await activeState.topic.set(topic);
    }
  });

for (const btn of document.querySelectorAll('.reaction-btn')) {
  btn.addEventListener('click', async () => {
    const emoji = btn.getAttribute('data-emoji');
    if (activeState && emoji) {
      await activeState.reactions.at(emoji).add(1);
    }
  });
}

document.getElementById('message-input').addEventListener('input', () => {
  if (!activeState || !activeRoom || !client?.session) return;
  const alias = client.session.user.alias;
  const selfPresence = activeState.transient.presence.at(activeRoom.clientId);
  void selfPresence.set({ alias, typing: true });
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => {
    void selfPresence.set({ alias, typing: false });
  }, 1500);
});

document
  .getElementById('message-form')
  .addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = document.getElementById('message-input');
    const text = input.value.trim();
    if (!text || !activeState || !activeRoom || !client?.session) return;
    input.value = '';
    clearTimeout(typingTimer);
    void activeState.transient.presence
      .at(activeRoom.clientId)
      .set({ alias: client.session.user.alias, typing: false });
    // Ordered append: resolves once sequenced by the broadcaster (and persisted in persisted rooms).
    await activeState.ordered.messages.push({
      userId: client.session.user.id,
      alias: client.session.user.alias,
      text,
    });
  });

// --- Voice Chat Controls ---

async function connectVoiceFromSettings(receiveOnly) {
  if (!activeRoom) return;
  showVoiceError('');
  if (receiveOnly) {
    await activeRoom.voice.connect({
      receiveOnly: true,
      masterVolume: voiceSettings.masterVolume,
    });
  } else {
    await activeRoom.voice.connect({
      mode: voiceSettings.mode,
      muted: voiceSettings.muted,
      masterVolume: voiceSettings.masterVolume,
      vadThreshold: voiceSettings.vadThreshold,
    });
  }
}

document
  .getElementById('voice-connect-btn')
  .addEventListener('click', async () => {
    if (!activeRoom) return;
    try {
      await connectVoiceFromSettings(false);
      saveVoiceSettings({ connected: true, receiveOnly: false });
    } catch (err) {
      showVoiceError(`Voice connection failed: ${err.message}`);
    }
  });

document
  .getElementById('voice-listen-btn')
  .addEventListener('click', async () => {
    if (!activeRoom) return;
    try {
      await connectVoiceFromSettings(true);
      saveVoiceSettings({ connected: true, receiveOnly: true });
    } catch (err) {
      showVoiceError(`Listen-only connection failed: ${err.message}`);
    }
  });

document
  .getElementById('voice-disconnect-btn')
  .addEventListener('click', () => {
    saveVoiceSettings({ connected: false, receiveOnly: false });
    activeRoom?.voice.disconnect();
  });

document.getElementById('voice-mute-btn').addEventListener('click', () => {
  if (!activeRoom) return;
  const nextMuted = !activeRoom.voice.muted;
  activeRoom.voice.setMuted(nextMuted);
  saveVoiceSettings({ muted: nextMuted });
});

document
  .getElementById('voice-mode-select')
  .addEventListener('change', (event) => {
    const mode = event.target.value;
    saveVoiceSettings({ mode });
    activeRoom?.voice.setMode(mode);
  });

document
  .getElementById('voice-master-vol')
  .addEventListener('input', (event) => {
    const masterVolume = Number(event.target.value);
    saveVoiceSettings({ masterVolume });
    activeRoom?.voice.setMasterVolume(masterVolume);
  });

document
  .getElementById('voice-vad-threshold')
  .addEventListener('input', (event) => {
    const vadThreshold = Number(event.target.value);
    saveVoiceSettings({ vadThreshold });
    activeRoom?.voice.setVadConfig({ threshold: vadThreshold });
  });

const pttBtn = document.getElementById('voice-ptt-btn');
pttBtn.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  activeRoom?.voice.setPushToTalkActive(true);
});
const releasePtt = () => {
  if (activeRoom?.voice.pushToTalkActive) {
    activeRoom.voice.setPushToTalkActive(false);
  }
};
pttBtn.addEventListener('pointerup', releasePtt);
pttBtn.addEventListener('pointerleave', releasePtt);
pttBtn.addEventListener('pointercancel', releasePtt);

window.addEventListener('keydown', (event) => {
  if (
    event.code !== 'Space' ||
    event.repeat ||
    !activeRoom?.voice.connected ||
    activeRoom.voice.mode !== 'push-to-talk'
  ) {
    return;
  }
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return;
  }
  event.preventDefault();
  activeRoom.voice.setPushToTalkActive(true);
});

window.addEventListener('keyup', (event) => {
  if (event.code === 'Space') {
    releasePtt();
  }
});

// On page load:
// 1. Show invite banner if ?room=CODE is in the URL (preserved across OAuth redirects via redirect_uri).
// 2. Complete any pending OAuth redirect callback, or restore a saved session.
updateInviteBanner();
(async () => {
  try {
    const c = createClient();
    const auth =
      (await c.handleRedirectCallback()) || (await c.restoreSession());
    if (auth) {
      await onAuthenticated(auth);
    }
  } catch (err) {
    showError(err.message);
  }
})();
