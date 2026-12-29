/**
 * Self-contained admin user management dashboard served at `/admin/users`.
 * Accessible only to first-party authenticated Lobby admin sessions.
 */
export function renderAdminUsersPage(): string {
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="dark" />
    <title>Lobby Admin — Users</title>
    <style>
      :root {
        color-scheme: dark;
        --bg: #0d1117;
        --panel: #161b22;
        --panel-alt: #0f141c;
        --border: #30363d;
        --text: #e6edf3;
        --muted: #8b949e;
        --green: #3fb950;
        --blue: #58a6ff;
        --purple: #a371f7;
        --amber: #d29922;
        --red: #f85149;
        --teal: #39c5cf;
        scrollbar-color: var(--border) var(--bg);
      }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        background: var(--bg);
        color: var(--text);
        line-height: 1.45;
      }
      main {
        max-width: 1320px;
        margin: 0 auto;
        padding: 1.5rem;
      }
      header {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
        margin-bottom: 1.5rem;
      }
      h1 {
        margin: 0;
        font-size: 1.45rem;
        font-weight: 700;
      }
      .sub {
        color: var(--muted);
        font-size: 0.85rem;
      }
      .header-right {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        flex-wrap: wrap;
      }
      .admin-nav {
        display: inline-flex;
        align-items: center;
        gap: 0.35rem;
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: 999px;
        padding: 0.2rem 0.35rem;
      }
      .nav-link {
        color: var(--muted);
        text-decoration: none;
        font-size: 0.84rem;
        font-weight: 600;
        padding: 0.25rem 0.65rem;
        border-radius: 999px;
      }
      .nav-link:hover {
        color: var(--text);
        background: rgba(255, 255, 255, 0.06);
      }
      .nav-link.active {
        color: #ffffff;
        background: rgba(88, 166, 255, 0.22);
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(185px, 1fr));
        gap: 0.9rem;
        margin-bottom: 1.4rem;
      }
      .card {
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: 12px;
        padding: 1rem 1.15rem;
      }
      .card .label {
        font-size: 0.78rem;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--muted);
      }
      .card .value {
        font-size: 1.7rem;
        font-weight: 700;
        margin-top: 0.2rem;
        font-variant-numeric: tabular-nums;
      }
      .section-card {
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: 12px;
        padding: 1rem 1.15rem;
        margin-bottom: 1.4rem;
      }
      .toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
        margin-bottom: 0.9rem;
      }
      .toolbar-group {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.5rem;
      }
      input[type="text"],
      input[type="search"],
      input[type="password"],
      select {
        background: var(--panel-alt);
        color: var(--text);
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 0.42rem 0.65rem;
        font-size: 0.86rem;
        font-family: inherit;
      }
      input:focus,
      select:focus {
        outline: none;
        border-color: var(--blue);
      }
      .search-input {
        min-width: 260px;
      }
      .btn {
        background: var(--panel-alt);
        color: var(--text);
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 0.4rem 0.75rem;
        font-size: 0.84rem;
        font-weight: 600;
        cursor: pointer;
      }
      .btn:hover:not(:disabled) {
        border-color: var(--blue);
        color: #ffffff;
      }
      .btn:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }
      .btn-primary {
        background: rgba(88, 166, 255, 0.16);
        border-color: rgba(88, 166, 255, 0.55);
        color: var(--blue);
      }
      .btn-primary:hover:not(:disabled) {
        background: rgba(88, 166, 255, 0.26);
      }
      .btn-warn {
        background: rgba(210, 153, 34, 0.14);
        border-color: rgba(210, 153, 34, 0.5);
        color: var(--amber);
      }
      .btn-warn:hover:not(:disabled) {
        background: rgba(210, 153, 34, 0.25);
      }
      .btn-danger {
        background: rgba(248, 81, 73, 0.14);
        border-color: rgba(248, 81, 73, 0.5);
        color: var(--red);
      }
      .btn-danger:hover:not(:disabled) {
        background: rgba(248, 81, 73, 0.26);
      }
      .btn-green {
        background: rgba(63, 185, 80, 0.14);
        border-color: rgba(63, 185, 80, 0.5);
        color: var(--green);
      }
      .btn-green:hover:not(:disabled) {
        background: rgba(63, 185, 80, 0.25);
      }
      .btn-xs {
        padding: 0.22rem 0.5rem;
        font-size: 0.76rem;
        border-radius: 6px;
      }
      .table-wrap {
        width: 100%;
        overflow-x: auto;
      }
      table {
        width: 100%;
        border-collapse: collapse;
        font-size: 0.87rem;
      }
      th, td {
        padding: 0.55rem 0.65rem;
        border-bottom: 1px solid var(--border);
        text-align: left;
        vertical-align: middle;
      }
      th {
        color: var(--muted);
        font-weight: 600;
        font-size: 0.76rem;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        white-space: nowrap;
      }
      th.sortable {
        cursor: pointer;
        user-select: none;
      }
      th.sortable:hover {
        color: var(--text);
      }
      th.num, td.num {
        text-align: right;
        font-variant-numeric: tabular-nums;
      }
      tbody tr.user-row {
        cursor: pointer;
      }
      tbody tr.user-row:hover td {
        background: rgba(255, 255, 255, 0.03);
      }
      tbody tr.user-row.selected td {
        background: rgba(88, 166, 255, 0.11);
      }
      .badge {
        display: inline-block;
        padding: 0.1rem 0.45rem;
        border-radius: 999px;
        font-size: 0.72rem;
        font-weight: 600;
        border: 1px solid transparent;
        white-space: nowrap;
      }
      .badge-admin {
        background: rgba(163, 113, 247, 0.16);
        color: var(--purple);
        border-color: rgba(163, 113, 247, 0.4);
      }
      .badge-guest {
        background: rgba(139, 148, 158, 0.14);
        color: var(--muted);
        border-color: rgba(139, 148, 158, 0.35);
      }
      .badge-online {
        background: rgba(63, 185, 80, 0.16);
        color: var(--green);
        border-color: rgba(63, 185, 80, 0.4);
      }
      .badge-banned {
        background: rgba(248, 81, 73, 0.16);
        color: var(--red);
        border-color: rgba(248, 81, 73, 0.45);
      }
      .badge-verified {
        background: rgba(57, 197, 207, 0.14);
        color: var(--teal);
        border-color: rgba(57, 197, 207, 0.35);
      }
      .badge-pending {
        background: rgba(210, 153, 34, 0.14);
        color: var(--amber);
        border-color: rgba(210, 153, 34, 0.4);
      }
      .badges-row {
        display: inline-flex;
        flex-wrap: wrap;
        gap: 0.3rem;
        margin-left: 0.35rem;
      }
      .mono {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 0.82rem;
      }
      .muted {
        color: var(--muted);
      }
      .pagination {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
        margin-top: 0.85rem;
        flex-wrap: wrap;
        font-size: 0.84rem;
        color: var(--muted);
      }
      .status-banner {
        font-size: 0.84rem;
        min-height: 1.2rem;
        margin-bottom: 0.5rem;
      }
      .status-banner.ok { color: var(--green); }
      .status-banner.err { color: var(--red); }
      .detail-header {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
        padding-bottom: 0.85rem;
        border-bottom: 1px solid var(--border);
        margin-bottom: 1rem;
      }
      .detail-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
        gap: 1rem;
        margin-bottom: 1rem;
      }
      .detail-box {
        background: var(--panel-alt);
        border: 1px solid var(--border);
        border-radius: 10px;
        padding: 0.9rem 1rem;
      }
      .detail-box h3 {
        margin: 0 0 0.65rem 0;
        font-size: 0.9rem;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--muted);
      }
      .kv-list {
        display: grid;
        grid-template-columns: auto 1fr;
        gap: 0.35rem 0.85rem;
        font-size: 0.85rem;
      }
      .kv-list dt { color: var(--muted); }
      .kv-list dd { margin: 0; word-break: break-word; }
      .form-stack {
        display: flex;
        flex-direction: column;
        gap: 0.55rem;
      }
      .form-row {
        display: flex;
        flex-wrap: wrap;
        gap: 0.45rem;
        align-items: center;
      }
      .form-row input {
        flex: 1;
        min-width: 150px;
      }
      .checkbox-row {
        display: inline-flex;
        align-items: center;
        gap: 0.4rem;
        font-size: 0.82rem;
        color: var(--muted);
        cursor: pointer;
      }
      .session-list {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
      }
      .session-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.6rem;
        padding: 0.5rem 0.65rem;
        border: 1px solid var(--border);
        border-radius: 8px;
        background: var(--panel);
        font-size: 0.82rem;
      }
      .hidden { display: none !important; }
      .empty-row {
        text-align: center !important;
        color: var(--muted);
        padding: 1.5rem 0.65rem;
      }
    </style>
  </head>
  <body>
    <main>
      <header>
        <div>
          <h1>Lobby Admin Users</h1>
          <div class="sub" id="users-subtitle">Loading users...</div>
        </div>
        <div class="header-right">
          <nav class="admin-nav" aria-label="Admin navigation">
            <a class="nav-link" href="/admin/stats">Stats</a>
            <a class="nav-link active" href="/admin/users">Users</a>
            <a class="nav-link" href="/stats">Public /stats</a>
          </nav>
          <button id="btn-refresh-users" class="btn" type="button">Refresh</button>
        </div>
      </header>

      <section class="grid">
        <div class="card">
          <div class="label">Total Users</div>
          <div class="value" id="stat-total-users">0</div>
          <div class="sub" id="stat-account-split">0 full · 0 guests</div>
        </div>
        <div class="card">
          <div class="label">Online Now</div>
          <div class="value" id="stat-online-users">0</div>
          <div class="sub" id="stat-active-24h">0 active in 24h</div>
        </div>
        <div class="card">
          <div class="label">Verified Emails</div>
          <div class="value" id="stat-verified-users">0</div>
          <div class="sub">Confirmed email accounts</div>
        </div>
        <div class="card">
          <div class="label">Admins</div>
          <div class="value" id="stat-admin-users">0</div>
          <div class="sub">First-party admin access</div>
        </div>
        <div class="card">
          <div class="label">Suspended</div>
          <div class="value" id="stat-banned-users">0</div>
          <div class="sub">Blocked from signing in</div>
        </div>
      </section>

      <section class="section-card">
        <div class="toolbar">
          <div class="toolbar-group">
            <input
              id="users-search"
              class="search-input"
              type="search"
              placeholder="Search ID, username, alias, email, or IP..."
            />
            <select id="users-filter" aria-label="Filter users">
              <option value="all">All Users</option>
              <option value="online">Online Now</option>
              <option value="full">Full Accounts</option>
              <option value="guest">Guests</option>
              <option value="admin">Admins</option>
              <option value="verified">Verified Email</option>
              <option value="unverified">Unverified Email</option>
              <option value="banned">Suspended</option>
            </select>
          </div>
          <div class="toolbar-group">
            <label class="sub" for="users-page-size">Per page</label>
            <select id="users-page-size">
              <option value="25">25</option>
              <option value="50" selected>50</option>
              <option value="100">100</option>
            </select>
          </div>
        </div>

        <div id="users-status" class="status-banner" role="status"></div>

        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th class="sortable num" data-sort="id">ID</th>
                <th class="sortable" data-sort="username">User</th>
                <th>Email</th>
                <th class="num">Sessions</th>
                <th class="num">Rooms</th>
                <th>Created IP</th>
                <th class="sortable" data-sort="active">Last Active</th>
                <th class="sortable" data-sort="created">Created</th>
              </tr>
            </thead>
            <tbody id="users-table-body">
              <tr><td colspan="8" class="empty-row">Loading users...</td></tr>
            </tbody>
          </table>
        </div>

        <div class="pagination">
          <span id="users-page-info">Showing 0 of 0</span>
          <div class="toolbar-group">
            <button id="btn-prev-page" class="btn btn-xs" type="button">Previous</button>
            <button id="btn-next-page" class="btn btn-xs" type="button">Next</button>
          </div>
        </div>
      </section>

      <section id="user-detail-section" class="section-card hidden" aria-label="Selected user details">
        <div class="detail-header">
          <div>
            <h2 id="detail-title" style="margin: 0; font-size: 1.2rem;">User Details</h2>
            <div id="detail-subtitle" class="sub"></div>
          </div>
          <div class="toolbar-group">
            <button id="btn-detail-refresh" class="btn btn-xs" type="button">Refresh</button>
            <button id="btn-detail-close" class="btn btn-xs" type="button">Close</button>
          </div>
        </div>

        <div id="detail-status" class="status-banner" role="status"></div>

        <div class="detail-grid">
          <div class="detail-box">
            <h3>Account Info</h3>
            <dl id="detail-kv" class="kv-list"></dl>
            <div id="detail-email-actions" class="form-row" style="margin-top: 0.7rem;"></div>
          </div>

          <div class="detail-box">
            <h3>Account Recovery — Set Password</h3>
            <p class="sub" style="margin: 0 0 0.6rem 0;">
              Set a temporary password so the user can sign back into their account.
            </p>
            <form id="admin-password-form" class="form-stack">
              <div class="form-row">
                <input
                  id="admin-new-password"
                  type="text"
                  minlength="6"
                  maxlength="128"
                  placeholder="New password (min 6 chars)"
                  autocomplete="off"
                  required
                />
                <button id="btn-gen-password" class="btn btn-xs" type="button">Generate</button>
                <button id="btn-copy-password" class="btn btn-xs" type="button">Copy</button>
              </div>
              <label class="checkbox-row">
                <input id="admin-revoke-on-pw" type="checkbox" />
                <span>Also revoke existing sessions &amp; disconnect active sockets</span>
              </label>
              <div>
                <button type="submit" class="btn btn-primary btn-xs">Set Password</button>
              </div>
            </form>
          </div>

          <div class="detail-box">
            <h3>Moderation &amp; Role</h3>
            <div class="form-stack">
              <form id="admin-alias-form" class="form-row">
                <input id="admin-alias-input" type="text" minlength="2" maxlength="50" placeholder="Display name" required />
                <button type="submit" class="btn btn-xs">Update Alias</button>
              </form>
              <form id="admin-role-form" class="form-row">
                <select id="admin-role-select" aria-label="Access level">
                  <option value="user">user</option>
                  <option value="admin">admin</option>
                </select>
                <button type="submit" class="btn btn-xs">Update Role</button>
              </form>
              <form id="admin-ban-form" class="form-stack" style="margin-top: 0.25rem; padding-top: 0.65rem; border-top: 1px solid var(--border);">
                <input id="admin-ban-reason" type="text" maxlength="500" placeholder="Suspension reason (optional)" />
                <div class="form-row">
                  <button id="btn-toggle-ban" type="submit" class="btn btn-warn btn-xs">Suspend Account</button>
                  <button id="btn-delete-user" type="button" class="btn btn-danger btn-xs">Delete User</button>
                </div>
              </form>
            </div>
          </div>
        </div>

        <div class="detail-grid">
          <div class="detail-box">
            <div class="toolbar" style="margin-bottom: 0.55rem;">
              <h3 style="margin: 0;">Active Sessions &amp; Live Presence</h3>
              <button id="btn-revoke-all-sessions" class="btn btn-warn btn-xs" type="button">Force Sign-Out All</button>
            </div>
            <div id="detail-online-rooms" class="sub" style="margin-bottom: 0.6rem;"></div>
            <ul id="detail-sessions-list" class="session-list"></ul>
          </div>

          <div class="detail-box">
            <h3>Recent Rooms Created</h3>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>Room</th>
                    <th>Origin</th>
                    <th>Mode</th>
                    <th>Updated</th>
                  </tr>
                </thead>
                <tbody id="detail-rooms-body">
                  <tr><td colspan="5" class="empty-row">No rooms created.</td></tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>
    </main>

    <script>
      (function () {
        const state = {
          search: '',
          filter: 'all',
          sort: 'active',
          dir: 'desc',
          page: 1,
          pageSize: 50,
          totalMatching: 0,
          selectedUserId: null,
          selectedDetail: null,
        };

        let searchTimer = null;

        function esc(value) {
          return String(value == null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
        }

        function formatRelativeTime(iso) {
          if (!iso) return '-';
          const d = new Date(iso);
          if (Number.isNaN(d.getTime())) return '-';
          const diffSec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
          if (diffSec < 60) return 'just now';
          if (diffSec < 3600) return Math.floor(diffSec / 60) + 'm ago';
          if (diffSec < 86400) return Math.floor(diffSec / 3600) + 'h ago';
          return Math.floor(diffSec / 86400) + 'd ago';
        }

        function setStatus(id, msg, isError) {
          const el = document.getElementById(id);
          if (!el) return;
          el.textContent = msg || '';
          el.className = 'status-banner' + (msg ? (isError ? ' err' : ' ok') : '');
        }

        function updateSortHeaders() {
          document.querySelectorAll('th.sortable').forEach((th) => {
            const key = th.getAttribute('data-sort');
            const base = th.textContent.replace(/ [▲▼]$/, '');
            if (key === state.sort) {
              th.textContent = base + (state.dir === 'asc' ? ' ▲' : ' ▼');
            } else {
              th.textContent = base;
            }
          });
        }

        function renderBadges(u) {
          const parts = [];
          if (u.onlineConnections > 0) {
            parts.push('<span class="badge badge-online">Online (' + u.onlineConnections + ')</span>');
          }
          if (u.accessLevel === 'admin') {
            parts.push('<span class="badge badge-admin">Admin</span>');
          }
          if (u.isGuest) {
            parts.push('<span class="badge badge-guest">Guest</span>');
          }
          if (u.bannedAt) {
            parts.push('<span class="badge badge-banned">Suspended</span>');
          }
          return parts.length ? '<span class="badges-row">' + parts.join('') + '</span>' : '';
        }

        function renderEmailCell(u) {
          if (u.email) {
            return esc(u.email) + ' <span class="badge badge-verified">Verified</span>';
          }
          if (u.verificationEmail) {
            return esc(u.verificationEmail) + ' <span class="badge badge-pending">Pending</span>';
          }
          return '<span class="muted">None</span>';
        }

        async function loadUsers() {
          const params = new URLSearchParams({
            search: state.search,
            filter: state.filter,
            sort: state.sort,
            dir: state.dir,
            page: String(state.page),
            pageSize: String(state.pageSize),
          });
          try {
            const res = await fetch('/api/admin/users?' + params.toString());
            if (!res.ok) {
              const err = await res.json().catch(() => ({}));
              setStatus('users-status', err.message || 'Failed to load users (' + res.status + ')', true);
              return;
            }
            const data = await res.json();
            state.totalMatching = data.totalMatching || 0;
            const s = data.summary || {};

            document.getElementById('stat-total-users').textContent = String(s.totalUsers || 0);
            document.getElementById('stat-account-split').textContent =
              (s.fullUsers || 0) + ' full · ' + (s.guestUsers || 0) + ' guests';
            document.getElementById('stat-online-users').textContent = String(s.onlineUsers || 0);
            document.getElementById('stat-active-24h').textContent = (s.active24h || 0) + ' active in 24h';
            document.getElementById('stat-verified-users').textContent = String(s.verifiedUsers || 0);
            document.getElementById('stat-admin-users').textContent = String(s.adminUsers || 0);
            document.getElementById('stat-banned-users').textContent = String(s.bannedUsers || 0);
            document.getElementById('users-subtitle').textContent =
              (s.totalUsers || 0) + ' registered accounts · ' + (s.onlineUsers || 0) + ' currently connected';

            const tbody = document.getElementById('users-table-body');
            if (!data.users || data.users.length === 0) {
              tbody.innerHTML = '<tr><td colspan="8" class="empty-row">No matching users found.</td></tr>';
            } else {
              tbody.innerHTML = data.users.map((u) => {
                const selected = u.id === state.selectedUserId ? ' selected' : '';
                return (
                  '<tr class="user-row' + selected + '" data-user-id="' + u.id + '">' +
                    '<td class="num mono">' + u.id + '</td>' +
                    '<td><strong>' + esc(u.alias) + '</strong> <span class="muted mono">@' + esc(u.username) + '</span>' + renderBadges(u) + '</td>' +
                    '<td>' + renderEmailCell(u) + '</td>' +
                    '<td class="num">' + u.sessionCount + '</td>' +
                    '<td class="num">' + u.roomsCreated + '</td>' +
                    '<td class="mono muted">' + esc(u.createdIp) + '</td>' +
                    '<td title="' + esc(u.activeAt) + '">' + formatRelativeTime(u.activeAt) + '</td>' +
                    '<td title="' + esc(u.createdAt) + '">' + formatRelativeTime(u.createdAt) + '</td>' +
                  '</tr>'
                );
              }).join('');
            }

            const totalPages = Math.max(1, Math.ceil(state.totalMatching / state.pageSize));
            const startIdx = state.totalMatching === 0 ? 0 : (state.page - 1) * state.pageSize + 1;
            const endIdx = Math.min(state.totalMatching, state.page * state.pageSize);
            document.getElementById('users-page-info').textContent =
              'Showing ' + startIdx + '–' + endIdx + ' of ' + state.totalMatching + ' (Page ' + state.page + ' of ' + totalPages + ')';
            document.getElementById('btn-prev-page').disabled = state.page <= 1;
            document.getElementById('btn-next-page').disabled = state.page >= totalPages;
            updateSortHeaders();
          } catch (err) {
            setStatus('users-status', 'Network error loading users: ' + err, true);
          }
        }

        async function loadUserDetail(userId) {
          state.selectedUserId = userId;
          document.querySelectorAll('tr.user-row').forEach((tr) => {
            tr.classList.toggle('selected', Number(tr.getAttribute('data-user-id')) === userId);
          });
          const section = document.getElementById('user-detail-section');
          section.classList.remove('hidden');
          setStatus('detail-status', '', false);

          try {
            const res = await fetch('/api/admin/users/' + userId);
            if (!res.ok) {
              const err = await res.json().catch(() => ({}));
              setStatus('detail-status', err.message || 'Failed to load user details', true);
              return;
            }
            const detail = await res.json();
            state.selectedDetail = detail;
            renderUserDetail(detail);
          } catch (err) {
            setStatus('detail-status', 'Network error loading user details: ' + err, true);
          }
        }

        function renderUserDetail(detail) {
          const u = detail.user;
          document.getElementById('detail-title').innerHTML =
            esc(u.alias) + ' <span class="muted mono">@' + esc(u.username) + '</span>' + renderBadges(u);
          document.getElementById('detail-subtitle').textContent =
            'User #' + u.id + ' · Last active ' + formatRelativeTime(u.activeAt) + ' · Created ' + new Date(u.createdAt).toLocaleString();

          const kv = document.getElementById('detail-kv');
          kv.innerHTML =
            '<dt>Account Type</dt><dd>' + (u.isGuest ? 'Guest (no password set)' : 'Full Account') + '</dd>' +
            '<dt>Email</dt><dd>' + renderEmailCell(u) + '</dd>' +
            '<dt>Created IP</dt><dd class="mono">' + esc(u.createdIp) + '</dd>' +
            '<dt>Signing Keys</dt><dd>' + detail.activeKeyCount + ' active' + (detail.retiredKeyCount ? ' · ' + detail.retiredKeyCount + ' retired' : '') + ' · ' + detail.revokedKeyCount + ' revoked</dd>' +
            '<dt>Friends</dt><dd>' + detail.friendsCount + '</dd>' +
            '<dt>Rooms Created</dt><dd>' + u.roomsCreated + '</dd>' +
            (u.bannedAt
              ? '<dt>Suspended At</dt><dd>' + esc(new Date(u.bannedAt).toLocaleString()) + (u.banReason ? ' (' + esc(u.banReason) + ')' : '') + '</dd>'
              : '');

          const emailActions = document.getElementById('detail-email-actions');
          if (u.verificationEmail) {
            emailActions.innerHTML =
              '<button type="button" class="btn btn-green btn-xs" id="btn-mark-verified">Mark Email Verified</button>' +
              '<button type="button" class="btn btn-xs" id="btn-clear-pending-email">Clear Pending Email</button>';
            document.getElementById('btn-mark-verified').addEventListener('click', () => {
              void updateProfile({ verifyEmail: true });
            });
            document.getElementById('btn-clear-pending-email').addEventListener('click', () => {
              void updateProfile({ clearPendingEmail: true });
            });
          } else {
            emailActions.innerHTML = '';
          }

          document.getElementById('admin-alias-input').value = u.alias;
          document.getElementById('admin-role-select').value = u.accessLevel;
          document.getElementById('admin-ban-reason').value = u.banReason || '';
          const banBtn = document.getElementById('btn-toggle-ban');
          if (u.bannedAt) {
            banBtn.textContent = 'Lift Suspension';
            banBtn.className = 'btn btn-green btn-xs';
          } else {
            banBtn.textContent = 'Suspend Account';
            banBtn.className = 'btn btn-warn btn-xs';
          }

          const onlineRoomsEl = document.getElementById('detail-online-rooms');
          if (u.onlineConnections > 0) {
            const roomBadges = (u.onlineRooms || []).map((r) =>
              '<span class="badge badge-online">Room #' + r.roomId + ' (' + esc(r.baseUrl) + ')' + (r.isBroadcaster ? ' ★' : '') + '</span>'
            ).join(' ');
            onlineRoomsEl.innerHTML =
              '<strong>' + u.onlineConnections + ' live WS connection(s)</strong> ' + (roomBadges || '(not in a room)');
          } else {
            onlineRoomsEl.textContent = 'Not currently connected to signaling WebSocket.';
          }

          const sessionsList = document.getElementById('detail-sessions-list');
          if (!detail.sessions || detail.sessions.length === 0) {
            sessionsList.innerHTML = '<li class="muted" style="font-size: 0.84rem;">No active sessions.</li>';
          } else {
            sessionsList.innerHTML = detail.sessions.map((s) => {
              const title = s.url ? 'App: ' + esc(s.url) : 'Lobby First-Party Session';
              const scopes = s.scopes && s.scopes.length ? ' [' + esc(s.scopes.join(', ')) + ']' : '';
              return (
                '<li class="session-row">' +
                  '<div>' +
                    '<div><strong>' + title + '</strong><span class="muted">' + scopes + '</span></div>' +
                    '<div class="muted mono">IP ' + esc(s.active_ip_address) + ' · active ' + formatRelativeTime(s.updated_at) + '</div>' +
                  '</div>' +
                  '<button type="button" class="btn btn-xs btn-danger" data-revoke-session="' + s.id + '">Revoke</button>' +
                '</li>'
              );
            }).join('');
            sessionsList.querySelectorAll('[data-revoke-session]').forEach((btn) => {
              btn.addEventListener('click', () => {
                const sid = Number(btn.getAttribute('data-revoke-session'));
                void revokeSessions(sid);
              });
            });
          }

          const roomsBody = document.getElementById('detail-rooms-body');
          if (!detail.recentRooms || detail.recentRooms.length === 0) {
            roomsBody.innerHTML = '<tr><td colspan="5" class="empty-row">No rooms created.</td></tr>';
          } else {
            roomsBody.innerHTML = detail.recentRooms.map((r) =>
              '<tr>' +
                '<td class="mono">' + r.id + '</td>' +
                '<td>' + esc(r.name) + (r.closedAt ? ' <span class="badge badge-guest">Closed</span>' : '') + '</td>' +
                '<td class="mono muted">' + esc(r.baseUrl) + '</td>' +
                '<td>' + esc(r.persistenceMode) + ' / ' + esc(r.visibility) + '</td>' +
                '<td title="' + esc(r.updatedAt) + '">' + formatRelativeTime(r.updatedAt) + '</td>' +
              '</tr>'
            ).join('');
          }
        }

        async function updateProfile(payload) {
          if (!state.selectedUserId) return;
          const res = await fetch('/api/admin/users/' + state.selectedUserId + '/profile', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const body = await res.json().catch(() => ({}));
          setStatus('detail-status', body.message || (res.ok ? 'Updated.' : 'Update failed'), !res.ok);
          if (res.ok) {
            await Promise.all([loadUsers(), loadUserDetail(state.selectedUserId)]);
          }
        }

        async function revokeSessions(sessionId) {
          if (!state.selectedUserId) return;
          const res = await fetch('/api/admin/users/' + state.selectedUserId + '/revoke-sessions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(sessionId ? { sessionId } : {}),
          });
          const body = await res.json().catch(() => ({}));
          setStatus('detail-status', body.message || (res.ok ? 'Revoked.' : 'Failed'), !res.ok);
          if (res.ok) {
            await Promise.all([loadUsers(), loadUserDetail(state.selectedUserId)]);
          }
        }

        function generateRandomPassword() {
          const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*';
          const arr = new Uint32Array(14);
          crypto.getRandomValues(arr);
          let out = '';
          for (let i = 0; i < arr.length; i++) {
            out += chars[arr[i] % chars.length];
          }
          return out;
        }

        document.getElementById('users-search').addEventListener('input', (e) => {
          state.search = e.target.value;
          state.page = 1;
          clearTimeout(searchTimer);
          searchTimer = setTimeout(() => { void loadUsers(); }, 200);
        });
        document.getElementById('users-filter').addEventListener('change', (e) => {
          state.filter = e.target.value;
          state.page = 1;
          void loadUsers();
        });
        document.getElementById('users-page-size').addEventListener('change', (e) => {
          state.pageSize = Number(e.target.value) || 50;
          state.page = 1;
          void loadUsers();
        });
        document.getElementById('btn-refresh-users').addEventListener('click', () => {
          void loadUsers();
          if (state.selectedUserId) void loadUserDetail(state.selectedUserId);
        });
        document.getElementById('btn-prev-page').addEventListener('click', () => {
          if (state.page > 1) {
            state.page -= 1;
            void loadUsers();
          }
        });
        document.getElementById('btn-next-page').addEventListener('click', () => {
          state.page += 1;
          void loadUsers();
        });

        document.querySelectorAll('th.sortable').forEach((th) => {
          th.addEventListener('click', () => {
            const key = th.getAttribute('data-sort');
            if (state.sort === key) {
              state.dir = state.dir === 'asc' ? 'desc' : 'asc';
            } else {
              state.sort = key;
              state.dir = key === 'username' ? 'asc' : 'desc';
            }
            state.page = 1;
            void loadUsers();
          });
        });

        document.getElementById('users-table-body').addEventListener('click', (e) => {
          const row = e.target.closest('tr.user-row');
          if (!row) return;
          const id = Number(row.getAttribute('data-user-id'));
          if (id) void loadUserDetail(id);
        });

        document.getElementById('btn-detail-close').addEventListener('click', () => {
          state.selectedUserId = null;
          state.selectedDetail = null;
          document.getElementById('user-detail-section').classList.add('hidden');
          document.querySelectorAll('tr.user-row.selected').forEach((tr) => tr.classList.remove('selected'));
        });
        document.getElementById('btn-detail-refresh').addEventListener('click', () => {
          if (state.selectedUserId) void loadUserDetail(state.selectedUserId);
        });

        document.getElementById('btn-gen-password').addEventListener('click', () => {
          document.getElementById('admin-new-password').value = generateRandomPassword();
        });
        document.getElementById('btn-copy-password').addEventListener('click', async () => {
          const pw = document.getElementById('admin-new-password').value;
          if (!pw) return;
          try {
            await navigator.clipboard.writeText(pw);
            setStatus('detail-status', 'Password copied to clipboard.', false);
          } catch {
            setStatus('detail-status', 'Could not copy to clipboard.', true);
          }
        });

        document.getElementById('admin-password-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          if (!state.selectedUserId) return;
          const password = document.getElementById('admin-new-password').value;
          const revokeSessionsFlag = document.getElementById('admin-revoke-on-pw').checked;
          if (!window.confirm('Set a new password for user #' + state.selectedUserId + '?')) return;
          const res = await fetch('/api/admin/users/' + state.selectedUserId + '/password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password, revokeSessions: revokeSessionsFlag }),
          });
          const body = await res.json().catch(() => ({}));
          setStatus('detail-status', body.message || (res.ok ? 'Password updated.' : 'Failed'), !res.ok);
          if (res.ok) {
            await Promise.all([loadUsers(), loadUserDetail(state.selectedUserId)]);
          }
        });

        document.getElementById('admin-alias-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          const alias = document.getElementById('admin-alias-input').value.trim();
          await updateProfile({ alias });
        });

        document.getElementById('admin-role-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          if (!state.selectedUserId) return;
          const accessLevel = document.getElementById('admin-role-select').value;
          if (!window.confirm('Change access level for user #' + state.selectedUserId + ' to "' + accessLevel + '"?')) return;
          const res = await fetch('/api/admin/users/' + state.selectedUserId + '/access-level', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ accessLevel }),
          });
          const body = await res.json().catch(() => ({}));
          setStatus('detail-status', body.message || (res.ok ? 'Role updated.' : 'Failed'), !res.ok);
          if (res.ok) {
            await Promise.all([loadUsers(), loadUserDetail(state.selectedUserId)]);
          }
        });

        document.getElementById('admin-ban-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          if (!state.selectedUserId || !state.selectedDetail) return;
          const isCurrentlyBanned = Boolean(state.selectedDetail.user.bannedAt);
          const nextBanned = !isCurrentlyBanned;
          const reason = document.getElementById('admin-ban-reason').value.trim();
          const actionLabel = nextBanned
            ? 'Suspend user #' + state.selectedUserId + ' (revokes sessions and kicks active connections)?'
            : 'Lift suspension for user #' + state.selectedUserId + '?';
          if (!window.confirm(actionLabel)) return;
          const res = await fetch('/api/admin/users/' + state.selectedUserId + '/ban', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ banned: nextBanned, reason }),
          });
          const body = await res.json().catch(() => ({}));
          setStatus('detail-status', body.message || (res.ok ? 'Updated.' : 'Failed'), !res.ok);
          if (res.ok) {
            await Promise.all([loadUsers(), loadUserDetail(state.selectedUserId)]);
          }
        });

        document.getElementById('btn-revoke-all-sessions').addEventListener('click', () => {
          if (!state.selectedUserId) return;
          if (!window.confirm('Force sign-out all sessions and disconnect live sockets for user #' + state.selectedUserId + '?')) return;
          void revokeSessions(undefined);
        });

        document.getElementById('btn-delete-user').addEventListener('click', async () => {
          if (!state.selectedUserId) return;
          const targetId = state.selectedUserId;
          if (!window.confirm('Permanently delete user #' + targetId + '?')) return;
          let res = await fetch('/api/admin/users/' + targetId, { method: 'DELETE' });
          let body = await res.json().catch(() => ({}));
          if (res.status === 409) {
            if (!window.confirm((body.message || 'User has room history.') + '\\n\\nForce delete user and remove owned rooms/memberships?')) {
              setStatus('detail-status', body.message || 'Delete cancelled.', true);
              return;
            }
            res = await fetch('/api/admin/users/' + targetId + '?force=true', { method: 'DELETE' });
            body = await res.json().catch(() => ({}));
          }
          if (!res.ok) {
            setStatus('detail-status', body.message || 'Delete failed.', true);
            return;
          }
          state.selectedUserId = null;
          state.selectedDetail = null;
          document.getElementById('user-detail-section').classList.add('hidden');
          setStatus('users-status', body.message || 'User deleted.', false);
          await loadUsers();
        });

        void loadUsers();
      })();
    </script>
  </body>
</html>
`;
}
