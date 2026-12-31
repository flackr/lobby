import {
  DEFAULT_PREFERRED_COLOR,
  normalizeHexColor,
  PREFERRED_COLOR_PRESETS,
  type AvatarConfig,
} from '../common/avatar.ts';
import { renderAvatar2D } from '../common/avatar_2d.ts';
import type { FriendEntry, Session, UserInfo } from '../common/types.ts';
import {
  mountAvatarEditor,
  type AvatarEditorInstance,
  type AvatarEditorState,
} from './avatar_editor.ts';

interface PendingAuthRequest {
  redirectUri: string;
  baseUrl: string | null;
  scope: string;
  state: string | null;
  codeChallenge: string | null;
  codeChallengeMethod: string | null;
  mode: 'redirect' | 'popup';
}

const SCOPE_DESCRIPTIONS: Record<string, string> = {
  profile: 'See your display name and profile',
  rooms: 'Create and join game rooms for this site',
  'rooms:read': 'View game rooms for this site',
  friends: 'View and manage your friends list',
  'friends:read': 'See your friends list',
};

function formatAppLabel(request: PendingAuthRequest): string {
  const raw = request.baseUrl || request.redirectUri;
  try {
    const parsed = new URL(raw);
    const path =
      parsed.pathname === '/'
        ? ''
        : parsed.pathname.endsWith('/')
          ? parsed.pathname.slice(0, -1)
          : parsed.pathname;
    return `${parsed.host}${path}`;
  } catch {
    return raw;
  }
}

const RECENT_SESSIONS_LIMIT = 3;
const LOCAL_AVATAR_STORAGE_KEY = 'lobby_local_avatar_preview_v1';

let pendingAuthRequest: PendingAuthRequest | null = null;
let pendingVerificationEmail: string | null = null;
let cachedUserInfo: UserInfo | null = null;
let sessionFilter: 'all' | 'apps' | 'lobby' = 'all';
let avatarEditorInstance: AvatarEditorInstance | null = null;
let profileColorSaveTimer: number | null = null;

type SpaRoute =
  | 'login'
  | 'register'
  | 'guest'
  | 'profile'
  | 'sessions'
  | 'avatar'
  | 'friends'
  | 'authorize';

const SPA_ROUTES: ReadonlySet<string> = new Set<SpaRoute>([
  'login',
  'register',
  'guest',
  'profile',
  'sessions',
  'avatar',
  'friends',
  'authorize',
]);

const AUTH_FLOW_ROUTES: ReadonlySet<SpaRoute> = new Set<SpaRoute>([
  'login',
  'register',
  'guest',
  'authorize',
]);

function serializeAuthParams(req: PendingAuthRequest): string {
  const params = new URLSearchParams({
    redirect_uri: req.redirectUri,
    scope: req.scope,
    mode: req.mode,
  });
  if (req.baseUrl) params.set('base_url', req.baseUrl);
  if (req.state) params.set('state', req.state);
  if (req.codeChallenge) params.set('code_challenge', req.codeChallenge);
  if (req.codeChallengeMethod) {
    params.set('code_challenge_method', req.codeChallengeMethod);
  }
  return `?${params.toString()}`;
}

function parseAuthParams(): PendingAuthRequest | null {
  const hashParts = window.location.hash.split('?');
  const rawQuery =
    window.location.search && window.location.search.length > 1
      ? window.location.search
      : hashParts.length > 1
        ? hashParts[1]
        : '';
  const params = new URLSearchParams(rawQuery);
  const redirectUri = params.get('redirect_uri');
  if (!redirectUri) {
    return null;
  }
  return {
    redirectUri,
    baseUrl: params.get('base_url'),
    scope: params.get('scope') || 'profile rooms',
    state: params.get('state'),
    codeChallenge: params.get('code_challenge'),
    codeChallengeMethod: params.get('code_challenge_method'),
    mode: params.get('mode') === 'popup' ? 'popup' : 'redirect',
  };
}

/**
 * Upgrades legacy `/#route` or `/#authorize?params` hash URLs into clean full
 * path URLs using `history.replaceState` so old bookmarks and cached SDKs keep working.
 */
