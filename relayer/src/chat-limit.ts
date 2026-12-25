import type { Deps } from "./app";
import { chatLimitReached } from "./errors";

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

/** Null where the chat has no limit. */
export function chatAllowance(deps: Deps, owner: string): ChatAllowance | null {
  const { chatPerDay: limit, chatPicturesPerDay: pictures } = deps.config;
  if (limit === 0 && pictures === 0) return null;
  const used = deps.store.chatSince(owner, deps.nowSecs() - DAY, drawing(deps));
  const left = limit === 0 ? Number.MAX_SAFE_INTEGER : Math.max(0, limit - used.messages);
  const picturesLeft = pictures === 0 ? left : Math.min(left, Math.max(0, pictures - used.pictures));
  return {
    limit,
    left,
    resets_at: left === 0 && used.oldest !== null ? used.oldest + DAY : null,
    pictures_limit: pictures,
    pictures_left: picturesLeft,
    pictures_reset_at: picturesLeft > 0 ? null : left === 0 ? (used.oldest ?? 0) + DAY : (used.oldestPicture ?? 0) + DAY,
  };
}

/** Counts replies still being written, so sending many at once does not get past the limit. */
export class ChatLimit {
  private readonly writing = new Map<string, number>();

  /** Throws when the wallet has none left. Otherwise holds a place until the returned function is called. */
  take(deps: Deps, owner: string, draws: boolean): () => void {
    const allowance = chatAllowance(deps, owner);
    if (!allowance) return () => {};
    const busy = this.writing.get(owner) ?? 0;
    const now = deps.nowSecs();
    if (allowance.left <= busy) throw chatLimitReached(allowance.limit, "messages", allowance.resets_at ?? now);
    if (draws && allowance.pictures_left <= busy) throw chatLimitReached(allowance.pictures_limit, "pictures", allowance.pictures_reset_at ?? now);
    this.writing.set(owner, busy + 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const left = (this.writing.get(owner) ?? 1) - 1;
      if (left > 0) this.writing.set(owner, left);
      else this.writing.delete(owner);
    };
  }
}
