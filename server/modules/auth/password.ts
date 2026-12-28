import {randomBytes,scrypt,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';

const derive=promisify(scrypt) as (password:string,salt:string,keylen:number)=>Promise<Buffer>;
export async function encodePassword(password:string):Promise<string>{
  if(typeof password!=='string'||password.length<8||password.length>128||!password.trim())throw Error('密码需为 8 至 128 个字符');
  const salt=randomBytes(16).toString('hex');
  const key=await derive(password,salt,64);
  return 'scrypt:'+salt+':'+key.toString('hex');
}

export async function matchesPassword(password:string,stored?:string|null):Promise<boolean>{
  const parts=/^scrypt:([a-f0-9]{32}):([a-f0-9]{128})$/.exec(stored??'');
  const actual=await derive(password,parts?.[1]??'0'.repeat(32),64);
  return !!parts&&timingSafeEqual(actual,Buffer.from(parts[2],'hex'));
}
