import { isSolanaError, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR } from "@solana/kit";

import { chainUnavailable } from "../errors";

const WAITS_MS = [400, 1_200];

/** The RPC server refused or could not be reached. Nothing is wrong with the request itself. */
function isTransient(error: unknown): boolean {
  if (isSolanaError(error, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR)) {
    return error.context.statusCode === 429 || error.context.statusCode >= 500;
  }
  return error instanceof TypeError && error.message === "fetch failed";
}

/** For reads only: public RPC servers turn requests away often, and usually answer a moment later. */
export async function retryRead<T>(read: () => Promise<T>, waits: readonly number[] = WAITS_MS): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (!isTransient(error)) throw error;
      if (attempt >= waits.length) throw chainUnavailable();
      await new Promise((resolve) => setTimeout(resolve, waits[attempt]));
    }
  }
}
