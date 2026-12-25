import aider from "../logos/aider.svg";
import claude from "../logos/claude.svg";
import cline from "../logos/cline.svg";
import continueDev from "../logos/continue.svg";
import cursor from "../logos/cursor.svg";
import deepseek from "../logos/deepseek.svg";
import gemini from "../logos/gemini.svg";
import grok from "../logos/grok.svg";
import kimi from "../logos/kimi.svg";
import klyro from "../logos/klyro.svg";
import meta from "../logos/meta.svg";
import minimax from "../logos/minimax.svg";
import mistral from "../logos/mistral.svg";
import openai from "../logos/openai.svg";
import opencode from "../logos/opencode.svg";
import qwen from "../logos/qwen.svg";
import zai from "../logos/zai.svg";

const LOGOS = { aider, claude, cline, continue: continueDev, cursor, deepseek, gemini, grok, kimi, klyro, meta, minimax, mistral, openai, opencode, qwen, zai };
export type BrandName = keyof typeof LOGOS;

/** Matches a tool name or a model alias ("deepseek-v3", "llama-3.3-70b") to its maker's logo. */
export function brandOf(name: string): BrandName | null {
  const key = name.toLowerCase();
  if (key.startsWith("llama")) return "meta";
  if (key.startsWith("gpt")) return "openai";
  if (key.startsWith("glm")) return "zai";
  return (Object.keys(LOGOS) as BrandName[]).find((brand) => key.startsWith(brand)) ?? null;
}

export function Brand({ name, size = 22 }: { name: BrandName; size?: number }) {
  return <img className={`brand brand-${name}`} src={LOGOS[name]} alt="" width={size} height={size} />;
}
