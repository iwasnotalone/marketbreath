export type Credential = { id: string; hash: string | null };
export type LoginUser = {
  id: string;
  phone: string;
  nickname: string;
  role: string;
  created_at: string | Date;
};

type Lookup<T> = T | undefined | Promise<T | undefined>;
export interface PasswordRepository {
  findCredential(phone: string): Lookup<Credential>;
  findCurrent(id: string, hash: string): Lookup<LoginUser>;
}

type Verify = (password: string, hash: string | null | undefined) => Promise<boolean>;

export async function verifiedCredential(
  input: { phone: string; password: string },
  repository: PasswordRepository,
  verify: Verify,
) {
  const credential = await repository.findCredential(input.phone);
  // Always run the verifier, including its dummy derivation for unknown users.
  const valid = await verify(input.password, credential?.hash);
  if (!valid || !credential?.hash) return null;
  return {id:credential.id,hash:credential.hash};
}

export async function passwordLogin(input:{phone:string;password:string},repository:PasswordRepository,verify:Verify) {
  const credential=await verifiedCredential(input,repository,verify);
  if (!credential) return null;
  return (await repository.findCurrent(credential.id, credential.hash)) ?? null;
}
