import type { Address } from "@solana/kit";

import type { MintInfo, SessionView, VaultView } from "./chain";
import type { Notice } from "./components/ui";
import { chainNow } from "./format";
import type { Identity } from "./identity";

export type View = "overview" | "activity" | "sessions" | "keys" | "playground" | "you";

export type AppData = {
  identity: Identity;
  mint: MintInfo;
  vault: VaultView;
  sessions: SessionView[];
  relayer: Address | null;
  /** The relayer has no AI provider and answers with canned text. */
  testReplies: boolean;
  /** Whether the relayer can serve this model right now. True while that is unknown. */
  serves: (alias: string) => boolean;
  /** Whether a model takes pictures, makes them, or can be told how hard to think. */
  can: (alias: string, skill: "sees" | "draws" | "thinks") => boolean;
  /** Klyro Connect app id; null while top-ups are off. */
  klyroApp: string | null;
  refresh: () => Promise<void>;
  notify: (notice: Notice) => void;
  go: (view: View) => void;
  /** Wallet-signed results kept across page visits, scoped to this identity. */
  cache: Map<string, unknown>;
};

export const isActive = (session: SessionView) => Number(session.data.expiresAt) > chainNow();
