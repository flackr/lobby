import http from 'node:http';
import { WebSocketServer as WsWebSocketServer } from 'ws';
import serveStatic from 'serve-static';
import finalhandler from 'finalhandler';
import formidable from 'formidable';
import { defaultClockAPI } from '../common/interfaces.ts';
import type { WebSocketInterface, ClockAPI } from '../common/interfaces.ts';
import type { PGInterface } from './types.ts';

import {
  AuthenticationHandler,
  hasScope,
  isFirstPartySession,
  type RegistrationData,
  type VerificationData,
} from './user.ts';
import { FriendsHandler } from './friends.ts';
import { normalizeUrlBase, RoomsHandler } from './rooms.ts';
import { SignalingHandler } from './signaling.ts';
import { renderStatsPage } from './stats_page.ts';
import {
  renderAdminAuthErrorPage,
  renderServerStatsPage,
} from './server_stats_page.ts';
import { renderAdminUsersPage } from './admin_users_page.ts';
import { MaintenanceHandler } from './maintenance.ts';
import type { AvatarConfig } from '../common/avatar.ts';
import {
  DEFAULT_TURN_POLICY,
  VALID_APPROVAL_LEVELS,
  type ApprovalLevel,
  type KeyAlgorithm,
  type PersistenceMode,
  type RoomVisibility,
  type Session,
  type SigningMode,
  type TurnPolicy,
  type UserAccessLevel,
} from '../common/types.ts';
import {
  parseTurnPolicyString,
  type ServerTurnConfig,
} from './turn.ts';

// Default backlog size for http server listen calls.
const BACKLOG = 511;
const SPA_ROUTES = new Set([
  '/',
  '/login',
  '/register',
  '/guest',
  '/profile',
  '/sessions',
  '/avatar',
  '/friends',
  '/authorize',
]);

type MailOptions = {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
};
type SentMessageInfo = {
  messageId: string; // E.g. <uuid@gmail.com>
};

export type TransportInterface = {
  sendMail(mailOptions: MailOptions): Promise<SentMessageInfo>;
};

export type ServerInterface = {
  listen(port: number, hostname: string, backlog: number, callback: () => void);
  close(callback: (value: Error | undefined) => void);
};
export type WebSocketServerOptions = {
  server?: ServerInterface;
}
export type WebSocketServerInterface = {
  on(
    event: 'connection',
    listener: (
      websocket: WebSocketInterface,
      req?: http.IncomingMessage
    ) => void
  ): void;
  on(event: 'error', listener: (...args: unknown[]) => void): void;
  on(event: 'close', listener: () => void): void;
  close?(callback?: (err?: Error) => void): void;
};
export type WebSocketServerConstructor = new (
  options: WebSocketServerOptions
) => WebSocketServerInterface;
export type ServerIncomingMessage = {
  url: string;
  method: string;
};
export interface ServerResponseInterface {
  writeHead: (statusCode: number, headers: {[key: string]: string | number}) => void;
  end: () => void;
}
export type ServerCallback = (req: http.IncomingMessage, res: ServerResponseInterface | http.ServerResponse) => void;
export type createServerInterface = (callback: ServerCallback) => ServerInterface;

interface ServerConfig {
  db: PGInterface;
  transport: TransportInterface;
  clock: ClockAPI;
  port: number;
  emailFrom: string;
  crypto: Crypto;
  safeNames: boolean;
  defaultBaseUrlApproval: ApprovalLevel;
  defaultTurnPolicy?: TurnPolicy;
  turnConfig?: ServerTurnConfig;
  relayBeforeP2p?: boolean;
  bcryptSaltRounds?: number;
  limits: LimitsConfig;
  cleanupDelays: CleanupConfig;
  maintenanceIntervalMs?: number;
  statsStreamIntervalMs?: number;
  statsRateWindowMs?: number;
  wsHeartbeatIntervalMs?: number;
  broadcasterSwitchCooldownMs?: number;
  broadcasterReconnectGraceMs?: number;
  appLivenessIdleMs?: number;
  appLivenessProbeTimeoutMs?: number;
  appLivenessRecentThresholdMs?: number;
  emptyP2pRoomCleanupMs?: number;
  iceServers?: RTCIceServer[];
  allowedOrigins?: string[];
  hostname?: string;
  basePath?: string;
  createServer?: createServerInterface;
  WebSocketServer?: WebSocketServerConstructor;
}

const requiredConfig = [
  'db',
  'transport',
  'port',
  'emailFrom',
];
const defaultConfig: Partial<ServerConfig> = {
  clock: defaultClockAPI,
  crypto: globalThis.crypto,
  safeNames: false,
  defaultBaseUrlApproval: 'relayed',
  defaultTurnPolicy: { ...DEFAULT_TURN_POLICY },
  limits: {
    authCodeMinutes: 5,
    verificationCodeMinutes: 30,
    verificationEmailCooldownSeconds: 60,
    maxVerificationEmailsPerHour: 100,
    maxVerificationEmailsPerIPPerHour: 40,
    maxCreatedUsersPerIPPerHour: 20,
    maxFailedLoginsPerIPPerHour: 20,
    maxFailedLoginsPerUserPerHour: 10,
  },
  cleanupDelays: {
    unverifiedUserDays: 7,
    inactiveSessionDays: 30,
    inactiveUserDays: 365,
    inactiveRoomDays: 60,
    inactiveP2pRoomMinutes: 5,
  },
};

export interface LimitsConfig {
  authCodeMinutes: number;
  verificationCodeMinutes: number;
  verificationEmailCooldownSeconds: number;
  maxVerificationEmailsPerHour: number;
  maxVerificationEmailsPerIPPerHour: number;
  maxCreatedUsersPerIPPerHour: number;
  maxFailedLoginsPerIPPerHour: number;
  maxFailedLoginsPerUserPerHour: number;
}

export interface CleanupConfig {
  unverifiedUserDays: number;
  inactiveSessionDays: number;
  inactiveUserDays: number;
  inactiveRoomDays: number;
  /** Minutes after becoming empty/inactive before deleting non-persisted (`p2p_only`) rooms (default 5; 0 disables). */
  inactiveP2pRoomMinutes?: number;
}

export type ServerAddress = string;

const DEFAULT_PORT = 8000;

function requestIp(req: http.IncomingMessage): string {
  // TODO: Maybe use first address from x-forwarded-for header?
  return (req.headers['x-real-ip'] as string) || req.socket.remoteAddress;
}

function mergeDefined<T extends object>(
  defaults: Partial<T>,
  overrides?: Partial<T>
): T {
  const merged: Record<string, unknown> = { ...defaults };
  if (overrides) {
    for (const [key, value] of Object.entries(overrides)) {
      if (value !== undefined) {
        merged[key] = value;
      }
    }
  }
  return merged as T;
}
export class Server {
  #config: ServerConfig;
  #server: ServerInterface;
  #wss: WebSocketServerInterface;
  #serve: serveStatic.RequestHandler<http.ServerResponse<http.IncomingMessage>>;
  #authHandler: AuthenticationHandler;
  #friendsHandler: FriendsHandler;
  #roomsHandler: RoomsHandler;
  #signalingHandler: SignalingHandler;
  #maintenanceHandler: MaintenanceHandler;

