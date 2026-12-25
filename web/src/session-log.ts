import type { Address } from "@solana/kit";
import { findSessionPda } from "@paymesh/client";
import { useEffect, useMemo, useState } from "react";

import type { SessionView } from "./chain";
import { modelAlias } from "./config";
import { type AppData, isActive } from "./context";

/** Any session this vault ever opened. The chain forgets one once it settles, so what it held is noted here. */
export type PastSession = { address: Address; number: number; models: string[]; cap: number | null };

const MAX_LISTED = 200;
const storageKey = (owner: string) => `paymesh.sessions.${owner}`;

type Seen = Record<string, { models: string[]; cap: number }>;

function seen(owner: string): Seen {
  try {
    return (JSON.parse(localStorage.getItem(storageKey(owner)) ?? "{}") as Seen | null) ?? {};
  } catch {
    return {};
  }
}

export function noteSessions(owner: string, sessions: SessionView[]): void {
  const all = seen(owner);
  const fresh = sessions.filter((session) => !all[session.address]);
  if (fresh.length === 0) return;
  for (const { address, data } of fresh) all[address] = { models: data.allowedModels.map(modelAlias), cap: Number(data.reservedAmount) };
  try {
    localStorage.setItem(storageKey(owner), JSON.stringify(all));
  } catch {
    // Storage full or blocked; the history then shows less about them.
  }
}

/** Every session of this vault, newest first. Their addresses follow from the vault and a counter, so nothing is asked of the network. */
export function useSessionLog(app: AppData): PastSession[] {
  const { vault, identity } = app;
  const cacheKey = `log:${vault.key}:${vault.sessionCounter}`;
  const [addresses, setAddresses] = useState<Address[]>(() => (app.cache.get(cacheKey) as Address[] | undefined) ?? []);
  const last = Number(vault.sessionCounter);
  useEffect(() => {
    const known = app.cache.get(cacheKey) as Address[] | undefined;
    if (known) return setAddresses(known);
    let stopped = false;
    const ids = Array.from({ length: Math.min(last, MAX_LISTED) }, (_, index) => last - 1 - index);
    void Promise.all(ids.map((id) => findSessionPda({ vault: vault.key, sessionId: BigInt(id) }))).then((found) => {
      if (stopped) return;
      const list = found.map(([address]) => address);
      app.cache.set(cacheKey, list);
      setAddresses(list);
    });
    return () => {
      stopped = true;
    };
  }, [cacheKey]);
  return useMemo(() => {
    const notes = seen(identity.address);
    return addresses.map((address, index) => ({ address, number: last - 1 - index, models: notes[address]?.models ?? [], cap: notes[address]?.cap ?? null }));
  }, [addresses, identity.address, app.sessions]);
}

export const isOpen = (app: AppData, address: string) => app.sessions.some((session) => session.address === address && isActive(session));

/** What to call a session. Null for one of another coin's vault, whose numbers are not known here. */
export function sessionName(log: PastSession[], address: string): string {
  const found = log.find((session) => session.address === address);
  return found ? `Session #${found.number}` : "Another session";
}
