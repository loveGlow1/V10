/* The production plan — what the Creative Director produces and every later
 * stage reads — plus the parts of the orchestrator that need no network:
 * reading a plan the model wrote, routing each scene to an engine, and the
 * plan-level QA and automatic repair (Step 6, before a frame is rendered).
 *
 * Pure. The model call is in director.ts; the engines are in engines.ts. */

import { PIPELINES, type Engine, type PipelineId } from "./pipelines";
import { isVoiceId } from "./voices";
import { MAX_SCENE_CAST, mentionedCast, normalizeCast, normalizeSceneCast, splitDialogue, type PlanCharacter } from "./cast";
import { COLORS, normalizeSettings, type CaptionPosition, type CaptionSize, type CaptionStyle, type ColorGrade, type Fit, type FrameRate, type MusicSource, type Quality, type Resolution, type StillMotion, type Transition } from "./cut-settings";

/* A scene made from the person's own upload instead of being generated: a
   clip (trimmed, sped up or slowed, at its own level) or a picture held on
   screen. */
export type SceneSource = {
  assetId: string;
  /** Seconds into the clip where the scene starts. */
  trimStart?: number;
  /** Seconds into the clip where it ends; absent is the clip's end. */
  trimEnd?: number;
  /** 0.25 to 4; 1 is as filmed. */
  speed?: number;
  /** The clip's own sound in this scene, 0 to 2; 1 is as recorded. */
  volume?: number;
};

export type Scene = {
  n: number;
  /** Seconds. */
  duration: number;
  /** Shot type and camera move, e.g. "close-up, slow dolly in". */
  shot: string;
  /** What is on screen. */
  visual: string;
  /** Text burned into the frame, or "". */
  onScreenText: string;
  /** The spoken line, or "". Dialogue is "NAME: line". */
  voiceover: string;
  /** The prompt the generation engine receives. */
  motionPrompt: string;
  /** Music and sound for this scene. */
  sound: string;
  engine: Engine;
  /** Made from an upload rather than generated. */
  source?: SceneSource;
  /** The voice this scene's line is read in, over the video's own (voices.ts). */
  voiceId?: string;
  /** An audio upload (the person's recording, or a voice made in the editor) used as this scene's voice line. */
  voiceAsset?: string;
  /** Character ids (plan.characters) on screen in this scene: filmed from their reference pictures. */
  characters?: string[];
  /** Carries straight on from the scene before: filmed from its last frame (continuity.ts). False keeps it apart. */
  continues?: boolean;
  /** This clip's own filter, over the video's (cut.color). */
  color?: ColorGrade;
};

/* How the final cut is put together — what a person changes by asking
   ("use the original voices", "no captions", "end on QuickStark.Ai") without
   anything being generated again. Absent means the defaults. */
export type Cut = {
  /** voiceover: only the script's voice. original: only the clips' own sound. mix: both. none: silent. */
  audio?: "voiceover" | "original" | "mix" | "none";
  /** Captions of each spoken line, burned in. Default on. */
  captions?: boolean;
  /** Whether the mouth of a person talking to camera is redrawn to the voice line (lip sync). Default on; off: the clip as filmed, with the voice-over over it. */
  lipSync?: boolean;
  /** Words on the last scene, e.g. "QuickStark.Ai". */
  endCard?: string;
  /**
   * The brand's name, drawn by the cut itself — always white, in one corner,
   * the same on every scene it is on. A video model is never asked to draw
   * it: models letter in whatever colour and place they like.
   */
  brandMark?: BrandMark;
  /** Scenes whose own sound is silenced. */
  muted?: number[];
  /* Video settings (cut-settings.ts): absent means the default. */
  resolution?: Resolution;
  fps?: FrameRate;
  fit?: Fit;
  color?: ColorGrade;
  quality?: Quality;
  transition?: Transition;
  transitionSeconds?: number;
  fadeIn?: boolean;
  fadeOut?: boolean;
  /** Levels, 0 to 2: the clips' own sound, the voice-over, the music. */
  originalVolume?: number;
  voiceVolume?: number;
  musicVolume?: number;
  /** The music dips whenever someone speaks. */
  duck?: boolean;
  /** One loudness (-14 LUFS) for the whole video. */
  loudness?: boolean;
  /** Where the music comes from; an upload names its asset, and may start partway in. */
  music?: { source: MusicSource; assetId?: string; start?: number };
  captionPosition?: CaptionPosition;
  captionSize?: CaptionSize;
  captionStyle?: CaptionStyle;
  /** How a picture moves while it is on screen. */
  stillMotion?: StillMotion;
  /** The voice every generated line is read in (voices.ts); absent is the video's default. */
  voiceId?: string;
  /** Scenes that carry on from the one before start from its last frame. Default on. */
  continuity?: boolean;
};

