import type { Command } from "commander";
import { type Address, address, type Base58EncodedBytes, getBase58Decoder, getBase64Encoder } from "@solana/kit";
import {
  PAYMESH_PROGRAM_ADDRESS,
  fetchMaybeModel,
  fetchMaybeSession,
  fetchMaybeVault,
  findModelPda,
  findSessionPda,
  findVaultPda,
  getOpenSessionInstructionAsync,
  getSessionDecoder,
  SESSION_DISCRIMINATOR,
  type Session,
  withModelAccounts,
} from "@paymesh/client";

import { parseAmount } from "../amount";
import { type Context, createContext, type GlobalOptions } from "../context";
import { formatUnits } from "../format";
import { loadMint, type MintInfo } from "../mint";

const MIN_SESSION_SECS = 60;
const MAX_SESSION_SECS = 7 * 24 * 60 * 60;
// The program reads a duration of 0 as no expiry, and stores it as the largest i64.
const NO_EXPIRY_SECS = 0;
const NO_EXPIRY = 2n ** 63n - 1n;
// Session layout: 8-byte discriminator, then payer_account.
const PAYER_ACCOUNT_OFFSET = 8n;

type OpenOptions = {
  cap: string;
  hours?: string;
  minutes?: string;
  /** False for --no-expiry. */
  expiry: boolean;
  model: string;
  relayer?: string;
  mint: string;
};

async function setup(program: Command, mintName: string) {
  const ctx = await createContext(program.opts<GlobalOptions>());
  const mint = await loadMint(ctx, mintName);
  const [vault] = await findVaultPda({ user: ctx.client.payer.address, mint: mint.address });
  const account = await fetchMaybeVault(ctx.client.rpc, vault);
  if (!account.exists) {
    throw new Error("no vault for this wallet and mint. Run `br vault init` first.");
  }
  return { ctx, mint, vault, state: account.data };
}

function show(amount: bigint, mint: MintInfo): string {
  return `${formatUnits(amount, 10n ** BigInt(mint.decimals), mint.decimals)} ${mint.label}`;
}

export function parseDuration(options: Pick<OpenOptions, "hours" | "minutes" | "expiry">): number {
  if (!options.expiry) {
    if (options.hours || options.minutes) throw new Error("--no-expiry can't be combined with --hours or --minutes");
    return NO_EXPIRY_SECS;
  }
  if (options.hours && options.minutes) {
    throw new Error("pass either --hours or --minutes, not both");
  }
  const value = Number(options.hours ?? options.minutes ?? "24");
  const secs = Math.round(value * (options.minutes ? 60 : 3_600));
  if (!Number.isFinite(secs) || secs < MIN_SESSION_SECS || secs > MAX_SESSION_SECS) {
    throw new Error("session duration must be between 1 minute and 7 days");
  }
  return secs;
}

const MAX_SESSION_MODELS = 8;

/** Parses a comma-separated list of model aliases or ids. */
function resolveModels(ctx: Context, input: string) {
  const names = input.split(",").map((name) => name.trim()).filter(Boolean);
  if (names.length === 0) throw new Error("--model needs at least one model");
  if (names.length > MAX_SESSION_MODELS) throw new Error(`a session can allow at most ${MAX_SESSION_MODELS} models`);
  const models = names.map((name) => {
    const model = ctx.deployment.models.find((entry) => entry.alias === name || String(entry.id) === name);
    if (!model) {
      const known = ctx.deployment.models.map((entry) => `${entry.alias} (${entry.id})`).join(", ");
      throw new Error(`unknown model "${name}". Known models: ${known}`);
    }
    return model;
  });
  const ids = models.map((model) => model.id);
  if (new Set(ids).size !== ids.length) throw new Error("--model lists the same model twice");
  return models;
}

