import {randomUUID} from 'node:crypto';
import {encodePassword} from '../server/password.mjs';
import {authDb as db} from '../server/auth.mjs';

const phone=process.argv[2];
if(!/^1[3-9]\d{9}$/.test(phone))throw Error('请输入 11 位手机号');
let input='';
process.stdin.setEncoding('utf8');
for await(const chunk of process.stdin)input+=chunk;
const password=await encodePassword(input.replace(/\r?\n$/,''));
db.exec('BEGIN IMMEDIATE');
try{
  const old=db.prepare('SELECT id FROM users WHERE phone=? OR (phone IS NULL AND username=?)').all(phone,phone);
  if(old.length>1)throw Error('旧账号冲突，请核对手机号');
  if(old.length){
    db.prepare('UPDATE users SET password=?,phone=? WHERE id=?').run(password,phone,old[0].id);
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(old[0].id);
  }else{
    db.prepare('INSERT INTO users(id,username,nickname,password,created_at,phone) VALUES(?,?,?,?,?,?)')
      .run(randomUUID(),phone,'研究员'+phone.slice(-4),password,new Date().toISOString(),phone);
  }
  db.exec('COMMIT');
  console.log(old.length?'原账号密码已更新':'已创建普通账号');
}catch(error){db.exec('ROLLBACK');throw error;}
