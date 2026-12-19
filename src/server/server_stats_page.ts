export function renderServerStatsPage(): string {
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Lobby Admin Server Stats</title>
    <style>
      :root {
        --bg: #0d1117;
        --card: #161b22;
        --border: #30363d;
        --text: #c9d1d9;
        --heading: #ffffff;
        --muted: #8b949e;
        --green: #238636;
        --green-bright: #3fb950;
        --blue: #58a6ff;
        --purple: #bc8cff;
        --amber: #d29922;
        --red: #f85149;
      }
      @media (prefers-color-scheme: light) {
        :root {
          --bg: #ffffff;
          --card: #f6f8fa;
          --border: #d0d7de;
          --text: #24292f;
          --heading: #1f2328;
          --muted: #656d76;
          --green: #1a7f37;
          --green-bright: #1a7f37;
          --blue: #0969da;
          --purple: #8250df;
          --amber: #9a6700;
          --red: #cf222e;
        }
      }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        background: var(--bg);
        color: var(--text);
        padding: 2rem 1.25rem;
      }
      main {
        max-width: 1180px;
        margin: 0 auto;
      }
      header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        flex-wrap: wrap;
        gap: 1rem;
        margin-bottom: 1.25rem;
      }
      h1 {
        margin: 0;
        font-size: 1.75rem;
        color: var(--heading);
      }
      .header-right {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        flex-wrap: wrap;
      }
      .status-pill {
        display: inline-flex;
        align-items: center;
        gap: 0.5rem;
        padding: 0.35rem 0.75rem;
        border-radius: 999px;
        border: 1px solid var(--border);
        background: var(--card);
        font-size: 0.875rem;
        font-weight: 600;
      }
      .dot {
        width: 10px;
        height: 10px;
        border-radius: 50%;
        background: var(--amber);
      }
      .dot.live { background: var(--green-bright); }
      .dot.offline { background: var(--red); }
      .grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
        gap: 1rem;
      }
      .card {
        background: var(--card);
        border: 1px solid var(--border);
        border-radius: 12px;
        padding: 1.25rem;
      }
      .label {
        font-size: 0.82rem;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--muted);
        margin-bottom: 0.4rem;
      }
      .value {
        font-size: 1.85rem;
        font-weight: 700;
        color: var(--heading);
        font-variant-numeric: tabular-nums;
      }
      .sub {
        margin-top: 0.35rem;
        font-size: 0.85rem;
        color: var(--muted);
        font-variant-numeric: tabular-nums;
      }
      .charts {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
        gap: 1rem;
        margin-top: 1.25rem;
      }
      svg.spark {
        width: 100%;
        height: 120px;
        display: block;
        margin-top: 0.75rem;
        background: var(--bg);
        border: 1px solid var(--border);
        border-radius: 8px;
      }
      .legend {
        display: flex;
        flex-wrap: wrap;
        gap: 1rem;
        font-size: 0.82rem;
        color: var(--muted);
        margin-top: 0.5rem;
      }
      .legend span {
        display: inline-flex;
        align-items: center;
        gap: 0.35rem;
      }
      .swatch {
        width: 10px;
        height: 10px;
        border-radius: 2px;
      }
      .section-card {
        margin-top: 1.25rem;
      }
      .table-wrap {
        overflow-x: auto;
      }
      .section-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        flex-wrap: wrap;
        gap: 0.75rem;
        margin-bottom: 0.75rem;
      }
      .table-controls {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        flex-wrap: wrap;
      }
      .col-picker {
        position: relative;
      }
      .col-picker-btn {
        background: var(--bg);
        color: var(--text);
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 0.35rem 0.7rem;
        font-size: 0.82rem;
        font-weight: 600;
        cursor: pointer;
      }
      .col-picker-btn:hover {
        color: var(--heading);
        border-color: var(--blue);
      }
      .col-picker-menu {
        position: absolute;
        right: 0;
        top: calc(100% + 6px);
        z-index: 20;
        min-width: 220px;
        background: var(--card);
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 0.55rem 0.65rem;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
      }
      .col-picker-menu[hidden] {
        display: none;
      }
      .col-picker-list {
        display: grid;
        gap: 0.35rem;
        margin-bottom: 0.5rem;
      }
      .col-picker-item {
        display: flex;
        align-items: center;
        gap: 0.45rem;
        font-size: 0.84rem;
        color: var(--text);
        cursor: pointer;
        user-select: none;
      }
      .col-picker-footer {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding-top: 0.45rem;
        border-top: 1px solid var(--border);
      }
      .col-reset-btn {
        background: transparent;
        border: none;
        color: var(--blue);
        font-size: 0.8rem;
        font-weight: 600;
        cursor: pointer;
        padding: 0;
      }
      .col-reset-btn:hover {
        text-decoration: underline;
      }
      table {
        width: 100%;
        border-collapse: collapse;
        font-size: 0.88rem;
        font-variant-numeric: tabular-nums;
      }
      th, td {
        padding: 0.55rem 0.65rem;
        text-align: right;
        border-bottom: 1px solid var(--border);
        white-space: nowrap;
      }
      th.col-left, td.col-left {
        text-align: left;
      }
      th {
        color: var(--muted);
        font-weight: 600;
        font-size: 0.78rem;
        text-transform: uppercase;
        letter-spacing: 0.03em;
      }
      th.sortable {
        cursor: pointer;
        user-select: none;
      }
      th.sortable:hover {
        color: var(--heading);
      }
      th.sort-active {
        color: var(--heading);
      }
      .sort-ind {
        display: inline-block;
        margin-left: 0.3rem;
        font-size: 0.7rem;
        opacity: 0.85;
      }
      .badge {
        display: inline-block;
        padding: 0.15rem 0.5rem;
        border-radius: 999px;
        font-size: 0.75rem;
        font-weight: 600;
        border: 1px solid var(--border);
      }
      .badge-denied { color: var(--red); border-color: var(--red); }
      .badge-p2p_only { color: var(--green-bright); border-color: var(--green-bright); }
      .badge-relayed { color: var(--amber); border-color: var(--amber); }
      .badge-persisted { color: var(--blue); border-color: var(--blue); }
      .policy-btn {
        background: transparent;
        cursor: pointer;
        font-family: inherit;
        transition: background 0.12s ease, opacity 0.12s ease;
      }
      .policy-btn:hover {
        background: rgba(127, 127, 127, 0.14);
      }
      .policy-btn:disabled {
        opacity: 0.55;
        cursor: wait;
      }
      .policy-btn.is-default {
        border-style: dashed;
      }
      .policy-menu {
        position: fixed;
        z-index: 50;
        min-width: 190px;
        background: var(--card);
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 0.35rem;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.4);
      }
      .policy-menu[hidden] {
        display: none;
      }
      .policy-menu-header {
        font-size: 0.72rem;
        color: var(--muted);
        padding: 0.25rem 0.45rem 0.35rem;
        border-bottom: 1px solid var(--border);
        margin-bottom: 0.25rem;
        max-width: 240px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .policy-option {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.6rem;
        width: 100%;
        background: transparent;
        border: none;
        border-radius: 6px;
        padding: 0.42rem 0.55rem;
        color: var(--text);
        font-size: 0.84rem;
        font-family: inherit;
        text-align: left;
        cursor: pointer;
      }
      .policy-option:hover {
        background: rgba(88, 166, 255, 0.12);
        color: var(--heading);
      }
      .policy-option.selected {
        font-weight: 700;
        color: var(--heading);
      }
      .policy-divider {
        height: 1px;
        background: var(--border);
        margin: 0.25rem 0.2rem;
      }
      .policy-error {
        margin-bottom: 0.75rem;
        padding: 0.55rem 0.85rem;
        border-radius: 8px;
        border: 1px solid var(--red);
        color: var(--red);
        font-size: 0.85rem;
      }
      .policy-error[hidden] {
        display: none;
      }
      .drop-data-btn {
        margin-left: 0.45rem;
        padding: 0.1rem 0.45rem;
        border-radius: 5px;
        border: 1px solid var(--red);
        background: transparent;
        color: var(--red);
        font-size: 0.72rem;
        font-weight: 600;
        font-family: inherit;
        cursor: pointer;
        vertical-align: middle;
      }
      .drop-data-btn:hover {
        background: rgba(248, 81, 73, 0.15);
      }
      .drop-data-btn:disabled {
        opacity: 0.5;
        cursor: wait;
      }
      .origin-cell {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 0.84rem;
        color: var(--heading);
      }
      .nav-link {
        color: var(--blue);
        text-decoration: none;
        font-size: 0.875rem;
        font-weight: 600;
      }
      .nav-link:hover { text-decoration: underline; }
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
          <h1>Lobby Admin Server Stats</h1>
          <div class="sub" id="uptime-label">Connecting to admin stream...</div>
        </div>
        <div class="header-right">
          <a class="nav-link" href="/stats">Public /stats</a>
          <div class="status-pill">
            <span>Default Policy:</span>
            <span id="default-policy-badge" class="badge badge-relayed">relayed</span>
          </div>
          <div class="status-pill">
            <span id="status-dot" class="dot"></span>
            <span id="status-text">Connecting...</span>
          </div>
        </div>
      </header>

      <section class="grid">
        <div class="card">
          <div class="label">Active Games</div>
          <div class="value" id="active-games">0</div>
          <div class="sub" id="active-players-sub">0 active players · 0 WS</div>
        </div>
        <div class="card">
          <div class="label">Server Messages</div>
          <div class="value" id="server-msg-rate">0 /s</div>
          <div class="sub" id="server-msg-total">0 total</div>
        </div>
        <div class="card">
          <div class="label">Server Bandwidth</div>
          <div class="value" id="server-bw-rate">0 B/s</div>
          <div class="sub" id="server-bw-total">0 B total</div>
        </div>
        <div class="card">
          <div class="label">Server Relayed Traffic</div>
          <div class="value" id="relay-bw-rate">0 B/s</div>
          <div class="sub" id="relay-bw-total">0 B total · 0 msgs</div>
        </div>
        <div class="card">
          <div class="label">P2P Data Bandwidth</div>
          <div class="value" id="p2p-bw-rate">0 B/s</div>
          <div class="sub" id="p2p-bw-total">0 B total · 0 msgs</div>
        </div>
        <div class="card">
          <div class="label">P2P Media Bandwidth</div>
          <div class="value" id="media-bw-rate">0 B/s</div>
          <div class="sub" id="media-bw-total">0 B total (audio/video P2P)</div>
        </div>
        <div class="card">
          <div class="label">Stored Data</div>
          <div class="value" id="stored-bytes-total">0 B</div>
          <div class="sub" id="stored-events-total">0 events · 0 rooms</div>
        </div>
      </section>

      <section class="charts">
        <div class="card">
          <div class="label">Messages / Second (last 30m, 30s buckets)</div>
          <svg id="msg-chart" class="spark"></svg>
          <div class="legend">
            <span><i class="swatch" style="background: var(--blue)"></i>Server</span>
            <span><i class="swatch" style="background: var(--amber)"></i>Server Relay</span>
            <span><i class="swatch" style="background: var(--green-bright)"></i>P2P Data</span>
          </div>
        </div>
        <div class="card">
          <div class="label">Bandwidth / Second (last 30m, 30s buckets)</div>
          <svg id="bw-chart" class="spark"></svg>
          <div class="legend">
            <span><i class="swatch" style="background: var(--blue)"></i>Server</span>
            <span><i class="swatch" style="background: var(--amber)"></i>Server Relay</span>
            <span><i class="swatch" style="background: var(--green-bright)"></i>P2P Data</span>
            <span><i class="swatch" style="background: var(--purple)"></i>P2P Media</span>
          </div>
        </div>
      </section>

      <section class="card section-card">
        <div class="section-header">
          <div>
            <div class="label" style="margin: 0;">Per-Origin (base_url) Traffic, Storage &amp; Policy</div>
            <div class="sub" style="margin: 0.2rem 0 0;">Click any column header to sort &middot; click a policy badge to change it</div>
          </div>
          <div class="table-controls">
            <div class="col-picker" id="col-picker">
              <button type="button" class="col-picker-btn" id="col-picker-btn" aria-expanded="false" aria-controls="col-picker-menu">
                Columns &#9662;
              </button>
              <div class="col-picker-menu" id="col-picker-menu" hidden>
                <div class="col-picker-list" id="col-picker-list"></div>
                <div class="col-picker-footer">
                  <button type="button" class="col-reset-btn" id="col-reset-btn">Reset defaults</button>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div id="policy-error" class="policy-error" hidden></div>
        <div class="table-wrap">
          <table id="origin-table">
            <thead>
              <tr id="origin-thead-row"></tr>
            </thead>
            <tbody id="origin-tbody">
              <tr><td colspan="8" class="empty-row">Loading per-origin stats...</td></tr>
            </tbody>
          </table>
        </div>
      </section>
      <div id="policy-menu" class="policy-menu" role="menu" hidden></div>
    </main>

    <script>
      const MAX_POINTS = 60;
      const STORAGE_KEY_COLS = 'lobby-serverstats:columns:v1';
      const STORAGE_KEY_SORT = 'lobby-serverstats:sort:v1';
      let liveHistory = [];
      let liveBucketMs = 30000;
      let latestOriginRows = [];
      let currentDefaultApproval = 'relayed';
      let pendingPolicyOrigins = new Set();
      let pendingPurgeOrigins = new Set();
      let openPolicyOrigin = null;

      function formatBytes(bytes) {
        if (!Number.isFinite(bytes) || bytes < 1024) return Math.round(bytes || 0) + ' B';
        const units = ['KB', 'MB', 'GB', 'TB'];
        let val = bytes / 1024;
        let idx = 0;
        while (val >= 1024 && idx < units.length - 1) {
          val /= 1024;
          idx++;
        }
        return val.toFixed(val >= 100 ? 0 : 1) + ' ' + units[idx];
      }

      function formatUptime(ms) {
        const sec = Math.floor((ms || 0) / 1000);
        const h = Math.floor(sec / 3600);
        const m = Math.floor((sec % 3600) / 60);
        const s = sec % 60;
        return 'Uptime: ' + h + 'h ' + m + 'm ' + s + 's';
      }

      function escapeHtml(str) {
        return String(str)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');
      }

      const ORIGIN_COLUMNS = [
        {
          id: 'baseUrl',
          label: 'Base URL',
          align: 'left',
          type: 'string',
          defaultVisible: true,
          value: (r) => r.baseUrl || '',
          render: (r) => '<span class="origin-cell">' + escapeHtml(r.baseUrl) + '</span>',
        },
        {
          id: 'approvalLevel',
          label: 'Policy',
          align: 'left',
          type: 'string',
          defaultVisible: true,
          value: (r) => (r.isDefaultPolicy ? 'default:' : '') + (r.approvalLevel || ''),
          render: (r) => {
            const p = escapeHtml(r.approvalLevel);
            const label = r.isDefaultPolicy ? 'default (' + p + ')' : p;
            const editable =
              (r.baseUrl || '').startsWith('http://') ||
              (r.baseUrl || '').startsWith('https://');
            if (!editable) {
              return '<span class="badge badge-' + p + '">' + label + '</span>';
            }
            const cls =
              'badge badge-' +
              p +
              ' policy-btn' +
              (r.isDefaultPolicy ? ' is-default' : '');
            const disabled = pendingPolicyOrigins.has(r.baseUrl) ? ' disabled' : '';
            return (
              '<button type="button" class="' +
              cls +
              '" data-policy-url="' +
              escapeHtml(r.baseUrl) +
              '" title="Click to change policy"' +
              disabled +
              '>' +
              label +
              ' &#9662;</button>'
            );
          },
        },
        {
          id: 'activePlayers',
          label: 'Active Players',
          align: 'right',
          type: 'number',
          defaultVisible: true,
          value: (r) => r.activePlayers || 0,
          render: (r) => (r.activePlayers || 0) + ' (' + (r.activeGames || 0) + 'g)',
        },
        {
          id: 'activeGames',
          label: 'Active Games',
          align: 'right',
          type: 'number',
          defaultVisible: false,
          value: (r) => r.activeGames || 0,
          render: (r) => String(r.activeGames || 0),
        },
        {
          id: 'relayBytesTotal',
          label: 'Server Relay',
          align: 'right',
          type: 'number',
          defaultVisible: true,
          value: (r) => r.relayBytesTotal || 0,
          render: (r) =>
            formatBytes(r.relayBytesPerSec) + '/s (' + formatBytes(r.relayBytesTotal) + ' · ' + (r.relayMessagesTotal || 0).toLocaleString() + 'm)',
        },
        {
          id: 'relayBytesPerSec',
          label: 'Relay Rate',
          align: 'right',
          type: 'number',
          defaultVisible: false,
          value: (r) => r.relayBytesPerSec || 0,
          render: (r) => formatBytes(r.relayBytesPerSec) + '/s',
        },
        {
          id: 'serverBytesTotal',
          label: 'Server Total',
          align: 'right',
          type: 'number',
          defaultVisible: true,
          value: (r) => r.serverBytesTotal || 0,
          render: (r) =>
            formatBytes(r.serverBytesPerSec) + '/s (' + formatBytes(r.serverBytesTotal) + ')',
        },
        {
          id: 'serverBytesPerSec',
          label: 'Server Rate',
          align: 'right',
          type: 'number',
          defaultVisible: false,
          value: (r) => r.serverBytesPerSec || 0,
          render: (r) => formatBytes(r.serverBytesPerSec) + '/s',
        },
        {
          id: 'p2pBytesTotal',
          label: 'P2P Data',
          align: 'right',
          type: 'number',
          defaultVisible: true,
          value: (r) => r.p2pBytesTotal || 0,
          render: (r) =>
            formatBytes(r.p2pBytesPerSec) + '/s (' + formatBytes(r.p2pBytesTotal) + ')',
        },
        {
          id: 'p2pBytesPerSec',
          label: 'P2P Rate',
          align: 'right',
          type: 'number',
          defaultVisible: false,
          value: (r) => r.p2pBytesPerSec || 0,
          render: (r) => formatBytes(r.p2pBytesPerSec) + '/s',
        },
        {
          id: 'mediaBytesTotal',
          label: 'P2P Media',
          align: 'right',
          type: 'number',
          defaultVisible: true,
          value: (r) => r.mediaBytesTotal || 0,
          render: (r) =>
            formatBytes(r.mediaBytesPerSec) + '/s (' + formatBytes(r.mediaBytesTotal) + ')',
        },
        {
          id: 'mediaBytesPerSec',
          label: 'Media Rate',
          align: 'right',
          type: 'number',
          defaultVisible: false,
          value: (r) => r.mediaBytesPerSec || 0,
          render: (r) => formatBytes(r.mediaBytesPerSec) + '/s',
        },
        {
          id: 'storedBytes',
          label: 'Stored Data',
          align: 'right',
          type: 'number',
          defaultVisible: true,
          value: (r) => r.storedBytes || 0,
          render: (r) => {
            const text =
              formatBytes(r.storedBytes || 0) +
              ' (' +
              (r.storedEvents || 0).toLocaleString() +
              ' ev)';
            const hasData = (r.storedBytes || 0) > 0 || (r.storedEvents || 0) > 0;
            const editable =
              (r.baseUrl || '').startsWith('http://') ||
              (r.baseUrl || '').startsWith('https://');
            if (!hasData || !editable) {
              return text;
            }
            const disabled = pendingPurgeOrigins.has(r.baseUrl) ? ' disabled' : '';
            return (
              text +
              '<button type="button" class="drop-data-btn" data-drop-url="' +
              escapeHtml(r.baseUrl) +
              '" title="Permanently delete stored events for this origin"' +
              disabled +
              '>Drop</button>'
            );
          },
        },
        {
          id: 'storedRooms',
          label: 'Stored Rooms',
          align: 'right',
          type: 'number',
          defaultVisible: false,
          value: (r) => r.storedRooms || 0,
          render: (r) => (r.storedRooms || 0).toLocaleString(),
        },
      ];

      function defaultVisibleSet() {
        return new Set(ORIGIN_COLUMNS.filter((c) => c.defaultVisible).map((c) => c.id));
      }

      function loadVisibleColumns() {
        try {
          const raw = localStorage.getItem(STORAGE_KEY_COLS);
          if (!raw) return defaultVisibleSet();
          const parsed = JSON.parse(raw);
          if (!Array.isArray(parsed)) return defaultVisibleSet();
          const validIds = new Set(ORIGIN_COLUMNS.map((c) => c.id));
          const filtered = parsed.filter((id) => validIds.has(id));
          return filtered.length > 0 ? new Set(filtered) : defaultVisibleSet();
        } catch {
          return defaultVisibleSet();
        }
      }

      function saveVisibleColumns() {
        try {
          localStorage.setItem(STORAGE_KEY_COLS, JSON.stringify(Array.from(visibleColumns)));
        } catch {
          // Ignore storage errors.
        }
      }

      function loadSortState() {
        try {
          const raw = localStorage.getItem(STORAGE_KEY_SORT);
          if (!raw) return { key: 'relayBytesTotal', dir: 'desc' };
          const parsed = JSON.parse(raw);
          const col = ORIGIN_COLUMNS.find((c) => c.id === parsed?.key);
          if (!col) return { key: 'relayBytesTotal', dir: 'desc' };
          return { key: col.id, dir: parsed.dir === 'asc' ? 'asc' : 'desc' };
        } catch {
          return { key: 'relayBytesTotal', dir: 'desc' };
        }
      }

      function saveSortState() {
        try {
          localStorage.setItem(STORAGE_KEY_SORT, JSON.stringify(sortState));
        } catch {
          // Ignore storage errors.
        }
      }

      let visibleColumns = loadVisibleColumns();
      let sortState = loadSortState();

      function getActiveColumns() {
        return ORIGIN_COLUMNS.filter((c) => visibleColumns.has(c.id));
      }

      function renderColumnPicker() {
        const list = document.getElementById('col-picker-list');
        if (!list) return;
        list.innerHTML = ORIGIN_COLUMNS.map((col) => {
          const checked = visibleColumns.has(col.id) ? ' checked' : '';
          return (
            '<label class="col-picker-item">' +
            '<input type="checkbox" data-col-id="' + col.id + '"' + checked + ' />' +
            '<span>' + escapeHtml(col.label) + '</span>' +
            '</label>'
          );
        }).join('');
        list.querySelectorAll('input[type="checkbox"]').forEach((input) => {
          input.addEventListener('change', () => {
            const id = input.getAttribute('data-col-id');
            if (!id) return;
            if (input.checked) {
              visibleColumns.add(id);
            } else if (visibleColumns.size > 1) {
              visibleColumns.delete(id);
            } else {
              input.checked = true;
              return;
            }
            saveVisibleColumns();
            renderOrigins(latestOriginRows);
          });
        });
      }

      function toggleSort(colId) {
        const col = ORIGIN_COLUMNS.find((c) => c.id === colId);
        if (!col) return;
        if (sortState.key === colId) {
          sortState.dir = sortState.dir === 'asc' ? 'desc' : 'asc';
        } else {
          sortState = { key: colId, dir: col.type === 'string' ? 'asc' : 'desc' };
        }
        saveSortState();
        renderOrigins(latestOriginRows);
      }

      function sortOriginRows(rows) {
        const col = ORIGIN_COLUMNS.find((c) => c.id === sortState.key) || ORIGIN_COLUMNS[0];
        const mul = sortState.dir === 'asc' ? 1 : -1;
        return [...rows].sort((a, b) => {
          const va = col.value(a);
          const vb = col.value(b);
          let cmp = 0;
          if (col.type === 'string') {
            cmp = String(va).localeCompare(String(vb));
          } else {
            cmp = Number(va) - Number(vb);
          }
          if (cmp !== 0) return cmp * mul;
          return String(a.baseUrl || '').localeCompare(String(b.baseUrl || ''));
        });
      }

      function renderSparkline(svgId, seriesList, maxSlots) {
        const svg = document.getElementById(svgId);
        if (!svg) return;
        const rect = svg.getBoundingClientRect();
        const w = Math.max(240, Math.round(rect.width || 420));
        const h = Math.max(80, Math.round(rect.height || 120));
        const pad = 8;
        svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
        const maxVal = Math.max(
          1,
          ...seriesList.flatMap((s) => s.values)
        );
        const slots = Math.max(2, maxSlots || 2);
        const pointX = (arr, i) =>
          arr.length <= 1
            ? w - pad
            : pad + (i / Math.max(1, slots - 1)) * (w - pad * 2);
        const pointY = (v) =>
          h - pad - (Math.max(0, v) / maxVal) * (h - pad * 2);
        const toPoints = (arr) =>
          arr.map((v, i) => pointX(arr, i).toFixed(1) + ',' + pointY(v).toFixed(1)).join(' ');
        const toDots = (arr, color) =>
          arr.length > 0 && arr.length <= 3
            ? arr
                .map(
                  (v, i) =>
                    '<circle cx="' +
                    pointX(arr, i).toFixed(1) +
                    '" cy="' +
                    pointY(v).toFixed(1) +
                    '" r="3.5" fill="' +
                    color +
                    '" />'
                )
                .join('')
            : '';
        const lines = seriesList
          .map(
            (s) =>
              '<polyline fill="none" stroke="' +
              s.color +
              '" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="' +
              toPoints(s.values) +
              '" />'
          )
          .join('');
        const dots = seriesList.map((s) => toDots(s.values, s.color)).join('');
        svg.innerHTML = lines + dots;
      }

      function renderLiveCharts() {
        renderSparkline(
          'msg-chart',
          [
            { values: liveHistory.map((h) => h.serverMessagesPerSec), color: 'var(--blue)' },
            { values: liveHistory.map((h) => h.relayMessagesPerSec || 0), color: 'var(--amber)' },
            { values: liveHistory.map((h) => h.p2pMessagesPerSec), color: 'var(--green-bright)' },
          ],
          Math.max(2, liveHistory.length)
        );
        renderSparkline(
          'bw-chart',
          [
            { values: liveHistory.map((h) => h.serverBytesPerSec), color: 'var(--blue)' },
            { values: liveHistory.map((h) => h.relayBytesPerSec || 0), color: 'var(--amber)' },
            { values: liveHistory.map((h) => h.p2pBytesPerSec), color: 'var(--green-bright)' },
            { values: liveHistory.map((h) => h.mediaBytesPerSec || 0), color: 'var(--purple)' },
          ],
          Math.max(2, liveHistory.length)
        );
      }

      function renderOrigins(rows) {
        latestOriginRows = Array.isArray(rows) ? rows : [];
        const cols = getActiveColumns();
        const theadRow = document.getElementById('origin-thead-row');
        const tbody = document.getElementById('origin-tbody');

        theadRow.innerHTML = cols
          .map((col) => {
            const isActive = sortState.key === col.id;
            const ariaSort = isActive
              ? sortState.dir === 'asc'
                ? 'ascending'
                : 'descending'
              : 'none';
            const ind = isActive ? (sortState.dir === 'asc' ? '&#9650;' : '&#9660;') : '';
            const classes = [
              'sortable',
              col.align === 'left' ? 'col-left' : '',
              isActive ? 'sort-active' : '',
            ]
              .filter(Boolean)
              .join(' ');
            return (
              '<th class="' + classes + '" data-sort-key="' + col.id + '" aria-sort="' + ariaSort + '" tabindex="0">' +
              escapeHtml(col.label) +
              (ind ? '<span class="sort-ind">' + ind + '</span>' : '') +
              '</th>'
            );
          })
          .join('');

        theadRow.querySelectorAll('th[data-sort-key]').forEach((th) => {
          const key = th.getAttribute('data-sort-key');
          th.addEventListener('click', () => toggleSort(key));
          th.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              toggleSort(key);
            }
          });
        });

        if (latestOriginRows.length === 0) {
          tbody.innerHTML =
            '<tr><td colspan="' +
            cols.length +
            '" class="empty-row">No origin traffic, storage, or policies recorded yet.</td></tr>';
          return;
        }

        const sorted = sortOriginRows(latestOriginRows);
        tbody.innerHTML = sorted
          .map((r) => {
            return (
              '<tr>' +
              cols
                .map((col) => {
                  const cls = col.align === 'left' ? ' class="col-left"' : '';
                  return '<td' + cls + '>' + col.render(r) + '</td>';
                })
                .join('') +
              '</tr>'
            );
          })
          .join('');

        tbody.querySelectorAll('button[data-policy-url]').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const baseUrl = btn.getAttribute('data-policy-url');
            if (!baseUrl) return;
            const row = latestOriginRows.find((r) => r.baseUrl === baseUrl);
            if (!row) return;
            openPolicyMenu(btn, row);
          });
        });

        tbody.querySelectorAll('button[data-drop-url]').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const baseUrl = btn.getAttribute('data-drop-url');
            if (!baseUrl) return;
            const row = latestOriginRows.find((r) => r.baseUrl === baseUrl);
            if (!row) return;
            const ok = window.confirm(
              'Permanently drop ' +
                formatBytes(row.storedBytes || 0) +
                ' (' +
                (row.storedEvents || 0).toLocaleString() +
                ' stored events) for ' +
                row.baseUrl +
                '?'
            );
            if (ok) {
              void purgeOriginData(row.baseUrl);
            }
          });
        });
      }

      async function purgeOriginData(baseUrl) {
        showPolicyError('');
        pendingPurgeOrigins.add(baseUrl);
        renderOrigins(latestOriginRows);
        try {
          const res = await fetch('/api/serverstats/purge-data', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ baseUrl }),
          });
          if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.message || 'Failed to drop stored data (' + res.status + ')');
          }
          const updated = await res.json();
          pendingPurgeOrigins.delete(baseUrl);
          renderStats(updated);
        } catch (err) {
          pendingPurgeOrigins.delete(baseUrl);
          renderOrigins(latestOriginRows);
          showPolicyError(err instanceof Error ? err.message : 'Failed to drop stored data');
        }
      }

      function closePolicyMenu() {
        const menu = document.getElementById('policy-menu');
        if (menu) {
          menu.hidden = true;
        }
        openPolicyOrigin = null;
      }

      function showPolicyError(message) {
        const el = document.getElementById('policy-error');
        if (!el) return;
        if (!message) {
          el.hidden = true;
          el.textContent = '';
          return;
        }
        el.textContent = message;
        el.hidden = false;
      }

      async function updateOriginPolicy(baseUrl, approvalLevel) {
        closePolicyMenu();
        showPolicyError('');
        pendingPolicyOrigins.add(baseUrl);
        renderOrigins(latestOriginRows);
        try {
          const res = await fetch('/api/serverstats/policy', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ baseUrl, approvalLevel }),
          });
          if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.message || 'Failed to update policy (' + res.status + ')');
          }
          const updated = await res.json();
          pendingPolicyOrigins.delete(baseUrl);
          renderStats(updated);
        } catch (err) {
          pendingPolicyOrigins.delete(baseUrl);
          renderOrigins(latestOriginRows);
          showPolicyError(err instanceof Error ? err.message : 'Failed to update policy');
        }
      }

      function openPolicyMenu(anchorBtn, row) {
        const menu = document.getElementById('policy-menu');
        if (!menu) return;
        if (!menu.hidden && openPolicyOrigin === row.baseUrl) {
          closePolicyMenu();
          return;
        }
        openPolicyOrigin = row.baseUrl;
        const explicitLevels = ['denied', 'p2p_only', 'relayed', 'persisted'];
        const optionsHtml =
          '<div class="policy-menu-header" title="' +
          escapeHtml(row.baseUrl) +
          '">' +
          escapeHtml(row.baseUrl) +
          '</div>' +
          '<button type="button" class="policy-option' +
          (row.isDefaultPolicy ? ' selected' : '') +
          '" role="menuitem" data-policy-choice="default">' +
          '<span>Default (' +
          escapeHtml(currentDefaultApproval) +
          ')</span>' +
          '<span>' +
          (row.isDefaultPolicy ? '&#10003;' : '') +
          '</span>' +
          '</button>' +
          '<div class="policy-divider"></div>' +
          explicitLevels
            .map((lvl) => {
              const isSelected = !row.isDefaultPolicy && row.approvalLevel === lvl;
              return (
                '<button type="button" class="policy-option' +
                (isSelected ? ' selected' : '') +
                '" role="menuitem" data-policy-choice="' +
                lvl +
                '">' +
                '<span class="badge badge-' +
                lvl +
                '">' +
                lvl +
                '</span>' +
                '<span>' +
                (isSelected ? '&#10003;' : '') +
                '</span>' +
                '</button>'
              );
            })
            .join('');
        menu.innerHTML = optionsHtml;
        menu.hidden = false;

        const rect = anchorBtn.getBoundingClientRect();
        const menuRect = menu.getBoundingClientRect();
        const top =
          rect.bottom + 6 + menuRect.height > window.innerHeight
            ? Math.max(8, rect.top - menuRect.height - 6)
            : rect.bottom + 6;
        const left = Math.min(
          Math.max(8, rect.left),
          Math.max(8, window.innerWidth - menuRect.width - 8)
        );
        menu.style.top = top + 'px';
        menu.style.left = left + 'px';

        menu.querySelectorAll('button[data-policy-choice]').forEach((optBtn) => {
          optBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const choice = optBtn.getAttribute('data-policy-choice');
            if (choice) {
              void updateOriginPolicy(row.baseUrl, choice);
            }
          });
        });
      }

      function renderStats(s) {
        document.getElementById('active-games').textContent = String(s.activeGames);
        document.getElementById('active-players-sub').textContent =
          s.activePlayers + ' active players · ' + s.connectedClients + ' WS';

        const policyBadge = document.getElementById('default-policy-badge');
        if (s.defaultApprovalLevel) {
          currentDefaultApproval = s.defaultApprovalLevel;
          policyBadge.textContent = s.defaultApprovalLevel;
          policyBadge.className = 'badge badge-' + s.defaultApprovalLevel;
        }

        document.getElementById('server-msg-rate').textContent =
          s.serverMessagesPerSec.toFixed(1) + ' /s';
        document.getElementById('server-msg-total').textContent =
          s.serverMessagesTotal.toLocaleString() + ' total';

        document.getElementById('server-bw-rate').textContent =
          formatBytes(s.serverBytesPerSec) + '/s';
        document.getElementById('server-bw-total').textContent =
          formatBytes(s.serverBytesTotal) + ' total';

        document.getElementById('relay-bw-rate').textContent =
          formatBytes(s.relayBytesPerSec || 0) + '/s';
        document.getElementById('relay-bw-total').textContent =
          formatBytes(s.relayBytesTotal || 0) +
          ' total · ' +
          (s.relayMessagesTotal || 0).toLocaleString() +
          ' msgs (' +
          (s.relayMessagesPerSec || 0).toFixed(1) +
          ' /s)';

        document.getElementById('p2p-bw-rate').textContent =
          formatBytes(s.p2pBytesPerSec) + '/s';
        document.getElementById('p2p-bw-total').textContent =
          formatBytes(s.p2pBytesTotal) +
          ' total · ' +
          s.p2pMessagesTotal.toLocaleString() +
          ' msgs';

        document.getElementById('media-bw-rate').textContent =
          formatBytes(s.mediaBytesPerSec || 0) + '/s';
        document.getElementById('media-bw-total').textContent =
          formatBytes(s.mediaBytesTotal || 0) + ' total (audio/video P2P)';

        document.getElementById('stored-bytes-total').textContent =
          formatBytes(s.storedBytesTotal || 0);
        document.getElementById('stored-events-total').textContent =
          (s.storedEventsTotal || 0).toLocaleString() +
          ' events · ' +
          (s.storedRoomsTotal || 0).toLocaleString() +
          ' rooms';

        document.getElementById('uptime-label').textContent =
          formatUptime(s.uptimeMs) + ' · Updated ' + new Date().toLocaleTimeString();

        if (typeof s.bucketIntervalMs === 'number' && s.bucketIntervalMs > 0) {
          liveBucketMs = s.bucketIntervalMs;
        }
        if (Array.isArray(s.history) && s.history.length > 0) {
          liveHistory = s.history.slice(-MAX_POINTS);
        } else {
          const bucket = Math.floor((s.timestamp || 0) / liveBucketMs);
          const point = {
            bucket,
            timestamp: s.timestamp,
            serverMessagesPerSec: s.serverMessagesPerSec,
            serverBytesPerSec: s.serverBytesPerSec,
            relayMessagesPerSec: s.relayMessagesPerSec || 0,
            relayBytesPerSec: s.relayBytesPerSec || 0,
            p2pMessagesPerSec: s.p2pMessagesPerSec,
            p2pBytesPerSec: s.p2pBytesPerSec,
            mediaBytesPerSec: s.mediaBytesPerSec || 0,
          };
          const last = liveHistory[liveHistory.length - 1];
          if (last && last.bucket === bucket) {
            liveHistory[liveHistory.length - 1] = point;
          } else {
            liveHistory.push(point);
            if (liveHistory.length > MAX_POINTS) liveHistory.shift();
          }
        }
        renderLiveCharts();
        renderOrigins(s.byBaseUrl || []);
      }

      function setStatus(kind, label) {
        document.getElementById('status-dot').className = 'dot ' + kind;
        document.getElementById('status-text').textContent = label;
      }

      function setupColumnPickerEvents() {
        const picker = document.getElementById('col-picker');
        const btn = document.getElementById('col-picker-btn');
        const menu = document.getElementById('col-picker-menu');
        const resetBtn = document.getElementById('col-reset-btn');
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const open = menu.hidden;
          menu.hidden = !open;
          btn.setAttribute('aria-expanded', open ? 'true' : 'false');
        });
        menu.addEventListener('click', (e) => e.stopPropagation());
        document.addEventListener('click', () => {
          if (!menu.hidden) {
            menu.hidden = true;
            btn.setAttribute('aria-expanded', 'false');
          }
          closePolicyMenu();
        });
        document.addEventListener('keydown', (e) => {
          if (e.key === 'Escape') {
            if (!menu.hidden) {
              menu.hidden = true;
              btn.setAttribute('aria-expanded', 'false');
            }
            closePolicyMenu();
          }
        });
        const policyMenu = document.getElementById('policy-menu');
        if (policyMenu) {
          policyMenu.addEventListener('click', (e) => e.stopPropagation());
        }
        resetBtn.addEventListener('click', () => {
          visibleColumns = defaultVisibleSet();
          saveVisibleColumns();
          renderColumnPicker();
          renderOrigins(latestOriginRows);
        });
        if (picker) {
          renderColumnPicker();
        }
      }

      async function loadInitial() {
        try {
          const res = await fetch('/api/serverstats');
          if (res.ok) {
            renderStats(await res.json());
          } else {
            setStatus('offline', 'Access denied (' + res.status + ')');
          }
        } catch {
          // Live stream will retry.
        }
      }

      function connectStream() {
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(proto + '//' + location.host + '/ws?stream=serverstats');
        ws.addEventListener('open', () => setStatus('live', 'Live'));
        ws.addEventListener('message', (ev) => {
          try {
            const msg = JSON.parse(ev.data);
            if (msg.type === 'serverstats.update' && msg.payload) {
              renderStats(msg.payload);
            }
          } catch {
            // Ignore malformed messages.
          }
        });
        ws.addEventListener('close', (ev) => {
          if (ev.code === 4001 || ev.code === 4003) {
            setStatus('offline', 'Admin authentication required');
            return;
          }
          setStatus('offline', 'Reconnecting...');
          setTimeout(connectStream, 2000);
        });
      }

      window.addEventListener('resize', renderLiveCharts);
      setupColumnPickerEvents();
      renderOrigins([]);
      loadInitial();
      connectStream();
    </script>
  </body>