/** One improvement the planner suggests for its own plan: a short button label, and the instruction a tap sends. */
export type PlanSuggestion = { label: string; note: string };

export type ProductionPlan = {
  pipeline: PipelineId;
  title: string;
  /** The Creative Director's one-paragraph concept. */
  concept: string;
  /** Strategy: insight, promise, audience. Mostly used by ads. */
  strategy: string;
  aspect: "9:16" | "1:1" | "16:9" | "4:5";
  /** Target length in seconds. */
  target: number;
  voice: string;
  music: string;
  /** Alternative opening hooks, when asked for. */
  hooks: string[];
  /** Consistency that must hold in every scene — product, characters, style. */
  locks: Record<string, string>;
  scenes: Scene[];
  cta: string;
  cut?: Cut;
  /** The cast: characters that must look the same in every scene (cast.ts). */
  characters?: PlanCharacter[];
  /** Uploaded clips (and pictures) whose look, setting and people every generated scene matches: their frames go with each scene as references. */
  referenceClips?: string[];
  /** What the planner would improve in its own plan, if anything (at most three). Dropped when the plan is edited. */
  suggestions?: PlanSuggestion[];
};

export type QaIssue = { scene: number | null; issue: string; repaired: boolean };

/* QuickStark's own name is always said and shown in full: "QuickStark.Ai",
   never a bare "QuickStark". Pure. */
export const BRAND = "QuickStark.Ai";
export function withBrand(text: string): string {
  return text.replace(/\bQuick ?Stark(?:\.ai\b|\.Ai\b|\.AI\b)?(?!\.\w)/gi, BRAND);
}

/* The longest clip one generation makes: a 4s MiniMax-H3 clip took ~126s
   against the n8n instance's 180s run limit (render.ts). A scene longer than
   this would freeze on its last frame, so QA splits it into clips that fit. */
export const MAX_CLIP_SECONDS = 6;

/* A brief written from a template still carrying "[PRODUCT]" or "[CTA]" —
   planned as is, the video would say "[PRODUCT]" out loud. */
