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

/* ── Where the box is right now ─────────────────────────────────────────────
 * The box reaches the internet through a Cloudflare tunnel of its own
 * (gpu/server.py), not Brev's gateway, which refused requests from this app's
 * servers. A quick tunnel's address changes every time the box starts, so the
 * box reports it here (/api/gpu/register) when it starts and every few
 * minutes; it is kept in video_engine_state as engine "gpu-url". The address
 * the box last reported wins; GPU_ENGINE_URL is the fallback. */

export const GPU_URL_ENGINE = "gpu-url";
/* A tunnel address the box has not confirmed for this long is not trusted. */
const REPORTED_FRESH_MS = 20 * 60 * 1000;

/** Whether a reported address is one the box may report: https, a Cloudflare quick tunnel or Brev's gateway. Pure. */
export const isGpuAddress = (value: unknown): value is string =>
  typeof value === "string" && /^https:\/\/[a-z0-9-]{3,80}\.(trycloudflare\.com|gobrev\.dev)$/.test(value);

let baseCache: { at: number; value: string | null } | null = null;

/** The box's address now: the one it last reported, else GPU_ENGINE_URL. */
export async function liveBase(): Promise<string | null> {
  if (baseCache && Date.now() - baseCache.at < 15000) return baseCache.value;
  let value = gpuBase();
  try {
    const { createSupabaseServiceClient } = await import("@/lib/supabase-service");
    const service = createSupabaseServiceClient();
    const { data } = service
      ? await service.from("video_engine_state").select("reason, updated_at").eq("engine", GPU_URL_ENGINE).maybeSingle<{ reason: string | null; updated_at: string }>()
      : { data: null };
    if (data && isGpuAddress(data.reason) && Date.now() - Date.parse(data.updated_at) < REPORTED_FRESH_MS) value = data.reason;
  } catch {
    /* The configured address. */
  }
  baseCache = { at: Date.now(), value };
  return value;
}

/** Records the address the box reports. Called only after its token is checked. */
export async function recordGpuAddress(url: string): Promise<boolean> {
  const { createSupabaseServiceClient } = await import("@/lib/supabase-service");
  const service = createSupabaseServiceClient();
  if (!service || !isGpuAddress(url)) return false;
  const { error } = await service
    .from("video_engine_state")
    .upsert({ engine: GPU_URL_ENGINE, reason: url, paused_until: null, updated_at: new Date().toISOString() }, { onConflict: "engine" });
  baseCache = null;
  powerCache = null;
  return !error;
}

/**
 * Why the box did not take a request, in words a person can act on: the GPU
 * server's own refusal (it answers JSON with a `detail`), or the gateway in
 * front of it (Brev's, behind Cloudflare) blocking it before it ever arrived —
 * named with the request's Cloudflare ray, so the block can be looked up.
 */
function refusal(what: string, response: Response, json: { detail?: unknown } | null): string {
  if (json && json.detail !== undefined) return `The GPU engine refused the ${what} (${response.status}): ${String(json.detail).slice(0, 200)}.`;
  const ray = response.headers.get("cf-ray");
  const server = (response.headers.get("server") ?? "").slice(0, 40);
  const html = (response.headers.get("content-type") ?? "").includes("html");
  /* 502/503/504/530 from Cloudflare: nothing answered behind the tunnel — the
     box is off, restarting or hung — not a refusal by a gateway. */
  if ((ray || /cloudflare/i.test(server)) && [502, 503, 504, 521, 522, 523, 524, 530].includes(response.status)) {
    return `The GPU box didn't answer the ${what} — it is off, restarting or stuck (${response.status}). Press Try again once it's back up.`;
  }
  if (ray || html || /cloudflare|pomerium|envoy/i.test(server)) {
    return `Brev's gateway blocked the ${what} before it reached the GPU server (${response.status}${server ? `, ${server}` : ""}${ray ? `, ray ${ray}` : ""}).`;
  }
  return `The GPU engine refused the ${what} (${response.status}).`;
}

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
  const base = await liveBase();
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
    return { ok: false, error: refusal("clip", response, json) };
  } catch {
    return { ok: false, error: "Could not reach the GPU engine — is the GPU box running?" };
  }
}

