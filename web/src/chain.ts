import { address, type Address, getBase58Decoder, getBase64Encoder, type Base58EncodedBytes } from "@solana/kit";
import { findAssociatedTokenPda } from "@solana-program/token";
import {
  PAYMESH_PROGRAM_ADDRESS,
  findVaultPda,
  getSessionDecoder,
  getVaultDecoder,
  SESSION_DISCRIMINATOR,
  type Session,
} from "@paymesh/client";

import { cluster } from "./config";
import { rpc } from "./identity";

export type MintInfo = { address: Address; label: string; decimals: number; tokenProgram: Address };

const DECIMALS_OFFSET = 44;
const TOKEN_AMOUNT_OFFSET = 64;
const CLOCK_SYSVAR = address("SysvarC1ock11111111111111111111111111111111");
const CLOCK_UNIX_TIMESTAMP_OFFSET = 32;

export async function loadMint(mint: Address, label: string): Promise<MintInfo> {
  const { value } = await rpc.getAccountInfo(mint, { encoding: "base64" }).send();
  if (!value) throw new Error(`Token mint ${mint} was not found on ${cluster}.`);
  const data = getBase64Encoder().encode(value.data[0]);
  return { address: mint, label, decimals: data[DECIMALS_OFFSET]!, tokenProgram: value.owner };
}

export type VaultView = {
  key: Address;
  exists: boolean;
  balance: bigint;
  reserved: bigint;
  sessionCounter: bigint;
  wallet: bigint;
  sol: bigint;
};

/** The clock, the vault, the owner's tokens and their SOL in one request: public RPC servers limit how many we may send. */
export async function readVault(owner: Address, mint: MintInfo): Promise<{ vault: VaultView; chainTime: number }> {
  const [key] = await findVaultPda({ user: owner, mint: mint.address });
  const [ata] = await findAssociatedTokenPda({ owner, mint: mint.address, tokenProgram: mint.tokenProgram });
  const { value } = await rpc.getMultipleAccounts([CLOCK_SYSVAR, key, ata, owner], { encoding: "base64" }).send();
  const [clock, vaultAccount, tokens, wallet] = value;
  if (!clock) throw new Error("Clock sysvar not found");
  const bytes = (account: { data: readonly [string, ...unknown[]] }) => getBase64Encoder().encode(account.data[0]);
  const view = (account: Parameters<typeof bytes>[0]) => {
    const data = bytes(account);
    return new DataView(data.buffer, data.byteOffset, data.byteLength);
  };
  const vault = vaultAccount ? getVaultDecoder().decode(bytes(vaultAccount)) : null;
  return {
    chainTime: Number(view(clock).getBigInt64(CLOCK_UNIX_TIMESTAMP_OFFSET, true)),
    vault: {
      key,
      exists: vault !== null,
      balance: vault?.balance ?? 0n,
      reserved: vault?.totalReserved ?? 0n,
      sessionCounter: vault?.sessionCounter ?? 0n,
      wallet: tokens ? view(tokens).getBigUint64(TOKEN_AMOUNT_OFFSET, true) : 0n,
      sol: wallet?.lamports ?? 0n,
    },
  };
}

export type OldVault = { key: Address; free: bigint; locked: bigint };

/** What this owner still has in the vault of an earlier deployment, or null. */
export async function readOldVault(owner: Address, mint: MintInfo, programAddress: Address): Promise<OldVault | null> {
  const [key] = await findVaultPda({ user: owner, mint: mint.address }, { programAddress });
  const { value } = await rpc.getAccountInfo(key, { encoding: "base64" }).send();
  if (!value || value.owner !== programAddress) return null;
  const { balance, totalReserved } = getVaultDecoder().decode(getBase64Encoder().encode(value.data[0]));
  return balance === 0n ? null : { key, free: balance - totalReserved, locked: totalReserved };
}

export type SessionView = { address: Address; data: Session };

export async function listSessions(vault: Address): Promise<SessionView[]> {
  const discriminator = getBase58Decoder().decode(SESSION_DISCRIMINATOR) as Base58EncodedBytes;
  const accounts = await rpc
    .getProgramAccounts(PAYMESH_PROGRAM_ADDRESS, {
      encoding: "base64",
      filters: [
        { memcmp: { offset: 0n, bytes: discriminator, encoding: "base58" } },
        { memcmp: { offset: 8n, bytes: vault as unknown as Base58EncodedBytes, encoding: "base58" } },
      ],
    })
    .send();
  const decoder = getSessionDecoder();
  return accounts
    .map(({ pubkey, account }) => ({ address: pubkey, data: decoder.decode(getBase64Encoder().encode(account.data[0])) }))
    .sort((a, b) => Number(b.data.sessionId - a.data.sessionId));
}
