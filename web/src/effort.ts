export type Effort = "low" | "medium" | "high";

/** `words` steers every model. Models that can think harder are also told to. `tokens` leaves room for that thinking. */
export const EFFORTS: { value: Effort; label: string; hint: string; tokens: number; words: string }[] = [
  { value: "low", label: "Quick", hint: "Short answers, lowest cost", tokens: 1_024, words: "Answer fast and short, even if the question is big." },
  { value: "medium", label: "Balanced", hint: "Good for most things", tokens: 3_072, words: "" },
  { value: "high", label: "Deep", hint: "Thinks longer, costs more", tokens: 8_192, words: "Take your time on this one: work through it step by step, check your answer, and explain it fully, even past the usual length." },
];

const KEY = "paymesh.effort";

export function savedEffort(): Effort {
  const saved = localStorage.getItem(KEY);
  return EFFORTS.some(({ value }) => value === saved) ? (saved as Effort) : "medium";
}

export function saveEffort(effort: Effort): void {
  try {
    localStorage.setItem(KEY, effort);
  } catch {
    // Kept for this visit only.
  }
}
