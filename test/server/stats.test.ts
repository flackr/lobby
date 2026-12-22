import { beforeAll, describe, expect, test } from '@jest/globals';

import { generateUserKeyPair } from '../../src/common/crypto.ts';
import {
  PROTOCOL_VERSION,
  WS_CLOSE_FORBIDDEN,
  WS_CLOSE_UNAUTHORIZED,
  type AdminOriginRoomsResponse,
  type LiveStatsSnapshot,
  type PingPayload,
  type ServerStatsSnapshot,
  type WireMessage,
} from '../../src/common/protocol.ts';
import type { UsageStatsSnapshot } from '../../src/server/maintenance.ts';
import type { UserInfo } from '../../src/common/types.ts';
import { LobbyClient } from '../../src/library/index.ts';
import { initializeDatabase } from '../../src/server/db.ts';
import { Server } from '../../src/server/server.ts';
import { MockClock } from '../mock/clock.ts';
import { MockDB } from '../mock/db.ts';
import { MockEnvironment } from '../mock/environment.ts';
import { clock, createLobbyServer, lobbyDb } from '../mock/lobby.ts';
import { MockTransport } from '../mock/transport.ts';

async function createAuthedSdk(
  world: MockEnvironment,
  address: string,
  baseUrl: string,
  username: string,
  alias: string,
  options: {
    latency?: number;
    autoStatsReporting?: boolean;
    statsReportIntervalMs?: number;
  } = {}
) {
  const uiClient = world.createClient();
  const netClient = world.createClient({ latency: options.latency ?? 10 });

  const keys = await generateUserKeyPair();
  const formData = new FormData();
  formData.set('username', username);
  formData.set('password', 'supersecret');
  formData.set('alias', alias);
  formData.set('algorithm', keys.algorithm);
  formData.set('publicKeyJwk', JSON.stringify(keys.publicKeyJwk));
  formData.set('privateKeyJwk', JSON.stringify(keys.privateKeyJwk));
  const regResp = await uiClient.fetch(`${address}/api/register`, {
    method: 'POST',
    body: formData,
  });
  expect(regResp.status).toBe(200);

  const sdk = new LobbyClient({
    serverUrl: address,
    fetch: netClient.fetch.bind(netClient),
    WebSocket: netClient.WebSocket,
    RTCPeerConnection: netClient.RTCPeerConnection,
    clock: world.clock.api(),
    autoStatsReporting: options.autoStatsReporting ?? false,
    statsReportIntervalMs: options.statsReportIntervalMs ?? 2_000,
  });

  const redirectUri = `${baseUrl}/cb`;
  const authResp = await uiClient.fetch(`${address}/api/auth/authorize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      redirect_uri: redirectUri,
      base_url: baseUrl,
      scope: 'profile rooms',
    }),
  });
  expect(authResp.status).toBe(200);
  const { code } = (await authResp.json()) as { code: string };
  await sdk.exchangeAuthCode({ code, redirectUri });

  return { uiClient, netClient, sdk };
}

describe('Live /stats streaming & broadcaster P2P telemetry aggregation', () => {
  beforeAll(async () => {
    await lobbyDb.initialized;
  }, 15_000);

  test('serves hidden /stats HTML, /api/stats JSON, and streams live active games/players, server traffic, and broadcaster-aggregated P2P traffic', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      // Disable periodic interval timer on autoAdvance: true clock; test event-driven pushes here.
      statsStreamIntervalMs: 0,
      statsRateWindowMs: 5_000,
    });
    const address = await server.listen();
    const baseUrl = 'https://stats-demo.example';

    // 1. Hidden /stats page and /api/stats JSON endpoint respond without requiring auth.
    const viewer = world.createClient({ latency: 5 });
    const htmlResp = await viewer.fetch(`${address}/stats`);
    expect(htmlResp.status).toBe(200);
    expect(htmlResp.headers.get('content-type')).toContain('text/html');
    const html = await htmlResp.text();
    expect(html).toContain('Lobby Live Activity');
    expect(html).toContain('/ws?stream=stats');
    expect(html).toContain('/api/stats/history');
    expect(html).toContain('data-tab="daily"');
    expect(html).toContain('data-tab="weekly"');
    expect(html).toContain('data-tab="monthly"');
    expect(html).toContain('30s buckets');
    expect(html).toContain('Peer-to-Peer Media Bandwidth');
    expect(html).not.toContain('preserveAspectRatio="none"');

    const initialApiResp = await viewer.fetch(`${address}/api/stats`);
    expect(initialApiResp.status).toBe(200);
    const initialStats = (await initialApiResp.json()) as LiveStatsSnapshot;
    expect(initialStats.activeGames).toBe(0);
    expect(initialStats.activePlayers).toBe(0);
    expect(initialStats.bucketIntervalMs).toBe(30_000);
    expect(Array.isArray(initialStats.history)).toBe(true);
    expect(initialStats.history!.length).toBeGreaterThanOrEqual(1);

    // 2. Connect a live /ws?stream=stats WebSocket viewer.
    const streamUpdates: LiveStatsSnapshot[] = [];
    const statsWs = new viewer.WebSocket(
      `${address.replace(/^http/, 'ws')}/ws?stream=stats`
    );
    statsWs.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data as string) as WireMessage<LiveStatsSnapshot>;
      if (msg.type === 'stats.update' && msg.payload) {
        streamUpdates.push(msg.payload);
      }
    });
    await clock.advanceUntilIdle();
    expect(streamUpdates.length).toBeGreaterThanOrEqual(1);
    expect(streamUpdates[0].activeGames).toBe(0);

    // 3. Two players join a room -> activeGames=1, activePlayers=2, server traffic increases!
    const alice = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'stats-alice',
      'Alice'
    );
    const bob = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'stats-bob',
      'Bob'
    );

    // Verify session updated_at advances deterministically with activity (powers "Last active" UI).
    const userInfo1 = (await (
      await alice.uiClient.fetch(`${address}/api/userinfo`)
    ).json()) as UserInfo;
    const firstUpdatedAt = new Date(userInfo1.sessions[0].updated_at).getTime();
    await clock.advanceBy(120_000);
    const userInfo2 = (await (
      await alice.uiClient.fetch(`${address}/api/userinfo`)
    ).json()) as UserInfo;
    const secondUpdatedAt = new Date(
      userInfo2.sessions[0].updated_at
    ).getTime();
    expect(secondUpdatedAt - firstUpdatedAt).toBe(120_000);

    const created = await alice.sdk.createRoom({
      name: 'Telemetry Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const ids = [aliceRoom.clientId, bobRoom.clientId];
    await Promise.all([
      aliceRoom.waitForMesh(ids),
      bobRoom.waitForMesh(ids),
    ]);
    await Promise.all([aliceRoom.state.ready, bobRoom.state.ready]);
    await clock.advanceUntilIdle();

    const afterJoin = streamUpdates[streamUpdates.length - 1];
    expect(afterJoin.activeGames).toBe(1);
    expect(afterJoin.activePlayers).toBe(2);
    expect(afterJoin.serverMessagesTotal).toBeGreaterThan(0);
    expect(afterJoin.serverBytesTotal).toBeGreaterThan(0);

    // 4. Exchange P2P messages over WebRTC data channels.
    await aliceRoom.state.ordered.messages.push({ text: 'hello from alice' });
    await bobRoom.state.ordered.messages.push({ text: 'hello from bob' });
    await aliceRoom.state.scores.alice.add(10);
    await bobRoom.state.scores.bob.add(5);
    await clock.advanceUntilIdle();
    await Promise.all([aliceRoom.state.flush(), bobRoom.state.flush()]);

    // Non-broadcaster (Bob) forwards its P2P delta to broadcaster (Alice) over WebRTC,
    // then broadcaster (Alice) reports the aggregated room total over its server WS!
    expect(aliceRoom.isBroadcaster).toBe(true);
    bobRoom.reportStatsNow();
    await clock.advanceUntilIdle();
    aliceRoom.reportStatsNow();
    await clock.advanceUntilIdle();

    const afterP2pReport = streamUpdates[streamUpdates.length - 1];
    expect(afterP2pReport.p2pMessagesTotal).toBeGreaterThanOrEqual(4);
    expect(afterP2pReport.p2pBytesTotal).toBeGreaterThan(100);
    expect(afterP2pReport.p2pMessagesPerSec).toBeGreaterThan(0);
    expect(afterP2pReport.p2pBytesPerSec).toBeGreaterThan(0);

    // 5. Non-broadcaster attempting to spoof stats.report directly to server WS is ignored.
    const beforeSpoofTotal = afterP2pReport.p2pMessagesTotal;
    const spoofWs = new bob.netClient.WebSocket(
      `${address.replace(/^http/, 'ws')}/ws?v=${PROTOCOL_VERSION}&token=${encodeURIComponent(bob.sdk.session!.token)}`
    );
    await new Promise<void>((resolve) => {
      spoofWs.addEventListener('message', (ev) => {
        const m = JSON.parse(ev.data as string) as WireMessage;
        if (m.type === 'welcome') resolve();
      });
    });
    spoofWs.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: 'stats.report',
        roomId: created.id,
        payload: {
          epoch: aliceRoom.epoch,
          intervalMs: 2000,
          p2pMessages: 9999,
          p2pBytes: 999999,
        },
      })
    );
    await clock.advanceUntilIdle();
    expect(server.signaling.getLiveStats().p2pMessagesTotal).toBe(
      beforeSpoofTotal
    );
    spoofWs.close();

    // 6. Both players leave -> activeGames and activePlayers drop to 0;
    //    advancing past the 5s rate window decays rates back to 0 while keeping totals.
    await Promise.all([aliceRoom.leave(), bobRoom.leave()]);
    await clock.advanceUntilIdle();
    const afterLeave = streamUpdates[streamUpdates.length - 1];
    expect(afterLeave.activeGames).toBe(0);
    expect(afterLeave.activePlayers).toBe(0);

    await clock.advanceBy(6_000);
    const decayed = server.signaling.getLiveStats();
    expect(decayed.serverMessagesPerSec).toBe(0);
    expect(decayed.p2pMessagesPerSec).toBe(0);
    expect(decayed.p2pMessagesTotal).toBe(beforeSpoofTotal);

    statsWs.close();
    await server.close();
  });

  test('streams periodic 1s updates on /ws?stream=stats and periodic broadcaster stats.report on manual MockClock', async () => {
    const manualClock = new MockClock({ autoAdvance: false });
    const db = new MockDB({
      clock: manualClock,
      setup: async (pg) => {
        await initializeDatabase(pg);
        await pg.query(
          `INSERT INTO safe_names (name) VALUES ('alice'), ('bob') ON CONFLICT DO NOTHING;`
        );
      },
    });
    await db.initialized;

    const world = new MockEnvironment(manualClock);
    const serverHost = world.createClient({ address: 'stats-cron.example' });
    const server = new Server({
      hostname: 'stats-cron.example',
      port: 8000,
      emailFrom: 'no-reply@stats-cron.example',
      keyEncryptionSecret: 'stats-secret',
      db,
      clock: manualClock.api(),
      transport: new MockTransport(),
      createServer: serverHost.createServer,
      WebSocketServer: serverHost.WebSocketServer,
      bcryptSaltRounds: 4,
      statsStreamIntervalMs: 1_000,
    });
    const address = await server.listen();

    const viewer = world.createClient({ latency: 0 });
    const updates: LiveStatsSnapshot[] = [];
    const statsWs = new viewer.WebSocket(
      `${address.replace(/^http/, 'ws')}/ws?stream=stats`
    );
    statsWs.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data as string) as WireMessage<LiveStatsSnapshot>;
      if (msg.type === 'stats.update' && msg.payload) {
        updates.push(msg.payload);
      }
    });

    // Advance 10ms to complete WS handshake and receive initial snapshot (with pre-populated history).
    await manualClock.advanceBy(10);
    expect(updates.length).toBe(1);
    expect(updates[0].bucketIntervalMs).toBe(30_000);
    expect(Array.isArray(updates[0].history)).toBe(true);
    expect(updates[0].history!.length).toBe(1);

    // Advance 3 seconds -> receives 3 periodic 1s streamed snapshots (incremental ticks omit full history).
    await manualClock.advanceBy(3_000);
    expect(updates.length).toBe(4);
    expect(updates[3].uptimeMs).toBeGreaterThanOrEqual(3_000);
    expect(updates[3].history).toBeUndefined();

    // Advance across two 30s buckets -> server ring buffer accumulates multiple 30s buckets!
    await manualClock.advanceBy(60_000);
    const afterBuckets = server.signaling.getLiveStats({ includeHistory: true });
    expect(afterBuckets.history!.length).toBeGreaterThanOrEqual(3);

    // Closing the stats viewer stops the server's stream timer cleanly.
    statsWs.close();
    await manualClock.advanceBy(10);
    const countAfterClose = updates.length;
    await manualClock.advanceBy(3_000);
    expect(updates.length).toBe(countAfterClose);

    await server.close();
    await db.close();
  }, 15_000);

  test('piggybacks broadcaster P2P stats onto keepalive ping with integer ms timestamps and serves daily/weekly/monthly /api/stats/history', async () => {
    const manualClock = new MockClock({ autoAdvance: true });
    const db = new MockDB({
      clock: manualClock,
      setup: async (pg) => {
        await initializeDatabase(pg);
        await pg.query(
          `INSERT INTO safe_names (name) VALUES ('alice'), ('bob') ON CONFLICT DO NOTHING;`
        );
      },
    });
    await db.initialized;

    const world = new MockEnvironment(manualClock);
    const serverHost = world.createClient({ address: 'stats-piggy.example' });
    const server = new Server({
      hostname: 'stats-piggy.example',
      port: 8000,
      emailFrom: 'no-reply@stats-piggy.example',
      keyEncryptionSecret: 'stats-secret',
      db,
      clock: manualClock.api(),
      transport: new MockTransport(),
      createServer: serverHost.createServer,
      WebSocketServer: serverHost.WebSocketServer,
      bcryptSaltRounds: 4,
      defaultBaseUrlApproval: 'p2p_only',
      statsStreamIntervalMs: 0,
      statsRateWindowMs: 30_000,
    });
    const address = await server.listen();
    const baseUrl = 'https://stats-piggy-game.example';

    // Capture outbound WS messages from Alice to verify stats piggyback on ping with integer ms timestamps.
    const sentPingPayloads: PingPayload[] = [];
    let separateStatsReportCount = 0;

    const mockAudioStream = (id: string) => {
      const track = { id: `track-${id}`, kind: 'audio', enabled: true, stop() {} };
      return {
        id: `stream-${id}`,
        getTracks: () => [track],
        getAudioTracks: () => [track],
      };
    };

    const makePlayer = async (
      username: string,
      alias: string,
      spyOutbound: boolean
    ) => {
      const ui = world.createClient();
      const net = world.createClient({ latency: 10 });
      const keys = await generateUserKeyPair();
      const fd = new FormData();
      fd.set('username', username);
      fd.set('password', 'supersecret');
      fd.set('alias', alias);
      fd.set('algorithm', keys.algorithm);
      fd.set('publicKeyJwk', JSON.stringify(keys.publicKeyJwk));
      fd.set('privateKeyJwk', JSON.stringify(keys.privateKeyJwk));
      expect(
        (await ui.fetch(`${address}/api/register`, { method: 'POST', body: fd }))
          .status
      ).toBe(200);

      const OrigWS = net.WebSocket;
      const WrappedWS = spyOutbound
        ? (function (this: unknown, url: string, protocols?: string | string[]) {
            const ws = new OrigWS(url, protocols);
            const origSend = ws.send.bind(ws);
            ws.send = (raw: string | Buffer) => {
              if (typeof raw === 'string') {
                const m = JSON.parse(raw) as WireMessage;
                if (m.type === 'ping' && m.payload) {
                  sentPingPayloads.push(m.payload as PingPayload);
                } else if (m.type === 'stats.report') {
                  separateStatsReportCount++;
                }
              }
              origSend(raw);
            };
            return ws;
          } as unknown as typeof OrigWS)
        : OrigWS;

      // Introduce fractional sub-ms performance.now() to confirm rounding to integer ms!
      const baseApi = manualClock.api();
      const fractionalClock = {
        ...baseApi,
        performance: {
          now: () => baseApi.performance.now() + 0.375,
        },
      };

      const sdk = new LobbyClient({
        serverUrl: address,
        fetch: net.fetch.bind(net),
        WebSocket: WrappedWS,
        RTCPeerConnection: net.RTCPeerConnection,
        clock: fractionalClock,
        autoStatsReporting: true,
        statsReportIntervalMs: 0,
        wsKeepaliveIntervalMs: 0,
        getUserMedia: async () => mockAudioStream(username),
      });

      const redirectUri = `${baseUrl}/cb`;
      const approveResp = await ui.fetch(`${address}/api/auth/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          redirect_uri: redirectUri,
          base_url: baseUrl,
          scope: 'profile rooms',
        }),
      });
      const { code } = (await approveResp.json()) as { code: string };
      await sdk.exchangeAuthCode({ code, redirectUri });
      return { sdk, net };
    };

    const alice = await makePlayer('piggy-alice', 'Alice', true);
    const bob = await makePlayer('piggy-bob', 'Bob', false);

    const created = await alice.sdk.createRoom({
      name: 'Piggyback Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const ids = [aliceRoom.clientId, bobRoom.clientId];
    await Promise.all([
      aliceRoom.waitForMesh(ids),
      bobRoom.waitForMesh(ids),
    ]);
    await Promise.all([aliceRoom.state.ready, bobRoom.state.ready]);

    // Generate P2P data traffic and trigger syncTime() on broadcaster -> stats piggyback on ping!
    await aliceRoom.state.ordered.moves.push('move-1');
    await bobRoom.state.ordered.moves.push('move-2');
    await manualClock.advanceUntilIdle();
    await Promise.all([aliceRoom.state.flush(), bobRoom.state.flush()]);

    await bobRoom.reportStatsNow();
    await manualClock.advanceUntilIdle();
    await aliceRoom.syncTime();
    await manualClock.advanceUntilIdle();

    expect(separateStatsReportCount).toBe(0);
    expect(sentPingPayloads.length).toBeGreaterThanOrEqual(2);
    for (const p of sentPingPayloads) {
      expect(Number.isInteger(p.clientSendTime)).toBe(true);
    }
    const statsPing = sentPingPayloads.find((p) => p.stats !== undefined);
    expect(statsPing).toBeDefined();
    expect(statsPing!.stats!.p2pMessages).toBeGreaterThanOrEqual(2);
    const afterDataOnly = server.signaling.getLiveStats();
    expect(afterDataOnly.p2pMessagesTotal).toBeGreaterThanOrEqual(2);
    expect(afterDataOnly.mediaBytesTotal).toBe(0);
    expect(afterDataOnly.mediaBytesPerSec).toBe(0);

    // Connect voice and simulate sent audio bytes on both peers -> reported separately as mediaBytes!
    await Promise.all([
      aliceRoom.voice.connect({ mode: 'open', vadAutoPoll: false }),
      bobRoom.voice.connect({ mode: 'open', vadAutoPoll: false }),
    ]);
    await Promise.all([
      aliceRoom.voice.waitForVoicePeers([bobRoom.clientId]),
      bobRoom.voice.waitForVoicePeers([aliceRoom.clientId]),
    ]);
    await manualClock.advanceUntilIdle();

    // Flush any voice-signaling P2P data bytes first so we can verify strict separation!
    await bobRoom.reportStatsNow();
    await manualClock.advanceUntilIdle();
    await aliceRoom.syncTime();
    await manualClock.advanceUntilIdle();
    const p2pBytesBeforeMedia = server.signaling.getLiveStats().p2pBytesTotal;

    expect(alice.net.addMockMediaBytesSent(24_000, bob.net)).toBe(1);
    expect(bob.net.addMockMediaBytesSent(16_000, alice.net)).toBe(1);

    await bobRoom.reportStatsNow();
    await manualClock.advanceUntilIdle();
    await aliceRoom.syncTime();
    await manualClock.advanceUntilIdle();

    const afterMedia = server.signaling.getLiveStats({ includeHistory: true });
    expect(afterMedia.mediaBytesTotal).toBe(40_000);
    expect(afterMedia.mediaBytesPerSec).toBeGreaterThan(0);
    // Data bytes total must NOT include the 40,000 media bytes!
    expect(afterMedia.p2pBytesTotal).toBe(p2pBytesBeforeMedia);
    expect(
      afterMedia.history![afterMedia.history!.length - 1].mediaBytesPerSec
    ).toBeGreaterThan(0);

    // Subsequent report with no additional media bytes adds 0 (delta tracking, not cumulative!).
    await bobRoom.reportStatsNow();
    await manualClock.advanceUntilIdle();
    await aliceRoom.syncTime();
    await manualClock.advanceUntilIdle();
    expect(server.signaling.getLiveStats().mediaBytesTotal).toBe(40_000);

    // Seed historical daily_statistics rows across multiple days/weeks/months
    // and verify /api/stats/history returns accurate current + daily/weekly/monthly series!
    await db.query(
      `INSERT INTO daily_statistics (
         time, total_users, daily_active_users, daily_active_rooms,
         weekly_active_users, weekly_active_rooms,
         monthly_active_users, monthly_active_rooms,
         created_rooms, removed_users, removed_rooms,
         verification_emails, recovery_emails, log
       ) VALUES
       (date_trunc('day', now()) - INTERVAL '40 days', 10, 4, 2, 7, 3, 9, 5, 2, 0, 0, 0, 0, ''),
       (date_trunc('day', now()) - INTERVAL '10 days', 15, 6, 3, 11, 5, 14, 7, 3, 0, 0, 0, 0, ''),
       (date_trunc('day', now()) - INTERVAL '1 day', 20, 8, 4, 15, 6, 18, 9, 4, 0, 0, 0, 0, '');`
    );

    const viewer = world.createClient();
    const statsHtmlResp = await viewer.fetch(`${address}/stats`);
    expect(statsHtmlResp.status).toBe(200);
    const statsHtml = await statsHtmlResp.text();
    expect(statsHtml).not.toContain('byBaseUrl');
    expect(statsHtml).not.toContain('relay-bw-rate');

    const histResp = await viewer.fetch(`${address}/api/stats/history`);
    expect(histResp.status).toBe(200);
    const usage = (await histResp.json()) as UsageStatsSnapshot;

    expect(usage.current.totalUsers).toBe(2);
    expect(usage.current.dailyActiveUsers).toBe(2);
    expect(usage.current.dailyActiveRooms).toBe(1);
    expect(usage.current.weeklyActiveUsers).toBe(2);
    expect(usage.current.monthlyActiveUsers).toBe(2);
    expect(usage.current.createdRoomsLast24h).toBe(1);

    // Daily includes historical rows plus live today point (sorted ascending).
    expect(usage.daily.length).toBeGreaterThanOrEqual(3);
    expect(usage.daily[usage.daily.length - 1].activeUsers).toBe(2);
    expect(usage.daily[usage.daily.length - 1].activeRooms).toBe(1);

    // Weekly and monthly aggregate historical rollups + live current bucket.
    expect(usage.weekly.length).toBeGreaterThanOrEqual(2);
    expect(usage.monthly.length).toBeGreaterThanOrEqual(2);

    await aliceRoom.leave();
    await bobRoom.leave();
    for (let i = 0; i < 20 && server.signaling.getLiveStats().activeRooms > 0; i++) {
      await manualClock.advanceUntilIdle();
      await new Promise((resolve) => setImmediate(resolve));
    }
    await server.close();
    await manualClock.advanceUntilIdle();
    await new Promise((resolve) => setImmediate(resolve));
    await db.query(`SELECT 1;`);
    await db.close();
  }, 15_000);

  test('restricts /admin/stats, /api/admin/stats, and /ws?stream=adminstats to first-party admin users and reports per-base_url & relay metrics', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      statsStreamIntervalMs: 0,
      statsRateWindowMs: 5_000,
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const wsAddress = address.replace(/^http/, 'ws');
    const gameBaseUrl = 'https://admin-stats-game.example';

    // 1. Unauthenticated access is rejected (401 HTTP, 4001 WS).
    const anon = world.createClient();
    expect((await anon.fetch(`${address}/admin/stats`)).status).toBe(401);
    expect((await anon.fetch(`${address}/api/admin/stats`)).status).toBe(401);
    const anonWsCode = await new Promise<number>((resolve) => {
      const ws = new anon.WebSocket(`${wsAddress}/ws?stream=adminstats`);
      ws.addEventListener('close', (ev) => resolve(ev.code), { once: true });
    });
    expect(anonWsCode).toBe(WS_CLOSE_UNAUTHORIZED);

    // 2. Authenticated regular user (default access_level='user') is forbidden (403 HTTP, 4003 WS).
    const alice = await createAuthedSdk(
      world,
      address,
      gameBaseUrl,
      'srvstats-alice',
      'alice'
    );
    const bob = await createAuthedSdk(
      world,
      address,
      gameBaseUrl,
      'srvstats-bob',
      'bob'
    );

    expect((await alice.uiClient.fetch(`${address}/admin/stats`)).status).toBe(403);
    expect((await alice.uiClient.fetch(`${address}/api/admin/stats`)).status).toBe(403);
    const nonAdminWsCode = await new Promise<number>((resolve) => {
      const ws = new alice.uiClient.WebSocket(`${wsAddress}/ws?stream=adminstats`);
      ws.addEventListener('close', (ev) => resolve(ev.code), { once: true });
    });
    expect(nonAdminWsCode).toBe(WS_CLOSE_FORBIDDEN);

    // 3. Promote Alice to admin directly via SQL (same way an operator promotes their account).
    await lobbyDb.query(
      `UPDATE users SET access_level = 'admin' WHERE username = $1;`,
      ['srvstats-alice']
    );

    // A delegated third-party game Bearer token belonging to Alice MUST STILL BE FORBIDDEN!
    const delegatedResp = await alice.netClient.fetch(
      `${address}/api/admin/stats`,
      {
        headers: { Authorization: `Bearer ${alice.sdk.session!.token}` },
      }
    );
    expect(delegatedResp.status).toBe(403);
    const delegatedWsCode = await new Promise<number>((resolve) => {
      const ws = new alice.netClient.WebSocket(
        `${wsAddress}/ws?stream=adminstats&token=${encodeURIComponent(alice.sdk.session!.token)}`
      );
      ws.addEventListener('close', (ev) => resolve(ev.code), { once: true });
    });
    expect(delegatedWsCode).toBe(WS_CLOSE_FORBIDDEN);

    // 4. First-party admin session (Alice's Lobby cookie) gets full /admin/stats access!
    const htmlResp = await alice.uiClient.fetch(`${address}/admin/stats`);
    expect(htmlResp.status).toBe(200);
    const html = await htmlResp.text();
    expect(html).toContain('Lobby Admin Server Stats');
    expect(html).toContain('Server Relayed Data');
    expect(html).toContain('Server Relayed Media');
    expect(html).toContain('Stored Data');
    expect(html).toContain('col-picker-btn');
    expect(html).toContain('toggleSort');
    expect(html).toContain('/api/admin/policy');
    expect(html).toContain('/api/admin/purge-data');
    expect(html).toContain('/ws?stream=adminstats');

    const streamUpdates: ServerStatsSnapshot[] = [];
    const adminWs = new alice.uiClient.WebSocket(
      `${wsAddress}/ws?stream=adminstats`
    );
    const firstUpdate = new Promise<ServerStatsSnapshot>((resolve) => {
      adminWs.addEventListener('message', (event) => {
        const msg = JSON.parse(
          event.data as string
        ) as WireMessage<ServerStatsSnapshot>;
        if (msg.type === 'serverstats.update' && msg.payload) {
          streamUpdates.push(msg.payload);
          if (streamUpdates.length === 1) {
            resolve(msg.payload);
          }
        }
      });
    });
    const initialAdminSnapshot = await firstUpdate;
    expect(initialAdminSnapshot.defaultApprovalLevel).toBe('relayed');

    // 5. Generate relayed traffic on gameBaseUrl (block direct WebRTC so signal.relay is used).
    world.blockWebRTC(alice.netClient, bob.netClient, true, 'all');
    const created = await alice.sdk.createRoom({
      name: 'Admin Relay Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    await Promise.all([
      aliceRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
      bobRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
    ]);
    await aliceRoom.state.ordered.msg.set('via-server-relay');
    await clock.advanceUntilIdle();

    const apiResp = await alice.uiClient.fetch(`${address}/api/admin/stats`);
    expect(apiResp.status).toBe(200);
    const snapshot = (await apiResp.json()) as ServerStatsSnapshot;
    expect(snapshot.defaultApprovalLevel).toBe('relayed');
    expect(snapshot.relayMessagesTotal).toBeGreaterThan(0);
    expect(snapshot.relayBytesTotal).toBeGreaterThan(0);
    const originRow = snapshot.byBaseUrl.find((r) => r.baseUrl === gameBaseUrl);
    expect(originRow).toBeDefined();
    expect(originRow!.approvalLevel).toBe('relayed');
    expect(originRow!.activeGames).toBe(1);
    expect(originRow!.activePlayers).toBe(2);
    expect(originRow!.relayMessagesTotal).toBeGreaterThan(0);
    expect(originRow!.relayBytesTotal).toBeGreaterThan(0);

    // Public /api/stats does NOT leak per-origin or relay internals.
    const publicApi = (await (
      await anon.fetch(`${address}/api/stats`)
    ).json()) as Record<string, unknown>;
    expect(publicApi.byBaseUrl).toBeUndefined();
    expect(publicApi.relayBytesTotal).toBeUndefined();
    expect(publicApi.relayMediaBytesTotal).toBeUndefined();

    // Live admin WS stream also received updated relay & per-origin stats.
    const latestAdminWs = streamUpdates[streamUpdates.length - 1];
    expect(latestAdminWs.relayMessagesTotal).toBeGreaterThan(0);

    adminWs.close();
    await Promise.all([aliceRoom.leave(), bobRoom.leave()]);
    await server.close();
  });

  test('tracks per-room stored_events and stored_bytes across events.commit and snapshot compaction and sums by base_url on /api/admin/stats', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'persisted',
      statsStreamIntervalMs: 0,
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const persistedBaseUrl = 'https://persisted-storage.example';

    const alice = await createAuthedSdk(
      world,
      address,
      persistedBaseUrl,
      'storage-alice',
      'alice'
    );
    await lobbyDb.query(
      `UPDATE users SET access_level = 'admin' WHERE username = $1;`,
      ['storage-alice']
    );

    const roomA = await alice.sdk.createRoom({
      name: 'Persisted Room A',
      visibility: 'public',
      persistenceMode: 'persisted',
    });
    const roomB = await alice.sdk.createRoom({
      name: 'Persisted Room B',
      visibility: 'public',
      persistenceMode: 'persisted',
    });

    const joinedA = await alice.sdk.joinRoom({ roomId: roomA.id });
    const joinedB = await alice.sdk.joinRoom({ roomId: roomB.id });
    await Promise.all([joinedA.state.ready, joinedB.state.ready]);

    // Commit several large ordered events to room A and one to room B.
    for (let i = 0; i < 4; i++) {
      await joinedA.state.ordered.history.push({
        idx: i,
        blob: 'x'.repeat(250),
      });
    }
    await joinedB.state.ordered.note.set('room-b-payload');
    await clock.advanceUntilIdle();

    const beforeSnapRowA = await lobbyDb.query<{
      stored_events: number;
      stored_bytes: string | number;
    }>(`SELECT stored_events, stored_bytes FROM rooms WHERE id = $1;`, [
      roomA.id,
    ]);
    const beforeSnapRowB = await lobbyDb.query<{
      stored_events: number;
      stored_bytes: string | number;
    }>(`SELECT stored_events, stored_bytes FROM rooms WHERE id = $1;`, [
      roomB.id,
    ]);
    expect(beforeSnapRowA.rows[0].stored_events).toBe(4);
    expect(Number(beforeSnapRowA.rows[0].stored_bytes)).toBeGreaterThan(1000);
    expect(beforeSnapRowB.rows[0].stored_events).toBe(1);
    expect(Number(beforeSnapRowB.rows[0].stored_bytes)).toBeGreaterThan(50);

    // /api/admin/stats sums stored rooms, events, and bytes across both rooms for persistedBaseUrl.
    const statsBeforeSnap = (await (
      await alice.uiClient.fetch(`${address}/api/admin/stats`)
    ).json()) as ServerStatsSnapshot;
    const originBefore = statsBeforeSnap.byBaseUrl.find(
      (r) => r.baseUrl === persistedBaseUrl
    );
    expect(originBefore).toBeDefined();
    expect(originBefore!.storedRooms).toBe(2);
    expect(originBefore!.storedEvents).toBe(5);
    expect(originBefore!.storedBytes).toBe(
      Number(beforeSnapRowA.rows[0].stored_bytes) +
        Number(beforeSnapRowB.rows[0].stored_bytes)
    );

    // Replace large history with a tiny value, then commit a snapshot on room A:
    // superseded room_events rows must be pruned and room A's stored_events/stored_bytes must shrink!
    await joinedA.state.ordered.history.set([]);
    await clock.advanceUntilIdle();
    await joinedA.commitSnapshot();
    await clock.advanceUntilIdle();

    const remainingEventsA = await lobbyDb.query<{ event_type: string }>(
      `SELECT event_type FROM room_events WHERE room_id = $1;`,
      [roomA.id]
    );
    expect(remainingEventsA.rows.map((r) => r.event_type)).toEqual(['snapshot']);

    const afterSnapRowA = await lobbyDb.query<{
      stored_events: number;
      stored_bytes: string | number;
    }>(`SELECT stored_events, stored_bytes FROM rooms WHERE id = $1;`, [
      roomA.id,
    ]);
    expect(afterSnapRowA.rows[0].stored_events).toBe(1);
    expect(Number(afterSnapRowA.rows[0].stored_bytes)).toBeLessThan(
      Number(beforeSnapRowA.rows[0].stored_bytes)
    );

    // Even after Alice leaves both rooms, /api/admin/stats still reports the stored totals for persistedBaseUrl.
    await Promise.all([joinedA.leave(), joinedB.leave()]);
    await clock.advanceUntilIdle();

    const statsAfterLeave = (await (
      await alice.uiClient.fetch(`${address}/api/admin/stats`)
    ).json()) as ServerStatsSnapshot;
    const originAfter = statsAfterLeave.byBaseUrl.find(
      (r) => r.baseUrl === persistedBaseUrl
    );
    expect(originAfter).toBeDefined();
    expect(originAfter!.activeGames).toBe(0);
    expect(originAfter!.storedRooms).toBe(2);
    expect(originAfter!.storedEvents).toBe(2); // 1 snapshot in A + 1 event in B
    expect(originAfter!.storedBytes).toBe(
      Number(afterSnapRowA.rows[0].stored_bytes) +
        Number(beforeSnapRowB.rows[0].stored_bytes)
    );
    expect(statsAfterLeave.storedBytesTotal).toBeGreaterThanOrEqual(
      originAfter!.storedBytes
    );

    await server.close();
  });

  test('allows admin to update and reset per-origin policies via POST /api/admin/policy and rejects non-admins', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'relayed',
      statsStreamIntervalMs: 0,
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const targetBaseUrl = 'https://policy-edit-game.example';

    const alice = await createAuthedSdk(
      world,
      address,
      targetBaseUrl,
      'pol-edit-alice',
      'alice'
    );
    const bob = await createAuthedSdk(
      world,
      address,
      targetBaseUrl,
      'pol-edit-bob',
      'bob'
    );

    // Unauthenticated & non-admin requests are rejected.
    const anon = world.createClient();
    expect(
      (
        await anon.fetch(`${address}/api/admin/policy`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            baseUrl: targetBaseUrl,
            approvalLevel: 'p2p_only',
          }),
        })
      ).status
    ).toBe(401);

    expect(
      (
        await bob.uiClient.fetch(`${address}/api/admin/policy`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            baseUrl: targetBaseUrl,
            approvalLevel: 'p2p_only',
          }),
        })
      ).status
    ).toBe(403);

    // Promote Alice to admin.
    await lobbyDb.query(
      `UPDATE users SET access_level = 'admin' WHERE username = $1;`,
      ['pol-edit-alice']
    );

    // Delegated third-party game Bearer token belonging to admin Alice is still rejected!
    expect(
      (
        await alice.netClient.fetch(`${address}/api/admin/policy`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${alice.sdk.session!.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            baseUrl: targetBaseUrl,
            approvalLevel: 'p2p_only',
          }),
        })
      ).status
    ).toBe(403);

    // Create a room under targetBaseUrl; initially it uses default ('relayed').
    const room = await alice.sdk.createRoom({
      name: 'Live Policy Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const aliceRoom = await alice.sdk.joinRoom({ roomId: room.id });
    await clock.advanceUntilIdle();

    const initialStats = (await (
      await alice.uiClient.fetch(`${address}/api/admin/stats`)
    ).json()) as ServerStatsSnapshot;
    const initialRow = initialStats.byBaseUrl.find(
      (r) => r.baseUrl === targetBaseUrl
    );
    expect(initialRow).toBeDefined();
    expect(initialRow!.approvalLevel).toBe('relayed');
    expect(initialRow!.isDefaultPolicy).toBe(true);

    // 1. Admin switches origin to explicit 'p2p_only'.
    const setResp = await alice.uiClient.fetch(
      `${address}/api/admin/policy`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseUrl: targetBaseUrl,
          approvalLevel: 'p2p_only',
        }),
      }
    );
    expect(setResp.status).toBe(200);
    const afterSet = (await setResp.json()) as ServerStatsSnapshot;
    const rowAfterSet = afterSet.byBaseUrl.find(
      (r) => r.baseUrl === targetBaseUrl
    );
    expect(rowAfterSet!.approvalLevel).toBe('p2p_only');
    expect(rowAfterSet!.isDefaultPolicy).toBe(false);
    expect(
      await server.rooms.getEffectiveApprovalLevel(targetBaseUrl)
    ).toBe('p2p_only');

    // 2. Admin switches origin to explicit 'persisted' and persists room events.
    const persistedResp = await alice.uiClient.fetch(
      `${address}/api/admin/policy`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseUrl: targetBaseUrl,
          approvalLevel: 'persisted',
        }),
      }
    );
    expect(persistedResp.status).toBe(200);
    const afterPersisted = (await persistedResp.json()) as ServerStatsSnapshot;
    const rowPersisted = afterPersisted.byBaseUrl.find(
      (r) => r.baseUrl === targetBaseUrl
    );
    expect(rowPersisted!.approvalLevel).toBe('persisted');
    expect(rowPersisted!.isDefaultPolicy).toBe(false);

    const persistedRoom = await alice.sdk.createRoom({
      name: 'Persisted Room To Purge',
      visibility: 'public',
      persistenceMode: 'persisted',
    });
    const joinedPersisted = await alice.sdk.joinRoom({
      roomId: persistedRoom.id,
    });
    await joinedPersisted.state.ready;
    await joinedPersisted.state.ordered.secret.set('should-be-purged');
    await clock.advanceUntilIdle();

    // Also create a child path with its OWN explicit 'persisted' policy to ensure
    // downgrading the parent does NOT delete an explicitly approved child path.
    const childBaseUrl = `${targetBaseUrl}/approved-child`;
    await server.rooms.setBaseUrlPolicy(childBaseUrl, 'persisted');
    const childPlayer = await createAuthedSdk(
      world,
      address,
      childBaseUrl,
      'pol-edit-child',
      'cathy'
    );
    const childRoom = await childPlayer.sdk.createRoom({
      name: 'Child Persisted Room',
      visibility: 'public',
      persistenceMode: 'persisted',
    });
    const joinedChild = await childPlayer.sdk.joinRoom({
      roomId: childRoom.id,
    });
    await joinedChild.state.ready;
    await joinedChild.state.ordered.keep.set('must-survive');
    await clock.advanceUntilIdle();

    expect(
      (
        await lobbyDb.query<{ id: string }>(
          `SELECT id FROM room_events WHERE room_id = $1;`,
          [persistedRoom.id]
        )
      ).rows.length
    ).toBe(1);

    // 3. Admin resets origin back to 'default' (inherits 'relayed', no longer 'persisted'):
    //    policy downgrade is reversible and MUST preserve existing stored data!
    const resetResp = await alice.uiClient.fetch(
      `${address}/api/admin/policy`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseUrl: targetBaseUrl,
          approvalLevel: 'default',
        }),
      }
    );
    expect(resetResp.status).toBe(200);
    const afterReset = (await resetResp.json()) as ServerStatsSnapshot;
    const rowReset = afterReset.byBaseUrl.find(
      (r) => r.baseUrl === targetBaseUrl
    );
    expect(rowReset!.approvalLevel).toBe('relayed');
    expect(rowReset!.isDefaultPolicy).toBe(true);
    expect(rowReset!.storedEvents).toBe(1);
    expect(rowReset!.storedBytes).toBeGreaterThan(0);
    expect(
      await server.rooms.getEffectiveApprovalLevel(targetBaseUrl)
    ).toBe('relayed');

    // Old events are still intact in DB (can be restored by setting policy back to 'persisted').
    expect(
      (
        await lobbyDb.query<{ id: string }>(
          `SELECT id FROM room_events WHERE room_id = $1;`,
          [persistedRoom.id]
        )
      ).rows.length
    ).toBe(1);

    // 4. Explicit purge endpoint rejects anon (401), non-admin (403), and delegated token (403),
    //    and when called by first-party admin drops stored data for targetBaseUrl only!
    expect(
      (
        await anon.fetch(`${address}/api/admin/purge-data`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ baseUrl: targetBaseUrl }),
        })
      ).status
    ).toBe(401);
    expect(
      (
        await bob.uiClient.fetch(`${address}/api/admin/purge-data`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ baseUrl: targetBaseUrl }),
        })
      ).status
    ).toBe(403);
    expect(
      (
        await alice.netClient.fetch(`${address}/api/admin/purge-data`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${alice.sdk.session!.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ baseUrl: targetBaseUrl }),
        })
      ).status
    ).toBe(403);

    const purgeResp = await alice.uiClient.fetch(
      `${address}/api/admin/purge-data`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl: targetBaseUrl }),
      }
    );
    expect(purgeResp.status).toBe(200);
    const afterPurge = (await purgeResp.json()) as ServerStatsSnapshot;
    const rowAfterPurge = afterPurge.byBaseUrl.find(
      (r) => r.baseUrl === targetBaseUrl
    );
    expect(rowAfterPurge!.storedEvents).toBe(0);
    expect(rowAfterPurge!.storedBytes).toBe(0);
    expect(
      (
        await lobbyDb.query<{ id: string }>(
          `SELECT id FROM room_events WHERE room_id = $1;`,
          [persistedRoom.id]
        )
      ).rows.length
    ).toBe(0);

    // Child origin's stored data remains untouched.
    expect(
      (
        await lobbyDb.query<{ id: string }>(
          `SELECT id FROM room_events WHERE room_id = $1;`,
          [childRoom.id]
        )
      ).rows.length
    ).toBe(1);
    const childRowAfter = afterPurge.byBaseUrl.find(
      (r) => r.baseUrl === childBaseUrl
    );
    expect(childRowAfter!.storedEvents).toBe(1);
    expect(childRowAfter!.storedBytes).toBeGreaterThan(0);

    await Promise.all([joinedPersisted.leave(), joinedChild.leave()]);

    // Invalid inputs return 400.
    expect(
      (
        await alice.uiClient.fetch(`${address}/api/admin/policy`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            baseUrl: '(direct)',
            approvalLevel: 'denied',
          }),
        })
      ).status
    ).toBe(400);
    expect(
      (
        await alice.uiClient.fetch(`${address}/api/admin/policy`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            baseUrl: targetBaseUrl,
            approvalLevel: 'bogus',
          }),
        })
      ).status
    ).toBe(400);

    await aliceRoom.leave();
    await server.close();
  });

  test('admin can inspect rooms per origin and close, purge data, or delete rooms', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'relayed',
      statsStreamIntervalMs: 0,
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();

    const gameUrl = 'https://wormy-admin.example';
    const otherGameUrl = 'https://other-admin.example';
    await server.rooms.setBaseUrlPolicy(gameUrl, 'persisted', 'test');
    await server.rooms.setBaseUrlPolicy(otherGameUrl, 'persisted', 'test');

    const admin = await createAuthedSdk(
      world,
      address,
      gameUrl,
      'roomadmin-alice',
      'alice',
      { latency: 10, autoStatsReporting: false }
    );
    const player = await createAuthedSdk(
      world,
      address,
      gameUrl,
      'roomadmin-bob',
      'bob',
      { latency: 15, autoStatsReporting: false }
    );
    const otherPlayer = await createAuthedSdk(
      world,
      address,
      otherGameUrl,
      'roomadmin-cathy',
      'cathy',
      { latency: 10, autoStatsReporting: false }
    );
    const anon = world.createClient();

    await lobbyDb.query(
      `UPDATE users SET access_level = 'admin' WHERE username = $1;`,
      ['roomadmin-alice']
    );

    // Verify /admin/stats HTML includes the per-origin room drill-down UI.
    const pageResp = await admin.uiClient.fetch(`${address}/admin/stats`);
    expect(pageResp.status).toBe(200);
    const html = await pageResp.text();
    expect(html).toContain('origin-rooms-section');
    expect(html).toContain('rooms-include-closed');
    expect(html).toContain('data-inspect-url');

    // Create two persisted rooms on gameUrl and one on otherGameUrl.
    const roomAInfo = await admin.sdk.createRoom({
      name: 'Wormy Room A',
      visibility: 'public',
      persistenceMode: 'persisted',
    });
    const roomBInfo = await admin.sdk.createRoom({
      name: 'Wormy Room B',
      visibility: 'public',
      persistenceMode: 'persisted',
    });
    const otherRoomInfo = await otherPlayer.sdk.createRoom({
      name: 'Other Game Room',
      visibility: 'public',
      persistenceMode: 'persisted',
    });

    const adminRoomA = await admin.sdk.joinRoom({ roomId: roomAInfo.id });
    const playerRoomA = await player.sdk.joinRoom({ roomId: roomAInfo.id });
    await Promise.all([
      adminRoomA.waitForMesh([playerRoomA.clientId]),
      playerRoomA.waitForMesh([adminRoomA.clientId]),
    ]);

    const adminRoomB = await admin.sdk.joinRoom({ roomId: roomBInfo.id });
    const otherRoom = await otherPlayer.sdk.joinRoom({
      roomId: otherRoomInfo.id,
    });

    // Commit persisted events in room A, room B, and otherRoom, and send P2P data in room A.
    const stateA = adminRoomA.defineState({ score: 0 });
    await stateA.ordered.score.set(42);
    const stateB = adminRoomB.defineState({ score: 0 });
    await stateB.ordered.score.set(99);
    const otherState = otherRoom.defineState({ score: 0 });
    await otherState.ordered.score.set(7);

    playerRoomA.mesh.broadcast('transient', {
      type: 'cursor',
      payload: 'p'.repeat(400),
    });
    await clock.advanceBy(1_500);
    await Promise.all([
      adminRoomA.state.flush(),
      adminRoomB.state.flush(),
      otherRoom.state.flush(),
    ]);
    await playerRoomA.reportStatsNow();
    await clock.advanceUntilIdle();
    await adminRoomA.reportStatsNow();
    await clock.advanceBy(100);

    // 1. Auth enforcement: anon (401), non-admin (403), delegated admin token (403).
    const encodedUrl = encodeURIComponent(gameUrl);
    expect(
      (await anon.fetch(`${address}/api/admin/rooms?baseUrl=${encodedUrl}`))
        .status
    ).toBe(401);
    expect(
      (
        await player.uiClient.fetch(
          `${address}/api/admin/rooms?baseUrl=${encodedUrl}`
        )
      ).status
    ).toBe(403);
    expect(
      (
        await admin.netClient.fetch(
          `${address}/api/admin/rooms?baseUrl=${encodedUrl}`,
          { headers: { Authorization: `Bearer ${admin.sdk.session!.token}` } }
        )
      ).status
    ).toBe(403);

    for (const [method, path] of [
      ['POST', `/api/admin/rooms/${roomAInfo.id}/purge-data`],
      ['POST', `/api/admin/rooms/${roomAInfo.id}/close`],
      ['DELETE', `/api/admin/rooms/${roomAInfo.id}`],
    ] as const) {
      expect((await anon.fetch(`${address}${path}`, { method })).status).toBe(
        401
      );
      expect(
        (await player.uiClient.fetch(`${address}${path}`, { method })).status
      ).toBe(403);
      expect(
        (
          await admin.netClient.fetch(`${address}${path}`, {
            method,
            headers: { Authorization: `Bearer ${admin.sdk.session!.token}` },
          })
        ).status
      ).toBe(403);
    }

    // Missing baseUrl returns 400.
    expect(
      (await admin.uiClient.fetch(`${address}/api/admin/rooms`)).status
    ).toBe(400);

    // 2. Inspect rooms for gameUrl: returns only room A and room B with live peers & traffic.
    const listResp = await admin.uiClient.fetch(
      `${address}/api/admin/rooms?baseUrl=${encodedUrl}`
    );
    expect(listResp.status).toBe(200);
    const listData = (await listResp.json()) as AdminOriginRoomsResponse;
    expect(listData.baseUrl).toBe(gameUrl);
    expect(listData.rooms.map((r) => r.id).sort((a, b) => a - b)).toEqual(
      [roomAInfo.id, roomBInfo.id].sort((a, b) => a - b)
    );

    const entryA = listData.rooms.find((r) => r.id === roomAInfo.id)!;
    expect(entryA.name).toBe('Wormy Room A');
    expect(entryA.creatorAlias).toBe('alice');
    expect(entryA.activePlayers).toBe(2);
    expect(entryA.connectedPeers).toBe(2);
    expect(entryA.peers).toHaveLength(2);
    expect(entryA.peers.some((p) => p.isBroadcaster)).toBe(true);
    expect(entryA.peers.map((p) => p.alias).sort()).toEqual(['alice', 'bob']);
    expect(entryA.playTimeMs).toBeGreaterThanOrEqual(1_500);
    expect(entryA.storedEvents).toBeGreaterThanOrEqual(1);
    expect(entryA.storedBytes).toBeGreaterThan(0);
    expect(entryA.serverBytesTotal).toBeGreaterThan(0);
    expect(entryA.p2pBytesTotal).toBeGreaterThan(0);
    expect(entryA.closedAt).toBeNull();

    const entryB = listData.rooms.find((r) => r.id === roomBInfo.id)!;
    expect(entryB.activePlayers).toBe(1);
    expect(entryB.storedEvents).toBeGreaterThanOrEqual(1);
    expect(entryB.storedBytes).toBeGreaterThan(0);

    // 3. Purge stored data for room A only; room B and otherRoom remain untouched.
    const purgeResp = await admin.uiClient.fetch(
      `${address}/api/admin/rooms/${roomAInfo.id}/purge-data`,
      { method: 'POST' }
    );
    expect(purgeResp.status).toBe(200);
    const purgePayload = (await purgeResp.json()) as {
      ok: boolean;
      roomId: number;
      stats: ServerStatsSnapshot;
    };
    expect(purgePayload.ok).toBe(true);
    expect(purgePayload.roomId).toBe(roomAInfo.id);

    const afterPurgeList = (await (
      await admin.uiClient.fetch(
        `${address}/api/admin/rooms?baseUrl=${encodedUrl}`
      )
    ).json()) as AdminOriginRoomsResponse;
    const purgedEntryA = afterPurgeList.rooms.find(
      (r) => r.id === roomAInfo.id
    )!;
    const intactEntryB = afterPurgeList.rooms.find(
      (r) => r.id === roomBInfo.id
    )!;
    expect(purgedEntryA.storedEvents).toBe(0);
    expect(purgedEntryA.storedBytes).toBe(0);
    expect(intactEntryB.storedEvents).toBeGreaterThanOrEqual(1);
    expect(intactEntryB.storedBytes).toBeGreaterThan(0);

    // 4. Close room A: evicts connected peers, marks closedAt, hides by default, shows with includeClosed=true.
    let playerDisconnectReason: string | undefined;
    playerRoomA.onConnectionChange((evt) => {
      if (evt.status === 'disconnected') {
        playerDisconnectReason = evt.reason;
      }
    });

    const closeResp = await admin.uiClient.fetch(
      `${address}/api/admin/rooms/${roomAInfo.id}/close`,
      { method: 'POST' }
    );
    expect(closeResp.status).toBe(200);
    await clock.advanceBy(100);
    expect(playerDisconnectReason).toBe('room-closed');

    const openOnlyList = (await (
      await admin.uiClient.fetch(
        `${address}/api/admin/rooms?baseUrl=${encodedUrl}`
      )
    ).json()) as AdminOriginRoomsResponse;
    expect(openOnlyList.rooms.map((r) => r.id)).toEqual([roomBInfo.id]);

    const withClosedList = (await (
      await admin.uiClient.fetch(
        `${address}/api/admin/rooms?baseUrl=${encodedUrl}&includeClosed=true`
      )
    ).json()) as AdminOriginRoomsResponse;
    const closedEntryA = withClosedList.rooms.find(
      (r) => r.id === roomAInfo.id
    )!;
    expect(closedEntryA).toBeDefined();
    expect(closedEntryA.closedAt).not.toBeNull();
    expect(closedEntryA.activePlayers).toBe(0);
    expect(closedEntryA.connectedPeers).toBe(0);

    // Joining the closed room should now fail.
    await expect(
      player.sdk.joinRoom({ roomId: roomAInfo.id })
    ).rejects.toThrow();

    // 5. Permanently delete room B (while active): evicts peer, deletes room & events, updates aggregate stats.
    let adminBDisconnectReason: string | undefined;
    adminRoomB.onConnectionChange((evt) => {
      if (evt.status === 'disconnected') {
        adminBDisconnectReason = evt.reason;
      }
    });

    const deleteResp = await admin.uiClient.fetch(
      `${address}/api/admin/rooms/${roomBInfo.id}`,
      { method: 'DELETE' }
    );
    expect(deleteResp.status).toBe(200);
    const deletePayload = (await deleteResp.json()) as {
      ok: boolean;
      roomId: number;
      stats: ServerStatsSnapshot;
    };
    expect(deletePayload.ok).toBe(true);
    expect(deletePayload.roomId).toBe(roomBInfo.id);
    await clock.advanceBy(100);
    expect(adminBDisconnectReason).toBe('room-closed');

    // Room B and its room_events are gone from DB; aggregate storedBytes for gameUrl is now 0.
    const gameRowAfterDelete = deletePayload.stats.byBaseUrl.find(
      (r) => r.baseUrl === gameUrl
    );
    expect(gameRowAfterDelete?.storedEvents ?? 0).toBe(0);
    expect(gameRowAfterDelete?.storedBytes ?? 0).toBe(0);
    expect(
      (
        await lobbyDb.query<{ id: number }>(
          `SELECT id FROM rooms WHERE id = $1;`,
          [roomBInfo.id]
        )
      ).rows.length
    ).toBe(0);
    expect(
      (
        await lobbyDb.query<{ id: string }>(
          `SELECT id FROM room_events WHERE room_id = $1;`,
          [roomBInfo.id]
        )
      ).rows.length
    ).toBe(0);

    // Deleting again returns 404.
    expect(
      (
        await admin.uiClient.fetch(
          `${address}/api/admin/rooms/${roomBInfo.id}`,
          { method: 'DELETE' }
        )
      ).status
    ).toBe(404);

    // Other origin's room and data are completely unaffected.
    const otherList = (await (
      await admin.uiClient.fetch(
        `${address}/api/admin/rooms?baseUrl=${encodeURIComponent(otherGameUrl)}`
      )
    ).json()) as AdminOriginRoomsResponse;
    expect(otherList.rooms.map((r) => r.id)).toEqual([otherRoomInfo.id]);
    expect(otherList.rooms[0].storedEvents).toBeGreaterThanOrEqual(1);

    await adminRoomA.leave();
    await playerRoomA.leave();
    await adminRoomB.leave();
    await otherRoom.leave();
    await server.close();
  });
});