/** Where a clip is, asked of the box. A box that does not answer is "running": the router's staleness rule decides. */
export async function gpuVideoStatus(id: string): Promise<{ state: "running" } | { state: "done"; url: string } | { state: "failed"; error: string }> {
  const base = await liveBase();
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
  const base = await liveBase();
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
    return { ok: false, error: refusal(input.kind === "music" ? "music" : "lip sync", response, json) };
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
  const base = await liveBase();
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
  if (!response.ok) throw new Error(refusal("picture", response, (await response.json().catch(() => null)) as { detail?: unknown } | null));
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
  const base = await liveBase();
  const voice = gpuVoiceFor(input.voiceId);
  if (!base) return { ok: false, error: "The GPU engine is not connected." };
  if (!voice) return { ok: false, error: "The GPU engine has no voice like this one." };
  try {
    const response = await fetch(`${base}/v1/speech`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...auth() },
      body: JSON.stringify({ text: input.text.slice(0, 3000), voice, speed: 1 }),
      /* A video's lines arrive together and the box voices them one at a
         time (after loading the model, on a fresh start), so the last one
         can wait a while; the render route has five minutes. */
      signal: AbortSignal.timeout(150000),
      cache: "no-store",
    });
    if (!response.ok) return { ok: false, error: refusal("voice line", response, (await response.json().catch(() => null)) as { detail?: unknown } | null) };
    const audio = Buffer.from(await response.arrayBuffer());
    if (audio.length > 0 && (response.headers.get("content-type") ?? "").includes("audio")) return { ok: true, audio };
    return { ok: false, error: "The GPU engine answered the voice line without audio." };
  } catch (e) {
    return { ok: false, error: e instanceof Error && e.name === "TimeoutError" ? "The GPU engine took too long to voice this line." : "Could not reach the GPU engine for the voice." };
  }
}

/* ── Power: the box sleeps when idle and is woken on demand ────────────────
 * The box stops itself through Brev after GPU_IDLE_STOP_MINUTES without use
 * (gpu/server.py). With BREV_API_KEY and BREV_INSTANCE_ID on the deployment,
 * the app can see whether it is up and start it again. Brev's API is the one
 * its own CLI uses: PUT /api/workspaces/{id}/start, GET /api/workspaces/{id}. */

const BREV_API = "https://brevapi.us-west-2-prod.control-plane.brev.dev";

export type GpuPower = "ready" | "starting" | "stopped" | "unknown";

export const gpuWakeable = (env: Env = process.env) => Boolean(env.BREV_API_KEY && /^[a-z0-9]{6,40}$/.test((env.BREV_INSTANCE_ID ?? "").trim()));

const brev = (path: string, method: "GET" | "PUT") =>
  fetch(`${BREV_API}/api/workspaces/${(process.env.BREV_INSTANCE_ID ?? "").trim()}${path}`, {
    method,
    headers: { Authorization: `Bearer ${process.env.BREV_API_KEY}`, "Content-Type": "application/json" },
    ...(method === "PUT" ? { body: "{}" } : {}),
    signal: AbortSignal.timeout(15000),
    cache: "no-store",
  });

/* Asked often by every open board, so kept for a few seconds. */
let powerCache: { at: number; value: GpuPower } | null = null;