function resolveRelayer(ctx: Context, input: string | undefined): Address {
  const relayer = input ?? ctx.deployment.relayer;
  if (!relayer) {
    throw new Error(`no relayer configured for ${ctx.deployment.cluster}. Pass --relayer <address>.`);
  }
  return address(relayer);
}

async function listSessions(ctx: Context, vault: Address): Promise<{ address: Address; data: Session }[]> {
  const accounts = await ctx.client.rpc
    .getProgramAccounts(PAYMESH_PROGRAM_ADDRESS, {
      encoding: "base64",
      filters: [
        { memcmp: { offset: 0n, bytes: getBase58Decoder().decode(SESSION_DISCRIMINATOR) as Base58EncodedBytes, encoding: "base58" } },
        { memcmp: { offset: PAYER_ACCOUNT_OFFSET, bytes: vault, encoding: "base58" } },
      ],
    })
    .send();
  const decoder = getSessionDecoder();
  const base64 = getBase64Encoder();
  return accounts
    .map(({ pubkey, account }) => ({
      address: pubkey,
      data: decoder.decode(base64.encode(account.data[0])),
    }))
    .sort((a, b) => Number(a.data.sessionId - b.data.sessionId));
}

function nowSecs(): bigint {
  return BigInt(Math.floor(Date.now() / 1000));
}

export function describeExpiry(expiresAt: bigint): string {
  if (expiresAt === NO_EXPIRY) return "no expiry";
  const remaining = Number(expiresAt - nowSecs());
  const when = new Date(Number(expiresAt) * 1000).toISOString();
  if (remaining <= 0) {
    return `expired ${when}`;
  }
  const hours = Math.floor(remaining / 3_600);
  const minutes = Math.floor((remaining % 3_600) / 60);
  return `expires ${when} (in ${hours}h ${minutes}m)`;
}