  constructor(config: Partial<ServerConfig>) {
    for (const key of requiredConfig) {
      if (config[key] === undefined) {
        throw new Error(`Missing required server config: ${key}`);
      }
    }
    this.#config = {
      ...mergeDefined<ServerConfig>(defaultConfig, config),
      limits: mergeDefined<LimitsConfig>(defaultConfig.limits, config.limits),
      cleanupDelays: mergeDefined<CleanupConfig>(
        defaultConfig.cleanupDelays,
        config.cleanupDelays
      ),
    };
    this.#server = (this.#config.createServer || http.createServer)(
      this.#onRequest
    );
    this.#serve = serveStatic('./dist');
    this.#authHandler = new AuthenticationHandler({
      clock: this.#config.clock,
      db: this.#config.db,
      transport: this.#config.transport,
      emailFrom: this.#config.emailFrom,
      safeNames: this.#config.safeNames,
      limits: this.#config.limits,
      crypto: this.#config.crypto,
      bcryptSaltRounds: this.#config.bcryptSaltRounds,
      inactiveSessionDays: this.#config.cleanupDelays.inactiveSessionDays,
    });
    this.#friendsHandler = new FriendsHandler(this.#config.db);
    this.#roomsHandler = new RoomsHandler({
      db: this.#config.db,
      defaultBaseUrlApproval: this.#config.defaultBaseUrlApproval,
      defaultTurnPolicy: this.#config.defaultTurnPolicy,
    });
    this.#signalingHandler = new SignalingHandler({
      db: this.#config.db,
      crypto: this.#config.crypto,
      authHandler: this.#authHandler,
      roomsHandler: this.#roomsHandler,
      clock: this.#config.clock,
      iceServers: this.#config.iceServers,
      turnConfig: this.#config.turnConfig,
      relayBeforeP2p: this.#config.relayBeforeP2p,
      statsStreamIntervalMs: this.#config.statsStreamIntervalMs,
      statsRateWindowMs: this.#config.statsRateWindowMs,
      wsHeartbeatIntervalMs: this.#config.wsHeartbeatIntervalMs,
      broadcasterSwitchCooldownMs: this.#config.broadcasterSwitchCooldownMs,
      broadcasterReconnectGraceMs: this.#config.broadcasterReconnectGraceMs,
      appLivenessIdleMs: this.#config.appLivenessIdleMs,
      appLivenessProbeTimeoutMs: this.#config.appLivenessProbeTimeoutMs,
      appLivenessRecentThresholdMs: this.#config.appLivenessRecentThresholdMs,
      emptyP2pRoomCleanupMs: this.#config.emptyP2pRoomCleanupMs ?? 0,
    });
    this.#maintenanceHandler = new MaintenanceHandler({
      db: this.#config.db,
      clock: this.#config.clock,
      cleanupDelays: this.#config.cleanupDelays,
      limits: this.#config.limits,
      getActiveRoomIds: () => this.#signalingHandler.getActiveRoomIds(),
    });
    if (
      this.#config.maintenanceIntervalMs &&
      this.#config.maintenanceIntervalMs > 0
    ) {
      this.#maintenanceHandler.start(this.#config.maintenanceIntervalMs);
    }
    const WSS =
      this.#config.WebSocketServer ||
      (WsWebSocketServer as unknown as WebSocketServerConstructor);
    this.#wss = new WSS({ server: this.#server });
    this.#signalingHandler.attach(this.#wss);
  }

  get rooms(): RoomsHandler {
    return this.#roomsHandler;
  }

  get maintenance(): MaintenanceHandler {
    return this.#maintenanceHandler;
  }

  get signaling(): SignalingHandler {
    return this.#signalingHandler;
  }

  listen(): Promise<ServerAddress> {
    return new Promise((resolve) => {
      const port = this.#config.port || DEFAULT_PORT;
      const host = this.#config.hostname || '127.0.0.1';
      this.#server.listen(port, host, BACKLOG, () => {
        const address = `http://${host}:${port}`;
        resolve(address);
      });
    });
  }

  async close(): Promise<Error> {
    this.#maintenanceHandler.stop();
    await this.#signalingHandler.stop();
    return new Promise((resolve) => {
      const closeHttp = () => {
        this.#server.close(resolve);
      };
      if (this.#wss.close) {
        this.#wss.close(() => closeHttp());
      } else {
        closeHttp();
      }
    });
  }

  #extractAuthToken(req: http.IncomingMessage): string | undefined {
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string') {
      const match = authHeader.match(/^Bearer\s+(\S+)$/i);
      if (match) {
        return match[1];
      }
    }
    const rawCookie = req.headers.cookie || '';
    const cookies = Object.fromEntries(
      rawCookie
        .split(';')
        .filter((c) => c.includes('='))
        .map((c) => {
          const idx = c.indexOf('=');
          return [c.slice(0, idx).trim(), c.slice(idx + 1).trim()];
        })
    );
    return cookies.sessionid;
  }

  async #parseBody(req: http.IncomingMessage): Promise<Record<string, string>> {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (contentType.includes('application/json')) {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        return {};
      }
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const result: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (v !== undefined && v !== null) {
          result[k] = typeof v === 'string' ? v : JSON.stringify(v);
        }
      }
      return result;
    }
    const form = formidable({});
    const fields = (await form.parse(req))[0];
    const result: Record<string, string> = {};
    for (const [k, v] of Object.entries(fields)) {
      if (v && v.length > 0) {
        result[k] = v[0];
      }
    }
    return result;
  }

  async #parseRawJsonBody(
    req: http.IncomingMessage
  ): Promise<Record<string, unknown>> {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (contentType.includes('application/json')) {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        return {};
      }
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Expected JSON object');
      }
      return parsed as Record<string, unknown>;
    }
    return await this.#parseBody(req);
  }

  #corsHeaders(req: http.IncomingMessage): { [key: string]: number | string } {
    const headers: { [key: string]: number | string } = {
      'Access-Control-Allow-Methods': 'OPTIONS, POST, GET, DELETE, PATCH',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': 2592000, // 30 days
    };
    const origin = req.headers.origin;
    if (origin) {
      if (this.#config.allowedOrigins) {
        if (this.#config.allowedOrigins.includes(origin)) {
          headers['Access-Control-Allow-Origin'] = origin;
          headers['Access-Control-Allow-Credentials'] = 'true';
          headers['Vary'] = 'Origin';
        }
      } else {
        // When no explicit allowlist is configured, allow non-credentialed
        // cross-origin game API requests (Bearer token / auth-code exchange / preflight)
        // without enabling Access-Control-Allow-Credentials.
        const isNonCredentialedApi =
          req.method === 'OPTIONS' ||
          req.url === '/api/auth/token' ||
          (typeof req.headers.authorization === 'string' &&
            /^Bearer\s+\S+$/i.test(req.headers.authorization));
        if (isNonCredentialedApi) {
          headers['Access-Control-Allow-Origin'] = '*';
        }
      }
    }
    return headers;
  }

  #onRequest = async (
    req: http.IncomingMessage,
    res: ServerResponseInterface | http.ServerResponse
  ) => {
    const headers = this.#corsHeaders(req);
    try {
      await this.#handleRequest(req, res, headers);
    } catch (err) {
      console.error('Unhandled request error:', err);
      const alreadySent =
        'headersSent' in res ? Boolean(res.headersSent) : false;
      if (!alreadySent) {
        res.writeHead(500, {
          ...headers,
          'Content-Type': 'application/json',
        });
        res.end(JSON.stringify({ message: 'Internal server error' }));
      }
    }
  };

  async #requireAdminSession(
    req: http.IncomingMessage,
    res: ServerResponseInterface | http.ServerResponse,
    headers: { [key: string]: number | string },
    isHtml: boolean = false
  ): Promise<Session | null> {
    const token = this.#extractAuthToken(req);
    const session = await this.#authHandler.getSession(requestIp(req), token);
    if (!session) {
      if (isHtml) {
        res.writeHead(401, {
          ...headers,
          'Content-Type': 'text/html; charset=utf-8',
        });
        res.end(renderAdminAuthErrorPage(401));
      } else {
        res.writeHead(401, { ...headers, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Unauthorized' }));
      }
      return null;
    }
    const isAdmin = await this.#authHandler.isAdminSession(session);
    if (!isAdmin) {
      if (isHtml) {
        res.writeHead(403, {
          ...headers,
          'Content-Type': 'text/html; charset=utf-8',
        });
        res.end(renderAdminAuthErrorPage(403));
      } else {
        res.writeHead(403, { ...headers, 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({ message: 'Forbidden: Admin access required' })
        );
      }
      return null;
    }
    return session;
  }

  #handleRequest = async (
    req: http.IncomingMessage,
    res: ServerResponseInterface | http.ServerResponse,
    headers: { [key: string]: number | string }
  ) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, headers);
      res.end();
      return;
    }
    if (!['POST', 'GET', 'DELETE', 'PATCH'].includes(req.method)) {
      res.writeHead(405, { ...headers, 'Content-Type': 'text/plain' });
      res.end(`${req.method} is not allowed for the request.`);
      return;
    }
    const reqPath = (req.url || '/').split('?')[0];
    if (reqPath === '/stats' && req.method === 'GET') {
      res.writeHead(200, {
        ...headers,
        'Content-Type': 'text/html; charset=utf-8',
      });
      res.end(renderStatsPage());
      return;
    }
    if (reqPath === '/api/stats' && req.method === 'GET') {
      res.writeHead(200, {
        ...headers,
        'Content-Type': 'application/json',
      });
      res.end(
        JSON.stringify(
          this.#signalingHandler.getLiveStats({ includeHistory: true })
        )
      );
      return;
    }
    if (reqPath === '/api/stats/history' && req.method === 'GET') {
      const usage = await this.#maintenanceHandler.getUsageStatistics();
      res.writeHead(200, {
        ...headers,
        'Content-Type': 'application/json',
      });
      res.end(JSON.stringify(usage));
      return;
    }
    if ((reqPath === '/admin' || reqPath === '/admin/') && req.method === 'GET') {
      if (!(await this.#requireAdminSession(req, res, headers, true))) {
        return;
      }
      res.writeHead(302, { ...headers, Location: '/admin/stats' });
      res.end();
      return;
    }
    if (
      (reqPath === '/admin/users' || reqPath === '/admin/users/') &&
      req.method === 'GET'
    ) {
      if (!(await this.#requireAdminSession(req, res, headers, true))) {
        return;
      }
      res.writeHead(200, {
        ...headers,
        'Content-Type': 'text/html; charset=utf-8',
      });
      res.end(renderAdminUsersPage());
      return;
    }
    if (reqPath === '/api/admin/users' && req.method === 'GET') {
      if (!(await this.#requireAdminSession(req, res, headers))) {
        return;
      }
      const parsedUrl = new URL(req.url || '/', 'http://localhost');
      const pageParam = parseInt(parsedUrl.searchParams.get('page') || '1', 10);
      const pageSizeParam = parseInt(
        parsedUrl.searchParams.get('pageSize') || '50',
        10
      );
      const result = await this.#authHandler.adminListUsers({
        search: parsedUrl.searchParams.get('search') || '',
        filter: parsedUrl.searchParams.get('filter') || 'all',
        sort: parsedUrl.searchParams.get('sort') || 'active',
        dir: parsedUrl.searchParams.get('dir') || 'desc',
        page: Number.isFinite(pageParam) ? pageParam : 1,
        pageSize: Number.isFinite(pageSizeParam) ? pageSizeParam : 50,
        onlinePresence: this.#signalingHandler.getOnlineUserPresence(),
      });
      res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
      return;
    }
    const adminUserMatch = reqPath.match(
      /^\/api\/admin\/users\/(\d+)(?:\/(password|ban|access-level|profile|revoke-sessions))?$/
    );
    if (adminUserMatch) {
      const targetUserId = parseInt(adminUserMatch[1], 10);
      const action = adminUserMatch[2];
      if (!action && req.method === 'GET') {
        if (!(await this.#requireAdminSession(req, res, headers))) {
          return;
        }
        const detail = await this.#authHandler.adminGetUserDetail(
          targetUserId,
          this.#signalingHandler.getOnlineUserPresence()
        );
        if (!detail) {
          res.writeHead(404, {
            ...headers,
            'Content-Type': 'application/json',
          });
          res.end(JSON.stringify({ message: 'User not found' }));
          return;
        }
        res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
        res.end(JSON.stringify(detail));
        return;
      }
      if (!action && req.method === 'DELETE') {
        const adminSession = await this.#requireAdminSession(req, res, headers);
        if (!adminSession) return;
        const parsedUrl = new URL(req.url || '/', 'http://localhost');
        const force =
          parsedUrl.searchParams.get('force') === 'true' ||
          parsedUrl.searchParams.get('force') === '1';
        this.#signalingHandler.disconnectUser(
          targetUserId,
          'Account deleted by admin'
        );
        const result = await this.#authHandler.adminDeleteUser(
          adminSession.user_id,
          targetUserId,
          {
            force,
            onEvictRoom: (roomId) => {
              this.#signalingHandler.evictRoom(
                roomId,
                'Room removed with deleted user',
                { clearTraffic: true }
              );
            },
          }
        );
        res.writeHead(result.resultCode, {
          ...headers,
          'Content-Type': 'application/json',
        });
        res.end(JSON.stringify({ message: result.message }));
        return;
      }
      if (action && req.method === 'POST') {
        const adminSession = await this.#requireAdminSession(req, res, headers);
        if (!adminSession) return;
        let body: Record<string, string>;
        try {
          body = await this.#parseBody(req);
        } catch {
          res.writeHead(400, {
            ...headers,
            'Content-Type': 'application/json',
          });
          res.end(JSON.stringify({ message: 'Invalid request body' }));
          return;
        }
        if (action === 'password') {
          const revokeSessions =
            body.revokeSessions === 'true' || body.revokeSessions === '1';
          const result = await this.#authHandler.adminSetUserPassword(
            targetUserId,
            body.password || '',
            { revokeSessions }
          );
          if (result.resultCode === 200 && revokeSessions) {
            this.#signalingHandler.disconnectUser(
              targetUserId,
              'Password reset by admin'
            );
          }
          res.writeHead(result.resultCode, {
            ...headers,
            'Content-Type': 'application/json',
          });
          res.end(
            JSON.stringify({
              message: result.message,
              revokedSessions: result.revokedSessions,
            })
          );
          return;
        }
        if (action === 'ban') {
          const banned = body.banned === 'true' || body.banned === '1';
          const result = await this.#authHandler.adminSetUserBan(
            adminSession.user_id,
            targetUserId,
            banned,
            body.reason !== undefined ? body.reason : null
          );
          if (result.resultCode === 200 && banned) {
            this.#signalingHandler.disconnectUser(
              targetUserId,
              'Account suspended'
            );
          }
          res.writeHead(result.resultCode, {
            ...headers,
            'Content-Type': 'application/json',
          });
          res.end(JSON.stringify({ message: result.message }));
          return;
        }
        if (action === 'access-level') {
          const result = await this.#authHandler.adminSetUserAccessLevel(
            adminSession.user_id,
            targetUserId,
            (body.accessLevel || '') as UserAccessLevel
          );
          res.writeHead(result.resultCode, {
            ...headers,
            'Content-Type': 'application/json',
          });
          res.end(JSON.stringify({ message: result.message }));
          return;
        }
        if (action === 'profile') {
          const result = await this.#authHandler.adminUpdateUserProfile(
            targetUserId,
            {
              alias: body.alias !== undefined ? body.alias : undefined,
              verifyEmail:
                body.verifyEmail === 'true' || body.verifyEmail === '1',
              clearPendingEmail:
                body.clearPendingEmail === 'true' ||
                body.clearPendingEmail === '1',
            }
          );
          res.writeHead(result.resultCode, {
            ...headers,
            'Content-Type': 'application/json',
          });
          res.end(JSON.stringify({ message: result.message }));
          return;
        }
        if (action === 'revoke-sessions') {
          const sessionId =
            body.sessionId !== undefined && body.sessionId !== ''
              ? parseInt(body.sessionId, 10)
              : undefined;
          const result = await this.#authHandler.adminRevokeUserSessions(
            targetUserId,
            Number.isFinite(sessionId) ? sessionId : undefined
          );
          if (result.resultCode === 200) {
            if (sessionId !== undefined && Number.isFinite(sessionId)) {
              this.#signalingHandler.disconnectSession(
                sessionId,
                'Session revoked by admin'
              );
            } else {
              this.#signalingHandler.disconnectUser(
                targetUserId,
                'Signed out by admin'
              );
            }
          }
          res.writeHead(result.resultCode, {
            ...headers,
            'Content-Type': 'application/json',
          });
          res.end(
            JSON.stringify({
              message: result.message,
              revokedCount: result.revokedCount,
            })
          );
          return;
        }
      }
    }
    if (
      (reqPath === '/admin/stats' ||
        reqPath === '/admin/stats/' ||
        reqPath === '/api/admin/stats') &&
      req.method === 'GET'
    ) {
      const isApi = reqPath === '/api/admin/stats';
      if (!(await this.#requireAdminSession(req, res, headers, !isApi))) {
        return;
      }
      if (isApi) {
        const snapshot = await this.#signalingHandler.getServerStats({
          includeHistory: true,
        });
        res.writeHead(200, {
          ...headers,
          'Content-Type': 'application/json',
        });
        res.end(JSON.stringify(snapshot));
      } else {
        res.writeHead(200, {
          ...headers,
          'Content-Type': 'text/html; charset=utf-8',
        });
        res.end(renderServerStatsPage());
      }
      return;
    }
    if (reqPath === '/api/admin/policy' && req.method === 'POST') {
      if (!(await this.#requireAdminSession(req, res, headers))) {
        return;
      }
      let body: Record<string, string>;
      try {
        body = await this.#parseBody(req);
      } catch {
        res.writeHead(400, { ...headers, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Invalid request body' }));
        return;
      }
      const normalizedBaseUrl = body.baseUrl
        ? normalizeUrlBase(body.baseUrl)
        : null;
      if (!normalizedBaseUrl) {
        res.writeHead(400, { ...headers, 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            message: 'Invalid baseUrl (must be http:// or https://)',
          })
        );
        return;
      }
      const level = (body.approvalLevel || '').trim();
      const rawTurnPolicy = body.turnPolicy;
      let parsedTurnPolicy: TurnPolicy | null | undefined = undefined;
      if (rawTurnPolicy !== undefined && rawTurnPolicy.trim().length > 0) {
        const trimmedTurn = rawTurnPolicy.trim();
        if (trimmedTurn === 'default') {
          parsedTurnPolicy = null;
        } else if (trimmedTurn.startsWith('{')) {
          try {
            const obj = JSON.parse(trimmedTurn) as Record<string, unknown>;
            parsedTurnPolicy = {
              data: Boolean(obj.data),
              audio: Boolean(obj.audio),
              video: Boolean(obj.video),
            };
          } catch {
            res.writeHead(400, {
              ...headers,
              'Content-Type': 'application/json',
            });
            res.end(JSON.stringify({ message: 'Invalid turnPolicy JSON' }));
            return;
          }
        } else {
          try {
            parsedTurnPolicy = parseTurnPolicyString(trimmedTurn);
          } catch (err) {
            res.writeHead(400, {
              ...headers,
              'Content-Type': 'application/json',
            });
            res.end(
              JSON.stringify({
                message:
                  err instanceof Error ? err.message : 'Invalid turnPolicy',
              })
            );
            return;
          }
        }
      }

      if (!level && parsedTurnPolicy === undefined) {
        res.writeHead(400, { ...headers, 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            message: 'Must provide approvalLevel and/or turnPolicy',
          })
        );
        return;
      }

      if (level) {
        if (level === 'default') {
          await this.#roomsHandler.removeBaseUrlPolicy(normalizedBaseUrl);
          if (parsedTurnPolicy !== undefined && parsedTurnPolicy !== null) {
            await this.#roomsHandler.setBaseUrlTurnPolicy(
              normalizedBaseUrl,
              parsedTurnPolicy
            );
          }
        } else if (VALID_APPROVAL_LEVELS.includes(level as ApprovalLevel)) {
          const notes =
            typeof body.notes === 'string' && body.notes.trim().length > 0
              ? body.notes.trim()
              : null;
          await this.#roomsHandler.setBaseUrlPolicy(
            normalizedBaseUrl,
            level as ApprovalLevel,
            notes,
            parsedTurnPolicy
          );
        } else {
          res.writeHead(400, {
            ...headers,
            'Content-Type': 'application/json',
          });
          res.end(
            JSON.stringify({
              message: `Invalid approvalLevel. Expected 'default' or one of: ${VALID_APPROVAL_LEVELS.join(', ')}`,
            })
          );
          return;
        }
      } else if (parsedTurnPolicy !== undefined) {
        await this.#roomsHandler.setBaseUrlTurnPolicy(
          normalizedBaseUrl,
          parsedTurnPolicy
        );
      }
      await this.#signalingHandler.refreshRoomPolicies();
      const snapshot = await this.#signalingHandler.getServerStats({
        includeHistory: true,
      });
      res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify(snapshot));
      return;
    }
    if (reqPath === '/api/admin/purge-data' && req.method === 'POST') {
      if (!(await this.#requireAdminSession(req, res, headers))) {
        return;
      }
      let body: Record<string, string>;
      try {
        body = await this.#parseBody(req);
      } catch {
        res.writeHead(400, { ...headers, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Invalid request body' }));
        return;
      }
      const normalizedBaseUrl = body.baseUrl
        ? normalizeUrlBase(body.baseUrl)
        : null;
      if (!normalizedBaseUrl) {
        res.writeHead(400, { ...headers, 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            message: 'Invalid baseUrl (must be http:// or https://)',
          })
        );
        return;
      }
      await this.#roomsHandler.purgePersistedDataForBaseUrl(normalizedBaseUrl);
      await this.#signalingHandler.refreshRoomPolicies();
      const snapshot = await this.#signalingHandler.getServerStats({
        includeHistory: true,
      });
      res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify(snapshot));
      return;
    }
    if (reqPath === '/api/admin/rooms' && req.method === 'GET') {
      if (!(await this.#requireAdminSession(req, res, headers))) {
        return;
      }
      const parsedUrl = new URL(req.url || '/', 'http://localhost');
      const rawBaseUrl = (parsedUrl.searchParams.get('baseUrl') || '').trim();
      if (!rawBaseUrl) {
        res.writeHead(400, { ...headers, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Missing baseUrl parameter' }));
        return;
      }
      const baseUrl =
        rawBaseUrl === '(direct)'
          ? '(direct)'
          : (normalizeUrlBase(rawBaseUrl) ?? rawBaseUrl);
      const includeClosed =
        parsedUrl.searchParams.get('includeClosed') === 'true' ||
        parsedUrl.searchParams.get('includeClosed') === '1';
      const result = await this.#signalingHandler.getRoomsForBaseUrl(baseUrl, {
        includeClosed,
      });
      res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
      return;
    }
    const adminRoomMatch = reqPath.match(
      /^\/api\/admin\/rooms\/(\d+)(?:\/(close|purge-data))?$/
    );
    if (adminRoomMatch) {
      const roomId = parseInt(adminRoomMatch[1], 10);
      const action = adminRoomMatch[2];
      const isDelete = !action && req.method === 'DELETE';
      const isClose = action === 'close' && req.method === 'POST';
      const isPurge = action === 'purge-data' && req.method === 'POST';
      if (isDelete || isClose || isPurge) {
        if (!(await this.#requireAdminSession(req, res, headers))) {
          return;
        }
        let found = false;
        if (isDelete) {
          this.#signalingHandler.evictRoom(roomId, 'Room deleted by admin', {
            clearTraffic: true,
          });
          found = await this.#roomsHandler.adminDeleteRoom(roomId);
        } else if (isClose) {
          this.#signalingHandler.evictRoom(roomId, 'Room closed by admin');
          found = await this.#roomsHandler.adminCloseRoom(roomId);
        } else if (isPurge) {
          found = await this.#roomsHandler.adminPurgeRoomData(roomId);
        }
        if (!found) {
          res.writeHead(404, {
            ...headers,
            'Content-Type': 'application/json',
          });
          res.end(JSON.stringify({ message: 'Room not found' }));
          return;
        }
        const snapshot = await this.#signalingHandler.getServerStats({
          includeHistory: true,
        });
        res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, roomId, stats: snapshot }));
        return;
      }
    }
    if (req.url == '/api/register' && req.method == 'POST') {
      const form = formidable({});
      let data: RegistrationData = {
        alias: '',
        username: '',
        email: '',
        password: '',
      };
      try {
        const fields = (await form.parse(req))[0];
        const optfield = (name: string) => {
          if (!fields[name]) return null;
          return fields[name][0];
        };
        data = {
          username: optfield('username'),
          password: optfield('password'),
          email: optfield('email'),
          alias: fields.alias ? fields.alias[0] : '',
        };
      } catch (err) {
        console.error(err);
        res.writeHead(err.httpCode || 400, {
          ...headers,
          'Content-Type': 'text/plain',
        });
        res.end(String(err));
        return;
      }
      const result = await this.#authHandler.registerUser(requestIp(req), data);
      if (result.sessionId) {
        headers['Set-Cookie'] =
          `sessionid=${result.sessionId}; HttpOnly; Secure; Path=/; SameSite=Lax`;
      }
      res.writeHead(result.resultCode, {
        ...headers,
        'Content-Type': 'application/json',
      });
      res.end(
        JSON.stringify({
          message: result.message,
        })
      );
      return;
    } else if (req.url == '/api/login' && req.method == 'POST') {
      const form = formidable({});
      let data: { username: string; password: string } = {
        username: '',
        password: '',
      };
      try {
        const fields = (await form.parse(req))[0];
        data = {
          username: fields.username ? fields.username[0] : '',
          password: fields.password ? fields.password[0] : '',
        };
      } catch (err) {
        console.error(err);
        res.writeHead(err.httpCode || 400, {
          ...headers,
          'Content-Type': 'text/plain',
        });
        res.end(String(err));
        return;
      }
      const result = await this.#authHandler.loginUser(requestIp(req), data);
      if (result.sessionId) {
        headers['Set-Cookie'] =
          `sessionid=${result.sessionId}; HttpOnly; Secure; Path=/; SameSite=Lax`;
      }
      res.writeHead(result.resultCode, {
        ...headers,
        'Content-Type': 'application/json',
      });
      res.end(
        JSON.stringify({
          message: result.message,
        })
      );
      return;
    } else if (req.url == '/api/auth/token' && req.method == 'POST') {
      let body: Record<string, string>;
      try {
        body = await this.#parseBody(req);
      } catch (err) {
        console.error(err);
        res.writeHead(err.httpCode || 400, {
          ...headers,
          'Content-Type': 'text/plain',
        });
        res.end(String(err));
        return;
      }
      let publicKeyJwk: JsonWebKey | null | undefined = undefined;
      const rawPubKey = body.public_key_jwk ?? body.publicKeyJwk;
      if (rawPubKey !== undefined) {
        try {
          publicKeyJwk = JSON.parse(rawPubKey) as JsonWebKey;
        } catch {
          res.writeHead(400, {
            ...headers,
            'Content-Type': 'application/json',
          });
          res.end(
            JSON.stringify({ message: 'Invalid cryptographic public key' })
          );
          return;
        }
      }
      const result = await this.#authHandler.exchangeAuthCode(requestIp(req), {
        code: body.code || '',
        redirectUri: body.redirect_uri || body.redirectUri || '',
        codeVerifier: body.code_verifier || body.codeVerifier || null,
        algorithm: (body.algorithm as KeyAlgorithm) || undefined,
        publicKeyJwk,
      });
      res.writeHead(result.resultCode, {
        ...headers,
        'Content-Type': 'application/json',
      });
      res.end(
        JSON.stringify(
          result.data ? result.data : { message: result.message }
        )
      );
      return;
    } else if (req.url.startsWith('/api/')) {
      // These remaining API endpoints require that the user is logged in.
      const authToken = this.#extractAuthToken(req);
      const session = await this.#authHandler.getSession(
        requestIp(req),
        authToken
      );
      if (!session) {
        res.writeHead(401, {
          ...headers,
          'Content-Type': 'text/plain',
        });
        res.end('Unauthorized: No valid session');
        return;
      }
      if (req.url == '/api/auth/authorize' && req.method == 'POST') {
        let body: Record<string, string>;
        try {
          body = await this.#parseBody(req);
        } catch (err) {
          console.error(err);
          res.writeHead(err.httpCode || 400, {
            ...headers,
            'Content-Type': 'text/plain',
          });
          res.end(String(err));
          return;
        }
        const result = await this.#authHandler.createAuthCode(session, {
          redirectUri: body.redirect_uri || body.redirectUri || '',
          scope: body.scope || '',
          baseUrl: body.base_url || body.baseUrl || null,
          state: body.state || null,
          codeChallenge: body.code_challenge || body.codeChallenge || null,
          codeChallengeMethod:
            body.code_challenge_method || body.codeChallengeMethod || null,
        });
        res.writeHead(result.resultCode, {
          ...headers,
          'Content-Type': 'application/json',
        });
        res.end(
          JSON.stringify(
            result.code
              ? {
                  code: result.code,
                  redirectUri: result.redirectUri,
                  baseUrl: result.baseUrl,
                  scopes: result.scopes,
                  state: result.state,
                }
              : { message: result.message }
          )
        );
        return;
      } else if (req.url == '/api/auth/session' && req.method == 'GET') {
        res.writeHead(200, {
          ...headers,
          'Content-Type': 'application/json',
        });
        res.end(
          JSON.stringify({
            sessionId: session.id,
            userId: session.user_id,
            firstParty: isFirstPartySession(session),
            baseUrl: session.url ?? null,
            scopes: session.scopes ?? null,
          })
        );
        return;
      } else if (
        req.url == '/api/user/profile' &&
        (req.method == 'PATCH' || req.method == 'POST')
      ) {
        let body: Record<string, unknown>;
        try {
          body = await this.#parseRawJsonBody(req);
        } catch (err) {
          console.error(err);
          res.writeHead(400, {
            ...headers,
            'Content-Type': 'application/json',
          });
          res.end(JSON.stringify({ message: 'Invalid request body' }));
          return;
        }
        const rawColor =
          'preferredColor' in body
            ? body.preferredColor
            : 'preferred_color' in body
              ? body.preferred_color
              : undefined;
        let parsedAvatar: AvatarConfig | null | undefined = undefined;
        if ('avatar' in body) {
          if (body.avatar === null || body.avatar === '') {
            parsedAvatar = null;
          } else if (typeof body.avatar === 'string') {
            try {
              parsedAvatar = JSON.parse(body.avatar) as AvatarConfig;
            } catch {
              res.writeHead(400, {
                ...headers,
                'Content-Type': 'application/json',
              });
              res.end(JSON.stringify({ message: 'Invalid avatar JSON' }));
              return;
            }
          } else {
            parsedAvatar = body.avatar as AvatarConfig;
          }
        }
        const result = await this.#authHandler.updateUserProfile(session, {
          alias:
            'alias' in body
              ? typeof body.alias === 'string'
                ? body.alias
                : ''
              : undefined,
          preferredColor:
            rawColor === undefined
              ? undefined
              : rawColor === null
                ? null
                : String(rawColor),
          avatar: parsedAvatar,
        });
        if (result.resultCode === 200 && result.user) {
          this.#signalingHandler.updateConnectedUserProfile(session.user_id, {
            alias: result.user.alias,
            preferredColor: result.user.preferred_color ?? null,
            avatar: result.user.avatar ?? null,
          });
        }
        res.writeHead(result.resultCode, {
          ...headers,
          'Content-Type': 'application/json',
        });
        res.end(
          JSON.stringify(
            result.user
              ? { message: result.message, user: result.user }
              : { message: result.message }
          )
        );
        return;
      } else if (
        req.url == '/api/sessions/revoke-others' &&
        req.method == 'POST'
      ) {
        const result = await this.#authHandler.logoutOtherSessions(session);
        if (!result.allowed) {
          res.writeHead(403, {
            ...headers,
            'Content-Type': 'application/json',
          });
          res.end(
            JSON.stringify({
              message: 'Forbidden: First-party session required',
            })
          );
          return;
        }
        for (const revokedId of result.revokedSessionIds) {
          this.#signalingHandler.disconnectSession(
            revokedId,
            'Session logged out'
          );
        }
        res.writeHead(200, {
          ...headers,
          'Content-Type': 'application/json',
        });
        res.end(
          JSON.stringify({
            result: 'ok',
            revokedCount: result.revokedSessionIds.length,
          })
        );
        return;
      } else if (req.url == '/api/user/upgrade' && req.method == 'POST') {
        let body: Record<string, string>;
        try {
          body = await this.#parseBody(req);
        } catch (err) {
          console.error(err);
          res.writeHead(err.httpCode || 400, {
            ...headers,
            'Content-Type': 'application/json',
          });
          res.end(JSON.stringify({ message: 'Invalid request body' }));
          return;
        }
        const result = await this.#authHandler.upgradeGuestAccount(
          requestIp(req),
          session,
          {
            username: body.username || '',
            password: body.password || '',
            alias: body.alias !== undefined ? body.alias : null,
            email: body.email !== undefined ? body.email : null,
          }
        );
        res.writeHead(result.resultCode, {
          ...headers,
          'Content-Type': 'application/json',
        });
        res.end(JSON.stringify({ message: result.message }));
        return;
      } else if (req.url == '/api/verify' && req.method == 'POST') {
        if (!isFirstPartySession(session)) {
          res.writeHead(403, { ...headers, 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: 'Forbidden: First-party session required' }));
          return;
        }
        const form = formidable({});
        let data: VerificationData = {
          code: '',
          email: '',
        };
        try {
          const fields = (await form.parse(req))[0];
          data = {
            code: fields.code ? fields.code[0] : '',
            email: fields.email ? fields.email[0] : '',
          };
        } catch (err) {
          console.error(err);
          res.writeHead(err.httpCode || 400, {
            ...headers,
            'Content-Type': 'text/plain',
          });
          res.end(String(err));
          return;
        }
        const success = await this.#authHandler.verifyEmail(session, data);
        res.writeHead(200, {
          ...headers,
          'Content-Type': 'application/json',
        });
        res.end(
          JSON.stringify({
            result: success ? 'ok' : 'failed',
          })
        );
        return;
      } else if (req.url == '/api/verify/resend' && req.method == 'POST') {
        if (!isFirstPartySession(session)) {
          res.writeHead(403, { ...headers, 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: 'Forbidden: First-party session required' }));
          return;
        }
        const result = await this.#authHandler.resendVerificationEmail(
          requestIp(req),
          session
        );
        res.writeHead(result.resultCode, {
          ...headers,
          'Content-Type': 'application/json',
        });
        res.end(JSON.stringify({ message: result.message }));
        return;
      } else if (req.url == '/api/userinfo') {
        if (!hasScope(session, 'profile')) {
          res.writeHead(403, { ...headers, 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: 'Forbidden: Missing profile scope' }));
          return;
        }
        const userInfo = await this.#authHandler.getUserInfo(session);
        res.writeHead(200, {
          ...headers,
          'Content-Type': 'application/json',
        });
        res.end(JSON.stringify(userInfo));
        return;
      } else if (req.url == '/api/friends' && req.method == 'GET') {
        if (!hasScope(session, 'friends:read')) {
          res.writeHead(403, { ...headers, 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({ message: 'Forbidden: Missing friends:read scope' })
          );
          return;
        }
        const friends = await this.#friendsHandler.listFriends(session);
        res.writeHead(200, {
          ...headers,
          'Content-Type': 'application/json',
        });
        res.end(JSON.stringify({ friends }));
        return;
      } else if (req.url == '/api/friends' && req.method == 'POST') {
        if (!hasScope(session, 'friends')) {
          res.writeHead(403, { ...headers, 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              message: 'Forbidden: Missing friends scope',
            })
          );
          return;
        }
        let body: Record<string, string>;
        try {
          body = await this.#parseBody(req);
        } catch (err) {
          console.error(err);
          res.writeHead(err.httpCode || 400, {
            ...headers,
            'Content-Type': 'text/plain',
          });
          res.end(String(err));
          return;
        }
        const rawUserId = body.userId || body.user_id;
        const parsedUserId =
          rawUserId !== undefined && /^\d+$/.test(rawUserId)
            ? parseInt(rawUserId, 10)
            : undefined;
        const result = await this.#friendsHandler.addFriend(session, {
          userId: parsedUserId,
          username: body.username,
        });
        res.writeHead(result.resultCode, {
          ...headers,
          'Content-Type': 'application/json',
        });
        res.end(
          JSON.stringify(
            result.friend
              ? { message: result.message, friend: result.friend }
              : { message: result.message }
          )
        );
        return;
      } else if (req.url == '/api/rooms' && req.method == 'GET') {
        if (!hasScope(session, 'rooms:read')) {
          res.writeHead(403, { ...headers, 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: 'Forbidden: Missing rooms scope' }));
          return;
        }
        const rawRooms = await this.#roomsHandler.listRooms(session);
        const rooms = rawRooms.map((room) => {
          const livePlayTime = this.#signalingHandler.getRoomPlayTimeMs(room.id);
          return {
            ...room,
            play_time_ms:
              livePlayTime !== null
                ? livePlayTime
                : Number(room.play_time_ms ?? 0),
            active_players: this.#signalingHandler.getActivePlayerCount(room.id),
          };
        });
        res.writeHead(200, {
          ...headers,
          'Content-Type': 'application/json',
        });
        res.end(JSON.stringify({ rooms }));
        return;
      } else if (req.url == '/api/rooms' && req.method == 'POST') {
        if (!hasScope(session, 'rooms')) {
          res.writeHead(403, { ...headers, 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: 'Forbidden: Missing rooms scope' }));
          return;
        }
        let body: Record<string, string>;
        try {
          body = await this.#parseBody(req);
        } catch (err) {
          console.error(err);
          res.writeHead(err.httpCode || 400, {
            ...headers,
            'Content-Type': 'text/plain',
          });
          res.end(String(err));
          return;
        }
        const result = await this.#roomsHandler.createRoom(session, {
          name: body.name || '',
          description: body.description ?? null,
          visibility: (body.visibility as RoomVisibility) || undefined,
          persistenceMode:
            ((body.persistence_mode || body.persistenceMode) as PersistenceMode) ||
            undefined,
          signingMode:
            ((body.signing_mode || body.signingMode) as SigningMode) ||
            undefined,
          url: body.url || null,
          baseUrl: body.base_url || body.baseUrl || null,
          code: body.code || null,
        });
        res.writeHead(result.resultCode, {
          ...headers,
          'Content-Type': 'application/json',
        });
        res.end(
          JSON.stringify(
            result.data
              ? { message: result.message, room: result.data }
              : { message: result.message }
          )
        );
        return;
      } else if (req.url == '/api/rooms/join-by-code' && req.method == 'POST') {
        if (!hasScope(session, 'rooms')) {
          res.writeHead(403, { ...headers, 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: 'Forbidden: Missing rooms scope' }));
          return;
        }
        let body: Record<string, string>;
        try {
          body = await this.#parseBody(req);
        } catch (err) {
          console.error(err);
          res.writeHead(err.httpCode || 400, {
            ...headers,
            'Content-Type': 'text/plain',
          });
          res.end(String(err));
          return;
        }
        const result = await this.#roomsHandler.joinRoom(session, {
          code: body.code || '',
        });
        res.writeHead(result.resultCode, {
          ...headers,
          'Content-Type': 'application/json',
        });
        res.end(
          JSON.stringify(result.data ? result.data : { message: result.message })
        );
        return;
      } else if (req.url == '/api/keys/register' && req.method == 'POST') {
        let body: Record<string, string>;
        try {
          body = await this.#parseBody(req);
        } catch (err) {
          console.error(err);
          res.writeHead(err.httpCode || 400, {
            ...headers,
            'Content-Type': 'text/plain',
          });
          res.end(String(err));
          return;
        }
        let publicKeyJwk: JsonWebKey | null = null;
        const rawPubKey = body.public_key_jwk ?? body.publicKeyJwk;
        if (rawPubKey) {
          try {
            publicKeyJwk = JSON.parse(rawPubKey) as JsonWebKey;
          } catch {
            publicKeyJwk = null;
          }
        }
        const result = await this.#authHandler.registerSessionKey(session, {
          algorithm: (body.algorithm as KeyAlgorithm) || undefined,
          publicKeyJwk,
        });
        res.writeHead(result.resultCode, {
          ...headers,
          'Content-Type': 'application/json',
        });
        res.end(
          JSON.stringify(
            result.key
              ? { message: result.message, key: result.key }
              : { message: result.message }
          )
        );
        return;
      } else if (req.url == '/api/keys/revoke' && req.method == 'POST') {
        if (!isFirstPartySession(session)) {
          res.writeHead(403, { ...headers, 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({ message: 'Forbidden: First-party session required' })
          );
          return;
        }
        let body: Record<string, string>;
        try {
          body = await this.#parseBody(req);
        } catch (err) {
          console.error(err);
          res.writeHead(err.httpCode || 400, {
            ...headers,
            'Content-Type': 'text/plain',
          });
          res.end(String(err));
          return;
        }
        const kid = body.kid || '';
        const { revoked, sessionId: revokedSessionId } =
          await this.#authHandler.revokeUserKey(session, kid);
        if (revoked && revokedSessionId !== null) {
          this.#signalingHandler.disconnectSession(
            revokedSessionId,
            'Signing key revoked'
          );
        }
        res.writeHead(revoked ? 200 : 404, {
          ...headers,
          'Content-Type': 'application/json',
        });
        res.end(JSON.stringify({ result: revoked ? 'ok' : 'not_found' }));
        return;
      } else if (req.method == 'DELETE') {
        const friendMatch = req.url.match(/^\/api\/friends\/(\d+)$/);
        if (friendMatch) {
          if (!hasScope(session, 'friends')) {
            res.writeHead(403, {
              ...headers,
              'Content-Type': 'application/json',
            });
            res.end(
              JSON.stringify({
                message: 'Forbidden: Missing friends scope',
              })
            );
            return;
          }
          const friendId = parseInt(friendMatch[1], 10);
          const removed = await this.#friendsHandler.removeFriend(
            session,
            friendId
          );
          res.writeHead(removed ? 200 : 404, {
            ...headers,
            'Content-Type': 'application/json',
          });
          res.end(JSON.stringify({ result: removed ? 'ok' : 'not_found' }));
          return;
        }
        const closeRoomMatch = req.url.match(/^\/api\/rooms\/(\d+)$/);
        if (closeRoomMatch) {
          if (!hasScope(session, 'rooms')) {
            res.writeHead(403, {
              ...headers,
              'Content-Type': 'application/json',
            });
            res.end(
              JSON.stringify({ message: 'Forbidden: Missing rooms scope' })
            );
            return;
          }
          const roomId = parseInt(closeRoomMatch[1], 10);
          const result = await this.#roomsHandler.closeRoom(session, roomId);
          res.writeHead(result.resultCode, {
            ...headers,
            'Content-Type': 'application/json',
          });
          res.end(
            JSON.stringify(
              result.data
                ? { message: result.message, room: result.data }
                : { message: result.message }
            )
          );
          return;
        }
      } else if (req.method == 'PATCH') {
        const updateRoomMatch = req.url.match(/^\/api\/rooms\/(\d+)$/);
        if (updateRoomMatch) {
          if (!hasScope(session, 'rooms')) {
            res.writeHead(403, {
              ...headers,
              'Content-Type': 'application/json',
            });
            res.end(
              JSON.stringify({ message: 'Forbidden: Missing rooms scope' })
            );
            return;
          }
          let body: Record<string, string>;
          try {
            body = await this.#parseBody(req);
          } catch (err) {
            console.error(err);
            res.writeHead(err.httpCode || 400, {
              ...headers,
              'Content-Type': 'text/plain',
            });
            res.end(String(err));
            return;
          }
          const roomId = parseInt(updateRoomMatch[1], 10);
          const result = await this.#roomsHandler.updateRoom(session, roomId, {
            name: body.name !== undefined ? body.name : undefined,
            description:
              body.description !== undefined ? body.description : undefined,
            visibility: (body.visibility as RoomVisibility) || undefined,
          });
          res.writeHead(result.resultCode, {
            ...headers,
            'Content-Type': 'application/json',
          });
          res.end(
            JSON.stringify(
              result.data
                ? { message: result.message, room: result.data }
                : { message: result.message }
            )
          );
          return;
        }
      } else if (req.method == 'GET') {
        const userKeysMatch = req.url.match(/^\/api\/users\/(\d+)\/keys$/);
        if (userKeysMatch) {
          const targetUserId = parseInt(userKeysMatch[1], 10);
          const keys = await this.#authHandler.getUserPublicKeys(
            targetUserId,
            isFirstPartySession(session)
              ? undefined
              : { baseUrl: session.url ?? null }
          );
          res.writeHead(200, {
            ...headers,
            'Content-Type': 'application/json',
          });
          res.end(JSON.stringify({ userId: targetUserId, keys }));
          return;
        }
      }
      if (req.method == 'POST') {
        const joinRoomMatch = req.url.match(/^\/api\/rooms\/(\d+)\/join$/);
        if (joinRoomMatch) {
          if (!hasScope(session, 'rooms')) {
            res.writeHead(403, {
              ...headers,
              'Content-Type': 'application/json',
            });
            res.end(
              JSON.stringify({ message: 'Forbidden: Missing rooms scope' })
            );
            return;
          }
          let body: Record<string, string> = {};
          try {
            body = await this.#parseBody(req);
          } catch (err) {
            console.error(err);
            res.writeHead(err.httpCode || 400, {
              ...headers,
              'Content-Type': 'text/plain',
            });
            res.end(String(err));
            return;
          }
          const roomId = parseInt(joinRoomMatch[1], 10);
          const result = await this.#roomsHandler.joinRoom(session, {
            roomId,
            code: body.code || null,
          });
          res.writeHead(result.resultCode, {
            ...headers,
            'Content-Type': 'application/json',
          });
          res.end(
            JSON.stringify(
              result.data ? result.data : { message: result.message }
            )
          );
          return;
        }
        const leaveRoomMatch = req.url.match(/^\/api\/rooms\/(\d+)\/leave$/);
        if (leaveRoomMatch) {
          if (!hasScope(session, 'rooms')) {
            res.writeHead(403, {
              ...headers,
              'Content-Type': 'application/json',
            });
            res.end(
              JSON.stringify({ message: 'Forbidden: Missing rooms scope' })
            );
            return;
          }
          const roomId = parseInt(leaveRoomMatch[1], 10);
          const result = await this.#roomsHandler.leaveRoom(session, roomId);
          res.writeHead(result.resultCode, {
            ...headers,
            'Content-Type': 'application/json',
          });
          res.end(JSON.stringify({ message: result.message }));
          return;
        }
      }
      if (req.url == '/api/logout' && req.method == 'POST') {
        // Check if a session id was provided to log out instead of the current session.
        let logoutSessionId: number = session.id;
        try {
          const body = await this.#parseBody(req);
          if (body.sessionid) {
            logoutSessionId = parseInt(body.sessionid, 10);
          }
        } catch (err) {
          console.error(err);
          res.writeHead(err.httpCode || 400, {
            ...headers,
            'Content-Type': 'text/plain',
          });
          res.end(String(err));
          return;
        }
        const allowed = await this.#authHandler.logoutSession(
          session,
          logoutSessionId
        );
        if (!allowed) {
          res.writeHead(403, { ...headers, 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              message: 'Forbidden: Delegated tokens can only revoke themselves',
            })
          );
          return;
        }
        this.#signalingHandler.disconnectSession(
          logoutSessionId,
          'Session logged out'
        );
        res.writeHead(200, {
          ...headers,
          'Content-Type': 'application/json',
        });
        res.end(JSON.stringify({ result: 'ok' }));
        return;
      }
      res.writeHead(404, headers);
      res.end();
    } else if (res instanceof http.ServerResponse) {
      // If the request doesn't match any dynamic URL, serve static files from dist/.
      // Known SPA full-path routes serve /index.html directly (200 OK, no trailing-slash redirect).
      // Note this only works with the real server, not the mock interface.
      const normalizedPath =
        reqPath.length > 1 && reqPath.endsWith('/')
          ? reqPath.slice(0, -1)
          : reqPath;
      if (req.method === 'GET' && SPA_ROUTES.has(normalizedPath)) {
        req.url = '/index.html';
      }
      this.#serve(req, res, finalhandler(req, res));
    } else {
      res.writeHead(404, headers);
      res.end();
    }
  };
}
