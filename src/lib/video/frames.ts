/* The frame a scene starts from — and the creator keyframe that keeps a UGC
 * video's person the same person in every shot.
 *
 * Text-to-video invents a new face for every scene. That is the tell of an
 * AI ad: the creator in the hook is not the one holding the product. The
 * industry fix is a keyframe — one still of the creator, made once — that
 * every on-camera scene animates from. So:
 *
 *   photo_to_video   every scene starts from the photo the person uploaded
 *   on-camera scenes (avatar) of a UGC, ad or social video with no clone
 *                    photo: one generated creator keyframe, made from the
 *                    plan's character lock, at the video's exact aspect
 *   everything else  no frame — text-to-video
 *
 * The keyframe is made on our own GPU box (Qwen-Image) when it is connected,
 * else with Ideogram 3 (photoreal, exact aspect ratios),
 * then Gemini, then OpenAI, then Nano Banana Pro on fal, then MiniMax image-01
 * on the n8n usage credit —
 * whichever is connected first — and kept in video-assets
 * as a render asset of the version so a retry starts from the same face.
 *
 * Server-only. */

import { gpuConfigured, gpuImages } from "@/lib/gpu-engine";
import { googleKey } from "@/lib/keys";
import { generateN8nImage, n8nImagesConfigured } from "@/lib/flyers/providers/n8n";
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Aspect } from "./clip-engines";
import type { ProductionPlan, Scene } from "./plan";

const KEYFRAME_PIPELINES = ["ugc_influencer", "commercial_ad", "social_video"];

/** Whether any still maker is connected: without one a keyframe can never be made, so its absence is not a failure. */
export const keyframeMakerCount = () => imageMakers("", "9:16").length;

export const keyframePath = (userId: string, videoId: string, version: number) => `${userId}/${videoId}/v${version}/keyframe.png`;

/** Whether this plan's on-camera scenes should start from one creator keyframe. */
export function wantsKeyframe(plan: ProductionPlan, hasPhoto: boolean): boolean {
  return !hasPhoto && KEYFRAME_PIPELINES.includes(plan.pipeline) && plan.scenes.some((scene) => scene.engine === "avatar" && !scene.source && !scene.characters?.length);
}

/** The still the keyframe model is asked for. Pure. */
export function keyframePrompt(plan: ProductionPlan): string {
  const first = plan.scenes.find((scene) => scene.engine === "avatar");
  /* Only who she is and where: the product's lock (laptops, phones, screens) and
     the first scene's action (sitting back, holding a phone out) pull the shot
     wide, and a wide shot is a small face. */
  const locks = Object.entries(plan.locks ?? {})
    .filter(([k]) => /creator|character|presenter|host|person|world|setting/i.test(k))
    .map(([k, v]) => `${k}: ${v}`)
    .join("; ");
  return [
    /* The lip sync redraws the mouth on a 512-pixel crop of the face: a face
       that is a fifth of the frame (what a "selfie on the bed" shot gives) is
       stretched five times and the mouth comes out smeared. So: a close-up. */
    "A close-up selfie frame from a smartphone video: one content creator's head and shoulders, her face large in the frame — the face fills about 40% of the frame's width, eyes in the upper third.",
    /* The first frame of every talking scene, and what the lip sync starts from:
       a relaxed face about to speak — not a mouth frozen open mid-word, which
       every scene would then begin with — squarely to camera, whole face in
       view, so the face is the same person's in every scene that follows. */
    "A single photorealistic frame from a smartphone video: one content creator facing the camera, about to speak, relaxed natural expression, lips together or just parted.",
    "The whole face is clearly visible and evenly lit, looking straight into the lens, nothing covering the mouth or the face.",
    locks ? `Must match exactly: ${locks}.` : "",
    /* Who she is and where, from the scene: a plan does not always lock the creator, and then this line is the only place her
       look (hair, clothes, age) is written. Her pose, props and any wide framing are not taken: this is a close-up. */
    first ? `She and the room behind her (softly out of focus) are exactly as written here — ignore only the pose, props, arm positions and any wide framing in it, because this is a close-up: ${first.visual}` : "",
    "Natural window light, true-to-life skin texture, realistic hands, candid UGC look, shallow depth of field.",
    "No text, no captions, no logos, no watermark. A fictional person, not resembling any real celebrity or influencer.",
  ]
    .filter(Boolean)
    .join(" ")
    .slice(0, 1800);
}

const IDEOGRAM_AR: Record<Aspect, string> = { "9:16": "9x16", "1:1": "1x1", "16:9": "16x9", "4:5": "4x5" };