function upgradeLegacyHashUrl(): boolean {
  const rawHash = window.location.hash.replace(/^#\/?/, '');
  if (!rawHash) return false;
  const [routePart, hashQuery] = rawHash.split('?');
  if (!SPA_ROUTES.has(routePart)) return false;
  const search = hashQuery
    ? `?${hashQuery}`
    : window.location.search || '';
  window.history.replaceState(null, '', `/${routePart}${search}`);
  return true;
}

function getCurrentRoute(): SpaRoute {
  const segment = window.location.pathname
    .replace(/^\/+|\/+$/g, '')
    .split('/')[0];
  if (segment && SPA_ROUTES.has(segment)) {
    return segment as SpaRoute;
  }
  return 'login';
}

function navigate(
  route: SpaRoute,
  options: { replace?: boolean; search?: string } = {}
): void {
  const search =
    options.search !== undefined
      ? options.search
      : AUTH_FLOW_ROUTES.has(route) && pendingAuthRequest
        ? serializeAuthParams(pendingAuthRequest)
        : '';
  const nextUrl = `/${route}${search}`;
  const currentUrl = `${window.location.pathname}${window.location.search}`;
  if (currentUrl !== nextUrl || window.location.hash) {
    if (options.replace) {
      window.history.replaceState(null, '', nextUrl);
    } else {
      window.history.pushState(null, '', nextUrl);
    }
  }
  routeChangeHandler();
}

/**
 * Hides all screens and shows only the specified one.
 */
export function showView(viewName: string) {
  const screens = document.querySelectorAll('.screen');
  screens.forEach((screen) => {
    screen.classList.add('hidden');
  });

  const targetScreen = document.getElementById(viewName);
  if (targetScreen) {
    targetScreen.classList.remove('hidden');

    if (
      viewName === 'login-screen' ||
      viewName === 'register-screen' ||
      viewName === 'authorize-screen'
    ) {
      document.body.style.alignItems = 'center';
    } else {
      document.body.style.alignItems = 'flex-start';
    }
  } else {
    console.error(`Screen with ID ${viewName} not found.`);
  }
}

async function readErrorMessage(
  response: Response,
  fallback = 'Server error.'
): Promise<string> {
  try {
    const text = await response.text();
    if (!text) return `${fallback} (${response.status})`;
    try {
      const parsed = JSON.parse(text) as { message?: string };
      return parsed.message || `${fallback} (${response.status})`;
    } catch {
      return `${fallback} (${response.status})`;
    }
  } catch {
    return `${fallback} (${response.status})`;
  }
}

async function fetchCurrentUser(): Promise<UserInfo | null> {
  try {
    const response = await fetch('/api/userinfo');
    if (!response.ok) {
      return null;
    }
    const data = (await response.json()) as UserInfo;
    cachedUserInfo = data;
    return data;
  } catch {
    return null;
  }
}

function renderProfileAvatarPreview(
  avatar: AvatarConfig | null | undefined,
  preferredColor: string | null | undefined
) {
  const canvas = document.getElementById(
    'profile-avatar-canvas'
  ) as HTMLCanvasElement | null;
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  renderAvatar2D(ctx, avatar ?? null, {
    preferredColor: preferredColor ?? null,
    circular: true,
    background: 'auto',
  });
}

const profileColorButtons: Array<{ hex: string; btn: HTMLButtonElement }> = [];
let profileCustomColorInput: HTMLInputElement | null = null;
let profileHexBadge: HTMLSpanElement | null = null;

function syncProfileColorSelection(colorHex: string) {
  const normalized = normalizeHexColor(colorHex) ?? DEFAULT_PREFERRED_COLOR;
  for (const item of profileColorButtons) {
    item.btn.classList.toggle('active', item.hex === normalized);
  }
  if (profileCustomColorInput) {
    profileCustomColorInput.value = normalized;
  }
  if (profileHexBadge) {
    profileHexBadge.textContent = normalized;
  }
}

async function savePreferredColor(hex: string) {
  const normalized = normalizeHexColor(hex);
  if (!normalized) return;
  const statusEl = document.getElementById('profile-color-status');
  syncProfileColorSelection(normalized);
  if (cachedUserInfo) {
    cachedUserInfo.user.preferred_color = normalized;
    renderProfileAvatarPreview(cachedUserInfo.user.avatar, normalized);
  }
  if (statusEl) {
    statusEl.textContent = 'Saving…';
    statusEl.classList.remove('error');
  }
  const resp = await fetch('/api/user/profile', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ preferredColor: normalized }),
  });
  if (!resp.ok) {
    if (statusEl) {
      statusEl.textContent = await readErrorMessage(resp, 'Failed to save.');
      statusEl.classList.add('error');
    }
    return;
  }
  if (statusEl) {
    statusEl.textContent = 'Saved';
    statusEl.classList.remove('error');
    if (profileColorSaveTimer !== null) {
      window.clearTimeout(profileColorSaveTimer);
    }
    profileColorSaveTimer = window.setTimeout(() => {
      if (statusEl.textContent === 'Saved') {
        statusEl.textContent = '';
      }
      profileColorSaveTimer = null;
    }, 1800);
  }
}