export function unfilledPlaceholders(brief: string): string[] {
  const found = brief.match(/\[[A-Z][A-Z0-9 /&'-]{1,40}\]/g) ?? [];
  return [...new Set(found)];
}

/* A spoken line cut into `parts` pieces at sentence ends where it has them,
   else at the word nearest an even split — so each clip carries the words
   that fit its seconds. */
function splitLine(line: string, parts: number): string[] {
  if (!line || parts < 2) return [line, ...Array(Math.max(0, parts - 1)).fill("")];
  const sentences = line.match(/[^.!?]+[.!?]+["”']?|[^.!?]+$/g)?.map((x) => x.trim()).filter(Boolean) ?? [line];
  const units = sentences.length >= parts ? sentences : line.split(/\s+/);
  const total = units.reduce((sum, unit) => sum + unit.split(/\s+/).length, 0);
  const out: string[] = [];
  let current: string[] = [];
  let words = 0;
  for (const unit of units) {
    const count = unit.split(/\s+/).length;
    /* Cut before this unit when that lands nearer the even share than after it. */
    const share = (total * (out.length + 1)) / parts;
    if (current.length && out.length < parts - 1 && Math.abs(words - share) <= Math.abs(words + count - share)) {
      out.push(current.join(" "));
      current = [];
    }
    current.push(unit);
    words += count;
  }
  out.push(current.join(" "));
  while (out.length < parts) out.push("");
  return out;
}

/** One scene as clips no longer than MAX_CLIP_SECONDS, its line shared across them in order. */
export function splitScene(scene: Scene, max = MAX_CLIP_SECONDS): Scene[] {
  if (scene.duration <= max) return [scene];
  const parts = Math.ceil(scene.duration / max);
  const base = Math.floor(scene.duration / parts);
  const lines = splitLine(scene.voiceover, parts);
  return Array.from({ length: parts }, (_, i) => ({
    ...scene,
    duration: base + (i < scene.duration - base * parts ? 1 : 0),
    voiceover: lines[i],
    /* A title card is shown once, on the first shot. */
    onScreenText: i === 0 ? scene.onScreenText : "",
    motionPrompt: i === 0 ? scene.motionPrompt : `${scene.motionPrompt}${CONTINUATION_NOTE}`,
    /* The parts of one shot are one shot: each starts where the last ended. */
    ...(i > 0 ? { continues: true } : {}),
  }));
}

const ASPECTS = ["9:16", "1:1", "16:9", "4:5"] as const;

/** "Vertical 9:16" → "9:16"; "30s" → 30; "2 min" → 120. */
export function aspectFrom(answer: string | undefined): ProductionPlan["aspect"] {
  const found = ASPECTS.find((ratio) => answer?.includes(ratio));
  return found ?? "16:9";
}

export function secondsFrom(answer: string | undefined): number {
  if (!answer) return 30;
  const min = answer.match(/(\d+(?:\.\d+)?)\s*min/i);
  if (min) return Math.round(Number(min[1]) * 60);
  const sec = answer.match(/(\d+)\s*s/i);
  return sec ? Number(sec[1]) : 30;
}

const text = (value: unknown, max = 1200) => (typeof value === "string" ? value.trim().slice(0, max) : "");

/* The generation router. The director's choice is taken when the pipeline
   allows it; otherwise, a scene with a person speaking to camera goes to the
   avatar engine where the pipeline has one, and everything else to the
   pipeline's default. */
export function routeScene(pipeline: PipelineId, asked: unknown, scene: Pick<Scene, "visual" | "voiceover" | "shot">): Engine {
  const spec = PIPELINES[pipeline];
  if (typeof asked === "string" && (spec.engines as string[]).includes(asked)) return asked as Engine;
  const speaking = /\b(talks?|speaks?|says|to camera|presenter|creator|talking head|selfie)\b/i.test(`${scene.visual} ${scene.shot}`) && Boolean(scene.voiceover);
  if (speaking && spec.engines.includes("avatar")) return "avatar";
  return spec.defaultEngine;
}

/**
 * Whether a scene is lip-synced: it is on the avatar engine, it has a line,
 * and it shows someone saying it. The UGC pipeline puts every scene on the
 * avatar engine by default, product shots too — a mouth drawn onto a logo or
 * a hand holding a phone is worse than none, so those play clean under the
 * voice-over (with its captions) instead. Pure.
 */
export function speaksOnCamera(scene: Pick<Scene, "engine" | "voiceover" | "visual" | "shot" | "motionPrompt">): boolean {
  if (scene.engine !== "avatar" || !scene.voiceover?.trim()) return false;
  return /\b(talks?|talking|speaks?|speaking|says|saying|to (the )?camera|into (the )?camera|at (the )?camera|presenter|presents|creator|influencer|host|talking head|selfie|vlog\w*|explains?|explaining|tells?|telling|reacts?|reacting|testimonial|interview\w*)\b/i.test(`${scene.visual} ${scene.shot ?? ""} ${scene.motionPrompt ?? ""}`);
}

/**
 * Pipelines cut from separate takes — jump cuts, every scene filmed on its own
 * and all at once. In them no scene carries on from the one before: a chain
 * makes a video one clip after another (an eight-minute wait for what could
 * take two), and it cannot start a talking scene from the creator's picture,
 * which is what keeps her the same person in every shot.
 */
export const INDEPENDENT_TAKES: PipelineId[] = ["ugc_influencer"];

/** What a long shot's later parts say of the part before (splitScene). */
const CONTINUATION_NOTE = " Continuation of the previous shot: same subject, setting, framing and light, the action carrying on.";

/** Reads what the model wrote into a plan, whatever it left out. Never throws. */
export function normalizePlan(raw: unknown, pipeline: PipelineId, answers: Record<string, string>): ProductionPlan {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const rawScenes = Array.isArray(r.scenes) ? r.scenes.slice(0, MAX_PLAN_SCENES) : [];
  const cast = normalizeCast(r.characters);
  const scenes: Scene[] = rawScenes.map((entry, index) => {
    const s = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    const source = normalizeSource(s.source);
    const base = {
      n: index + 1,
      /* An upload runs as long as it runs; a generated scene is one clip. */
      duration: Math.min(source ? MAX_SOURCE_SECONDS : 30, Math.max(1, Math.round((Number(s.duration) || 3) * (source ? 10 : 1)) / (source ? 10 : 1))),
      shot: text(s.shot, 200),
      visual: text(s.visual),
      onScreenText: text(s.onScreenText, 200),
      voiceover: text(s.voiceover, 600),
      motionPrompt: text(s.motionPrompt),
      sound: text(s.sound, 300),
    };
    const voiceAsset = typeof s.voiceAsset === "string" && /^[0-9a-f-]{36}$/i.test(s.voiceAsset) ? s.voiceAsset.toLowerCase() : undefined;
    return {
      ...base,
      engine: routeScene(pipeline, s.engine, base),
      ...(source ? { source } : {}),
      ...(isVoiceId(s.voiceId) ? { voiceId: s.voiceId } : {}),
      ...(voiceAsset ? { voiceAsset } : {}),
      ...(typeof s.continues === "boolean" ? { continues: s.continues } : {}),
      ...((COLORS as readonly string[]).includes(String(s.color)) ? { color: s.color as ColorGrade } : {}),
      ...(() => {
        const ids = normalizeSceneCast(s.characters, cast);
        return ids.length ? { characters: ids } : {};
      })(),
    };
  });
  const locks: Record<string, string> = {};
  if (r.locks && typeof r.locks === "object") {
    for (const [key, value] of Object.entries(r.locks as Record<string, unknown>).slice(0, 8)) {
      const v = text(value, 800);
      if (v) locks[key.replace(/[^\w ]/g, "").slice(0, 40)] = v;
    }
  }
  return {
    pipeline,
    title: text(r.title, 120) || PIPELINES[pipeline].label,
    concept: text(r.concept, 1500),
    strategy: text(r.strategy, 1500),
    aspect: (ASPECTS as readonly string[]).includes(String(r.aspect)) ? (r.aspect as ProductionPlan["aspect"]) : aspectFrom(answers.aspect ?? answers.format),
    target: secondsFrom(answers.length) || 30,
    voice: text(r.voice, 300),
    music: text(r.music, 300),
    hooks: Array.isArray(r.hooks) ? r.hooks.map((hook) => text(hook, 300)).filter(Boolean).slice(0, 5) : [],
    locks,
    scenes,
    cta: text(r.cta, 300),
    ...(normalizeCut(r.cut) ? { cut: normalizeCut(r.cut) } : {}),
    ...(cast.length ? { characters: cast } : {}),
    ...(referenceClipsOf(r.referenceClips).length ? { referenceClips: referenceClipsOf(r.referenceClips) } : {}),
    ...(suggestionsOf(r.improvements).length ? { suggestions: suggestionsOf(r.improvements) } : {}),
  };
}

/** The planner's improvement ideas, cleaned: at most three, each a short label and a one-line instruction. Pure. */
export function suggestionsOf(value: unknown): PlanSuggestion[] {
  if (!Array.isArray(value)) return [];
  const line = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
  const out: PlanSuggestion[] = [];
  for (const entry of value) {
    const e = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    const label = line(e.label, 40);
    const note = line(e.note, 240);
    if (label && note.length >= 12 && !out.some((x) => x.label.toLowerCase() === label.toLowerCase())) out.push({ label, note });
  }
  return out.slice(0, 3);
}

/** At most four upload ids, each once. Pure. */
export function referenceClipsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id): id is string => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id)))].slice(0, 4);
}

