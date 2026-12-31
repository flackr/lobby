import { randomBytes } from 'crypto';
import type { PGInterface } from './types.ts';
import type {
  ApprovalLevel,
  PersistenceMode,
  RoomEventRecord,
  RoomJoinResult,
  RoomMember,
  RoomSummary,
  RoomVisibility,
  Session,
  SigningMode,
  TurnPolicy,
} from '../common/types.ts';
import {
  DEFAULT_TURN_POLICY,
  VALID_APPROVAL_LEVELS,
  VALID_PERSISTENCE_MODES,
  VALID_ROOM_VISIBILITIES,
  VALID_SIGNING_MODES,
} from '../common/types.ts';
import {
  recordDeletedRoomStatistics,
  type DeletedRoomStatsInfo,
} from './maintenance.ts';
import { resolveTurnPolicy } from './turn.ts';

export interface RoomsHandlerConfig {
  db: PGInterface;
  defaultBaseUrlApproval: ApprovalLevel;
  defaultTurnPolicy?: TurnPolicy;
  /** Optional room code generator override (defaults to cryptographic 6-char generator). */
  generateRoomCode?: () => string;
}

export interface CreateRoomInput {
  name: string;
  description?: string | null;
  visibility?: RoomVisibility;
  persistenceMode?: PersistenceMode;
  signingMode?: SigningMode;
  url?: string | null;
  baseUrl?: string | null;
  code?: string | null;
}

export interface UpdateRoomInput {
  name?: string;
  description?: string | null;
  visibility?: RoomVisibility;
}

export interface RoomActionResult<T = RoomSummary> {
  resultCode: number;
  message: string;
  data?: T;
}

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_CODE_LENGTH = 6;
const MAX_AUTO_CODE_ATTEMPTS = 8;

function isUniqueViolationError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const pgCode = (err as { code?: unknown }).code;
  if (pgCode === '23505') return true;
  const msg = (err as { message?: unknown }).message;
  return (
    typeof msg === 'string' &&
    /duplicate key value violates unique constraint/i.test(msg)
  );
}

function generateRoomCode(): string {
  const bytes = randomBytes(ROOM_CODE_LENGTH);
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    code += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
  }
  return code;
}

export function normalizeUrlBase(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const stripped = parsed.pathname.replace(/\/index\.html?$/i, '/');
    const pathname =
      stripped === '/'
        ? '/'
        : stripped.endsWith('/')
          ? stripped.slice(0, -1)
          : stripped;
    return pathname === '/' ? parsed.origin : `${parsed.origin}${pathname}`;
  } catch {
    return null;
  }
}

function getBaseUrlPolicyCandidates(baseUrl: string): string[] {
  const normalized = normalizeUrlBase(baseUrl);
  if (!normalized) {
    return [baseUrl];
  }
  const parsed = new URL(normalized);
  const candidates: string[] = [];
  let path =
    parsed.pathname === '/'
      ? ''
      : parsed.pathname.endsWith('/')
        ? parsed.pathname.slice(0, -1)
        : parsed.pathname;
  while (path.length > 0) {
    candidates.push(`${parsed.origin}${path}`);
    const lastSlash = path.lastIndexOf('/');
    path = lastSlash > 0 ? path.slice(0, lastSlash) : '';
  }
  candidates.push(parsed.origin);
  return candidates;
}

function normalizeRoomRow(row: RoomSummary): RoomSummary {
  return {
    ...row,
    play_time_ms: Number(row.play_time_ms ?? 0),
  };
}

export class RoomsHandler {
  #config: RoomsHandlerConfig;

  constructor(config: RoomsHandlerConfig) {
    this.#config = config;
  }

  get defaultApprovalLevel(): ApprovalLevel {
    return this.#config.defaultBaseUrlApproval;
  }