export function registerSessionCommands(program: Command) {
  const session = program.command("session").description("open and manage capped spending sessions");
  const mintOption = ["-m, --mint <mint>", "usdt, usdc, or a mint address", "usdt"] as const;

  session
    .command("open")
    .description("reserve part of your vault for a relayer to bill the models you allow")
    .requiredOption("--cap <amount>", "maximum the relayer can charge, e.g. 5")
    .requiredOption("--model <models>", "comma-separated model aliases or ids the session may be billed for (max 8)")
    .option("--hours <hours>", "session length in hours (default 24)")
    .option("--minutes <minutes>", "session length in minutes")
    .option("--no-expiry", "keep the session open until it is settled or you end it")
    .option("--relayer <address>", "relayer allowed to settle (default: deployment relayer)")
    .option(...mintOption)
    .action(async (options: OpenOptions) => {
      const { ctx, mint, vault, state } = await setup(program, options.mint);
      const cap = parseAmount(options.cap, mint.decimals);
      const durationSecs = parseDuration(options);
      if (durationSecs === NO_EXPIRY_SECS && !ctx.deployment.noExpiry) {
        throw new Error(`the program on ${ctx.deployment.cluster} does not support --no-expiry yet`);
      }
      const models = resolveModels(ctx, options.model);
      const relayer = resolveRelayer(ctx, options.relayer);

      const available = state.balance - state.totalReserved;
      if (cap > available) {
        throw new Error(`only ${show(available, mint)} is available to reserve. Deposit more with \`br vault deposit\`.`);
      }
      for (const model of models) {
        const [modelKey] = await findModelPda({ modelId: model.id });
        const modelAccount = await fetchMaybeModel(ctx.client.rpc, modelKey);
        if (!modelAccount.exists || !modelAccount.data.isActive) {
          throw new Error(`model ${model.alias} is not registered or not active on ${ctx.deployment.cluster}`);
        }
      }

      const sessionId = state.sessionCounter;
      const [sessionKey] = await findSessionPda({ vault, sessionId });
      const modelIds = models.map((model) => model.id);
      const instruction = await getOpenSessionInstructionAsync({
        user: ctx.client.payer,
        vault,
        sessionId,
        reservedAmount: cap,
        relayer,
        durationSecs: BigInt(durationSecs),
        modelIds,
      });
      await ctx.client.sendTransaction([await withModelAccounts(instruction, modelIds)]);

      console.log(`session opened: ${sessionKey}`);
      console.log(`id:       ${sessionId}`);
      console.log(`models:   ${models.map((model) => `${model.alias} (${model.id})`).join(", ")}`);
      console.log(`cap:      ${show(cap, mint)}`);
      console.log(`relayer:  ${relayer}`);
      console.log(`expiry:   ${describeExpiry(durationSecs === NO_EXPIRY_SECS ? NO_EXPIRY : nowSecs() + BigInt(durationSecs))}`);
    });

  session
    .command("status")
    .description("list open sessions on your vault")
    .option(...mintOption)
    .action(async ({ mint: mintName }: { mint: string }) => {
      const { ctx, mint, vault, state } = await setup(program, mintName);
      const sessions = await listSessions(ctx, vault);
      console.log(`vault:     ${vault}`);
      console.log(`reserved:  ${show(state.totalReserved, mint)} across ${sessions.length} open session(s)`);
      for (const { address: key, data } of sessions) {
        const names = data.allowedModels.map(
          (id) => ctx.deployment.models.find((entry) => entry.id === id)?.alias ?? String(id),
        );
        console.log("");
        console.log(`#${data.sessionId}  ${key}`);
        console.log(`  models:  ${names.join(", ")}`);
        console.log(`  cap:     ${show(data.reservedAmount, mint)}`);
        console.log(`  relayer: ${data.relayer}`);
        console.log(`  ${describeExpiry(data.expiresAt)}`);
      }
    });

  session
    .command("end")
    .description("start a 24-hour notice, after which you can reclaim the session yourself")
    .argument("<id>", "session id to end")
    .option(...mintOption)
    .action(async (id: string, { mint: mintName }: { mint: string }) => {
      if (!/^\d+$/.test(id)) throw new Error(`"${id}" is not a session id`);
      const { ctx, vault } = await setup(program, mintName);
      const [key] = await findSessionPda({ vault, sessionId: BigInt(id) });
      const before = await fetchMaybeSession(ctx.client.rpc, key);
      if (!before.exists) throw new Error(`no open session with id ${id} on this vault`);
      await ctx.client.paymesh.instructions.endSession({ user: ctx.client.payer, session: key }).sendTransaction();
      const after = await fetchMaybeSession(ctx.client.rpc, key);
      if (!after.exists) return console.log(`#${id} was settled`);
      console.log(`ending #${id}: ${describeExpiry(after.data.expiresAt)}`);
      console.log("the relayer can settle it until then; after that run `br session reclaim`");
    });

  session
    .command("reclaim")
    .description("release the reservation of expired, unsettled sessions")
    .argument("[id]", "session id to reclaim (default: every expired session)")
    .option(...mintOption)
    .action(async (id: string | undefined, { mint: mintName }: { mint: string }) => {
      const { ctx, mint, vault } = await setup(program, mintName);
      const sessions = await listSessions(ctx, vault);
      const targets = id === undefined
        ? sessions.filter(({ data }) => data.expiresAt < nowSecs())
        : sessions.filter(({ data }) => data.sessionId === BigInt(id));
      if (id !== undefined && targets.length === 0) {
        throw new Error(`no open session with id ${id} on this vault`);
      }
      if (targets.length === 0) {
        console.log("no expired sessions to reclaim");
        return;
      }
      for (const { address: key, data } of targets) {
        await ctx.client.paymesh.instructions
          .reclaimExpiredSession({ user: ctx.client.payer, vault, session: key })
          .sendTransaction();
        console.log(`reclaimed #${data.sessionId}: ${show(data.reservedAmount, mint)} released`);
      }
    });
}