/** The most scenes a plan holds: an hour of short clips. */
export const MAX_PLAN_SCENES = 600;

/** The longest one uploaded scene may run (seconds). */
export const MAX_SOURCE_SECONDS = 3600;

/** A scene's upload as written by a person or a model, or undefined. Pure. */
export function normalizeSource(raw: unknown): SceneSource | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.assetId !== "string" || !/^[0-9a-f-]{36}$/i.test(r.assetId)) return undefined;
  const source: SceneSource = { assetId: r.assetId.toLowerCase() };
  const seconds = (value: unknown) => (value === undefined || value === null || value === "" ? undefined : Number(value));
  const start = seconds(r.trimStart);
  const end = seconds(r.trimEnd);
  if (start !== undefined && Number.isFinite(start) && start > 0) source.trimStart = Math.round(Math.min(3600, start) * 100) / 100;
  if (end !== undefined && Number.isFinite(end) && end > (source.trimStart ?? 0) + 0.1) source.trimEnd = Math.round(Math.min(3600, end) * 100) / 100;
  const speed = seconds(r.speed);
  if (speed !== undefined && Number.isFinite(speed) && speed !== 1) source.speed = Math.round(Math.min(4, Math.max(0.25, speed)) * 100) / 100;
  const volume = seconds(r.volume);
  if (volume !== undefined && Number.isFinite(volume) && volume !== 1) source.volume = Math.round(Math.min(2, Math.max(0, volume)) * 100) / 100;
  return source;
}