function initProfileColorPicker() {
  const container = document.getElementById('profile-color-swatches');
  if (!container || profileColorButtons.length > 0) return;

  for (const hex of PREFERRED_COLOR_PRESETS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'color-swatch-btn';
    btn.style.backgroundColor = hex;
    btn.title = hex;
    btn.setAttribute('aria-label', `Preferred colour ${hex}`);
    btn.addEventListener('click', () => {
      void savePreferredColor(hex);
    });
    profileColorButtons.push({ hex: hex.toLowerCase(), btn });
    container.appendChild(btn);
  }

  const customWrap = document.createElement('label');
  customWrap.className = 'color-custom-wrap';
  customWrap.title = 'Custom preferred colour';
  const input = document.createElement('input');
  input.type = 'color';
  input.className = 'color-custom-input';
  input.value = DEFAULT_PREFERRED_COLOR;
  input.addEventListener('change', () => {
    void savePreferredColor(input.value);
  });
  input.addEventListener('input', () => {
    const normalized = normalizeHexColor(input.value) ?? DEFAULT_PREFERRED_COLOR;
    syncProfileColorSelection(normalized);
    if (cachedUserInfo) {
      renderProfileAvatarPreview(cachedUserInfo.user.avatar, normalized);
    }
  });
  const badge = document.createElement('span');
  badge.className = 'color-hex-badge';
  badge.textContent = DEFAULT_PREFERRED_COLOR;
  customWrap.append(input, badge);
  container.appendChild(customWrap);
  profileCustomColorInput = input;
  profileHexBadge = badge;
}

async function renderProfileScreen() {
  const userInfo = await fetchCurrentUser();
  if (!userInfo) {
    navigate('login', { replace: true });
    return;
  }
  const displayHeading = document.getElementById('profile-display-heading');
  const nameEl = document.getElementById('profile-name');
  const emailEl = document.getElementById('profile-email');
  const idEl = document.getElementById('profile-user-id');
  if (displayHeading) {
    displayHeading.textContent = userInfo.user.alias;
  }
  if (nameEl) {
    nameEl.textContent = userInfo.isGuest
      ? `${userInfo.user.alias} (Guest)`
      : `${userInfo.user.alias} (@${userInfo.user.username})`;
  }
  if (emailEl) {
    emailEl.textContent =
      userInfo.user.email ||
      (userInfo.user.verification_email
        ? `${userInfo.user.verification_email} (unverified)`
        : 'None');
  }
  if (idEl) {
    idEl.textContent = String(userInfo.user.id);
  }

  const effectiveColor =
    normalizeHexColor(userInfo.user.preferred_color) ?? DEFAULT_PREFERRED_COLOR;
  syncProfileColorSelection(effectiveColor);
  renderProfileAvatarPreview(userInfo.user.avatar, effectiveColor);

  const upgradeSection = document.getElementById('upgrade-account-section');
  const upgradeAliasInput = document.getElementById(
    'upgrade-alias'
  ) as HTMLInputElement | null;
  const upgradeMessage = document.getElementById('upgrade-account-message');
  if (upgradeSection) {
    upgradeSection.classList.toggle('hidden', !userInfo.isGuest);
  }
  if (upgradeAliasInput && userInfo.isGuest && !upgradeAliasInput.value) {
    upgradeAliasInput.value = userInfo.user.alias;
  }
  if (upgradeMessage && !userInfo.isGuest) {
    upgradeMessage.textContent = '';
    upgradeMessage.classList.remove('error');
  }
  pendingVerificationEmail = userInfo.user.verification_email || null;
  const verifySection = document.getElementById('verify-email-section');
  const verifyPrompt = document.getElementById('verify-email-prompt');
  const verifyMessage = document.getElementById('verify-email-message');
  if (verifySection) {
    verifySection.classList.toggle('hidden', !pendingVerificationEmail);
  }
  if (verifyPrompt && pendingVerificationEmail) {
    verifyPrompt.textContent = `Enter the verification code sent to ${pendingVerificationEmail}, or send a new verification email.`;
  }
  if (verifyMessage && !pendingVerificationEmail) {
    verifyMessage.textContent = '';
    verifyMessage.classList.remove('error');
  }

  const countPill = document.getElementById('profile-sessions-count');
  if (countPill) {
    countPill.textContent = `${userInfo.sessions.length} active`;
  }
  const manageBtn = document.getElementById('manage-sessions-btn');
  if (manageBtn) {
    manageBtn.textContent =
      userInfo.sessions.length > RECENT_SESSIONS_LIMIT
        ? `Manage All ${userInfo.sessions.length} Sessions`
        : 'Manage Sessions';
  }
  renderSessionList(
    document.getElementById('session-list'),
    userInfo.sessions.slice(0, RECENT_SESSIONS_LIMIT),
    userInfo.currentSessionId,
    async () => {
      await renderProfileScreen();
    }
  );
}

async function renderSessionsScreen() {
  const userInfo = await fetchCurrentUser();
  if (!userInfo) {
    navigate('login', { replace: true });
    return;
  }
  const totalEl = document.getElementById('sessions-total-label');
  const revokeOthersBtn = document.getElementById(
    'revoke-other-sessions-btn'
  ) as HTMLButtonElement | null;
  const otherCount = userInfo.sessions.filter(
    (s) => s.id !== userInfo.currentSessionId
  ).length;
  if (totalEl) {
    totalEl.textContent = `${userInfo.sessions.length} active ${
      userInfo.sessions.length === 1 ? 'session' : 'sessions'
    }`;
  }
  if (revokeOthersBtn) {
    revokeOthersBtn.disabled = otherCount === 0;
  }

  const filtered = userInfo.sessions.filter((s) => {
    if (sessionFilter === 'apps') return Boolean(s.url);
    if (sessionFilter === 'lobby') return !s.url;
    return true;
  });

  renderSessionList(
    document.getElementById('all-sessions-list'),
    filtered,
    userInfo.currentSessionId,
    async () => {
      await renderSessionsScreen();
    }
  );
}

