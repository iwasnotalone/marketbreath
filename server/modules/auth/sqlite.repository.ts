import type { DatabaseSync } from 'node:sqlite';
import type { Credential, LoginUser, PasswordRepository } from './auth.service.ts';

export function sqliteRepository(db: DatabaseSync): PasswordRepository {
  return {
    findCredential(phone) {
      return db.prepare('SELECT id,password AS hash FROM users WHERE phone=?')
        .get(phone) as Credential | undefined;
    },
    findCurrent(id, hash) {
      const row = db.prepare(
        'SELECT id,phone,nickname,role,created_at FROM users WHERE id=? AND password=?',
      ).get(id, hash);
      return row && { ...row } as LoginUser;
    },
  };
}
