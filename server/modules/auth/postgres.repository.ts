import type { Credential, LoginUser, PasswordRepository } from './auth.service.ts';

export interface Database {
  query<Row>(sql: string, params: string[]): Promise<{ rows: Row[] }>;
}

export function postgresRepository(db: Database): PasswordRepository {
  return {
    async findCredential(phone) {
      const result = await db.query<Credential>(
        'SELECT id,password_hash AS hash FROM app_users WHERE phone=$1', [phone],
      );
      return result.rows[0];
    },
    async findCurrent(id, hash) {
      const result = await db.query<LoginUser>(
        'SELECT id,phone,nickname,role,created_at FROM app_users WHERE id=$1 AND password_hash=$2',
        [id, hash],
      );
      return result.rows[0];
    },
  };
}