async function renderAvatarScreen() {
  const rootEl = document.getElementById('avatar-editor-root');
  if (!rootEl) return;

  const isPreview =
    window.location.hash.includes('preview=1') ||
    window.location.search.includes('preview=1');

  let avatar: AvatarConfig | null = null;
  let preferredColor: string | null = null;
  const standaloneMode = isPreview;

  if (!isPreview) {
    const userInfo = await fetchCurrentUser();
    if (!userInfo) {
      navigate('login', { replace: true });
      return;
    }
    avatar = userInfo.user.avatar ?? null;
    preferredColor = userInfo.user.preferred_color ?? null;
  } else {
    const local = loadLocalAvatarPreview();
    avatar = local.avatar;
    preferredColor = local.preferredColor;
  }

  if (avatarEditorInstance) {
    avatarEditorInstance.destroy();
    avatarEditorInstance = null;
  }

  avatarEditorInstance = mountAvatarEditor(rootEl, {
    avatar,
    preferredColor,
    standalone: standaloneMode,
    onCancel: standaloneMode
      ? undefined
      : () => {
          navigate('profile');
        },
    onSave: async (next: AvatarEditorState) => {
      if (standaloneMode) {
        saveLocalAvatarPreview(next);
        return;
      }
      const resp = await fetch('/api/user/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preferredColor: next.preferredColor,
          avatar: next.avatar,
        }),
      });
      if (!resp.ok) {
        throw new Error(await readErrorMessage(resp, 'Failed to save avatar.'));
      }
      navigate('profile');
    },
  });
}

function loadLocalAvatarPreview(): {
  avatar: AvatarConfig | null;
  preferredColor: string | null;
} {
  try {
    const raw = window.localStorage.getItem(LOCAL_AVATAR_STORAGE_KEY);
    if (!raw) return { avatar: null, preferredColor: null };
    const parsed = JSON.parse(raw) as {
      avatar?: AvatarConfig | null;
      preferredColor?: string | null;
    };
    return {
      avatar: parsed.avatar ?? null,
      preferredColor: parsed.preferredColor ?? null,
    };
  } catch {
    return { avatar: null, preferredColor: null };
  }
}

function saveLocalAvatarPreview(state: AvatarEditorState): void {
  try {
    window.localStorage.setItem(
      LOCAL_AVATAR_STORAGE_KEY,
      JSON.stringify(state)
    );
  } catch {
    // Ignore storage quota errors in standalone preview
  }
}

function formatLastActive(value: Date | string | null | undefined): {
  label: string;
  tooltip: string;
} {
  if (!value) {
    return { label: 'Unknown', tooltip: '' };
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return { label: 'Unknown', tooltip: '' };
  }
  const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  let relative: string;
  if (diffSec < 60) {
    relative = 'Just now';
  } else if (diffSec < 3600) {
    relative = `${Math.floor(diffSec / 60)}m ago`;
  } else if (diffSec < 86400) {
    relative = `${Math.floor(diffSec / 3600)}h ago`;
  } else {
    relative = `${Math.floor(diffSec / 86400)}d ago`;
  }
  const formatted = date.toLocaleString();
  return {
    label: `${relative} (${formatted})`,
    tooltip: date.toISOString(),
  };
}

function renderSessionList(
  listEl: HTMLElement | null,
  sessions: Session[],
  currentSessionId: number | undefined,
  onRevoked: () => Promise<void>
) {
  if (!listEl) return;
  listEl.innerHTML = '';

  if (sessions.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'session-item session-empty';
    empty.textContent = 'No sessions match this view.';
    listEl.appendChild(empty);
    return;
  }

  for (const session of sessions) {
    const isCurrent =
      currentSessionId !== undefined && session.id === currentSessionId;
    const li = document.createElement('li');
    li.className = 'session-item';
    const scopeLabel =
      session.scopes && session.scopes.length > 0
        ? ` (${session.scopes.join(', ')})`
        : '';
    const titleText = session.url
      ? `App: ${session.url}${scopeLabel}`
      : 'Lobby Account Session';

    const content = document.createElement('div');
    content.className = 'session-content';

    const info = document.createElement('div');
    info.className = 'session-info';
    const titleRow = document.createElement('div');
    titleRow.className = 'session-title-row';
    const title = document.createElement('p');
    title.className = 'title';
    title.textContent = titleText;
    titleRow.appendChild(title);
    if (isCurrent) {
      const badge = document.createElement('span');
      badge.className = 'session-current-badge';
      badge.textContent = 'Current';
      titleRow.appendChild(badge);
    }

    const subtitle = document.createElement('p');
    subtitle.className = 'subtitle';
    const lastActive = formatLastActive(session.updated_at || session.created_at);
    subtitle.textContent = `IP: ${session.active_ip_address} · Last active: ${lastActive.label}`;
    if (lastActive.tooltip) {
      subtitle.title = lastActive.tooltip;
    }
    info.appendChild(titleRow);
    info.appendChild(subtitle);

    const revokeBtn = document.createElement('button');
    revokeBtn.type = 'button';
    revokeBtn.className = 'session-revoke';
    revokeBtn.textContent = isCurrent ? 'Sign Out' : 'Revoke';
    revokeBtn.addEventListener('click', async () => {
      const formData = new FormData();
      formData.set('sessionid', String(session.id));
      const resp = await fetch('/api/logout', {
        method: 'POST',
        body: formData,
      });
      if (resp.ok) {
        if (isCurrent) {
          navigate('login', { replace: true });
        } else {
          await onRevoked();
        }
      }
    });

    content.appendChild(info);
    content.appendChild(revokeBtn);
    li.appendChild(content);
    listEl.appendChild(li);
  }
}

