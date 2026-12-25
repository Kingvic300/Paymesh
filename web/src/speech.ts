import { useCallback, useEffect, useRef, useState } from "react";

/** Reply text without the marks that would be read out as symbols. */
export function speakable(text: string): string {
  return text
    .replace(/```[^\n]*\n[\s\S]*?(```|$)/g, " Code block. ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^\s*(#{1,6}|[-*+]|>)\s+/gm, "")
    .replace(/[*_`|]/g, "")
    .trim();
}

// Chrome goes silent partway through one long utterance, so text is queued in sentence-sized pieces.
export function pieces(text: string, max = 180): string[] {
  const out: string[] = [];
  for (const sentence of text.split(/(?<=[.!?:;])\s+|\n+/)) {
    let line = "";
    for (const word of sentence.split(/\s+/)) {
      if (line && line.length + word.length >= max) {
        out.push(line);
        line = "";
      }
      line = line ? `${line} ${word}` : word;
    }
    if (line) out.push(line);
  }
  return out;
}

async function pickVoice(): Promise<SpeechSynthesisVoice | null> {
  const synth = window.speechSynthesis;
  if (synth.getVoices().length === 0) {
    // Voices load after the first ask.
    await new Promise<void>((resolve) => {
      synth.addEventListener("voiceschanged", () => resolve(), { once: true });
      setTimeout(resolve, 1_500);
    });
  }
  const voices = synth.getVoices();
  const language = navigator.language.slice(0, 2);
  const rank = (voice: SpeechSynthesisVoice) => (voice.lang.startsWith(language) ? 4 : 0) + (voice.localService ? 2 : 0) + (voice.default ? 1 : 0);
  // A voice on this device wins over one that would send the text to the browser's maker.
  return [...voices].sort((a, b) => rank(b) - rank(a))[0] ?? null;
}

/** Reads one message at a time. `reading` is whatever id was passed to `read`. */
export function useReadAloud(onProblem: (text: string) => void) {
  const [reading, setReading] = useState<string | null>(null);
  const turn = useRef(0);
  const supported = typeof window !== "undefined" && "speechSynthesis" in window;
  const stop = useCallback(() => {
    turn.current += 1;
    if (supported) window.speechSynthesis.cancel();
    setReading(null);
  }, [supported]);
  useEffect(() => stop, [stop]);

  async function read(id: string, text: string) {
    stop();
    const mine = turn.current;
    setReading(id);
    const voice = await pickVoice();
    if (mine !== turn.current) return;
    if (!voice) {
      setReading(null);
      return onProblem("This browser has no voice to read with. Install a system voice, or try another browser.");
    }
    const parts = pieces(speakable(text));
    if (parts.length === 0) return setReading(null);
    parts.forEach((part, index) => {
      const utterance = new SpeechSynthesisUtterance(part);
      utterance.voice = voice;
      utterance.lang = voice.lang;
      if (index === parts.length - 1) utterance.onend = () => mine === turn.current && setReading(null);
      utterance.onerror = () => {
        if (mine !== turn.current) return;
        stop();
        onProblem("Reading stopped: the browser's voice did not answer.");
      };
      window.speechSynthesis.speak(utterance);
    });
  }
  return { supported, reading, read, stop };
}