  get defaultTurnPolicy(): TurnPolicy {
    return {
      ...(this.#config.defaultTurnPolicy ?? DEFAULT_TURN_POLICY),
    };
  }

  async listBaseUrlPolicies(): Promise<
    Array<{
      base_url: string;
      approval_level: ApprovalLevel;
      notes: string | null;
      turn_data: boolean | null;
      turn_audio: boolean | null;
      turn_video: boolean | null;
    }>
  > {
    const result = await this.#config.db.query<{
      base_url: string;
      approval_level: ApprovalLevel;
      notes: string | null;
      turn_data: boolean | null;
      turn_audio: boolean | null;
      turn_video: boolean | null;
    }>(
      `SELECT base_url, approval_level, notes, turn_data, turn_audio, turn_video
       FROM base_url_policies
       ORDER BY base_url ASC;`
    );
    return result.rows;
  }

  async getEffectiveApprovalLevel(baseUrl: string): Promise<ApprovalLevel> {
    const candidates = getBaseUrlPolicyCandidates(baseUrl);
    const result = await this.#config.db.query<{
      base_url: string;
      approval_level: ApprovalLevel;
    }>(
      `SELECT base_url, approval_level
       FROM base_url_policies
       WHERE base_url = ANY($1::text[]);`,
      [candidates]
    );
    if (result.rows.length > 0) {
      const byUrl = new Map(
        result.rows.map((row) => [row.base_url, row.approval_level])
      );
      for (const candidate of candidates) {
        const level = byUrl.get(candidate);
        if (level) {
          return level;
        }
      }
    }
    return this.#config.defaultBaseUrlApproval;
  }

  async getEffectiveTurnPolicy(
    baseUrl: string
  ): Promise<{ policy: TurnPolicy; isDefault: boolean }> {
    const defaults = this.defaultTurnPolicy;
    const candidates = getBaseUrlPolicyCandidates(baseUrl);
    const result = await this.#config.db.query<{
      base_url: string;
      turn_data: boolean | null;
      turn_audio: boolean | null;
      turn_video: boolean | null;
    }>(
      `SELECT base_url, turn_data, turn_audio, turn_video
       FROM base_url_policies
       WHERE base_url = ANY($1::text[]);`,
      [candidates]
    );
    if (result.rows.length > 0) {
      const byUrl = new Map(result.rows.map((row) => [row.base_url, row]));
      for (const candidate of candidates) {
        const row = byUrl.get(candidate);
        if (
          row &&
          (row.turn_data !== null ||
            row.turn_audio !== null ||
            row.turn_video !== null)
        ) {
          return resolveTurnPolicy(row, defaults);
        }
      }
    }
    return { policy: defaults, isDefault: true };
  }

  async setBaseUrlPolicy(
    baseUrl: string,
    approvalLevel: ApprovalLevel,
    notes: string | null = null,
    turnPolicy?: TurnPolicy | null
  ): Promise<void> {
    if (!VALID_APPROVAL_LEVELS.includes(approvalLevel)) {
      throw new Error(`Invalid approval level: ${approvalLevel}`);
    }
    if (turnPolicy === undefined) {
      await this.#config.db.query(
        `INSERT INTO base_url_policies (base_url, approval_level, notes, updated_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (base_url) DO UPDATE
         SET approval_level = EXCLUDED.approval_level,
             notes = EXCLUDED.notes,
             updated_at = now();`,
        [baseUrl, approvalLevel, notes]
      );
      return;
    }
    const turnData = turnPolicy ? Boolean(turnPolicy.data) : null;
    const turnAudio = turnPolicy ? Boolean(turnPolicy.audio) : null;
    const turnVideo = turnPolicy ? Boolean(turnPolicy.video) : null;
    await this.#config.db.query(
      `INSERT INTO base_url_policies (
         base_url, approval_level, notes, turn_data, turn_audio, turn_video, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (base_url) DO UPDATE
       SET approval_level = EXCLUDED.approval_level,
           notes = EXCLUDED.notes,
           turn_data = EXCLUDED.turn_data,
           turn_audio = EXCLUDED.turn_audio,
           turn_video = EXCLUDED.turn_video,
           updated_at = now();`,
      [baseUrl, approvalLevel, notes, turnData, turnAudio, turnVideo]
    );
  }

  async setBaseUrlTurnPolicy(
    baseUrl: string,
    turnPolicy: TurnPolicy | null
  ): Promise<void> {
    const turnData = turnPolicy ? Boolean(turnPolicy.data) : null;
    const turnAudio = turnPolicy ? Boolean(turnPolicy.audio) : null;
    const turnVideo = turnPolicy ? Boolean(turnPolicy.video) : null;
    const existing = await this.#config.db.query<{
      approval_level: ApprovalLevel;
    }>(
      `SELECT approval_level FROM base_url_policies WHERE base_url = $1;`,
      [baseUrl]
    );
    if (existing.rows.length > 0) {
      await this.#config.db.query(
        `UPDATE base_url_policies
         SET turn_data = $2,
             turn_audio = $3,
             turn_video = $4,
             updated_at = now()
         WHERE base_url = $1;`,
        [baseUrl, turnData, turnAudio, turnVideo]
      );
      return;
    }
    if (turnPolicy === null) {
      return;
    }
    await this.#config.db.query(
      `INSERT INTO base_url_policies (
         base_url, approval_level, notes, turn_data, turn_audio, turn_video, updated_at
       )
       VALUES ($1, $2, NULL, $3, $4, $5, now());`,
      [
        baseUrl,
        this.#config.defaultBaseUrlApproval,
        turnData,
        turnAudio,
        turnVideo,
      ]
    );
  }

  async removeBaseUrlPolicy(baseUrl: string): Promise<boolean> {
    const deleted = await this.#config.db.query<{ base_url: string }>(
      `DELETE FROM base_url_policies WHERE base_url = $1 RETURNING base_url;`,
      [baseUrl]
    );
    return deleted.rows.length > 0;
  }

  /**
   * Explicitly deletes stored `room_events` and zeroes `stored_events` /
   * `stored_bytes` for all rooms belonging to `baseUrl`.
   */
  async purgePersistedDataForBaseUrl(baseUrl: string): Promise<number> {
    const normalized = normalizeUrlBase(baseUrl) ?? baseUrl;
    await this.#config.db.query(
      `DELETE FROM room_events
       WHERE room_id IN (
         SELECT id FROM rooms WHERE base_url = $1
       );`,
      [normalized]
    );
    const updated = await this.#config.db.query<{ id: number }>(
      `UPDATE rooms
       SET stored_events = 0,
           stored_bytes = 0,
           updated_at = now()
       WHERE base_url = $1
         AND (stored_events > 0 OR stored_bytes > 0)
       RETURNING id;`,
      [normalized]
    );
    return updated.rows.length;
  }

  async adminCloseRoom(roomId: number): Promise<boolean> {
    const res = await this.#config.db.query<{ id: number }>(
      `UPDATE rooms
       SET closed_at = COALESCE(closed_at, now()),
           broadcaster_client_id = NULL,
           updated_at = now()
       WHERE id = $1
       RETURNING id;`,
      [roomId]
    );
    if (res.rows.length === 0) {
      return false;
    }
    await this.#config.db.query(
      `UPDATE room_users
       SET left_at = now()
       WHERE room_id = $1 AND left_at IS NULL;`,
      [roomId]
    );
    return true;
  }

  async adminPurgeRoomData(roomId: number): Promise<boolean> {
    const res = await this.#config.db.query<{ id: number }>(
      `SELECT id FROM rooms WHERE id = $1;`,
      [roomId]
    );
    if (res.rows.length === 0) {
      return false;
    }
    await this.#config.db.query(
      `DELETE FROM room_events WHERE room_id = $1;`,
      [roomId]
    );
    await this.#config.db.query(
      `UPDATE rooms
       SET stored_events = 0,
           stored_bytes = 0,
           updated_at = now()
       WHERE id = $1;`,
      [roomId]
    );
    return true;
  }

  async adminDeleteRoom(roomId: number): Promise<boolean> {
    await this.#config.db.query(
      `DELETE FROM room_events WHERE room_id = $1;`,
      [roomId]
    );
    const deleted = await this.#config.db.query<
      { id: number } & DeletedRoomStatsInfo
    >(
      `DELETE FROM rooms
       WHERE id = $1
       RETURNING
         id,
         (created_at >= date_trunc('day', now())) AS created_today,
         (updated_at >= date_trunc('day', now())) AS active_today;`,
      [roomId]
    );
    if (deleted.rows.length > 0) {
      await recordDeletedRoomStatistics(this.#config.db, deleted.rows);
    }
    return deleted.rows.length > 0;
  }

  async createRoom(
    session: Session,
    input: CreateRoomInput
  ): Promise<RoomActionResult<RoomSummary>> {
    const name = (input.name || '').trim();
    if (name.length === 0 || name.length > 255) {
      return {
        resultCode: 400,
        message: 'Invalid room name',
      };
    }

    const visibility: RoomVisibility = input.visibility || 'public';
    if (!VALID_ROOM_VISIBILITIES.includes(visibility)) {
      return {
        resultCode: 400,
        message: 'Invalid room visibility',
      };
    }

    const persistenceMode: PersistenceMode =
      input.persistenceMode || 'p2p_only';
    if (!VALID_PERSISTENCE_MODES.includes(persistenceMode)) {
      return {
        resultCode: 400,
        message: 'Invalid persistence mode',
      };
    }

    const signingMode: SigningMode = input.signingMode || 'all';
    if (!VALID_SIGNING_MODES.includes(signingMode)) {
      return {
        resultCode: 400,
        message: 'Invalid signing mode',
      };
    }

    // Resolve and validate base_url scope.
    let baseUrl: string | null = null;
    if (session.url) {
      if (input.baseUrl && normalizeUrlBase(input.baseUrl) !== session.url) {
        return {
          resultCode: 403,
          message:
            'Forbidden: Cannot create room outside authorized base_url scope',
        };
      }
      baseUrl = session.url;
    } else if (input.baseUrl) {
      baseUrl = normalizeUrlBase(input.baseUrl);
    } else if (input.url) {
      baseUrl = normalizeUrlBase(input.url);
    }

    if (!baseUrl) {
      return {
        resultCode: 400,
        message: 'Missing or invalid base_url',
      };
    }

    const roomUrl = input.url || baseUrl;
    const approval = await this.getEffectiveApprovalLevel(baseUrl);
    if (approval === 'denied') {
      return {
        resultCode: 403,
        message: 'Forbidden: Room creation is not approved for this base_url',
      };
    }
    if (persistenceMode === 'persisted' && approval !== 'persisted') {
      return {
        resultCode: 403,
        message:
          'Forbidden: Server-persisted rooms are not approved for this base_url',
      };
    }

    const explicitCode =
      input.code && input.code.trim().length > 0
        ? input.code.trim().toUpperCase()
        : null;
    if (
      explicitCode !== null &&
      (explicitCode.length > 100 || !/^[A-Z0-9_-]+$/.test(explicitCode))
    ) {
      return {
        resultCode: 400,
        message: 'Invalid room code',
      };
    }

    const userResult = await this.#config.db.query<{ alias: string }>(
      `SELECT alias FROM users WHERE id = $1;`,
      [session.user_id]
    );
    if (userResult.rows.length === 0) {
      return {
        resultCode: 404,
        message: 'User not found',
      };
    }

    const codeGenerator = this.#config.generateRoomCode ?? generateRoomCode;
    const maxAttempts = explicitCode !== null ? 1 : MAX_AUTO_CODE_ATTEMPTS;
    let room: RoomSummary | null = null;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const code = explicitCode ?? codeGenerator().trim().toUpperCase();
      if (code.length === 0 || code.length > 100 || !/^[A-Z0-9_-]+$/.test(code)) {
        return {
          resultCode: 400,
          message: 'Invalid room code',
        };
      }
      try {
        const insertResult = await this.#config.db.query<RoomSummary>(
          `INSERT INTO rooms (code, creator_user_id, url, base_url, name, description, visibility, persistence_mode, signing_mode)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           RETURNING id, code, creator_user_id, url, base_url, name, description,
                     visibility, persistence_mode, signing_mode, broadcaster_epoch, play_time_ms, created_at, updated_at, closed_at;`,
          [
            code,
            session.user_id,
            roomUrl,
            baseUrl,
            name,
            input.description ?? null,
            visibility,
            persistenceMode,
            signingMode,
          ]
        );
        room = normalizeRoomRow(insertResult.rows[0]);
        break;
      } catch (err) {
        if (!isUniqueViolationError(err)) {
          throw err;
        }
        if (explicitCode !== null) {
          return {
            resultCode: 409,
            message: 'Room code already exists for this base_url',
          };
        }
      }
    }

    if (!room) {
      return {
        resultCode: 409,
        message: 'Unable to allocate a unique room code for this base_url',
      };
    }

    // Automatically add the creator as an active room member.
    await this.#config.db.query(
      `INSERT INTO room_users (room_id, user_id, alias)
       VALUES ($1, $2, $3);`,
      [room.id, session.user_id, userResult.rows[0].alias]
    );

    return {
      resultCode: 200,
      message: 'Room created.',
      data: room,
    };
  }

  async listRooms(session: Session): Promise<RoomSummary[]> {
    const result = await this.#config.db.query<RoomSummary>(
      `SELECT r.id, r.code, r.creator_user_id, r.url, r.base_url, r.name,
              r.description, r.visibility, r.persistence_mode, r.signing_mode,
              r.broadcaster_epoch, r.play_time_ms, r.created_at, r.updated_at, r.closed_at
       FROM rooms r
       WHERE ($2::text IS NULL OR r.base_url = $2)
         AND r.closed_at IS NULL
         AND (
           r.visibility = 'public'
           OR r.creator_user_id = $1
           OR (
             r.visibility = 'friends'
             AND EXISTS (
               SELECT 1 FROM user_friends uf
               WHERE uf.user_id = r.creator_user_id
                 AND uf.friend_user_id = $1
             )
           )
           OR EXISTS (
             SELECT 1 FROM room_users ru
             WHERE ru.room_id = r.id
               AND ru.user_id = $1
           )
         )
       ORDER BY r.updated_at DESC, r.id DESC;`,
      [session.user_id, session.url ?? null]
    );
    return result.rows.map(normalizeRoomRow);
  }

  async joinRoom(
    session: Session,
    target: { roomId?: number; code?: string | null }
  ): Promise<RoomActionResult<RoomJoinResult>> {
    let room: RoomSummary | null = null;
    const suppliedCode =
      target.code && target.code.trim().length > 0
        ? target.code.trim().toUpperCase()
        : null;

    if (target.roomId !== undefined && Number.isInteger(target.roomId)) {
      const res = await this.#config.db.query<RoomSummary>(
        `SELECT id, code, creator_user_id, url, base_url, name, description,
                visibility, persistence_mode, signing_mode, broadcaster_epoch, play_time_ms, created_at, updated_at, closed_at
         FROM rooms
         WHERE id = $1;`,
        [target.roomId]
      );
      room = res.rows[0] ? normalizeRoomRow(res.rows[0]) : null;
    } else if (suppliedCode) {
      if (session.url) {
        const res = await this.#config.db.query<RoomSummary>(
          `SELECT id, code, creator_user_id, url, base_url, name, description,
                  visibility, persistence_mode, signing_mode, broadcaster_epoch, play_time_ms, created_at, updated_at, closed_at
           FROM rooms
           WHERE base_url = $1 AND UPPER(code) = $2;`,
          [session.url, suppliedCode]
        );
        room = res.rows[0] ? normalizeRoomRow(res.rows[0]) : null;
      } else {
        const res = await this.#config.db.query<RoomSummary>(
          `SELECT id, code, creator_user_id, url, base_url, name, description,
                  visibility, persistence_mode, signing_mode, broadcaster_epoch, play_time_ms, created_at, updated_at, closed_at
           FROM rooms
           WHERE UPPER(code) = $1
           ORDER BY updated_at DESC
           LIMIT 1;`,
          [suppliedCode]
        );
        room = res.rows[0] ? normalizeRoomRow(res.rows[0]) : null;
      }
    } else {
      return {
        resultCode: 400,
        message: 'Missing roomId or code',
      };
    }

    if (!room) {
      return {
        resultCode: 404,
        message: 'Room not found',
      };
    }

    if (session.url && room.base_url !== session.url) {
      return {
        resultCode: 404,
        message: 'Room not found',
      };
    }

    if (room.closed_at !== null) {
      return {
        resultCode: 410,
        message: 'Room is closed',
      };
    }

    const codeMatches =
      suppliedCode !== null &&
      room.code !== null &&
      room.code.toUpperCase() === suppliedCode;

    let allowed =
      room.visibility === 'public' ||
      room.creator_user_id === session.user_id ||
      codeMatches;

    if (!allowed && room.visibility === 'friends') {
      const friendCheck = await this.#config.db.query(
        `SELECT 1 FROM user_friends
         WHERE user_id = $1 AND friend_user_id = $2;`,
        [room.creator_user_id, session.user_id]
      );
      allowed = friendCheck.rows.length > 0;
    }

    if (!allowed) {
      // Existing or previously joined members may rejoin until the room is closed or cleaned up.
      const memberCheck = await this.#config.db.query(
        `SELECT 1 FROM room_users
         WHERE room_id = $1 AND user_id = $2;`,
        [room.id, session.user_id]
      );
      allowed = memberCheck.rows.length > 0;
    }

    if (!allowed) {
      return {
        resultCode: 403,
        message: 'Forbidden: You do not have permission to join this room',
      };
    }

    const userRes = await this.#config.db.query<{ alias: string }>(
      `SELECT alias FROM users WHERE id = $1;`,
      [session.user_id]
    );
    if (userRes.rows.length === 0) {
      return {
        resultCode: 404,
        message: 'User not found',
      };
    }

    await this.#config.db.query(
      `INSERT INTO room_users (room_id, user_id, joined_at, left_at, alias)
       VALUES ($1, $2, now(), NULL, $3)
       ON CONFLICT (room_id, user_id) DO UPDATE
       SET joined_at = now(), left_at = NULL, alias = EXCLUDED.alias;`,
      [room.id, session.user_id, userRes.rows[0].alias]
    );

    const membersRes = await this.#config.db.query<RoomMember>(
      `SELECT ru.room_id, ru.user_id, u.username, ru.alias,
              u.preferred_color, u.avatar, ru.joined_at, ru.left_at
       FROM room_users ru
       JOIN users u ON u.id = ru.user_id
       WHERE ru.room_id = $1
       ORDER BY ru.joined_at ASC;`,
      [room.id]
    );

    let snapshot: RoomEventRecord | null = null;
    let events: RoomEventRecord[] = [];
    if (room.persistence_mode === 'persisted') {
      const snapshotRes = await this.#config.db.query<RoomEventRecord>(
        `SELECT id, room_id, user_id, event_type, event_data, event_timestamp, created_at
         FROM room_events
         WHERE room_id = $1 AND event_type = 'snapshot'
         ORDER BY id DESC
         LIMIT 1;`,
        [room.id]
      );
      snapshot = snapshotRes.rows[0] ?? null;

      const eventsRes = snapshot
        ? await this.#config.db.query<RoomEventRecord>(
            `SELECT id, room_id, user_id, event_type, event_data, event_timestamp, created_at
             FROM room_events
             WHERE room_id = $1 AND id > $2
             ORDER BY id ASC;`,
            [room.id, snapshot.id]
          )
        : await this.#config.db.query<RoomEventRecord>(
            `SELECT id, room_id, user_id, event_type, event_data, event_timestamp, created_at
             FROM room_events
             WHERE room_id = $1
             ORDER BY id ASC;`,
            [room.id]
          );
      events = eventsRes.rows;
    }

    return {
      resultCode: 200,
      message: 'Joined room.',
      data: {
        room,
        members: membersRes.rows,
        snapshot,
        events,
      },
    };
  }

  async leaveRoom(
    session: Session,
    roomId: number
  ): Promise<RoomActionResult<null>> {
    const roomRes = await this.#config.db.query<{
      id: number;
      base_url: string | null;
    }>(`SELECT id, base_url FROM rooms WHERE id = $1;`, [roomId]);
    if (
      roomRes.rows.length === 0 ||
      (session.url && roomRes.rows[0].base_url !== session.url)
    ) {
      return {
        resultCode: 404,
        message: 'Room not found',
      };
    }

    const updateRes = await this.#config.db.query<{ user_id: number }>(
      `UPDATE room_users
       SET left_at = now()
       WHERE room_id = $1 AND user_id = $2 AND left_at IS NULL
       RETURNING user_id;`,
      [roomId, session.user_id]
    );
    if (updateRes.rows.length === 0) {
      return {
        resultCode: 404,
        message: 'Not an active member of this room',
      };
    }

    return {
      resultCode: 200,
      message: 'Left room.',
    };
  }

  async updateRoom(
    session: Session,
    roomId: number,
    input: UpdateRoomInput
  ): Promise<RoomActionResult<RoomSummary>> {
    const roomRes = await this.#config.db.query<RoomSummary>(
      `SELECT id, code, creator_user_id, url, base_url, name, description,
              visibility, persistence_mode, signing_mode, broadcaster_epoch, play_time_ms, created_at, updated_at, closed_at
       FROM rooms
       WHERE id = $1;`,
      [roomId]
    );
    const room = roomRes.rows[0];
    if (!room || (session.url && room.base_url !== session.url)) {
      return {
        resultCode: 404,
        message: 'Room not found',
      };
    }
    if (room.creator_user_id !== session.user_id) {
      return {
        resultCode: 403,
        message: 'Forbidden: Only the room creator can modify this room',
      };
    }
    if (room.closed_at !== null) {
      return {
        resultCode: 410,
        message: 'Room is closed',
      };
    }

    const nextName =
      input.name !== undefined ? input.name.trim() : room.name;
    if (nextName.length === 0 || nextName.length > 255) {
      return {
        resultCode: 400,
        message: 'Invalid room name',
      };
    }

    const nextVisibility = input.visibility ?? room.visibility;
    if (!VALID_ROOM_VISIBILITIES.includes(nextVisibility)) {
      return {
        resultCode: 400,
        message: 'Invalid room visibility',
      };
    }

    const nextDescription =
      input.description !== undefined ? input.description : room.description;

    const updated = await this.#config.db.query<RoomSummary>(
      `UPDATE rooms
       SET name = $1, description = $2, visibility = $3, updated_at = now()
       WHERE id = $4
       RETURNING id, code, creator_user_id, url, base_url, name, description,
                 visibility, persistence_mode, signing_mode, broadcaster_epoch, play_time_ms, created_at, updated_at, closed_at;`,
      [nextName, nextDescription, nextVisibility, roomId]
    );

    return {
      resultCode: 200,
      message: 'Room updated.',
      data: normalizeRoomRow(updated.rows[0]),
    };
  }

  async closeRoom(
    session: Session,
    roomId: number
  ): Promise<RoomActionResult<RoomSummary>> {
    const roomRes = await this.#config.db.query<RoomSummary>(
      `SELECT id, code, creator_user_id, url, base_url, name, description,
              visibility, persistence_mode, signing_mode, broadcaster_epoch, play_time_ms, created_at, updated_at, closed_at
       FROM rooms
       WHERE id = $1;`,
      [roomId]
    );
    const room = roomRes.rows[0];
    if (!room || (session.url && room.base_url !== session.url)) {
      return {
        resultCode: 404,
        message: 'Room not found',
      };
    }
    if (room.creator_user_id !== session.user_id) {
      return {
        resultCode: 403,
        message: 'Forbidden: Only the room creator can close this room',
      };
    }

    const closed = await this.#config.db.query<RoomSummary>(
      `UPDATE rooms
       SET closed_at = COALESCE(closed_at, now()), updated_at = now()
       WHERE id = $1
       RETURNING id, code, creator_user_id, url, base_url, name, description,
                 visibility, persistence_mode, signing_mode, broadcaster_epoch, play_time_ms, created_at, updated_at, closed_at;`,
      [roomId]
    );
    await this.#config.db.query(
      `UPDATE room_users
       SET left_at = now()
       WHERE room_id = $1 AND left_at IS NULL;`,
      [roomId]
    );

    return {
      resultCode: 200,
      message: 'Room closed.',
      data: normalizeRoomRow(closed.rows[0]),
    };
  }
}