async function approvePendingAuthRequest(
  messageEl: HTMLElement | null
): Promise<boolean> {
  if (!pendingAuthRequest) {
    navigate('profile');
    return true;
  }
  const req = pendingAuthRequest;
  const response = await fetch('/api/auth/authorize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      redirect_uri: req.redirectUri,
      base_url: req.baseUrl,
      scope: req.scope,
      state: req.state,
      code_challenge: req.codeChallenge,
      code_challenge_method: req.codeChallengeMethod,
    }),
  });
  if (!response.ok) {
    if (messageEl) {
      const errMsg = await readErrorMessage(response, 'Could not continue.');
      messageEl.classList.add('error');
      messageEl.textContent = errMsg;
    }
    return false;
  }
  const data = (await response.json()) as {
    code: string;
    state?: string | null;
  };
  const params: Record<string, string> = { code: data.code };
  if (data.state) {
    params.state = data.state;
  }
  pendingAuthRequest = null;
  deliverAuthResult(req, params);
  return true;
}

function renderLoginScreen() {
  const banner = document.getElementById('login-app-context');
  const heading = document.getElementById('login-app-heading');
  const subtitle = document.getElementById('login-app-subtitle');
  const guestScopeNote = document.getElementById('guest-scope-note');

  if (pendingAuthRequest) {
    const appLabel = formatAppLabel(pendingAuthRequest);
    if (banner) banner.classList.remove('hidden');
    if (heading) heading.textContent = `Continue to ${appLabel}`;
    if (subtitle) {
      subtitle.textContent =
        'Play right away as a guest, or sign in with your Lobby account.';
    }
    if (guestScopeNote) {
      guestScopeNote.classList.remove('hidden');
      guestScopeNote.textContent = `Continuing lets ${appLabel} see your display name and connect you to its game rooms.`;
    }
  } else {
    if (banner) banner.classList.add('hidden');
    if (guestScopeNote) {
      guestScopeNote.classList.add('hidden');
      guestScopeNote.textContent = '';
    }
  }
}

async function renderAuthorizeScreen() {
  const parsed = parseAuthParams();
  if (parsed) {
    pendingAuthRequest = parsed;
  }
  const userInfo = await fetchCurrentUser();
  if (!userInfo) {
    navigate('login', { replace: true });
    return;
  }
  const titleEl = document.getElementById('authorize-app-title');
  const subtitleEl = document.getElementById('authorize-app-subtitle');
  const noteHeadingEl = document.getElementById('authorize-note-heading');
  const scopesEl = document.getElementById('authorize-scopes-list');
  const messageEl = document.getElementById('authorize-message');
  if (messageEl) {
    messageEl.textContent = '';
    messageEl.classList.remove('error');
  }

  if (titleEl) {
    titleEl.textContent = `Continue as ${userInfo.user.alias}`;
  }
  const guestUpgradeNote = document.getElementById(
    'authorize-guest-upgrade-note'
  );
  if (guestUpgradeNote) {
    guestUpgradeNote.classList.toggle('hidden', !userInfo.isGuest);
  }

  if (pendingAuthRequest) {
    const appLabel = formatAppLabel(pendingAuthRequest);
    if (subtitleEl) {
      subtitleEl.textContent = `Continue to ${appLabel} with your Lobby profile.`;
    }
    if (noteHeadingEl) {
      noteHeadingEl.textContent = `${appLabel} will be able to:`;
    }
    if (scopesEl) {
      scopesEl.innerHTML = '';
      const scopes = pendingAuthRequest.scope.split(/[\s,]+/).filter(Boolean);
      for (const scope of scopes) {
        const li = document.createElement('li');
        li.textContent = SCOPE_DESCRIPTIONS[scope] || scope;
        scopesEl.appendChild(li);
      }
    }
  }
}

function deliverAuthResult(
  request: PendingAuthRequest,
  params: Record<string, string>
) {
  const targetUrl = new URL(request.redirectUri);
  for (const [key, value] of Object.entries(params)) {
    targetUrl.searchParams.set(key, value);
  }
  if (request.mode === 'popup' && window.opener) {
    window.opener.postMessage(
      { type: 'lobby:auth', ...params },
      targetUrl.origin
    );
    window.close();
    return;
  }
  window.location.href = targetUrl.toString();
}