/** How long an uploaded scene runs once trimmed and sped, from the clip's own length. Pure. */
export function sourceSeconds(source: SceneSource, clipSeconds: number | null | undefined): number | null {
  const end = source.trimEnd ?? (clipSeconds ?? null);
  if (end === null) return null;
  const span = Math.max(0, end - (source.trimStart ?? 0));
  return span > 0 ? Math.round((span / (source.speed ?? 1)) * 100) / 100 : null;
}

/** A cut as written by a person or the editor, with anything unknown dropped. Pure. */
/** Whether a cut uses the script's voice lines at all. Pure. */
export const usesVoice = (cut: Cut | undefined) => cut?.audio !== "original" && cut?.audio !== "none";

export const BRAND_POSITIONS = ["top-left", "bottom-left", "top-right", "bottom-right"] as const;
export type BrandMark = { text: string; position: (typeof BRAND_POSITIONS)[number]; when: "start" | "all" | "end" };

/** A brand mark as written, or null to take it away. Left (top-left) and the opening by default. Pure. */
export function normalizeBrandMark(raw: unknown): BrandMark | null | undefined {
  if (raw === null || raw === false || raw === "none") return null;
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const words = withBrand(text(r.text, 60) || BRAND);
  const asked = String(r.position ?? "").toLowerCase().replace(/\s+/g, "-");
  const position = (BRAND_POSITIONS as readonly string[]).includes(asked)
    ? (asked as BrandMark["position"])
    : asked === "left"
      ? "top-left"
      : asked === "right"
        ? "top-right"
        : "top-left";
  const when = r.when === "all" || r.when === "end" ? r.when : "start";
  return { text: words, position, when };
}

