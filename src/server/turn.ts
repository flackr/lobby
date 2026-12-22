import { createHmac } from 'node:crypto';
import { DEFAULT_TURN_POLICY, type TurnPolicy } from '../common/types.ts';
import type { TurnCredentialsPayload } from '../common/protocol.ts';

export const DEFAULT_TURN_TTL_SECONDS = 3600;

export interface ServerTurnConfig {
  /** Default TURN server URLs for coturn REST shared-secret auth (`use-auth-secret`). */
  urls?: string[];
  /** Shared secret matching coturn's `static-auth-secret` for default TURN. */
  secret?: string;
  /** Ephemeral credential lifetime in seconds (default 3600). */
  ttlSeconds?: number;
  /** Optional static RTCIceServer TURN entries (still gated by base_url_policies). */
  staticServers?: RTCIceServer[];
  /**
   * Optional separate high-bandwidth TURN URLs issued ONLY when `turn_video` is allowed
   * (so `urls`/`secret` can point at a low-`max-bps` coturn instance for data + audio).
   */
  videoUrls?: string[];
  /** Distinct shared secret for `videoUrls` (MUST differ from `secret` for isolation). */
  videoSecret?: string;
  /** Optional static RTCIceServer entries used exclusively for video when `turn_video` is allowed. */
  videoStaticServers?: RTCIceServer[];
}

export function hasSeparateVideoTurn(config?: ServerTurnConfig | null): boolean {
  if (!config) {
    return false;
  }
  const hasDynamicVideo = Boolean(
    config.videoSecret && config.videoUrls && config.videoUrls.length > 0
  );
  const hasStaticVideo = Boolean(
    config.videoStaticServers && config.videoStaticServers.length > 0
  );
  return hasDynamicVideo || hasStaticVideo;
}

export function hasTurnConfigured(config?: ServerTurnConfig | null): boolean {
  if (!config) {
    return false;
  }
  const hasDynamic = Boolean(
    config.secret && config.urls && config.urls.length > 0
  );
  const hasStatic = Boolean(
    config.staticServers && config.staticServers.length > 0
  );
  return hasDynamic || hasStatic || hasSeparateVideoTurn(config);
}

export function hasAnyTurnScope(policy: TurnPolicy): boolean {
  return Boolean(policy.data || policy.audio || policy.video);
}

function buildTurnServerEntries(
  urls: string[] | undefined,
  secret: string | undefined,
  staticServers: RTCIceServer[] | undefined,
  identity: string,
  expiryUnixSeconds: number
): { iceServers: RTCIceServer[]; hasDynamic: boolean } {
  const iceServers: RTCIceServer[] = [];
  let hasDynamic = false;

  if (secret && urls && urls.length > 0) {
    const sanitizedIdentity = identity.replace(/[^a-zA-Z0-9._-]/g, '_');
    const username = `${expiryUnixSeconds}:${sanitizedIdentity}`;
    const credential = createHmac('sha1', secret)
      .update(username)
      .digest('base64');
    iceServers.push({
      urls: urls.length === 1 ? urls[0] : [...urls],
      username,
      credential,
    });
    hasDynamic = true;
  }

  if (staticServers && staticServers.length > 0) {
    for (const server of staticServers) {
      iceServers.push({
        ...server,
        urls: Array.isArray(server.urls) ? [...server.urls] : server.urls,
      });
    }
  }

  return { iceServers, hasDynamic };
}

/**
 * Generates ephemeral coturn REST HMAC-SHA1 credentials (RFC / draft-uberti-behave-turn-rest)
 * and/or includes static server TURN entries for an allowed `TurnPolicy`.
 *
 * When separate `videoUrls`/`videoSecret` (or `videoStaticServers`) are configured,
 * they are ONLY generated and returned in `videoIceServers` when `scope.video` is `true`,
 * allowing `urls`/`secret` to point at a lower-bandwidth (`max-bps`) TURN instance.
 *
 * Uses `nowMs` (from the database / server clock) rather than wall-clock `Date.now()`
 * so credential lifetimes are deterministic in tests.
 */
export function generateTurnCredentials(
  config: ServerTurnConfig | undefined,
  scope: TurnPolicy,
  identity: string,
  nowMs: number
): TurnCredentialsPayload | null {
  if (!hasTurnConfigured(config) || !hasAnyTurnScope(scope) || !config) {
    return null;
  }

  const ttlSeconds = Math.max(
    60,
    Math.floor(config.ttlSeconds ?? DEFAULT_TURN_TTL_SECONDS)
  );
  const expiryUnixSeconds = Math.floor(nowMs / 1000) + ttlSeconds;
  const separateVideo = hasSeparateVideoTurn(config);

  const needStandard = Boolean(
    scope.data || scope.audio || (scope.video && !separateVideo)
  );
  const standard = needStandard
    ? buildTurnServerEntries(
        config.urls,
        config.secret,
        config.staticServers,
        identity,
        expiryUnixSeconds
      )
    : { iceServers: [], hasDynamic: false };

  const video =
    scope.video && separateVideo
      ? buildTurnServerEntries(
          config.videoUrls,
          config.videoSecret,
          config.videoStaticServers,
          identity,
          expiryUnixSeconds
        )
      : { iceServers: [], hasDynamic: false };

  if (standard.iceServers.length === 0 && video.iceServers.length === 0) {
    return null;
  }

  const expiresAt =
    standard.hasDynamic || video.hasDynamic ? expiryUnixSeconds * 1000 : null;

  return {
    iceServers: standard.iceServers,
    ...(video.iceServers.length > 0
      ? { videoIceServers: video.iceServers }
      : {}),
    expiresAt,
    scope: {
      data: Boolean(scope.data && standard.iceServers.length > 0),
      audio: Boolean(scope.audio && standard.iceServers.length > 0),
      video: Boolean(
        scope.video &&
          (video.iceServers.length > 0 ||
            (!separateVideo && standard.iceServers.length > 0))
      ),
    },
  };
}

