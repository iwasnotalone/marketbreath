import 'dotenv/config';
import {DatabaseSync} from 'node:sqlite';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {existsSync} from 'node:fs';
const username=process.argv[2]?.trim().toLowerCase();
if(!username||!/^[a-z0-9_]{3,24}$/.test(username)){console.error('Usage: npm run admin -- <registered-phone-number>');process.exit(1);}
if(process.env.AGENT_STACK==='postgres'){
  const {pool}=await import('../server/platform/db.mjs');
  try{const result=await pool.query("UPDATE app_users SET role='admin' WHERE phone=$1",[username]);if(!result.rowCount){console.error('Account not found. Register first.');process.exitCode=1;}else console.log('Administrator access granted.');}finally{await pool.end();}
}else{
const file=path.join(process.env.DATA_DIR||path.join(path.dirname(fileURLToPath(import.meta.url)),'../data'),'auth.sqlite');
if(!existsSync(file)){console.error('Start the app and register your account first.');process.exit(1);}
const db=new DatabaseSync(file);try{const result=db.prepare("UPDATE users SET role='admin' WHERE phone=?").run(username);if(!result.changes){console.error('Account not found. Register first.');process.exitCode=1;}else console.log('Administrator access granted to:',username);}finally{db.close();}
}