async function ideogram(prompt: string, aspect: Aspect): Promise<Buffer | null> {
  const form = new FormData();
  form.append("prompt", prompt);
  form.append("aspect_ratio", IDEOGRAM_AR[aspect]);
  form.append("rendering_speed", "QUALITY");
  form.append("magic_prompt", "OFF");
  form.append("style_type", "REALISTIC");
  form.append("num_images", "1");
  form.append("negative_prompt", "text, watermark, logo, distorted hands, extra fingers, plastic skin, celebrity likeness");
  const response = await fetch("https://api.ideogram.ai/v1/ideogram-v3/generate", {
    method: "POST",
    headers: { "Api-Key": process.env.IDEOGRAM_API_KEY ?? "" },
    body: form,
    signal: AbortSignal.timeout(90000),
  });
  if (!response.ok) return null;
  const json = (await response.json().catch(() => null)) as { data?: { url?: string }[] } | null;
  const url = json?.data?.[0]?.url;
  if (!url) return null;
  const image = await fetch(url, { signal: AbortSignal.timeout(30000) });
  return image.ok ? Buffer.from(await image.arrayBuffer()) : null;
}

async function gemini(prompt: string, aspect: Aspect): Promise<Buffer | null> {
  const { generateGemini } = await import("@/lib/flyers/providers/gemini");
  const format = aspect === "9:16" ? "story" : aspect === "1:1" ? "square" : aspect === "16:9" ? "landscape" : "portrait";
  const [image] = await generateGemini({ tier: "pro", prompt, format, n: 1, size: "2K" });
  return image ?? null;
}

async function openai(prompt: string, aspect: Aspect): Promise<Buffer | null> {
  const { generateOpenAI } = await import("@/lib/flyers/providers/openai");
  const format = aspect === "9:16" ? "story" : aspect === "1:1" ? "square" : aspect === "16:9" ? "landscape" : "portrait";
  const [image] = await generateOpenAI({ model: (process.env.OPENAI_IMAGE_MODEL as "gpt-image-2" | "gpt-image-1.5") || "gpt-image-1.5", prompt, format, n: 1 });
  return image ?? null;
}

async function falNanoBanana(prompt: string, aspect: Aspect): Promise<Buffer | null> {
  const { generateFalNanoBanana } = await import("@/lib/flyers/providers/fal");
  const format = aspect === "9:16" ? "story" : aspect === "1:1" ? "square" : aspect === "16:9" ? "landscape" : "portrait";
  const [image] = await generateFalNanoBanana({ prompt, format, n: 1 });
  return image ?? null;
}

async function n8nMinimax(prompt: string, aspect: Aspect): Promise<Buffer | null> {
  const format = aspect === "9:16" ? "story" : aspect === "1:1" ? "square" : aspect === "16:9" ? "landscape" : "portrait";
  const [image] = await generateN8nImage({ engine: "minimax", prompt, format, n: 1 });
  return image ?? null;
}

/* Every still maker this deployment has a key for, best first. MiniMax
   image-01 on MINIMAX_API_KEY comes before n8n, so the one MiniMax key is
   enough to make stills. */
function imageMakers(prompt: string, aspect: Aspect): (() => Promise<Buffer | null>)[] {
  const makers: (() => Promise<Buffer | null>)[] = [];
  /* Our own GPU box first: open weights, paid by the hour. */
  if (gpuConfigured()) makers.push(() => gpuStill(prompt, aspect));
  if (process.env.IDEOGRAM_API_KEY) makers.push(() => ideogram(prompt, aspect));
  if (googleKey()) makers.push(() => gemini(prompt, aspect));
  if (process.env.OPENAI_API_KEY) makers.push(() => openai(prompt, aspect));
  /* Nano Banana Pro on fal, on the FAL_KEY the production line already uses. */
  if (process.env.FAL_KEY) makers.push(() => falNanoBanana(prompt, aspect));
  /* Runware, on its start-up credit (RUNWARE_IMAGE_MODEL, FLUX.1 dev by default). */
  if (process.env.RUNWARE_API_KEY) makers.push(() => runwareStill(prompt, aspect));
  if (process.env.MINIMAX_API_KEY) makers.push(() => minimaxDirect(prompt, aspect));
  /* Last, and needing no key of our own: MiniMax image-01 on the n8n usage
     credit, through the Flier Image workflow. */
  if (n8nImagesConfigured()) makers.push(() => n8nMinimax(prompt, aspect));
  return makers;
}

async function gpuStill(prompt: string, aspect: Aspect): Promise<Buffer | null> {
  const [image] = await gpuImages({ model: "qwen", prompt, shape: aspect, n: 1, negative: "text, watermark, logo, extra fingers, deformed hands, cartoon, illustration" });
  return image ?? null;
}

async function runwareStill(prompt: string, aspect: Aspect): Promise<Buffer | null> {
  const { runwareImages } = await import("@/lib/runware");
  const [image] = await runwareImages({ prompt, shape: aspect, n: 1 });
  return image ?? null;
}

