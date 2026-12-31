import type { PGInterface } from './types.ts';
import type { FriendEntry, Session } from '../common/types.ts';

export interface AddFriendInput {
  userId?: number;
  username?: string;
}

export interface AddFriendResult {
  resultCode: number;
  message: string;
  friend?: FriendEntry;
}

export class FriendsHandler {
  #db: PGInterface;

  constructor(db: PGInterface) {
    this.#db = db;
  }

  async listFriends(session: Session): Promise<FriendEntry[]> {
    const result = await this.#db.query<FriendEntry>(
      `SELECT u.id AS user_id, u.username, u.alias, u.preferred_color, u.avatar, uf.created_at
       FROM user_friends uf
       JOIN users u ON u.id = uf.friend_user_id
       WHERE uf.user_id = $1
       ORDER BY uf.created_at DESC;`,
      [session.user_id]
    );
    return result.rows;
  }

  async addFriend(
    session: Session,
    input: AddFriendInput
  ): Promise<AddFriendResult> {
    let targetUser: { id: number; username: string; alias: string } | null =
      null;

    if (input.userId !== undefined && Number.isInteger(input.userId)) {
      const res = await this.#db.query<{
        id: number;
        username: string;
        alias: string;
      }>(`SELECT id, username, alias FROM users WHERE id = $1;`, [
        input.userId,
      ]);
      targetUser = res.rows[0] ?? null;
    } else if (input.username && input.username.trim().length > 0) {
      const res = await this.#db.query<{
        id: number;
        username: string;
        alias: string;
      }>(`SELECT id, username, alias FROM users WHERE username = $1;`, [
        input.username.trim(),
      ]);
      targetUser = res.rows[0] ?? null;
    } else {
      return {
        resultCode: 400,
        message: 'Missing userId or username',
      };
    }

    if (!targetUser) {
      return {
        resultCode: 404,
        message: 'User not found',
      };
    }

    if (targetUser.id === session.user_id) {
      return {
        resultCode: 400,
        message: 'Cannot add yourself as a friend',
      };
    }

    await this.#db.query(
      `INSERT INTO user_friends (user_id, friend_user_id)
       VALUES ($1, $2)
       ON CONFLICT (user_id, friend_user_id) DO NOTHING;`,
      [session.user_id, targetUser.id]
    );

    const entryRes = await this.#db.query<FriendEntry>(
      `SELECT u.id AS user_id, u.username, u.alias, u.preferred_color, u.avatar, uf.created_at
       FROM user_friends uf
       JOIN users u ON u.id = uf.friend_user_id
       WHERE uf.user_id = $1 AND uf.friend_user_id = $2;`,
      [session.user_id, targetUser.id]
    );

    return {
      resultCode: 200,
      message: 'Friend added.',
      friend: entryRes.rows[0],
    };
  }

  async removeFriend(session: Session, friendUserId: number): Promise<boolean> {
    if (!Number.isInteger(friendUserId)) {
      return false;
    }
    const result = await this.#db.query<{ friend_user_id: number }>(
      `DELETE FROM user_friends
       WHERE user_id = $1 AND friend_user_id = $2
       RETURNING friend_user_id;`,
      [session.user_id, friendUserId]
    );
    return result.rows.length > 0;
  }
}