/**
 * Parses a comma-separated TURN policy string such as:
 * - `"none"` -> `{ data: false, audio: false, video: false }`
 * - `"all"` -> `{ data: true, audio: true, video: true }`
 * - `"data,audio"` -> `{ data: true, audio: true, video: false }`
 */
export function parseTurnPolicyString(raw?: string): TurnPolicy | undefined {
  if (!raw || !raw.trim()) {
    return undefined;
  }
  const tokens = raw
    .split(',')
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0) {
    return undefined;
  }
  if (tokens.length === 1 && tokens[0] === 'none') {
    return { data: false, audio: false, video: false };
  }
  if (tokens.length === 1 && tokens[0] === 'all') {
    return { data: true, audio: true, video: true };
  }
  const policy: TurnPolicy = { data: false, audio: false, video: false };
  for (const token of tokens) {
    if (token === 'data') {
      policy.data = true;
    } else if (token === 'audio') {
      policy.audio = true;
    } else if (token === 'video') {
      policy.video = true;
    } else {
      throw new Error(
        `Invalid TURN policy token "${token}". Expected none, all, or comma-separated data,audio,video`
      );
    }
  }
  return policy;
}

export function formatTurnPolicy(policy: TurnPolicy): string {
  const enabled: string[] = [];
  if (policy.data) enabled.push('data');
  if (policy.audio) enabled.push('audio');
  if (policy.video) enabled.push('video');
  return enabled.length > 0 ? enabled.join(',') : 'none';
}

export function parseTurnConfigFromEnv(
  env: Record<string, string | undefined>
): ServerTurnConfig | undefined {
  const rawUrls = (env.TURN_URLS || '').trim();
  const urls = rawUrls
    ? rawUrls
        .split(',')
        .map((u) => u.trim())
        .filter(Boolean)
    : undefined;
  const secret = (env.TURN_SECRET || '').trim() || undefined;
  const parsedTtl = env.TURN_TTL_SECONDS
    ? parseInt(env.TURN_TTL_SECONDS, 10)
    : undefined;
  const ttlSeconds =
    parsedTtl !== undefined && Number.isFinite(parsedTtl) && parsedTtl > 0
      ? parsedTtl
      : undefined;

  let staticServers: RTCIceServer[] | undefined;
  const rawStatic = (env.TURN_SERVERS || '').trim();
  if (rawStatic) {
    const parsed = JSON.parse(rawStatic) as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error('TURN_SERVERS must be a JSON array of RTCIceServer objects');
    }
    staticServers = parsed as RTCIceServer[];
  }

  const rawVideoUrls = (env.TURN_VIDEO_URLS || '').trim();
  const videoUrls = rawVideoUrls
    ? rawVideoUrls
        .split(',')
        .map((u) => u.trim())
        .filter(Boolean)
    : undefined;
  const videoSecret = (env.TURN_VIDEO_SECRET || '').trim() || undefined;

  let videoStaticServers: RTCIceServer[] | undefined;
  const rawVideoStatic = (env.TURN_VIDEO_SERVERS || '').trim();
  if (rawVideoStatic) {
    const parsed = JSON.parse(rawVideoStatic) as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error(
        'TURN_VIDEO_SERVERS must be a JSON array of RTCIceServer objects'
      );
    }
    videoStaticServers = parsed as RTCIceServer[];
  }

  const config: ServerTurnConfig = {
    ...(urls && urls.length > 0 ? { urls } : {}),
    ...(secret ? { secret } : {}),
    ...(ttlSeconds !== undefined ? { ttlSeconds } : {}),
    ...(staticServers && staticServers.length > 0 ? { staticServers } : {}),
    ...(videoUrls && videoUrls.length > 0 ? { videoUrls } : {}),
    ...(videoSecret ? { videoSecret } : {}),
    ...(videoStaticServers && videoStaticServers.length > 0
      ? { videoStaticServers }
      : {}),
  };

  return hasTurnConfigured(config) ? config : undefined;
}

export function resolveTurnPolicy(
  explicit: Partial<{
    turn_data: boolean | null;
    turn_audio: boolean | null;
    turn_video: boolean | null;
  }> | null,
  defaults: TurnPolicy = DEFAULT_TURN_POLICY
): { policy: TurnPolicy; isDefault: boolean } {
  if (
    !explicit ||
    (explicit.turn_data === null &&
      explicit.turn_audio === null &&
      explicit.turn_video === null) ||
    (explicit.turn_data === undefined &&
      explicit.turn_audio === undefined &&
      explicit.turn_video === undefined)
  ) {
    return {
      policy: { ...defaults },
      isDefault: true,
    };
  }
  return {
    policy: {
      data: explicit.turn_data ?? defaults.data,
      audio: explicit.turn_audio ?? defaults.audio,
      video: explicit.turn_video ?? defaults.video,
    },
    isDefault: false,
  };
}