export function normalizeCut(raw: unknown): Cut | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const cut: Cut = {};
  const mark = normalizeBrandMark(r.brandMark);
  if (mark) cut.brandMark = mark;
  if (r.audio === "voiceover" || r.audio === "original" || r.audio === "mix" || r.audio === "none") cut.audio = r.audio;
  if (typeof r.captions === "boolean") cut.captions = r.captions;
  if (typeof r.lipSync === "boolean") cut.lipSync = r.lipSync;
  const end = text(r.endCard, 80);
  if (end) cut.endCard = end;
  if (Array.isArray(r.muted)) {
    const muted = r.muted.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, MAX_PLAN_SCENES);
    if (muted.length) cut.muted = [...new Set(muted)];
  }
  Object.assign(cut, normalizeSettings(r));
  if (isVoiceId(r.voiceId)) cut.voiceId = r.voiceId;
  if (typeof r.continuity === "boolean") cut.continuity = r.continuity;
  return Object.keys(cut).length ? cut : undefined;
}

export const totalSeconds = (plan: ProductionPlan) => plan.scenes.reduce((sum, scene) => sum + scene.duration, 0);

/* Step 6, on the plan. Checks what can be checked before anything is
   rendered, and repairs what has one right answer. What is left unrepaired is
   reported, never hidden. */
