/* The self-hosted GPU engine: open-source models on our own GPU box
 * (gpu/server.py, on the Brev H200).
 *
 *   GPU_ENGINE_URL     the box's https address (Brev's public port 8000)
 *   GPU_ENGINE_TOKEN   the bearer token gpu/setup.sh printed
 *
 *   POST /v1/video     Wan 2.2, HunyuanVideo 1.5, LTX-Video → { id }
 *   GET  /v1/jobs/:id  → { status: running | done | failed, path, error }
 *   POST /v1/image     Qwen-Image ("flux": its fast tier) → { images: [base64 PNG] }
 *   POST /v1/lipsync   LatentSync: a clip and its voice line → { id }
 *   POST /v1/music     ACE-Step: an instrumental score → { id }
 *   POST /v1/speech    Kokoro: a voice line → MP3
 *
 * The box reports a finished clip to the clip webhook with { request_id },
 * and the webhook then asks the box itself (gpuVideoStatus), as with every
 * other engine. Answers instead of throwing. Server-only: the token never
 * leaves this file. */

export type GpuVideoModel = "wan" | "hunyuan" | "ltx";
export type GpuImageModel = "qwen" | "flux";

type Env = Record<string, string | undefined>;

export const gpuConfigured = (env: Env = process.env) => Boolean(gpuBase(env) && env.GPU_ENGINE_TOKEN);

/** The box's address, https only, without a trailing slash. */
export function gpuBase(env: Env = process.env): string | null {
  const url = (env.GPU_ENGINE_URL ?? "").trim().replace(/\/+$/, "");
  return /^https:\/\/[^/\s]+/.test(url) ? url : null;
}

const auth = () => ({ Authorization: `Bearer ${process.env.GPU_ENGINE_TOKEN}` });

/** Queues one clip on the box. */
export async function submitGpuVideo(input: {
  model: GpuVideoModel;
  prompt: string;
  seconds: number;
  aspect: string;
  imageUrl?: string | null;
  webhookUrl: string;
  key: string;
}): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const base = gpuBase();
  if (!base) return { ok: false, error: "The GPU engine is not connected." };
  try {
    const response = await fetch(`${base}/v1/video`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...auth() },
      body: JSON.stringify({
        model: input.model,
        prompt: input.prompt,
        seconds: input.seconds,
        aspect: input.aspect,
        image_url: input.imageUrl || undefined,
        webhook_url: input.webhookUrl,
        key: input.key,
      }),
      signal: AbortSignal.timeout(20000),
      cache: "no-store",
    });
    const json = (await response.json().catch(() => null)) as { id?: unknown; detail?: unknown } | null;
    if (response.ok && typeof json?.id === "string") return { ok: true, id: json.id };
    return { ok: false, error: `The GPU engine refused the clip (${response.status})${json?.detail ? `: ${String(json.detail).slice(0, 200)}` : ""}.` };
  } catch {
    return { ok: false, error: "Could not reach the GPU engine — is the GPU box running?" };
  }
}

/** Where a clip is, asked of the box. A box that does not answer is "running": the router's staleness rule decides. */
export async function gpuVideoStatus(id: string): Promise<{ state: "running" } | { state: "done"; url: string } | { state: "failed"; error: string }> {
  const base = gpuBase();
  if (!base || !/^[0-9a-f]{32}$/.test(id)) return { state: "failed", error: "Not a GPU engine job." };
  try {
    const response = await fetch(`${base}/v1/jobs/${id}`, { headers: auth(), signal: AbortSignal.timeout(15000), cache: "no-store" });
    if (response.status === 404) return { state: "failed", error: "The GPU engine no longer has this clip." };
    const json = (await response.json().catch(() => null)) as { status?: unknown; path?: unknown; error?: unknown } | null;
    if (json?.status === "done" && typeof json.path === "string" && /^\/files\/[0-9a-f]{32}\.mp[34]$/.test(json.path)) return { state: "done", url: `${base}${json.path}` };
    if (json?.status === "failed") return { state: "failed", error: String(json.error ?? "The GPU engine could not make this clip.").slice(0, 500) };
    return { state: "running" };
  } catch {
    return { state: "running" };
  }
}

/** Any job on the box — a clip, a lip sync, a score — asked of the box. */
export const gpuJobStatus = gpuVideoStatus;

