import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';

const page = name => readFileSync(new URL(`../../../../src/pages/${name}Page.tsx`, import.meta.url), 'utf8');
const auth = page('Auth');
const account = page('Account');

test('注册与登录分离，不依赖验证码或环境能力', () => {
  assert.ok(!/验证码|mockOtp|one-time-code|auth\/capabilities|auth\/code/.test(auth));
  assert.match(auth, /await api\('\/api\/auth\/register',\s*\{\s*phone,\s*password\s*\}\);[\s\S]*?navigate\([\s\S]*?\/login/);
  assert.match(auth, /await api\('\/api\/auth\/login',\s*\{\s*phone,\s*password\s*\}\);\s*window.location.assign\(next\)/);
  assert.match(auth, /联系管理员/);
});

test('仅新密码要求 8–128 字符，注册和改密均核对确认密码', () => {
  assert.ok(auth.includes('确认密码') && account.includes('确认密码'));
  assert.match(auth, /register && password !== confirmation/);
  assert.match(auth, /minLength=\{register \? 8 : undefined\}/);
  assert.match(account, /newPassword !== confirmation/);
  assert.match(account, /minLength=\{8\} maxLength=\{128\}/);
  assert.doesNotMatch(account, /autoComplete="current-password"[^>]*minLength/);
});

test('改密只提交原密码与新密码，并复用退出清理', () => {
  assert.ok(account.includes('/api/auth/change-password'));
  assert.match(account, /await api\('\/api\/auth\/change-password',\s*\{\s*currentPassword,\s*newPassword\s*\}\);\s*endSession\(\)/);
  assert.match(account, /function endSession\(\)[\s\S]*?chat-draft-[\s\S]*?addEventListener\('pagehide', \(\) => client.clear\(\), \{once:true\}\);\s*window.location.replace\('\/login'\)/);
});
