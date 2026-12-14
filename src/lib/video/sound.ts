/* The Sound control's requests — the same words whether the preview's
 * switch sent them or somebody typed them. Fixed phrases, so the chat can
 * tell them apart from an edit and make them free and instant
 * (apply-edit.ts setSound). Pure: read by the browser and the server. */

import type { Cut } from "./plan";

export type Sound = NonNullable<Cut["audio"]>;

export const SOUND_COMMANDS: Record<Sound, string> = {
  voiceover: "Sound: voice-over only.",
  original: "Sound: the clips' original sound only.",
  mix: "Sound: voice-over over the original sound.",
  none: "Sound: off — no sound at all.",
};

export const isSound = (value: unknown): value is Sound => value === "voiceover" || value === "original" || value === "mix" || value === "none";

/**
 * "Remove the lip sync", "turn lip sync off", "no lip sync" (false) and "add / bring back the lip sync" (true):
 * the setting alone, in a short message of its own, so it is free and instant (apply-edit.ts setLipSync) and
 * never read as "mute the video". A longer message that happens to mention it goes to the editor. Pure.
 */
export function lipSyncCommand(text: string): boolean | null {
  const t = text.trim();
  if (!t || t.split(/\s+/).length > 14 || !/\blip[\s-]?sync/i.test(t)) return null;
  if (/\b(remove|drop|delete|turn off|switch off|disable|stop|get rid of|take out|cancel|skip|no|without|don'?t|do not)\b[^.!?]{0,24}\blip[\s-]?sync(ing)?\b/i.test(t) || /\blip[\s-]?sync(ing)?\b[^.!?]{0,16}\b(off|away|out)\b/i.test(t)) return false;
  if (/\b(add|bring back|turn on|switch on|enable|restore|put back|use|with)\b[^.!?]{0,24}\blip[\s-]?sync(ing)?\b/i.test(t)) return true;
  return null;
}

export const soundCommand = (text: string): Sound | null =>
  (Object.entries(SOUND_COMMANDS).find(([, phrase]) => phrase === text.trim())?.[0] as Sound | undefined) ?? null;
