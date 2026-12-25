import { type Address, createClient } from "@solana/kit";
import { solanaRpc } from "@solana/kit-plugin-rpc";
import { signer } from "@solana/kit-plugin-signer";
import { findAssociatedTokenPda } from "@solana-program/token";
import {
  paymeshProgram,
  fetchConfig,
  fetchAllMaybeModel,
  fetchMaybeSession,
  fetchVault,
  findConfigPda,
  findModelPda,
  getSettleSessionUsageInstructionAsync,
  PayerKind,
  withModelAccounts,
} from "@paymesh/client";

import { loadSigner } from "../keypair";
import { retryRead } from "./retry";
import type { Chain, ModelState, SessionState, SettleInput } from "./types";

const CLOCK_TTL_MS = 30_000;

export async function createKitChain(options: { rpcUrl: string; relayerKeypair: string }): Promise<Chain> {
  const client = await createClient()
    .use(signer(await loadSigner(options.relayerKeypair, "RELAYER_KEYPAIR")))
    .use(solanaRpc({ rpcUrl: options.rpcUrl }))
    .use(paymeshProgram());
  const { rpc } = client;

  async function getSession(address: Address): Promise<SessionState | null> {
    const account = await retryRead(() => fetchMaybeSession(rpc, address));
    if (!account.exists) return null;
    const data = account.data;
    return {
      address,
      vault: data.payerAccount,
      payerKind: data.payerKind === PayerKind.Vault ? "vault" : "allowance",
      beneficiary: data.beneficiary,
      relayer: data.relayer,
      reservedAmount: data.reservedAmount,
      sessionId: data.sessionId,
      expiresAt: data.expiresAt,
      allowedModels: [...data.allowedModels],
    };
  }

  async function getModel(modelId: number): Promise<ModelState | null> {
    return (await getModels([modelId])).get(modelId) ?? null;
  }

  async function getModels(modelIds: readonly number[]): Promise<Map<number, ModelState>> {
    if (modelIds.length === 0) return new Map();
    const keys = await Promise.all(modelIds.map(async (modelId) => (await findModelPda({ modelId }))[0]));
    const accounts = await retryRead(() => fetchAllMaybeModel(rpc, keys));
    const found = new Map<number, ModelState>();
    for (const [i, account] of accounts.entries()) {
      if (!account.exists) continue;
      const { promptRate, completionRate, pendingPromptRate, pendingCompletionRate, effectiveAt, isActive } = account.data;
      const modelId = modelIds[i]!;
      found.set(modelId, { modelId, promptRate, completionRate, pendingPromptRate, pendingCompletionRate, effectiveAt, isActive });
    }
    return found;
  }

  async function settle({ session, lines }: SettleInput): Promise<string> {
    const vault = await fetchVault(rpc, session.vault);
    const config = await fetchConfig(rpc, (await findConfigPda())[0]);
    const mintAccount = await rpc.getAccountInfo(vault.data.mint, { encoding: "base64" }).send();
    if (!mintAccount.value) throw new Error(`mint ${vault.data.mint} not found`);
    const tokenProgram = mintAccount.value.owner;
    const [vaultAta] = await findAssociatedTokenPda({ owner: session.vault, mint: vault.data.mint, tokenProgram });
    const [providerAta] = await findAssociatedTokenPda({
      owner: config.data.provider,
      mint: vault.data.mint,
      tokenProgram,
    });
    const instruction = await getSettleSessionUsageInstructionAsync({
      relayer: client.payer,
      vault: session.vault,
      vaultAta,
      session: session.address,
      providerAta,
      tokenProgram,
      mint: vault.data.mint,
      beneficiary: session.beneficiary,
      usage: lines,
    });
    const withModels = await withModelAccounts(
      instruction,
      lines.map((line) => line.modelId),
    );
    const result = await client.sendTransaction([withModels]);
    return String(result.context.signature);
  }

  // The chain clock drifts by seconds a day, so its offset from ours is read twice a minute, not on every request.
  let clock = { offset: 0n, readAt: -Infinity };
  async function now(): Promise<bigint> {
    const wall = () => BigInt(Math.floor(Date.now() / 1000));
    if (performance.now() - clock.readAt > CLOCK_TTL_MS) {
      const slot = await retryRead(() => rpc.getSlot().send());
      const time = await retryRead(() => rpc.getBlockTime(slot).send());
      clock = { offset: time === null ? 0n : BigInt(time) - wall(), readAt: performance.now() };
    }
    return wall() + clock.offset;
  }

  return { relayer: client.payer.address, getSession, getModel, getModels, settle, now };
}
