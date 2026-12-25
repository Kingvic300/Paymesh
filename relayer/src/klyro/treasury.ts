import {
  type Address,
  address,
  appendTransactionMessageInstructions,
  assertIsTransactionWithBlockhashLifetime,
  type Base64EncodedWireTransaction,
  createClient,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type Signature,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import { signer } from "@solana/kit-plugin-signer";
import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
  getTransferCheckedInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";

import { loadSigner } from "../keypair";
export type SignedPayout = { signature: string; wire: string; lastValidBlockHeight: bigint };
export type PayoutStatus = "confirmed" | "failed" | "expired" | "pending";

/** Sends USDC on Solana to match what Klyro collected. */
export interface Treasury {
  /** Signs without sending, so the signature can be stored before any money moves. */
  sign(to: Address, amount: bigint): Promise<SignedPayout>;
  broadcast(wire: string): Promise<void>;
  /** "expired" means the transaction can never land, so signing a new one is safe. */
  status(signature: string, lastValidBlockHeight: bigint): Promise<PayoutStatus>;
}

const USDC_DECIMALS = 6;

export async function createTreasury(options: { rpcUrl: string; keypair: string; usdcMint: string }): Promise<Treasury> {
  const { payer } = await createClient().use(signer(await loadSigner(options.keypair, "KLYRO_TREASURY_KEYPAIR")));
  const rpc = createSolanaRpc(options.rpcUrl);
  const mint = address(options.usdcMint);
  const ataOf = async (owner: Address) =>
    (await findAssociatedTokenPda({ owner, mint, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0];

  return {
    async sign(to, amount) {
      const [source, destination] = await Promise.all([ataOf(payer.address), ataOf(to)]);
      const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
      const message = pipe(
        createTransactionMessage({ version: 0 }),
        (tx) => setTransactionMessageFeePayerSigner(payer, tx),
        (tx) => setTransactionMessageLifetimeUsingBlockhash(blockhash, tx),
        (tx) =>
          appendTransactionMessageInstructions(
            [
              getCreateAssociatedTokenIdempotentInstruction({ payer, ata: destination, owner: to, mint }),
              getTransferCheckedInstruction({ source, mint, destination, authority: payer, amount, decimals: USDC_DECIMALS }),
            ],
            tx,
          ),
      );
      const signed = await signTransactionMessageWithSigners(message);
      assertIsTransactionWithBlockhashLifetime(signed);
      return {
        signature: getSignatureFromTransaction(signed),
        wire: getBase64EncodedWireTransaction(signed),
        lastValidBlockHeight: blockhash.lastValidBlockHeight,
      };
    },
    async broadcast(wire) {
      await rpc.sendTransaction(wire as Base64EncodedWireTransaction, { encoding: "base64" }).send();
    },
    async status(signature, lastValidBlockHeight) {
      // Height first: a transaction still missing after its last valid block is finalized can never land.
      const height = await rpc.getBlockHeight({ commitment: "finalized" }).send();
      const { value } = await rpc.getSignatureStatuses([signature as Signature], { searchTransactionHistory: true }).send();
      const found = value[0];
      if (!found) return height > lastValidBlockHeight ? "expired" : "pending";
      if (found.confirmationStatus !== "finalized") return "pending";
      return found.err ? "failed" : "confirmed";
    },
  };
}
