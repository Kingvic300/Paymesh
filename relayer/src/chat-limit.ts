import type { Deps } from "./app";
import { chatLimitReached } from "./errors";
import type { HoldTerms } from "./store";

const DAY = 24 * 60 * 60;
/** The client label the dashboard's chat sends. Tools and API keys are bounded by their session's cap instead. */
export const CHAT_CLIENT = "playground";

export type ChatAllowance = {
  limit: number;
  left: number;
  /** When the next message comes free, in unix seconds. Null while there are some left. */
  resets_at: number | null;
  pictures_limit: number;
  pictures_left: number;
  pictures_reset_at: number | null;
};

const drawing = (deps: Deps) => deps.config.models.filter((model) => deps.status?.skillsOf(model).draws).map((model) => model.id);

async function measure(deps: Deps, owner: string): Promise<{ allowance: ChatAllowance; writing: number } | null> {
  const { chatPerDay: limit, chatPicturesPerDay: pictures } = deps.config;
  if (limit === 0 && pictures === 0) return null;
  const now = deps.nowSecs();
  const used = await deps.store.chatSince(owner, now - DAY, now, drawing(deps));
  const left = limit === 0 ? Number.MAX_SAFE_INTEGER : Math.max(0, limit - used.messages);
  const picturesLeft = pictures === 0 ? left : Math.min(left, Math.max(0, pictures - used.pictures));
  return {
    writing: used.writing,
    allowance: {
      limit,
      left,
      resets_at: left === 0 && used.oldest !== null ? used.oldest + DAY : null,
      pictures_limit: pictures,
      pictures_left: picturesLeft,
      pictures_reset_at: picturesLeft > 0 ? null : left === 0 ? (used.oldest ?? 0) + DAY : (used.oldestPicture ?? 0) + DAY,
    },
  };
}

/** Null where the chat has no limit. */
export async function chatAllowance(deps: Deps, owner: string): Promise<ChatAllowance | null> {
  return (await measure(deps, owner))?.allowance ?? null;
}

/**
 * Throws when the wallet has none left. Otherwise returns the terms its hold is placed under, which count
 * replies still being written, so sending many at once does not get past the limit.
 */
export async function chatTerms(deps: Deps, owner: string, draws: boolean): Promise<HoldTerms["chat"]> {
  const measured = await measure(deps, owner);
  if (!measured) return undefined;
  const { allowance, writing } = measured;
  const now = deps.nowSecs();
  if (allowance.left <= writing) throw chatLimitReached(allowance.limit, "messages", allowance.resets_at ?? now);
  if (draws && allowance.pictures_left <= writing) throw chatLimitReached(allowance.pictures_limit, "pictures", allowance.pictures_reset_at ?? now);
  return {
    since: now - DAY,
    messages: allowance.limit || null,
    pictures: (draws && allowance.pictures_limit) || null,
    drawing: drawing(deps),
  };
}