/** Queues a production-line job on the box: a lip sync or the music. */
export async function submitGpuLine(
  input: ({ kind: "lipsync"; videoUrl: string; audioUrl: string; mode: "cut_off" | "loop" } | { kind: "music"; prompt: string; seconds: number }) & { webhookUrl: string; key: string },
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const base = gpuBase();
  if (!base) return { ok: false, error: "The GPU engine is not connected." };
  const body =
    input.kind === "lipsync"
      ? { video_url: input.videoUrl, audio_url: input.audioUrl, mode: input.mode, webhook_url: input.webhookUrl, key: input.key }
      : { prompt: input.prompt.slice(0, 1000), seconds: Math.min(240, Math.max(5, input.seconds)), webhook_url: input.webhookUrl, key: input.key };
  try {
    const response = await fetch(`${base}/v1/${input.kind}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...auth() },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
      cache: "no-store",
    });
    const json = (await response.json().catch(() => null)) as { id?: unknown; detail?: unknown } | null;
    if (response.ok && typeof json?.id === "string") return { ok: true, id: json.id };
    return { ok: false, error: `The GPU engine refused the ${input.kind === "music" ? "music" : "lip sync"} (${response.status})${json?.detail ? `: ${String(json.detail).slice(0, 200)}` : ""}.` };
  } catch {
    return { ok: false, error: "Could not reach the GPU engine — is the GPU box running?" };
  }
}

/* Pixel sizes per shape, multiples of 16, about a megapixel and a half. */
const IMAGE_SIZE: Record<string, [number, number]> = {
  "1:1": [1328, 1328],
  "2:3": [1056, 1584],
  "3:2": [1584, 1056],
  "9:16": [928, 1664],
  "16:9": [1664, 928],
  "4:5": [1184, 1472],
};

/** Pictures from the box, synchronously. Throws on failure, like the other image providers. */
export async function gpuImages(input: { model: GpuImageModel; prompt: string; shape: string; n: number; negative?: string }): Promise<Buffer[]> {
  const base = gpuBase();
  if (!base) throw new Error("The GPU engine is not connected.");
  const [width, height] = IMAGE_SIZE[input.shape] ?? IMAGE_SIZE["1:1"];
  const response = await fetch(`${base}/v1/image`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...auth() },
    body: JSON.stringify({ model: input.model, prompt: input.prompt.slice(0, 3900), width, height, n: Math.min(Math.max(input.n, 1), 4), negative: input.negative ?? "" }),
    /* Behind a clip that is rendering, a picture waits its turn. */
    signal: AbortSignal.timeout(170000),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`GPU engine ${response.status}: ${(await response.text().catch(() => "")).slice(0, 200)}`);
  const json = (await response.json()) as { images?: unknown };
  return (Array.isArray(json.images) ? json.images : []).filter((b): b is string => typeof b === "string").map((b) => Buffer.from(b, "base64"));
}

/* ── Voice ───────────────────────────────────────────────────────────────
 * Kokoro on the box, for the studio's voices (video/voices.ts, MiniMax's ids)
 * that it has a close match for. The rest (German, Arabic, a male French
 * narrator) have none and stay on MiniMax speech. */

const KOKORO_VOICE: Record<string, string> = {
  English_Graceful_Lady: "bf_emma",
  English_Trustworth_Man: "am_michael",
  English_expressive_narrator: "bm_fable",
  English_CaptivatingStoryteller: "bm_george",
  English_radiant_girl: "af_bella",
  English_Upbeat_Woman: "af_nova",
  English_ConfidentWoman: "af_heart",
  English_CalmWoman: "af_sarah",
  English_magnetic_voiced_man: "am_fenrir",
  "English_Deep-VoicedGentleman": "am_onyx",
  English_ManWithDeepVoice: "am_adam",
  English_FriendlyPerson: "am_puck",
  English_DecentYoungMan: "am_liam",
  English_PlayfulGirl: "af_sky",
  English_Comedian: "am_echo",
  English_Whispering_girl: "af_nicole",
  English_Aussie_Bloke: "bm_lewis",
  English_WiseScholar: "bm_daniel",
  French_FemaleAnchor: "ff_siwis",
  Spanish_Narrator: "em_alex",
  Spanish_ConfidentWoman: "ef_dora",
  Portuguese_Narrator: "pm_alex",
  Portuguese_ConfidentWoman: "pf_dora",
  hindi_female_1_v2: "hf_alpha",
  hindi_male_1_v2: "hm_omega",
};

/** The Kokoro voice for a studio voice, or null where there is no good match. Pure. */
export const gpuVoiceFor = (voiceId: string): string | null => KOKORO_VOICE[voiceId] ?? null;

/** One voice line from the box, as MP3 bytes, or why not. Never throws. */
export async function gpuSpeak(input: { text: string; voiceId: string }): Promise<{ ok: true; audio: Buffer } | { ok: false; error: string }> {
  const base = gpuBase();
  const voice = gpuVoiceFor(input.voiceId);
  if (!base) return { ok: false, error: "The GPU engine is not connected." };
  if (!voice) return { ok: false, error: "The GPU engine has no voice like this one." };
  try {
    const response = await fetch(`${base}/v1/speech`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...auth() },
      body: JSON.stringify({ text: input.text.slice(0, 3000), voice, speed: 1 }),
      signal: AbortSignal.timeout(45000),
      cache: "no-store",
    });
    const audio = Buffer.from(await response.arrayBuffer());
    if (response.ok && audio.length > 0 && (response.headers.get("content-type") ?? "").includes("audio")) return { ok: true, audio };
    return { ok: false, error: `The GPU engine could not voice this line (${response.status}).` };
  } catch {
    return { ok: false, error: "Could not reach the GPU engine for the voice." };
  }
}