</html>
`;
}

export function renderAdminAuthErrorPage(statusCode: 401 | 403): string {
  const title = statusCode === 401 ? 'Sign In Required' : 'Admin Access Required';
  const message =
    statusCode === 401
      ? 'You must be signed in to an admin Lobby account to view server statistics.'
      : 'Your account does not have admin access to view server statistics.';
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${title}</title>
    <style>
      body {
        margin: 0;
        font-family: system-ui, -apple-system, sans-serif;
        background: #0d1117;
        color: #c9d1d9;
        display: grid;
        place-items: center;
        min-height: 100vh;
        padding: 1.5rem;
      }
      .card {
        max-width: 420px;
        background: #161b22;
        border: 1px solid #30363d;
        border-radius: 12px;
        padding: 1.5rem;
      }
      h1 { margin: 0 0 0.75rem; font-size: 1.35rem; color: #ffffff; }
      p { margin: 0 0 1.25rem; line-height: 1.5; color: #8b949e; }
      a {
        display: inline-block;
        padding: 0.5rem 0.9rem;
        border-radius: 6px;
        background: #238636;
        color: #ffffff;
        text-decoration: none;
        font-weight: 600;
      }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>${title}</h1>
      <p>${message}</p>
      <a href="/">Go to Lobby</a>
    </div>
  </body>
</html>
`;
}