/** Whether the box can take work now: its server answers, or else what Brev says it is doing. */
export async function gpuPower(): Promise<GpuPower> {
  if (powerCache && Date.now() - powerCache.at < 8000) return powerCache.value;
  const base = await liveBase();
  let value: GpuPower = "unknown";
  if (base) {
    const health = await fetch(`${base}/health`, { signal: AbortSignal.timeout(4000), cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    if (health && (health as { ok?: unknown }).ok === true) value = "ready";
  }
  if (value !== "ready" && gpuWakeable()) {
    const status = await brev("", "GET")
      .then((r) => (r.ok ? r.json() : null))
      .then((w) => String((w as { status?: unknown } | null)?.status ?? ""))
      .catch(() => "");
    /* RUNNING without an answering server: booted, the server still loading. */
    value = status === "STOPPED" || status === "STOPPING" ? "stopped" : status === "RUNNING" || status === "STARTING" || status === "DEPLOYING" ? "starting" : "unknown";
  }
  powerCache = { at: Date.now(), value };
  return value;
}

/** Starts the box. Starting one that is already up changes nothing. */
export async function wakeGpu(): Promise<{ ok: true; power: GpuPower } | { ok: false; error: string }> {
  if (!gpuWakeable()) return { ok: false, error: "Waking the GPU needs BREV_API_KEY and BREV_INSTANCE_ID on the deployment." };
  const now = await gpuPower();
  if (now === "ready" || now === "starting") return { ok: true, power: now };
  try {
    const response = await brev("/start", "PUT");
    powerCache = null;
    if (response.ok) return { ok: true, power: "starting" };
    return { ok: false, error: response.status === 401 || response.status === 403 ? "Brev refused the API key." : `Brev could not start the GPU (${response.status}).` };
  } catch {
    return { ok: false, error: "Could not reach Brev." };
  }
}

/**
 * Makes sure the box is up before work is sent to it: wakes it when it is
 * stopped and waits (up to `waitMs`) for its server to answer. Without this,
 * a render started while it sleeps — a rework asked in the chat, say — sent
 * every clip to a dead address, and the cut fell back to the last clips made
 * before: the very ones the rework was meant to replace.
 *
 * "off" when there is no GPU engine or nothing to wake it with, "ready" once it
 * answers, "waking" when it has been started and is still coming up (what was
 * sent then fails, and says so, and a retry finds it up).
 */
export async function readyGpu(waitMs = 200_000, pollMs = 8_000): Promise<"off" | "ready" | "waking"> {
  if (!gpuConfigured()) return "off";
  let power = await gpuPower();
  if (power === "ready") return "ready";
  if (!gpuWakeable()) return "off";
  if (power === "stopped" || power === "unknown") {
    const woke = await wakeGpu();
    if (!woke.ok) return "off";
  }
  const until = Date.now() + waitMs;
  while (Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    powerCache = null;
    baseCache = null;
    power = await gpuPower();
    if (power === "ready") return "ready";
  }
  return "waking";
}

/* ── Live progress ──────────────────────────────────────────────────────── */

export type GpuQueue = { current: { id: string; ids?: string[]; step: number; total: number; elapsed: number } | null; waiting: string[] };
let queueCache: { at: number; value: GpuQueue | null } | null = null;

/** What the box is doing now and what waits behind it (GET /v1/queue). Null when it cannot be asked. */
export async function gpuQueue(): Promise<GpuQueue | null> {
  if (queueCache && Date.now() - queueCache.at < 4000) return queueCache.value;
  const base = await liveBase();
  let value: GpuQueue | null = null;
  if (base) {
    value = await fetch(`${base}/v1/queue`, { headers: auth(), signal: AbortSignal.timeout(5000), cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<GpuQueue>) : null))
      .catch(() => null);
  }
  queueCache = { at: Date.now(), value };
  return value;
}

/** One job's place: its real progress on the GPU, or its place in line (1 = next). Pure. */
export function jobProgress(queue: GpuQueue | null, id: string): { pct: number; step: number; total: number; elapsed: number } | { position: number } | null {
  if (!queue) return null;
  /* A batch: every scene in it is on the GPU, at the same step. */
  if (queue.current && (queue.current.id === id || queue.current.ids?.includes(id))) {
    const { step, total, elapsed } = queue.current;
    return { pct: total > 0 ? Math.min(99, Math.round((step / total) * 100)) : 0, step, total, elapsed };
  }
  const at = queue.waiting.indexOf(id);
  return at >= 0 ? { position: at + 1 } : null;
}