function navigateAfterAuth() {
  if (pendingAuthRequest) {
    navigate('authorize');
  } else {
    navigate('profile');
  }
}

function routeChangeHandler() {
  upgradeLegacyHashUrl();
  const parsedAuth = parseAuthParams();
  if (parsedAuth) {
    pendingAuthRequest = parsedAuth;
  }
  const route = getCurrentRoute();
  if (route !== 'avatar' && avatarEditorInstance) {
    avatarEditorInstance.destroy();
    avatarEditorInstance = null;
  }
  switch (route) {
    case 'register':
      showView('register-screen');
      break;
    case 'profile':
      showView('profile-screen');
      void renderProfileScreen();
      break;
    case 'sessions':
      showView('sessions-screen');
      void renderSessionsScreen();
      break;
    case 'avatar':
      showView('avatar-screen');
      void renderAvatarScreen();
      break;
    case 'friends':
      showView('friends-screen');
      void loadAndRenderFriends();
      break;
    case 'authorize':
      showView('authorize-screen');
      void renderAuthorizeScreen();
      break;
    case 'guest':
      showView('login-screen');
      renderLoginScreen();
      (document.getElementById('guest-alias') as HTMLInputElement | null)?.focus();
      break;
    case 'login':
    default:
      showView('login-screen');
      renderLoginScreen();
      break;
  }
}

function initializeStandaloneAvatarEditor(container: HTMLElement) {
  const saved = loadLocalAvatarPreview();
  mountAvatarEditor(container, {
    avatar: saved.avatar,
    preferredColor: saved.preferredColor,
    standalone: true,
    onSave: (state) => {
      saveLocalAvatarPreview(state);
    },
  });
}

