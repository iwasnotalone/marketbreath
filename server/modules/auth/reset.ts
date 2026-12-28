import { enabled } from '../../platform/config.mjs';
import { encodePassword } from './password.ts';
import { phoneNumber } from './session.service.ts';

// Local administration only. No controller or public reset endpoint.
export async function resetPassword(phone:string,password:string) {
  if (!phoneNumber.safeParse(phone).success) throw Error('请输入正确的 11 位手机号');
  const encoded=await encodePassword(password);
  const {sessions}=enabled ? await import('./postgres-session.repository.ts') : await import('./sqlite-session.repository.ts');
  if (!await sessions.replace(phone,encoded,undefined)) throw Error('账号不存在或手机号冲突，请核对后重试');
}
