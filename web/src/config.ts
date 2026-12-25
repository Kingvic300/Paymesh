import { type Address, address } from "@solana/kit";

export type Cluster = "localnet" | "devnet";

export type ModelInfo = { id: number; alias: string; promptRate: number; completionRate: number };

export type Deployment = {
  programId: Address;
  /** An earlier deployment whose vaults may still hold money. */
  previousProgramId: Address | null;
  usdcMint: Address;
  mockUsdtMint: Address | null;
  relayerUrl: string | null;
  models: ModelInfo[];
  /** The deployed program accepts sessions with no end date. Off until it is upgraded. */
  noExpiry: boolean;
};

// Deployment records live in ../deployments; localnet.json is written by the seed script.
const records = import.meta.glob("../../deployments/*.json", { eager: true, import: "default" }) as Record<
  string,
  Record<string, any>
>;

// Without VITE_CLUSTER, development uses the local chain when it has been seeded, and everything else uses devnet.
export const cluster: Cluster =
  import.meta.env.VITE_CLUSTER ?? (import.meta.env.DEV && records["../../deployments/localnet.json"] ? "localnet" : "devnet");

function loadDeployment(): Deployment | null {
  const raw = records[`../../deployments/${cluster}.json`];
  if (!raw) return null;
  return {
    programId: address(raw.programId),
    previousProgramId: raw.previousProgramId ? address(raw.previousProgramId) : null,
    usdcMint: address(raw.usdcMint),
    mockUsdtMint: raw.mockUsdtMint ? address(raw.mockUsdtMint) : null,
    relayerUrl: raw.relayerUrl ?? null,
    models: raw.models,
    noExpiry: raw.noExpiry === true,
  };
}

export const deployment = loadDeployment();

export const rpcUrl: string =
  import.meta.env.VITE_RPC_URL ?? (cluster === "devnet" ? "https://api.devnet.solana.com" : "http://127.0.0.1:8899");

// Production builds never fall back to localhost; an unset URL is reported as a configuration error.
// "same-origin" is for a host that serves the API and this site from one address.
const configuredRelayer: string | undefined =
  import.meta.env.VITE_RELAYER_URL === "same-origin" ? window.location.origin : import.meta.env.VITE_RELAYER_URL;
export const relayerUrl: string = (
  configuredRelayer ?? deployment?.relayerUrl ?? (import.meta.env.DEV ? "http://127.0.0.1:8787" : "")
).replace(/\/$/, "");

export const faucets =
  cluster === "devnet" ? { sol: "https://faucet.solana.com", usdc: "https://faucet.circle.com" } : null;

/** Paymesh's app id at Klyro. Without it, signing in with Klyro is not offered. */
export const klyroAppId: string | null = (cluster === "devnet" && import.meta.env.VITE_KLYRO_APP_ID) || null;

export const walletChain = `solana:${cluster}` as const;

const explorerQuery = cluster === "devnet" ? "cluster=devnet" : `cluster=custom&customUrl=${encodeURIComponent(rpcUrl)}`;
export const explorerTx = (signature: string) => `https://explorer.solana.com/tx/${signature}?${explorerQuery}`;
export const explorerAddress = (account: string) => `https://explorer.solana.com/address/${account}?${explorerQuery}`;

export function modelAlias(id: number): string {
  return deployment?.models.find((model) => model.id === id)?.alias ?? `model-${id}`;
}