export function qaAndRepair(input: ProductionPlan): { plan: ProductionPlan; issues: QaIssue[] } {
  const plan: ProductionPlan = { ...input, scenes: input.scenes.map((scene) => ({ ...scene })), locks: { ...input.locks } };
  const issues: QaIssue[] = [];
  const spec = PIPELINES[plan.pipeline];

  if (plan.scenes.length === 0) {
    issues.push({ scene: null, issue: "The plan has no scenes.", repaired: false });
    return { plan, issues };
  }

  /* Length: scale the scene durations to the target when they miss it by
     more than 15%, keeping each at least a second. Footage the person
     uploaded decides its own length, so a plan with any is left as it is. */
  const total = totalSeconds(plan);
  const uploaded = plan.scenes.some((scene) => scene.source);
  if (!uploaded && plan.target > 0 && Math.abs(total - plan.target) / plan.target > 0.15) {
    const factor = plan.target / total;
    for (const scene of plan.scenes) scene.duration = Math.max(1, Math.round(scene.duration * factor));
    issues.push({ scene: null, issue: `Scenes ran ${total}s against a ${plan.target}s target — durations rescaled to ${totalSeconds(plan)}s.`, repaired: true });
  }

  /* The script decides the cast. A line with more than one speaker becomes
     one shot per speaker — each read in that character's own voice, each
     carrying straight on from the last — and anyone the script names in a
     scene is on screen in it, filmed from their own pictures. */
  if (plan.characters?.length) {
    const cast = plan.characters;
    const count = plan.scenes.length;
    plan.scenes = plan.scenes
      .flatMap((scene) => {
        if (scene.source || scene.voiceAsset) return [scene];
        const parts = splitDialogue(scene.voiceover);
        if (parts.length < 2) return [scene];
        const words = parts.map((part) => part.split(/\s+/).length);
        const total = words.reduce((a, b) => a + b, 0) || 1;
        return parts.map((line, i) => ({
          ...scene,
          voiceover: line,
          duration: Math.max(2, Math.round((scene.duration * words[i]) / total)),
          onScreenText: i === 0 ? scene.onScreenText : "",
          ...(i > 0 ? { continues: true } : {}),
        }));
      })
      .map((scene, index) => ({ ...scene, n: index + 1 }));
    if (plan.scenes.length > count) {
      issues.push({ scene: null, issue: `Dialogue split into one shot per speaker (${plan.scenes.length - count} more), so each character speaks in their own voice.`, repaired: true });
    }
    for (const scene of plan.scenes) {
      if (scene.source) continue;
      const named = mentionedCast(scene, cast);
      const have = scene.characters ?? [];
      const added = named.filter((id) => !have.includes(id));
      if (!added.length) continue;
      scene.characters = [...have, ...added].slice(0, MAX_SCENE_CAST);
      const names = added.map((id) => cast.find((c) => c.id === id)?.name ?? "").filter(Boolean);
      issues.push({ scene: scene.n, issue: `${names.join(" and ")} ${names.length === 1 ? "is" : "are"} in the script here — added to the scene so ${names.length === 1 ? "they look" : "they all look"} exactly like their pictures.`, repaired: true });
    }
  }

  /* One clip per scene, each short enough to be made in one go. A clone's
     presenter scene is made from the person's own photo and voice instead,
     at any length, so it stays whole. */
  const before = plan.scenes.length;
  plan.scenes = plan.scenes
    .flatMap((scene) => ((plan.pipeline === "clone" && scene.engine === "avatar") || scene.source ? [scene] : splitScene(scene)))
    .map((scene, index) => ({ ...scene, n: index + 1 }));
  if (plan.scenes.length > before) {
    issues.push({ scene: null, issue: `Scenes longer than ${MAX_CLIP_SECONDS}s split into ${plan.scenes.length - before} more clip${plan.scenes.length - before === 1 ? "" : "s"}, so none freezes on its last frame.`, repaired: true });
  }

  /* No chains where every scene is its own take (INDEPENDENT_TAKES). After the
     splits above, which mark the parts of one long shot as carrying on. */
  if (INDEPENDENT_TAKES.includes(plan.pipeline)) {
    const chained = plan.scenes.filter((scene) => scene.continues === true);
    for (const scene of chained) {
      scene.continues = false;
      /* "Continuation of the previous shot" means nothing to a take filmed on its own. */
      scene.motionPrompt = scene.motionPrompt.split(CONTINUATION_NOTE).join("");
    }
    if (chained.length) {
      issues.push({ scene: null, issue: `${chained.length} scene${chained.length === 1 ? " was" : "s were"} set to carry on from the one before; this video is made of separate takes, so each is filmed on its own, all at once.`, repaired: true });
    }
  }

  for (const scene of plan.scenes) {
    /* An upload is filmed already: it needs no prompt. */
    if (scene.source) continue;
    if (!scene.motionPrompt) {
      scene.motionPrompt = [scene.shot, scene.visual].filter(Boolean).join(". ");
      if (scene.motionPrompt) issues.push({ scene: scene.n, issue: "Missing generation prompt — built from the shot and visual.", repaired: true });
      else issues.push({ scene: scene.n, issue: "Scene has no visual description.", repaired: false });
    }
    if (scene.engine === "avatar" && !scene.voiceover) {
      scene.engine = spec.engines.includes("video") ? "video" : spec.defaultEngine;
      issues.push({ scene: scene.n, issue: "Avatar scene with no line to speak — routed to the video engine.", repaired: true });
    }
  }

  /* Consistency locks: a locked description is appended to every prompt that
     does not already carry it, so the engines receive it scene by scene. */
  for (const [name, lock] of Object.entries(plan.locks)) {
    const anchor = lock.slice(0, 40).toLowerCase();
    let added = 0;
    for (const scene of plan.scenes) {
      if (scene.source) continue;
      if (!scene.motionPrompt.toLowerCase().includes(anchor)) {
        scene.motionPrompt = `${scene.motionPrompt} [${name}: ${lock}]`;
        added += 1;
      }
    }
    if (added) issues.push({ scene: null, issue: `${name} lock added to ${added} scene prompt${added === 1 ? "" : "s"} so it stays consistent.`, repaired: true });
  }
  if (spec.needsReference === "product" && !Object.keys(plan.locks).some((key) => /product/i.test(key))) {
    issues.push({ scene: null, issue: "No product lock — upload a product image or describe the product so it stays identical in every scene.", repaired: false });
  }

  /* The brand, in full, wherever it is said or shown. */
  let branded = 0;
  for (const scene of plan.scenes) {
    for (const key of ["voiceover", "onScreenText"] as const) {
      const fixed = withBrand(scene[key]);
      if (fixed !== scene[key]) {
        scene[key] = fixed;
        branded += 1;
      }
    }
  }
  if (plan.cta) plan.cta = withBrand(plan.cta);
  if (plan.cut?.endCard) plan.cut = { ...plan.cut, endCard: withBrand(plan.cut.endCard) };
  if (plan.title) plan.title = withBrand(plan.title);
  if (branded) issues.push({ scene: null, issue: `The name is said and shown as ${BRAND} throughout.`, repaired: true });

  /* Ads and social end on the call to action. */
  if (["commercial_ad", "ugc_influencer", "social_video", "product_showcase"].includes(plan.pipeline) && plan.cta) {
    const last = plan.scenes[plan.scenes.length - 1];
    if (!`${last.onScreenText} ${last.voiceover}`.toLowerCase().includes(plan.cta.toLowerCase().slice(0, 20))) {
      last.onScreenText = last.onScreenText ? `${last.onScreenText} · ${plan.cta}` : plan.cta;
      issues.push({ scene: last.n, issue: "Last scene did not carry the CTA — added to its on-screen text.", repaired: true });
    }
  }

  /* UGC is AI-made and an ad; the final frame says so. */
  if (plan.pipeline === "ugc_influencer") {
    const last = plan.scenes[plan.scenes.length - 1];
    if (!/ai-generated/i.test(last.onScreenText)) {
      last.onScreenText = `${last.onScreenText}${last.onScreenText ? " · " : ""}AI-generated · Ad`;
      issues.push({ scene: last.n, issue: "Disclosure added to the final frame.", repaired: true });
    }
  }

  return { plan, issues };
}

