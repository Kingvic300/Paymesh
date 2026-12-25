import { readFile } from "node:fs/promises";
import { createKeyPairSignerFromBytes, type KeyPairSigner } from "@solana/kit";

import { ConfigurationError } from "./config";

/** A Solana keypair from a file path, or from the file's contents where a host has no files, only variables. */
export async function loadSigner(pathOrBytes: string, name: string): Promise<KeyPairSigner> {
  const text = pathOrBytes.trim();
  try {
    const bytes: unknown = JSON.parse(text.startsWith("[") ? text : await readFile(text, "utf8"));
    if (!Array.isArray(bytes) || bytes.length !== 64) throw new Error();
    return await createKeyPairSignerFromBytes(Uint8Array.from(bytes));
  } catch {
    // The cause can quote the key, so it is dropped.
    throw new ConfigurationError(`${name} must be a Solana keypair file, or its contents: 64 numbers in square brackets`);
  }
}
