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
        max-width: 1120px;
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
        grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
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
        font-size: 1.9rem;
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
        overflow-x: auto;
      }
      .section-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        flex-wrap: wrap;
        gap: 0.5rem;
        margin-bottom: 0.75rem;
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
      th:first-child, td:first-child,
      th:nth-child(2), td:nth-child(2) {
        text-align: left;
      }
      th {
        color: var(--muted);
        font-weight: 600;
        font-size: 0.78rem;
        text-transform: uppercase;
        letter-spacing: 0.03em;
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
          <div class="label" style="margin: 0;">Per-Origin (base_url) Traffic &amp; Relay Breakdown</div>
          <div class="sub" style="margin: 0;">Sorted by relayed bytes &middot; downgrade noisy origins via <code>npm run policy</code></div>
        </div>
        <table>
          <thead>
            <tr>
              <th>Base URL</th>
              <th>Policy</th>
              <th>Games / Players</th>
              <th>Server Relay</th>
              <th>Server Total</th>
              <th>P2P Data</th>
              <th>P2P Media</th>
            </tr>
          </thead>
          <tbody id="origin-tbody">
            <tr><td colspan="7" class="empty-row">Loading per-origin stats...</td></tr>
          </tbody>
        </table>
      </section>
    </main>

    <script>
      const MAX_POINTS = 60;
      let liveHistory = [];
      let liveBucketMs = 30000;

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
        const tbody = document.getElementById('origin-tbody');
        if (!rows || rows.length === 0) {
          tbody.innerHTML = '<tr><td colspan="7" class="empty-row">No origin traffic or policies recorded yet.</td></tr>';
          return;
        }
        tbody.innerHTML = rows
          .map(function (r) {
            const policy = escapeHtml(r.approvalLevel);
            return (
              '<tr>' +
              '<td class="origin-cell">' + escapeHtml(r.baseUrl) + '</td>' +
              '<td><span class="badge badge-' + policy + '">' + policy + '</span></td>' +
              '<td>' + r.activeGames + ' / ' + r.activePlayers + '</td>' +
              '<td>' + formatBytes(r.relayBytesPerSec) + '/s (' + formatBytes(r.relayBytesTotal) + ' · ' + r.relayMessagesTotal.toLocaleString() + 'm)</td>' +
              '<td>' + formatBytes(r.serverBytesPerSec) + '/s (' + formatBytes(r.serverBytesTotal) + ')</td>' +
              '<td>' + formatBytes(r.p2pBytesPerSec) + '/s (' + formatBytes(r.p2pBytesTotal) + ')</td>' +
              '<td>' + formatBytes(r.mediaBytesPerSec) + '/s (' + formatBytes(r.mediaBytesTotal) + ')</td>' +
              '</tr>'
            );
          })
          .join('');
      }

      function renderStats(s) {
        document.getElementById('active-games').textContent = String(s.activeGames);
        document.getElementById('active-players-sub').textContent =
          s.activePlayers + ' active players · ' + s.connectedClients + ' WS';

        const policyBadge = document.getElementById('default-policy-badge');
        if (s.defaultApprovalLevel) {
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
