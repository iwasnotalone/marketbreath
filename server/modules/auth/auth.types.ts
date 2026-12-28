import type { Request } from 'express';
import type { LoginUser, PasswordRepository } from './auth.service.ts';

export type AuthRequest = Request & {
  authUserId?: string;
  user?: Omit<LoginUser,'created_at'> & { createdAt: string | Date };
};
type Result<T> = T | Promise<T>;
export interface SessionRepository {
  stack: 'sqlite' | 'postgres';
  passwords: PasswordRepository;
  lookup(hash: string): Result<LoginUser | null>;
  limit(address: string | undefined, path: string, account: string): Result<number | null>;
  register(phone:string,nickname:string,encoded:string): Result<void>;
  replace(phone:string,encoded:string,expected?:{id:string;hash:string;session:string}): Result<boolean>;
  rotate(previous:string,digest:string,id:string,expectedHash:string): Result<LoginUser | null>;
  revoke(digest: string): Result<void>;
  revokeOthers(id: string, digest: string): Result<void>;
  rename(id: string, nickname: string): Result<LoginUser | undefined>;
  usage(id: string): Result<unknown[]>;
}