/** The plan as a plain-text production script — what Export gives you before any engine is connected. */
export function scriptText(plan: ProductionPlan): string {
  const lines = [
    plan.title.toUpperCase(),
    `${PIPELINES[plan.pipeline].label} · ${plan.aspect} · ${totalSeconds(plan)}s`,
    "",
    plan.concept && `CONCEPT\n${plan.concept}\n`,
    plan.strategy && `STRATEGY\n${plan.strategy}\n`,
    Object.keys(plan.locks).length ? `LOCKS\n${Object.entries(plan.locks).map(([k, v]) => `- ${k}: ${v}`).join("\n")}\n` : "",
    plan.hooks.length ? `HOOKS\n${plan.hooks.map((h, i) => `${i + 1}. ${h}`).join("\n")}\n` : "",
    `VOICE: ${plan.voice || "—"}\nMUSIC: ${plan.music || "—"}\n`,
    plan.characters?.length ? `CHARACTERS\n${plan.characters.map((c) => `- ${c.name}: ${c.descriptor}`).join("\n")}\n` : "",
    ...plan.scenes.map(
      (s) =>
        `SCENE ${s.n} · ${s.duration}s · ${s.source ? "YOUR CLIP" : s.engine.toUpperCase()}${s.characters?.length ? ` · WITH ${s.characters.map((id) => plan.characters?.find((c) => c.id === id)?.name ?? "?").join(", ").toUpperCase()}` : ""}\nShot: ${s.shot}\nVisual: ${s.visual}\nOn screen: ${s.onScreenText || "—"}\nVoiceover: ${s.voiceover || "—"}\nSound: ${s.sound || "—"}\nPrompt: ${s.motionPrompt}\n`,
    ),
    plan.cta && `CTA: ${plan.cta}`,
  ];
  return lines.filter(Boolean).join("\n");
}
