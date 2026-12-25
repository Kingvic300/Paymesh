import {
  address as toAddress,
  type Address,
  assertIsFullySignedTransaction,
  assertIsTransactionWithinSizeLimit,
  createClient,
  createKeyPairSignerFromBytes,
  createNoopSigner,
  getBase58Encoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getTransactionDecoder,
  partiallySignTransactionMessageWithSigners,
  type Instruction,
  type KeyPairSigner,
  type SignatureBytes,
  type TransactionSigner,
} from "@solana/kit";
import { solanaRpc } from "@solana/kit-plugin-rpc";
import { signer } from "@solana/kit-plugin-signer";
import { walletSigner } from "@solana/kit-plugin-wallet";

import { rpcUrl, walletChain } from "./config";
import { connectKlyroSolana, signMessageWithKlyro, signTransactionWithKlyro } from "./klyro";
import { deliver, prepare, signAndSend } from "./send";

export { rpc } from "./chain-rpc";

/** Wallet Standard client: the connected wallet signs and pays. */
export const walletClient = createClient()
  .use(walletSigner({ chain: walletChain, autoConnect: true }))
  .use(solanaRpc({ rpcUrl }));

export type WalletClient = typeof walletClient;

/** Whoever is acting: a real wallet, a Klyro account or the local demo keypair. */
export type Identity = {
  kind: "wallet" | "klyro" | "demo";
  address: Address;
  label: string;
  /** Signs the instructions that name this identity as their user. */
  signer: TransactionSigner;
  send(instructions: Instruction[]): Promise<string>;
  signMessage(message: Uint8Array): Promise<SignatureBytes>;
};

export function walletIdentity(address: Address, label: string, signer: TransactionSigner): Identity {
  return {
    kind: "wallet",
    address,
    label,
    signer,
    send: (instructions) => signAndSend(instructions, signer),
    signMessage: (message) => walletClient.wallet.signMessage(message),
  };
}

const KLYRO_STORAGE_KEY = "paymesh.klyroAddress";

/** The key stays in Klyro. Each signature opens its window, so call these from a click. */
export function klyroIdentity(appId: string, address: Address): Identity {
  const signer = createNoopSigner(address);
  return {
    kind: "klyro",
    address,
    label: "Klyro",
    signer,
    async send(instructions) {
      const prepared = prepare(instructions, signer).then(async ({ message, lastValidBlockHeight }) => ({
        transaction: await partiallySignTransactionMessageWithSigners(message),
        lastValidBlockHeight,
      }));
      const reply = await signTransactionWithKlyro(appId, address, prepared.then(({ transaction }) => getBase64EncodedWireTransaction(transaction)));
      const { transaction, lastValidBlockHeight } = await prepared;
      // Only the signature is taken from the reply, so what is sent is what was built here.
      const signed = { ...transaction, signatures: getTransactionDecoder().decode(getBase64Encoder().encode(reply.transaction)).signatures };
      assertIsFullySignedTransaction(signed);
      assertIsTransactionWithinSizeLimit(signed);
      return deliver(signed, lastValidBlockHeight);
    },
    async signMessage(message) {
      const { signature } = await signMessageWithKlyro(appId, address, new TextDecoder().decode(message));
      return getBase58Encoder().encode(signature) as SignatureBytes;
    },
  };
}

export async function connectKlyro(appId: string): Promise<Identity> {
  const identity = klyroIdentity(appId, toAddress((await connectKlyroSolana(appId)).address));
  try {
    localStorage.setItem(KLYRO_STORAGE_KEY, identity.address);
  } catch {
    // Storage unavailable; they sign in again after a reload.
  }
  return identity;
}

export function storedKlyro(appId: string): Identity | null {
  try {
    return klyroIdentity(appId, toAddress(localStorage.getItem(KLYRO_STORAGE_KEY) ?? ""));
  } catch {
    return null;
  }
}

export function forgetKlyro(): void {
  try {
    localStorage.removeItem(KLYRO_STORAGE_KEY);
  } catch {
    // Nothing to forget.
  }
}

const DEMO_STORAGE_KEY = "paymesh.demoKeypair";

export async function demoIdentity(secretKey: Uint8Array, remember: boolean): Promise<Identity> {
  const keypair: KeyPairSigner = await createKeyPairSignerFromBytes(secretKey);
  const client = createClient().use(signer(keypair)).use(solanaRpc({ rpcUrl }));
  if (remember) {
    // Local demo only: the page refuses to offer this mode outside localnet.
    try {
      localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify([...secretKey]));
    } catch {
      // Storage unavailable; the demo wallet just won't survive a reload.
    }
  }
  return {
    kind: "demo",
    address: keypair.address,
    label: "Local demo wallet",
    signer: keypair,
    async send(instructions) {
      const result = await client.sendTransaction(instructions);
      return String(result.context.signature);
    },
    async signMessage(message) {
      const [signatures] = await keypair.signMessages([{ content: message, signatures: {} }]);
      return signatures[keypair.address]!;
    },
  };
}

export function storedDemoKey(): Uint8Array | null {
  try {
    const raw = localStorage.getItem(DEMO_STORAGE_KEY);
    return raw ? Uint8Array.from(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function forgetDemoKey(): void {
  try {
    localStorage.removeItem(DEMO_STORAGE_KEY);
  } catch {
    // Nothing to forget.
  }
}

/** Parses a Solana CLI keypair file: a JSON array of 64 bytes. */
export function parseKeypairFile(text: string): Uint8Array {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("That file is not a Solana keypair (expected a JSON array of 64 numbers).");
  }
  if (!Array.isArray(parsed) || parsed.length !== 64 || !parsed.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) {
    throw new Error("That file is not a Solana keypair (expected a JSON array of 64 numbers).");
  }
  return Uint8Array.from(parsed);
}

export async function newDemoSecretKey(): Promise<Uint8Array> {
  const pair = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const secret = new Uint8Array(64);
  secret.set(pkcs8.slice(-32), 0);
  secret.set(publicKey, 32);
  return secret;
}