async function minimaxDirect(prompt: string, aspect: Aspect): Promise<Buffer | null> {
  const { generateMiniMaxImage } = await import("@/lib/flyers/providers/minimax");
  const format = aspect === "9:16" ? "story" : aspect === "1:1" ? "square" : aspect === "16:9" ? "landscape" : "portrait";
  const [image] = await generateMiniMaxImage({ prompt, format, n: 1, large: true });
  return image ?? null;
}

export const sceneFramePath = (userId: string, videoId: string, version: number, n: number) => `${userId}/${videoId}/v${version}/frame-${n}.png`;

/**
 * A still of one scene, for a scene no connected engine can film from text at
 * the plan's shape (MiniMax's own API makes vertical video from a frame, not
 * from a prompt): the still is made first and the scene animated from it. A
 * signed URL, or null when no still maker is connected.
 */
export async function ensureSceneFrame(
  service: SupabaseClient,
  input: { userId: string; videoId: string; version: number; plan: ProductionPlan; scene: Pick<Scene, "n" | "motionPrompt" | "visual"> },
): Promise<string | null> {
  const path = sceneFramePath(input.userId, input.videoId, input.version, input.scene.n);
  const existing = await service.storage.from("video-assets").createSignedUrl(path, 6 * 60 * 60);
  if (existing.data?.signedUrl) return existing.data.signedUrl;
  const prompt = `${(input.scene.motionPrompt || input.scene.visual).slice(0, 1200)} A single photoreal still frame of this shot, the first moment of it. No text, no captions, no logos, no watermark.`;
  for (const make of imageMakers(prompt, input.plan.aspect as Aspect)) {
    try {
      const image = await make();
      if (!image?.length) continue;
      const { error } = await service.storage.from("video-assets").upload(path, image, { contentType: "image/png", upsert: true });
      if (error) continue;
      const signed = await service.storage.from("video-assets").createSignedUrl(path, 6 * 60 * 60);
      return signed.data?.signedUrl ?? null;
    } catch {
      /* The next maker. */
    }
  }
  return null;
}

/** Makes (or finds) the version's creator keyframe. A signed URL, or null when none can be made. */
export async function ensureKeyframe(
  service: SupabaseClient,
  input: { userId: string; videoId: string; version: number; plan: ProductionPlan; onError?: (reason: string) => void },
): Promise<string | null> {
  const path = keyframePath(input.userId, input.videoId, input.version);
  const existing = await service.storage.from("video-assets").createSignedUrl(path, 6 * 60 * 60);
  if (existing.data?.signedUrl) return existing.data.signedUrl;

  const prompt = keyframePrompt(input.plan);
  const aspect = input.plan.aspect as Aspect;
  const makers = imageMakers(prompt, aspect);
  for (const make of makers) {
    try {
      const image = await make();
      if (!image?.length) continue;
      const { error } = await service.storage.from("video-assets").upload(path, image, { contentType: "image/png", upsert: true });
      if (error) continue;
      await service.from("video_assets").insert({ video_id: input.videoId, user_id: input.userId, kind: "render", storage_path: path, mime: "image/png" });
      const signed = await service.storage.from("video-assets").createSignedUrl(path, 6 * 60 * 60);
      return signed.data?.signedUrl ?? null;
    } catch (e) {
      /* The next maker. */
      input.onError?.(e instanceof Error ? e.message : String(e));
    }
  }
  return null;
}

/** The frame one scene starts from, or null for text-to-video. */
export async function frameFor(
  service: SupabaseClient,
  input: { userId: string; videoId: string; version: number; plan: ProductionPlan; scene: Pick<Scene, "engine"> & { n?: number } },
): Promise<string | null> {
  if (input.plan.pipeline === "photo_to_video") {
    const { data: photo } = await service.from("video_assets").select("storage_path").eq("video_id", input.videoId).eq("kind", "photo").order("created_at").limit(1).maybeSingle();
    if (!photo) return null;
    const { data } = await service.storage.from("video-assets").createSignedUrl(photo.storage_path, 6 * 60 * 60);
    return data?.signedUrl ?? null;
  }
  if (input.scene.engine !== "avatar") {
    /* A scene animated from its own still keeps that still on a retry. */
    if (input.scene.n === undefined) return null;
    const { data } = await service.storage.from("video-assets").createSignedUrl(sceneFramePath(input.userId, input.videoId, input.version, input.scene.n), 6 * 60 * 60);
    return data?.signedUrl ?? null;
  }
  const path = keyframePath(input.userId, input.videoId, input.version);
  const { data } = await service.storage.from("video-assets").createSignedUrl(path, 6 * 60 * 60);
  return data?.signedUrl ?? null;
}
