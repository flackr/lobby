import type { FriendEntry, Session, UserInfo } from '../common/types.ts';
import { generateUserKeyPair } from '../common/crypto.ts';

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

let pendingAuthRequest: PendingAuthRequest | null = null;
let pendingVerificationEmail: string | null = null;

function parseAuthParams(): PendingAuthRequest | null {
  const hashParts = window.location.hash.split('?');
  const params = new URLSearchParams(
    hashParts.length > 1 ? hashParts[1] : window.location.search
  );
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
  const response = await fetch('/api/userinfo');
  if (!response.ok) {
    return null;
  }
  return (await response.json()) as UserInfo;
}

async function renderProfileScreen() {
  const userInfo = await fetchCurrentUser();
  if (!userInfo) {
    window.location.hash = '#login';
    return;
  }
  const nameEl = document.getElementById('profile-name');
  const emailEl = document.getElementById('profile-email');
  const idEl = document.getElementById('profile-user-id');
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
  renderSessions(userInfo.sessions);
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

function renderSessions(sessions: Session[]) {
  const listEl = document.getElementById('session-list');
  if (!listEl) return;
  listEl.innerHTML = '';

  for (const session of sessions) {
    const li = document.createElement('li');
    li.className = 'session-item';
    const scopeLabel =
      session.scopes && session.scopes.length > 0
        ? ` (${session.scopes.join(', ')})`
        : '';
    const titleText = session.url
      ? `App Session: ${session.url}${scopeLabel}`
      : 'Lobby Account Session';

    const content = document.createElement('div');
    content.className = 'session-content';

    const info = document.createElement('div');
    const title = document.createElement('p');
    title.className = 'title';
    title.textContent = titleText;
    const subtitle = document.createElement('p');
    subtitle.className = 'subtitle';
    const lastActive = formatLastActive(session.updated_at || session.created_at);
    subtitle.textContent = `IP: ${session.active_ip_address} · Last active: ${lastActive.label}`;
    if (lastActive.tooltip) {
      subtitle.title = lastActive.tooltip;
    }
    info.appendChild(title);
    info.appendChild(subtitle);

    const revokeBtn = document.createElement('button');
    revokeBtn.className = 'session-revoke';
    revokeBtn.textContent = 'Revoke';
    revokeBtn.addEventListener('click', async () => {
      const formData = new FormData();
      formData.set('sessionid', String(session.id));
      const resp = await fetch('/api/logout', {
        method: 'POST',
        body: formData,
      });
      if (resp.ok) {
        await renderProfileScreen();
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
    window.location.hash = '#profile';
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
    window.location.hash = '#login';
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
    window.location.hash = '#authorize';
  } else {
    window.location.hash = '#profile';
  }
}

function hashChangeHandler() {
  const rawHash = window.location.hash.substring(1);
  const hash = rawHash.split('?')[0];
  switch (hash) {
    case 'register':
      showView('register-screen');
      break;
    case 'profile':
      showView('profile-screen');
      void renderProfileScreen();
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

function initializeUI() {
  const initialAuth = parseAuthParams();
  if (initialAuth) {
    pendingAuthRequest = initialAuth;
  }

  hashChangeHandler();
  window.addEventListener('hashchange', hashChangeHandler);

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
    const keyPair = await generateUserKeyPair();
    const formData = new FormData(registerForm);
    formData.set('algorithm', keyPair.algorithm);
    formData.set('publicKeyJwk', JSON.stringify(keyPair.publicKeyJwk));
    formData.set('privateKeyJwk', JSON.stringify(keyPair.privateKeyJwk));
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
        const keyPair = await generateUserKeyPair();
        const formData = new FormData(guestForm);
        const rawAlias = String(formData.get('alias') || '').trim();
        formData.set('alias', rawAlias || 'Guest');
        formData.set('algorithm', keyPair.algorithm);
        formData.set('publicKeyJwk', JSON.stringify(keyPair.publicKeyJwk));
        formData.set('privateKeyJwk', JSON.stringify(keyPair.privateKeyJwk));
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
          window.location.hash = '#profile';
        }
      } finally {
        guestForm.classList.remove('loading');
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }

  document.querySelector('#show-profile')?.addEventListener('click', (event) => {
    event.preventDefault();
    window.location.hash = '#profile';
  });
  document.querySelector('#show-friends')?.addEventListener('click', (event) => {
    event.preventDefault();
    window.location.hash = '#friends';
  });
  document
    .querySelector('#authorize-test')
    ?.addEventListener('click', (event) => {
      event.preventDefault();
      window.location.hash = '#authorize';
    });
  document
    .querySelector('#logout-button')
    ?.addEventListener('click', async (event) => {
      event.preventDefault();
      await fetch('/api/logout', { method: 'POST' });
      window.location.hash = '#login';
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
      window.location.hash = '#login';
    });
  document.querySelector('#deny-button')?.addEventListener('click', (event) => {
    event.preventDefault();
    if (!pendingAuthRequest) {
      window.location.hash = '#profile';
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
      window.location.hash = '#login';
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
