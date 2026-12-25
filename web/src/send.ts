import {
  appendTransactionMessageInstructions,
  type Commitment,
  createTransactionMessage,
  estimateAndSetResourceLimitsFactory,
  estimateResourceLimitsFactory,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  isSolanaError,
  type Instruction,
  pipe,
  SOLANA_ERROR__TRANSACTION_ERROR__ALREADY_PROCESSED,
  type SendableTransaction,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Transaction,
  type TransactionSigner,
} from "@solana/kit";

import { rpc } from "./chain-rpc";
import { isBusy } from "./format";

const COMMITMENT = "confirmed" satisfies Commitment;
const RESEND_MS = 2_500;

/** The transaction can no longer land: its blockhash is too old and Solana has no record of it. */
export class NotSent extends Error {
  readonly code = "not_sent";
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const alreadyIn = (error: unknown) =>
  isSolanaError(error instanceof Error && error.cause ? error.cause : error, SOLANA_ERROR__TRANSACTION_ERROR__ALREADY_PROCESSED);

/** Builds a transaction that stays valid for about a minute. */
export async function prepare(instructions: Instruction[], payer: TransactionSigner) {
  const draft = pipe(
    createTransactionMessage({ version: 0 }),
    (message) => setTransactionMessageFeePayerSigner(payer, message),
    (message) => appendTransactionMessageInstructions(instructions, message),
  );
  const { value: lifetime } = await rpc.getLatestBlockhash({ commitment: COMMITMENT }).send();
  const estimate = estimateResourceLimitsFactory({ rpc });
  // A little room over the estimate, because account state can move between the simulation and the real run.
  const setLimits = estimateAndSetResourceLimitsFactory(async (message, config) => {
    const limits = await estimate(message, config);
    return { ...limits, computeUnitLimit: Math.ceil(limits.computeUnitLimit * 1.1) };
  });
  const message = await setLimits(setTransactionMessageLifetimeUsingBlockhash(lifetime, draft));
  return { message, lastValidBlockHeight: lifetime.lastValidBlockHeight };
}

/**
 * Sends a signed transaction again and again until Solana confirms it, because busy networks drop them. Repeating is
 * safe: the same signature can only ever run once.
 */
export async function deliver(transaction: SendableTransaction & Transaction, lastValidBlockHeight: bigint): Promise<string> {
  const signature = getSignatureFromTransaction(transaction);
  const wire = getBase64EncodedWireTransaction(transaction);
  let accepted = false;
  for (;;) {
    try {
      // Read the height before the status: a transaction missing after its last block can never appear.
      const height = await rpc.getBlockHeight({ commitment: COMMITMENT }).send();
      const { value } = await rpc.getSignatureStatuses([signature]).send();
      const status = value[0];
      if (status?.err) throw new Error("Solana ran this transaction and it failed. Nothing but the network fee was taken.");
      if (status && status.confirmationStatus !== "processed") return signature;
      if (!status && height > lastValidBlockHeight) throw new NotSent("Solana did not take this transaction in time.");
      if (!status) {
        await rpc.sendTransaction(wire, { encoding: "base64", maxRetries: 0n, preflightCommitment: COMMITMENT, skipPreflight: accepted }).send();
        accepted = true;
      }
    } catch (error) {
      // Neither a busy server nor a copy that got there first is a failure, so keep asking for the status.
      if (!isBusy(error) && !alreadyIn(error)) throw error;
    }
    await wait(RESEND_MS);
  }
}

export async function signAndSend(instructions: Instruction[], signer: TransactionSigner): Promise<string> {
  const { message, lastValidBlockHeight } = await prepare(instructions, signer);
  return deliver(await signTransactionMessageWithSigners(message), lastValidBlockHeight);
}
