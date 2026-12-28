import {createInterface} from 'node:readline/promises';
import {Writable} from 'node:stream';
import {existsSync} from 'node:fs';
import {join} from 'node:path';

async function promptPassword(){
  const output=new Writable({write(_chunk,_encoding,done){done();}});
  const rl=createInterface({input:process.stdin,output,terminal:true,historySize:0});
  const cancel=new AbortController();
  rl.once('SIGINT',()=>cancel.abort());
  rl.once('close',()=>cancel.abort());
  try{
    process.stderr.write('新密码（8 至 128 个字符，输入不显示）：');
    const first=await rl.question('',{signal:cancel.signal});
    process.stderr.write('\n确认新密码：');
    const second=await rl.question('',{signal:cancel.signal});
    return first===second && first.trim() && first.length>=8 && first.length<=128 ? first : null;
  }finally{rl.close();process.stderr.write('\n');}
}

const phone=process.argv[2];
const stack=process.env.AGENT_STACK;
if(process.argv.length!==3 || !/^1[3-9]\d{9}$/.test(phone) || !process.stdin.isTTY || !process.stderr.isTTY){
  console.error('请从本地交互终端执行 node scripts/set-password.mjs 手机号，禁止传入密码参数或管道。');
  process.exitCode=1;
}else if(!(stack==='postgres' ? process.env.DATABASE_URL : stack==='sqlite' && process.env.DATA_DIR && existsSync(join(process.env.DATA_DIR,'auth.sqlite')))){
  console.error('请显式配置 AGENT_STACK 和对应的 DATABASE_URL 或已有 SQLite 数据目录 DATA_DIR。');
  process.exitCode=1;
}else{
  try{
    const password=await promptPassword();
    if(!password){console.error('密码长度不符、全为空白或两次输入不一致。');process.exitCode=1;}
    else{
      const {resetPassword}=await import('../server/modules/auth/reset.ts');
      try{await resetPassword(phone,password);}
      finally{if(stack==='postgres') await (await import('../server/platform/db.mjs')).pool.end();}
      console.log('已重置该账号密码，全部会话已注销。');
    }
  }catch{console.error('未能完成重置，请检查操作是否取消、账号是否唯一存在及数据库配置。');process.exitCode=1;}
}
