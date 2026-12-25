import { createSolanaRpc } from "@solana/kit";

import { rpcUrl } from "./config";

/** Read-only RPC shared by every view. */
export const rpc = createSolanaRpc(rpcUrl);