function initializeUI() {
  const standaloneRoot = document.getElementById('standalone-avatar-editor');
  if (standaloneRoot) {
    initializeStandaloneAvatarEditor(standaloneRoot);
    return;
  }

  initProfileColorPicker();

  upgradeLegacyHashUrl();
  const initialAuth = parseAuthParams();
  if (initialAuth) {
    pendingAuthRequest = initialAuth;
  }

  routeChangeHandler();
  window.addEventListener('popstate', routeChangeHandler);
  window.addEventListener('hashchange', routeChangeHandler);

  // Intercept internal SPA `<a href="/...">` clicks so navigation uses History API
  // without a full page reload while still supporting new-tab / modified clicks.
  document.addEventListener('click', (event) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    const target = event.target as Element | null;
    const anchor = target?.closest('a[href]') as HTMLAnchorElement | null;
    if (!anchor || anchor.target === '_blank' || anchor.id === 'switch-account-link') {
      return;
    }
    if (anchor.origin !== window.location.origin) {
      return;
    }
    const seg = anchor.pathname.replace(/^\/+|\/+$/g, '');
    if (!SPA_ROUTES.has(seg)) {
      return;
    }
    event.preventDefault();
    navigate(seg as SpaRoute, {
      ...(anchor.search ? { search: anchor.search } : {}),
    });
  });

  const loginForm = document.querySelector(
    '#login-form'
  ) as HTMLFormElement;
  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const messageEl = document.getElementById('login-message');
    if (messageEl) {
      messageEl.textContent = '';
      messageEl.classList.remove('error');
    }
    const response = await fetch('/api/login', {
      method: 'POST',
      body: new FormData(loginForm),
    });
    if (response.ok) {
      navigateAfterAuth();
    } else if (messageEl) {
      const errMsg = await readErrorMessage(response);
      messageEl.classList.add('error');
      messageEl.textContent = `Login failed: ${errMsg}`;
    }
  });

  const registerForm = document.querySelector(
    '#register-screen form'
  ) as HTMLFormElement;
  registerForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const messageElement = document.getElementById('register-message');
    if (messageElement) {
      messageElement.textContent = '';
      messageElement.classList.remove('error');
    }
    registerForm.classList.add('loading');
    const formData = new FormData(registerForm);
    const response = await fetch('/api/register', {
      method: 'POST',
      body: formData,
    });
    registerForm.classList.remove('loading');

    if (response.ok) {
      if (messageElement) {
        messageElement.textContent = `Registration successful! Redirecting...`;
      }
      navigateAfterAuth();
    } else if (messageElement) {
      const errMsg = await readErrorMessage(response);
      messageElement.classList.add('error');
      messageElement.textContent = `Registration failed: ${errMsg}`;
    }
  });

  const guestForm = document.querySelector(
    '#guest-form'
  ) as HTMLFormElement | null;
  if (guestForm) {
    guestForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const messageElement = document.getElementById('guest-message');
      const submitBtn = document.getElementById(
        'guest-submit-btn'
      ) as HTMLButtonElement | null;
      if (messageElement) {
        messageElement.textContent = '';
        messageElement.classList.remove('error');
      }
      if (submitBtn) submitBtn.disabled = true;
      guestForm.classList.add('loading');
      try {
        const formData = new FormData(guestForm);
        const rawAlias = String(formData.get('alias') || '').trim();
        formData.set('alias', rawAlias || 'Guest');
        const response = await fetch('/api/register', {
          method: 'POST',
          body: formData,
        });
        if (!response.ok) {
          if (messageElement) {
            const errMsg = await readErrorMessage(response);
            messageElement.classList.add('error');
            messageElement.textContent = `Guest sign-in failed: ${errMsg}`;
          }
          return;
        }
        // No subsequent confirmation screen for guests — go straight back to the game!
        if (pendingAuthRequest) {
          await approvePendingAuthRequest(messageElement);
        } else {
          navigate('profile');
        }
      } finally {
        guestForm.classList.remove('loading');
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }

  document.querySelector('#show-profile')?.addEventListener('click', (event) => {
    event.preventDefault();
    navigate('profile');
  });
  document.querySelector('#show-friends')?.addEventListener('click', (event) => {
    event.preventDefault();
    navigate('friends');
  });
  document.querySelector('#show-sessions')?.addEventListener('click', (event) => {
    event.preventDefault();
    navigate('sessions');
  });
  document
    .querySelector('#manage-sessions-btn')
    ?.addEventListener('click', (event) => {
      event.preventDefault();
      navigate('sessions');
    });
  document
    .querySelector('#sessions-back-btn')
    ?.addEventListener('click', (event) => {
      event.preventDefault();
      navigate('profile');
    });
  document
    .querySelector('#edit-avatar-btn')
    ?.addEventListener('click', (event) => {
      event.preventDefault();
      navigate('avatar');
    });
  document
    .querySelector('#avatar-back-btn')
    ?.addEventListener('click', (event) => {
      event.preventDefault();
      navigate('profile');
    });
  document.querySelectorAll('.sessions-filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const filter = (btn as HTMLElement).dataset.filter as
        | 'all'
        | 'apps'
        | 'lobby'
        | undefined;
      if (!filter) return;
      sessionFilter = filter;
      document.querySelectorAll('.sessions-filter-btn').forEach((other) => {
        other.classList.toggle('active', other === btn);
      });
      void renderSessionsScreen();
    });
  });
  document
    .querySelector('#revoke-other-sessions-btn')
    ?.addEventListener('click', async () => {
      const btn = document.getElementById(
        'revoke-other-sessions-btn'
      ) as HTMLButtonElement | null;
      const msgEl = document.getElementById('sessions-message');
      if (btn) btn.disabled = true;
      if (msgEl) {
        msgEl.textContent = '';
        msgEl.classList.remove('error');
      }
      try {
        const resp = await fetch('/api/sessions/revoke-others', {
          method: 'POST',
        });
        if (!resp.ok) {
          if (msgEl) {
            msgEl.textContent = await readErrorMessage(
              resp,
              'Could not revoke other sessions.'
            );
            msgEl.classList.add('error');
          }
          return;
        }
        const data = (await resp.json()) as { revokedCount?: number };
        if (msgEl) {
          const count = data.revokedCount ?? 0;
          msgEl.textContent =
            count > 0
              ? `Revoked ${count} other ${count === 1 ? 'session' : 'sessions'}.`
              : 'No other sessions to revoke.';
        }
        await renderSessionsScreen();
      } finally {
        if (btn) btn.disabled = false;
      }
    });
  document
    .querySelector('#authorize-test')
    ?.addEventListener('click', (event) => {
      event.preventDefault();
      navigate('authorize');
    });
  document
    .querySelector('#logout-button')
    ?.addEventListener('click', async (event) => {
      event.preventDefault();
      await fetch('/api/logout', { method: 'POST' });
      navigate('login');
    });
  document
    .querySelector('#authorize-button')
    ?.addEventListener('click', async (event) => {
      event.preventDefault();
      const messageEl = document.getElementById('authorize-message');
      await approvePendingAuthRequest(messageEl);
    });
  document
    .querySelector('#switch-account-link')
    ?.addEventListener('click', async (event) => {
      event.preventDefault();
      await fetch('/api/logout', { method: 'POST' });
      navigate('login');
    });
  document.querySelector('#deny-button')?.addEventListener('click', (event) => {
    event.preventDefault();
    if (!pendingAuthRequest) {
      navigate('profile');
      return;
    }
    const req = pendingAuthRequest;
    const params: Record<string, string> = { error: 'access_denied' };
    if (req.state) {
      params.state = req.state;
    }
    pendingAuthRequest = null;
    deliverAuthResult(req, params);
  });

  // Upgrade guest account form
  const upgradeForm = document.getElementById(
    'upgrade-account-form'
  ) as HTMLFormElement | null;
  if (upgradeForm) {
    upgradeForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const messageEl = document.getElementById('upgrade-account-message');
      const submitBtn = document.getElementById(
        'upgrade-account-btn'
      ) as HTMLButtonElement | null;
      if (messageEl) {
        messageEl.textContent = '';
        messageEl.classList.remove('error');
      }
      if (submitBtn) submitBtn.disabled = true;
      upgradeForm.classList.add('loading');
      try {
        const formData = new FormData(upgradeForm);
        const response = await fetch('/api/user/upgrade', {
          method: 'POST',
          body: formData,
        });
        if (!response.ok) {
          if (messageEl) {
            messageEl.classList.add('error');
            messageEl.textContent = await readErrorMessage(
              response,
              'Could not upgrade account.'
            );
          }
          return;
        }
        upgradeForm.reset();
        if (pendingAuthRequest) {
          navigateAfterAuth();
        } else {
          await renderProfileScreen();
        }
      } finally {
        upgradeForm.classList.remove('loading');
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }

  // Email verification & resend
  const verifyForm = document.getElementById(
    'verify-email-form'
  ) as HTMLFormElement | null;
  if (verifyForm) {
    verifyForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!pendingVerificationEmail) return;
      const codeInput = document.getElementById(
        'verify-code-input'
      ) as HTMLInputElement | null;
      const messageEl = document.getElementById('verify-email-message');
      const code = codeInput?.value.trim() || '';
      if (!code) return;
      if (messageEl) {
        messageEl.textContent = '';
        messageEl.classList.remove('error');
      }
      const formData = new FormData();
      formData.set('email', pendingVerificationEmail);
      formData.set('code', code);
      const response = await fetch('/api/verify', {
        method: 'POST',
        body: formData,
      });
      if (!response.ok) {
        if (messageEl) {
          messageEl.classList.add('error');
          messageEl.textContent = await readErrorMessage(
            response,
            'Verification failed.'
          );
        }
        return;
      }
      const body = (await response.json()) as { result?: string };
      if (body.result === 'ok') {
        if (codeInput) codeInput.value = '';
        await renderProfileScreen();
      } else if (messageEl) {
        messageEl.classList.add('error');
        messageEl.textContent = 'Invalid or expired verification code.';
      }
    });
  }

  const resendBtn = document.getElementById(
    'resend-verification-btn'
  ) as HTMLButtonElement | null;
  if (resendBtn) {
    resendBtn.addEventListener('click', async () => {
      const messageEl = document.getElementById('verify-email-message');
      if (messageEl) {
        messageEl.textContent = '';
        messageEl.classList.remove('error');
      }
      resendBtn.disabled = true;
      try {
        const response = await fetch('/api/verify/resend', {
          method: 'POST',
        });
        const text = await readErrorMessage(
          response,
          response.ok
            ? 'Verification email sent.'
            : 'Failed to resend verification email.'
        );
        if (messageEl) {
          messageEl.classList.toggle('error', !response.ok);
          messageEl.textContent = text;
        }
      } finally {
        resendBtn.disabled = false;
      }
    });
  }

  // Friends list
  document
    .querySelector('.add-friend-container button')
    ?.addEventListener('click', (event) => {
      event.preventDefault();
      void addFriend();
    });
}

