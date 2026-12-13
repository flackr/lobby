export function renderStatsPage(): string {
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Lobby Live Stats</title>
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
        margin-bottom: 1.5rem;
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
      .grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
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
        height: 120px;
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
          <div class="label">Peer-to-Peer Bandwidth</div>
          <div class="value" id="p2p-bw-rate">0 B/s</div>
          <div class="sub" id="p2p-bw-total">0 B total (reported by broadcasters)</div>
        </div>
      </section>

      <section class="charts">
        <div class="card">
          <div class="label">Messages / Second (last 60s)</div>
          <svg id="msg-chart" class="spark" viewBox="0 0 300 100" preserveAspectRatio="none"></svg>
          <div class="legend">
            <span><i class="swatch" style="background: var(--blue)"></i>Server</span>
            <span><i class="swatch" style="background: var(--green-bright)"></i>Peer-to-Peer</span>
          </div>
        </div>
        <div class="card">
          <div class="label">Bandwidth / Second (last 60s)</div>
          <svg id="bw-chart" class="spark" viewBox="0 0 300 100" preserveAspectRatio="none"></svg>
          <div class="legend">
            <span><i class="swatch" style="background: var(--blue)"></i>Server</span>
            <span><i class="swatch" style="background: var(--green-bright)"></i>Peer-to-Peer</span>
          </div>
        </div>
      </section>
    </main>

    <script>
      const MAX_POINTS = 60;
      const history = [];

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

      function renderDualSparkline(svgId, seriesA, seriesB) {
        const svg = document.getElementById(svgId);
        if (!svg) return;
        const maxVal = Math.max(1, ...seriesA, ...seriesB);
        const toPoints = (arr) =>
          arr
            .map((v, i) => {
              const x = arr.length <= 1 ? 300 : (i / (MAX_POINTS - 1)) * 300;
              const y = 94 - (v / maxVal) * 86;
              return x.toFixed(1) + ',' + y.toFixed(1);
            })
            .join(' ');
        svg.innerHTML =
          '<polyline fill="none" stroke="var(--blue)" stroke-width="2" points="' +
          toPoints(seriesA) +
          '" />' +
          '<polyline fill="none" stroke="var(--green-bright)" stroke-width="2" points="' +
          toPoints(seriesB) +
          '" />';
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

        document.getElementById('uptime-label').textContent =
          formatUptime(s.uptimeMs) + ' · Updated ' + new Date().toLocaleTimeString();

        history.push(s);
        if (history.length > MAX_POINTS) history.shift();
        renderDualSparkline(
          'msg-chart',
          history.map((h) => h.serverMessagesPerSec),
          history.map((h) => h.p2pMessagesPerSec)
        );
        renderDualSparkline(
          'bw-chart',
          history.map((h) => h.serverBytesPerSec),
          history.map((h) => h.p2pBytesPerSec)
        );
      }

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
