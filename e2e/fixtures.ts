import {test as base,expect,type APIRequestContext} from '@playwright/test';
import {randomInt,randomUUID} from 'node:crypto';

type Account={id:string;phone:string};

export async function registerAndLogin(request:APIRequestContext):Promise<Account>{
  const phone='139'+String(randomInt(100000000)).padStart(8,'0');
  const headers={'X-App-Request':'stock-web'};
  const data={phone,password:randomUUID()};
  const registration=await request.post('/api/auth/register',{headers,data});
  expect(registration.status()).toBe(200);
  expect(await registration.json()).toMatchObject({ok:true});
  const login=await request.post('/api/auth/login',{headers,data});
  expect(login.status()).toBe(200);
  const {user}=await login.json();
  expect(user).toMatchObject({id:expect.any(String),phone});
  return user;
}

export const test=base.extend<{account:Account}>({
  account:[async({context},use)=>{
    await use(await registerAndLogin(context.request));
  },{auto:true}],
});
export {expect};
