export function renderStatsPage(): string {
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="dark light" />
    <title>Lobby Live Stats</title>
    <style>
      :root {
        color-scheme: dark;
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
        scrollbar-color: var(--border) var(--bg);
      }
      @media (prefers-color-scheme: light) {
        :root {
          color-scheme: light;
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
        max-width: 980px;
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
      .tabs {
        display: flex;
        gap: 0.5rem;
        border-bottom: 1px solid var(--border);
        margin-bottom: 1.25rem;
        flex-wrap: wrap;
      }
      .tab-btn {
        appearance: none;
        background: transparent;
        border: 1px solid transparent;
        border-bottom: 2px solid transparent;
        color: var(--muted);
        padding: 0.55rem 1rem;
        font-size: 0.92rem;
        font-weight: 600;
        cursor: pointer;
        border-radius: 6px 6px 0 0;
        margin-bottom: -1px;
      }
      .tab-btn:hover {
        color: var(--heading);
        background: var(--card);
      }
      .tab-btn.active {
        color: var(--heading);
        border-color: var(--border);
        border-bottom-color: var(--blue);
        background: var(--card);
      }
      .panel[hidden] {
        display: none;
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
        gap: 1rem;
      }
      .card {
        background: var(--card);
        border: 1px solid var(--border);
        border-radius: 12px;
        padding: 1.25rem;
      }
      .label {
        font-size: 0.85rem;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--muted);
        margin-bottom: 0.4rem;
      }
      .value {
        font-size: 2rem;
        font-weight: 700;
        color: var(--heading);
        font-variant-numeric: tabular-nums;
      }
      .sub {
        margin-top: 0.35rem;
        font-size: 0.875rem;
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
        height: 140px;
        display: block;
        margin-top: 0.75rem;
        background: var(--bg);
        border: 1px solid var(--border);
        border-radius: 8px;
      }
      .legend {
        display: flex;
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
      .history-card {
        margin-top: 1.25rem;
      }
      .history-table {
        width: 100%;
        border-collapse: collapse;
        margin-top: 0.75rem;
        font-size: 0.9rem;
        font-variant-numeric: tabular-nums;
      }
      .history-table th,
      .history-table td {
        padding: 0.5rem 0.65rem;
        text-align: right;
        border-bottom: 1px solid var(--border);
      }
      .history-table th:first-child,
      .history-table td:first-child {
        text-align: left;
      }
      .history-table th {
        color: var(--muted);
        font-weight: 600;
        font-size: 0.8rem;
        text-transform: uppercase;
        letter-spacing: 0.03em;
      }
      .toolbar {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 0.75rem;
        margin-bottom: 1rem;
      }
      .refresh-btn {
        background: var(--card);
        color: var(--text);
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 0.35rem 0.75rem;
        font-size: 0.85rem;
        cursor: pointer;
      }
      .refresh-btn:hover {
        color: var(--heading);
        border-color: var(--blue);
      }
    </style>
  </head>
  <body>
    <main>
      <header>
        <div>
          <h1>Lobby Live Activity</h1>
          <div class="sub" id="uptime-label">Connecting to live stream...</div>
        </div>
        <div class="status-pill">
          <span id="status-dot" class="dot"></span>
          <span id="status-text">Connecting...</span>
        </div>
      </header>

      <nav class="tabs" role="tablist">
        <button class="tab-btn active" role="tab" data-tab="live" aria-selected="true">Live</button>
        <button class="tab-btn" role="tab" data-tab="daily" aria-selected="false">Daily</button>
        <button class="tab-btn" role="tab" data-tab="weekly" aria-selected="false">Weekly</button>
        <button class="tab-btn" role="tab" data-tab="monthly" aria-selected="false">Monthly</button>
      </nav>

      <div id="panel-live" class="panel">
        <section class="grid">
          <div class="card">
            <div class="label">Active Games</div>
            <div class="value" id="active-games">0</div>
            <div class="sub">Active rooms with connected players</div>
          </div>
          <div class="card">
            <div class="label">Active Players</div>
            <div class="value" id="active-players">0</div>
            <div class="sub" id="connected-clients">0 WebSocket connections</div>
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
            <div class="label">Peer-to-Peer Messages</div>
            <div class="value" id="p2p-msg-rate">0 /s</div>
            <div class="sub" id="p2p-msg-total">0 total (reported by broadcasters)</div>
          </div>
          <div class="card">
            <div class="label">Peer-to-Peer Data Bandwidth</div>
            <div class="value" id="p2p-bw-rate">0 B/s</div>
            <div class="sub" id="p2p-bw-total">0 B total (reported by broadcasters)</div>
          </div>
          <div class="card">
            <div class="label">Peer-to-Peer Media Bandwidth</div>
            <div class="value" id="media-bw-rate">0 B/s</div>
            <div class="sub" id="media-bw-total">0 B total (audio/video sent P2P)</div>
          </div>
        </section>

        <section class="charts">
          <div class="card">
            <div class="label">Data Bandwidth / Second (last 30m, 30s buckets)</div>
            <svg id="data-bw-chart" class="spark"></svg>
            <div class="legend">
              <span><i class="swatch" style="background: var(--blue)"></i>Server</span>
              <span><i class="swatch" style="background: var(--green-bright)"></i>P2P Data</span>
            </div>
          </div>
          <div class="card">
            <div class="label">Media Bandwidth / Second (last 30m, 30s buckets)</div>
            <svg id="media-bw-chart" class="spark"></svg>
            <div class="legend">
              <span><i class="swatch" style="background: var(--purple)"></i>P2P Media</span>
            </div>
          </div>
        </section>
      </div>

      <div id="panel-usage" class="panel" hidden>
        <div class="toolbar">
          <div class="sub" id="usage-subtitle">Loading usage statistics...</div>
          <button id="refresh-usage-btn" class="refresh-btn" type="button">Refresh</button>
        </div>

        <section class="grid">
          <div class="card">
            <div class="label" id="usage-users-label">Active Users</div>
            <div class="value" id="usage-active-users">0</div>
            <div class="sub" id="usage-total-users">0 total registered users</div>
          </div>
          <div class="card">
            <div class="label" id="usage-rooms-label">Active Rooms</div>
            <div class="value" id="usage-active-rooms">0</div>
            <div class="sub" id="usage-total-rooms">0 open rooms</div>
          </div>
          <div class="card">
            <div class="label" id="usage-created-label">Rooms Created</div>
            <div class="value" id="usage-created-rooms">0</div>
            <div class="sub" id="usage-created-sub">New rooms in this window</div>
          </div>
        </section>

        <div class="card history-card">
          <div class="label" id="usage-chart-label">Active Users &amp; Rooms Trend</div>
          <svg id="usage-chart" class="spark"></svg>
          <div class="legend">
            <span><i class="swatch" style="background: var(--blue)"></i>Active Users</span>
            <span><i class="swatch" style="background: var(--green-bright)"></i>Active Rooms</span>
          </div>
        </div>

        <div class="card history-card">
          <div class="label" id="usage-table-label">History</div>
          <table class="history-table">
            <thead>
              <tr>
                <th>Period</th>
                <th>Active Users</th>
                <th>Active Rooms</th>
                <th>Created Rooms</th>
                <th>Total Users</th>
              </tr>
            </thead>
            <tbody id="usage-table-body"></tbody>
          </table>
        </div>
      </div>
    </main>

    <script>
      const MAX_POINTS = 60;
      let liveBucketMs = 30000;
      let liveHistory = [];
      let activeTab = 'live';
      let usageCache = null;

      function formatBytes(bytes) {
        if (!Number.isFinite(bytes) || bytes < 1024) return Math.round(bytes || 0) + ' B';
        const units = ['KB', 'MB', 'GB', 'TB'];
        let v = bytes / 1024;
        let idx = 0;
        while (v >= 1024 && idx < units.length - 1) {
          v /= 1024;
          idx++;
        }
        return v.toFixed(v >= 100 ? 0 : 1) + ' ' + units[idx];
      }

      function formatUptime(ms) {
        const totalSec = Math.floor((ms || 0) / 1000);
        const d = Math.floor(totalSec / 86400);
        const h = Math.floor((totalSec % 86400) / 3600);
        const m = Math.floor((totalSec % 3600) / 60);
        const s = totalSec % 60;
        const parts = [];
        if (d > 0) parts.push(d + 'd');
        if (h > 0 || d > 0) parts.push(h + 'h');
        parts.push(m + 'm', s + 's');
        return 'Uptime: ' + parts.join(' ');
      }

      function niceByteRateMax(rawMax) {
        if (!Number.isFinite(rawMax) || rawMax <= 0) return 1024;
        let unit = 1;
        while (rawMax / unit >= 1024 && unit < 1024 ** 4) {
          unit *= 1024;
        }
        const scaled = rawMax / unit;
        const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1024];
        for (const step of steps) {
          if (scaled <= step) return step * unit;
        }
        return Math.ceil(scaled) * unit;
      }

      function niceCountMax(rawMax) {
        if (!Number.isFinite(rawMax) || rawMax <= 0) return 2;
        const mag = Math.pow(10, Math.floor(Math.log10(rawMax)));
        const norm = rawMax / mag;
        const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
        return Math.max(2, step * mag);
      }

      function renderSparkline(svgId, seriesList, maxSlots, options) {
        const svg = document.getElementById(svgId);
        if (!svg) return;
        const rect = svg.getBoundingClientRect();
        const width = Math.max(240, Math.round(rect.width || svg.clientWidth || 600));
        const height = Math.max(104, Math.round(rect.height || svg.clientHeight || 136));
        svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);

        const opts = options || {};
        const isBytes = opts.kind === 'bytes';
        const padLeft = isBytes ? 64 : 38;
        const padRight = 10;
        const padY = 10;
        const plotW = Math.max(1, width - padLeft - padRight);
        const plotH = Math.max(1, height - padY * 2);
        const allValues = seriesList.flatMap((s) => s.values);
        const rawMax = Math.max(0, ...allValues);
        const maxVal = isBytes ? niceByteRateMax(rawMax) : niceCountMax(rawMax);
        const fmt = isBytes
          ? (v) => formatBytes(v) + '/s'
          : (v) => String(Math.round(v));
        const count =
          maxSlots || Math.max(...seriesList.map((s) => s.values.length), 2);
        const pointX = (arr, i) =>
          arr.length <= 1
            ? padLeft + plotW / 2
            : padLeft + (i / Math.max(1, count - 1)) * plotW;
        const pointY = (v) => padY + plotH - (Math.max(0, v) / maxVal) * plotH;

        const ticks = [maxVal, maxVal / 2, 0];
        const gridAndAxis = ticks
          .map((tickVal) => {
            const y = pointY(tickVal).toFixed(1);
            return (
              '<line x1="' +
              padLeft +
              '" y1="' +
              y +
              '" x2="' +
              (width - padRight) +
              '" y2="' +
              y +
              '" stroke="var(--border)" stroke-opacity="0.6" stroke-dasharray="2 3" />' +
              '<text x="' +
              (padLeft - 6) +
              '" y="' +
              y +
              '" fill="var(--muted)" font-size="10" text-anchor="end" dominant-baseline="middle">' +
              fmt(tickVal) +
              '</text>'
            );
          })
          .join('');

        const toPoints = (arr) =>
          arr
            .map((v, i) => pointX(arr, i).toFixed(1) + ',' + pointY(v).toFixed(1))
            .join(' ');
        const toDots = (arr, color) =>
          arr.length <= 20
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
        svg.innerHTML = gridAndAxis + lines + dots;
      }

      function renderDualSparkline(svgId, seriesA, seriesB, maxSlots) {
        renderSparkline(
          svgId,
          [
            { values: seriesA, color: 'var(--blue)' },
            { values: seriesB, color: 'var(--green-bright)' },
          ],
          maxSlots,
          { kind: 'count' }
        );
      }

      function renderLiveCharts() {
        renderSparkline(
          'data-bw-chart',
          [
            {
              values: liveHistory.map((h) => h.serverBytesPerSec),
              color: 'var(--blue)',
            },
            {
              values: liveHistory.map((h) => h.p2pBytesPerSec),
              color: 'var(--green-bright)',
            },
          ],
          Math.max(2, liveHistory.length),
          { kind: 'bytes' }
        );
        renderSparkline(
          'media-bw-chart',
          [
            {
              values: liveHistory.map((h) => h.mediaBytesPerSec || 0),
              color: 'var(--purple)',
            },
          ],
          Math.max(2, liveHistory.length),
          { kind: 'bytes' }
        );
      }

      function renderStats(s) {
        document.getElementById('active-games').textContent = String(s.activeGames);
        document.getElementById('active-players').textContent = String(s.activePlayers);
        document.getElementById('connected-clients').textContent =
          s.connectedClients + ' WebSocket connection' + (s.connectedClients === 1 ? '' : 's');

        document.getElementById('server-msg-rate').textContent =
          s.serverMessagesPerSec.toFixed(1) + ' /s';
        document.getElementById('server-msg-total').textContent =
          s.serverMessagesTotal.toLocaleString() + ' total';

        document.getElementById('server-bw-rate').textContent =
          formatBytes(s.serverBytesPerSec) + '/s';
        document.getElementById('server-bw-total').textContent =
          formatBytes(s.serverBytesTotal) + ' total';

        document.getElementById('p2p-msg-rate').textContent =
          s.p2pMessagesPerSec.toFixed(1) + ' /s';
        document.getElementById('p2p-msg-total').textContent =
          s.p2pMessagesTotal.toLocaleString() + ' total (reported by broadcasters)';

        document.getElementById('p2p-bw-rate').textContent =
          formatBytes(s.p2pBytesPerSec) + '/s';
        document.getElementById('p2p-bw-total').textContent =
          formatBytes(s.p2pBytesTotal) + ' total (reported by broadcasters)';

        document.getElementById('media-bw-rate').textContent =
          formatBytes(s.mediaBytesPerSec || 0) + '/s';
        document.getElementById('media-bw-total').textContent =
          formatBytes(s.mediaBytesTotal || 0) + ' total (audio/video sent P2P)';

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
        if (activeTab === 'live') {
          renderLiveCharts();
        }
      }

      const TAB_CONFIG = {
        daily: {
          title: 'Daily Active Users & Rooms (last 30 days)',
          usersLabel: 'Daily Active Users (24h)',
          roomsLabel: 'Daily Active Rooms (24h)',
          createdLabel: 'Rooms Created (24h)',
          pickCurrent: (c) => ({
            users: c.dailyActiveUsers,
            rooms: c.dailyActiveRooms,
            created: c.createdRoomsLast24h,
          }),
          pickSeries: (u) => u.daily,
        },
        weekly: {
          title: 'Weekly Active Users & Rooms (last 12 weeks)',
          usersLabel: 'Weekly Active Users (7d)',
          roomsLabel: 'Weekly Active Rooms (7d)',
          createdLabel: 'Rooms Created (7d)',
          pickCurrent: (c) => ({
            users: c.weeklyActiveUsers,
            rooms: c.weeklyActiveRooms,
            created: c.createdRoomsLast7d,
          }),
          pickSeries: (u) => u.weekly,
        },
        monthly: {
          title: 'Monthly Active Users & Rooms (last 12 months)',
          usersLabel: 'Monthly Active Users (30d)',
          roomsLabel: 'Monthly Active Rooms (30d)',
          createdLabel: 'Rooms Created (30d)',
          pickCurrent: (c) => ({
            users: c.monthlyActiveUsers,
            rooms: c.monthlyActiveRooms,
            created: c.createdRoomsLast30d,
          }),
          pickSeries: (u) => u.monthly,
        },
      };

      function renderUsageTab(tab) {
        if (!usageCache || !TAB_CONFIG[tab]) return;
        const cfg = TAB_CONFIG[tab];
        const cur = cfg.pickCurrent(usageCache.current);
        const series = cfg.pickSeries(usageCache) || [];

        document.getElementById('usage-subtitle').textContent =
          cfg.title + ' · Refreshed ' + new Date().toLocaleTimeString();
        document.getElementById('usage-users-label').textContent = cfg.usersLabel;
        document.getElementById('usage-rooms-label').textContent = cfg.roomsLabel;
        document.getElementById('usage-created-label').textContent = cfg.createdLabel;
        document.getElementById('usage-active-users').textContent =
          cur.users.toLocaleString();
        document.getElementById('usage-total-users').textContent =
          usageCache.current.totalUsers.toLocaleString() + ' total registered users';
        document.getElementById('usage-active-rooms').textContent =
          cur.rooms.toLocaleString();
        document.getElementById('usage-total-rooms').textContent =
          usageCache.current.totalRooms.toLocaleString() + ' open rooms';
        document.getElementById('usage-created-rooms').textContent =
          cur.created.toLocaleString();

        renderDualSparkline(
          'usage-chart',
          series.map((p) => p.activeUsers),
          series.map((p) => p.activeRooms),
          Math.max(2, series.length)
        );

        const tbody = document.getElementById('usage-table-body');
        tbody.innerHTML = '';
        for (let i = series.length - 1; i >= 0; i--) {
          const row = series[i];
          const tr = document.createElement('tr');
          tr.innerHTML =
            '<td>' + row.period + '</td>' +
            '<td>' + row.activeUsers.toLocaleString() + '</td>' +
            '<td>' + row.activeRooms.toLocaleString() + '</td>' +
            '<td>' + row.createdRooms.toLocaleString() + '</td>' +
            '<td>' + row.totalUsers.toLocaleString() + '</td>';
          tbody.appendChild(tr);
        }
      }

      async function loadUsageStats() {
        try {
          const resp = await fetch('/api/stats/history');
          if (!resp.ok) throw new Error('HTTP ' + resp.status);
          usageCache = await resp.json();
          if (activeTab !== 'live') {
            renderUsageTab(activeTab);
          }
        } catch (err) {
          document.getElementById('usage-subtitle').textContent =
            'Failed to load usage statistics: ' + (err && err.message ? err.message : String(err));
        }
      }

      function selectTab(tab) {
        activeTab = tab;
        const buttons = document.querySelectorAll('.tab-btn');
        buttons.forEach((btn) => {
          const isSelected = btn.getAttribute('data-tab') === tab;
          btn.classList.toggle('active', isSelected);
          btn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
        });
        document.getElementById('panel-live').hidden = tab !== 'live';
        document.getElementById('panel-usage').hidden = tab === 'live';
        if (tab === 'live') {
          renderLiveCharts();
        } else {
          if (usageCache) {
            renderUsageTab(tab);
          }
          void loadUsageStats();
        }
      }

      window.addEventListener('resize', () => {
        if (activeTab === 'live') {
          renderLiveCharts();
        } else {
          renderUsageTab(activeTab);
        }
      });

      document.querySelectorAll('.tab-btn').forEach((btn) => {
        btn.addEventListener('click', () => selectTab(btn.getAttribute('data-tab')));
      });
      document.getElementById('refresh-usage-btn').addEventListener('click', () => {
        void loadUsageStats();
      });

      function setStatus(state, text) {
        const dot = document.getElementById('status-dot');
        dot.className = 'dot ' + state;
        document.getElementById('status-text').textContent = text;
      }

      function connectStream() {
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(proto + '//' + window.location.host + '/ws?stream=stats');
        ws.addEventListener('open', () => setStatus('live', 'Live'));
        ws.addEventListener('message', (event) => {
          try {
            const msg = JSON.parse(event.data);
            if (msg && msg.type === 'stats.update' && msg.payload) {
              renderStats(msg.payload);
            }
          } catch {
            // Ignore malformed messages
          }
        });
        ws.addEventListener('close', () => {
          setStatus('offline', 'Reconnecting...');
          setTimeout(connectStream, 2000);
        });
      }

      connectStream();
    </script>
  </body>
</html>
`;
}