document.addEventListener('DOMContentLoaded', () => {
  initializeUI();
});

// --- Friend List State and Logic ---
let friends: FriendEntry[] = [];

async function loadAndRenderFriends() {
  const response = await fetch('/api/friends');
  if (!response.ok) {
    if (response.status === 401) {
      navigate('login', { replace: true });
    }
    return;
  }
  const data = (await response.json()) as { friends: FriendEntry[] };
  friends = data.friends;
  renderFriends();
}

function renderFriends() {
  const listElement = document.getElementById('friends-list');
  if (!listElement) return;

  listElement.innerHTML = '';

  if (friends.length === 0) {
    listElement.innerHTML =
      '<li class="friend-item" style="color: #6b7280; justify-content: center;">You currently have no friends. Add one above!</li>';
    return;
  }

  friends.forEach((friend) => {
    const listItem = document.createElement('li');
    listItem.className = 'friend-item';
    const nameSpan = document.createElement('span');
    nameSpan.className = 'friend-name';
    nameSpan.textContent = `${friend.alias} (@${friend.username})`;
    const removeBtn = document.createElement('button');
    removeBtn.className = 'remove-friend-btn';
    removeBtn.textContent = 'Remove';
    removeBtn.addEventListener('click', () => {
      void removeFriend(friend.user_id);
    });
    listItem.appendChild(nameSpan);
    listItem.appendChild(removeBtn);
    listElement.appendChild(listItem);
  });
}

async function addFriend() {
  const input = document.getElementById('new-friend-name') as HTMLInputElement;
  const value = input.value.trim();
  if (!value) return;

  const payload = /^\d+$/.test(value)
    ? { userId: value }
    : { username: value };
  const response = await fetch('/api/friends', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (response.ok) {
    input.value = '';
    await loadAndRenderFriends();
  }
}

async function removeFriend(userId: number) {
  const response = await fetch(`/api/friends/${userId}`, {
    method: 'DELETE',
  });
  if (response.ok) {
    await loadAndRenderFriends();
  }
}
