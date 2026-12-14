/* Videos in the workspace — the same screen a website is built in.
 *
 * A video made from Home is a project like any other: the chat on one side,
 * the preview iframe on the other. What differs is the engine behind a
 * message:
 *
 *   first message      the Creative Director plans the video from the brief
 *                      and the choices made on Home, then every clip and
 *                      voice line is sent to render (plan-video.ts,
 *                      start-render.ts)
 *   every message after the plan revised with that change — a new version —
 *                      and rendered again
 *
 * The planning runs after the response, the way a website build runs in the
 * orchestrator: the project says Building, the chat waits on it, and when the
 * plan is made and the render sent the project is stamped Built and the
 * preview reloads.
 *
 * The clips land one by one over the next minutes, long after that. So the
 * preview is live by itself: the board (videoBoardHtml) asks the video's state
 * from /api/video/{id}/board every few seconds with a token made for this
 * video, plays whatever has landed in order — clip, voice line and caption
 * per scene — and swaps to the one-file cut when there is one. */

import { after } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

import { currentBalance } from "@/lib/credits-server";
import { recordMessage } from "@/lib/thread-server";

import { falToken, verifyFalToken } from "./fal";
import { editVideo, setLipSync, setSound } from "./apply-edit";
import { lipSyncCommand, soundCommand } from "./sound";
import { wantsNarration } from "./director";
import { suggestionsFor } from "./suggest";
import type { ProductionPlan } from "./plan";
import { planVideo } from "./plan-video";
import { startRender } from "./start-render";

export const VIDEO_INTENT = "video";

/** The token that lets a video's own preview board read its state. */
export const boardToken = (videoId: string) => falToken(videoId, 0, "board");
export const verifyBoardToken = (videoId: string, token: unknown) => verifyFalToken(videoId, 0, "board", token);

/* A message that only asks for the current plan to be rendered. */
const RENDER_ONLY = /^(please\s+)?(render|generate|make|create|produce)(\s+(it|this|the video|the clips|now|again|it now|it again))*[.!]?$/i;

/* A message asking to make again what failed: "try again", "retry", "fix it",
   "the voice is missing", "redo the music". Pure. */
export function asksRetry(text: string): boolean {
  const t = text.trim().toLowerCase();
  return /\b(try (it |that |this )?again|retry|re-?try|redo (it|the failed|what failed|the voice\w*|the music|the lip ?sync)|fix (it|this|the voice\w*|the music|the lip ?sync|the sound)|(voice[\s-]?over|voice|music|sound|lip ?sync)\b[^.!?]{0,20}\b(missing|failed|red|not working|isn'?t there|didn'?t work)|missing (voice\w*|music|sound))\b/.test(t);
}

/* What failed in a version and was not made since — "engine:scene" keys —
   so a retry sends exactly those jobs. */
export async function failedPieces(client: SupabaseClient, videoId: string, version: number): Promise<Set<string>> {
  const { data } = await client.from("video_renders").select("scene, engine, status").eq("video_id", videoId).eq("version", version);
  const rows = (data ?? []) as { scene: number | null; engine: string; status: string }[];
  const made = new Set(rows.filter((r) => r.status !== "failed").map((r) => `${r.engine}:${r.scene}`));
  return new Set(rows.filter((r) => r.status === "failed" && r.engine !== "compose" && r.engine !== "part" && !made.has(`${r.engine}:${r.scene}`)).map((r) => `${r.engine}:${r.scene}`));
}

async function balanceOf(client: SupabaseClient, userId: string): Promise<string> {
  const balance = await currentBalance(client, userId).catch(() => null);
  if (!balance) return "too few";
  const total = balance.daily + balance.rollover + balance.monthly + balance.topUp;
  return `${Math.floor(total * 10) / 10} credits`;
}

export type VideoTurn = { ok: true; message: string } | { ok: false; status: number; error: string };

/** One chat message on a video project: plan (or re-plan) it, then render. */
export async function startVideoTurn(input: {
  supabase: SupabaseClient;
  service: SupabaseClient | null;
  userId: string;
  project: { id: string };
  prompt: string;
  requestId: string;
  origin: string;
  /** The AI agent picked in the workspace's composer — it plans and edits. */
  model?: unknown;
}): Promise<VideoTurn> {
  const { supabase, service, userId, project, prompt, origin } = input;
  const { data: video } = await supabase
    .from("video_projects")
    .select("id, current_version, status, brief")
    .eq("project_id", project.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle<{ id: string; current_version: number; status: string; brief: string | null }>();
  if (!video) return { ok: false, status: 404, error: "This video's settings are missing. Start it again from the Video tab on Home." };
  if (video.status === "rendering") {
    return { ok: false, status: 409, error: "The last version is still generating — its clips are landing in the preview. Ask for the change once it finishes." };
  }

  const writer = service ?? supabase;
  await writer.from("projects").update({ status: "Building", prompt: prompt.slice(0, 2000) }).eq("id", project.id);
  if (service) await recordMessage(service, { projectId: project.id, userId, role: "you", body: prompt, dedupeKey: `you:${input.requestId}` });

  const first = !video.current_version;
  /* "Render it" on a plan that is already made: send it to render as it is,
     without planning it again (and charging for a plan nobody asked for). */
  const renderOnly = !first && RENDER_ONLY.test(prompt.trim());
  /* "Try again", or "add the voice-over" on a video whose voice lines failed:
     make again only what failed — no model is asked, nothing that worked is
     made twice — and cut the video again with it. */
  const failed = first ? new Set<string>() : await failedPieces(writer, video.id, video.current_version);
  const voiceFailed = [...failed].some((key) => key.startsWith("voice:"));
  const retry = failed.size > 0 && (asksRetry(prompt) || (voiceFailed && wantsNarration(prompt)));
  after(async () => {
    const finish = async (ok: boolean, body: string) => {
      await writer.from("projects").update({ status: ok ? "Built" : "Failed", last_build_at: new Date().toISOString() }).eq("id", project.id);
      if (service) {
        await recordMessage(service, {
          projectId: project.id,
          userId,
          role: "system",
          kind: ok ? "build_ready" : "build_failed",
          tone: ok ? "normal" : "error",
          body,
          dedupeKey: `video:${input.requestId}`,
        });
      }
    };

    if (retry) {
      const rendered = await startRender(writer, userId, video.id, { retryFailed: true }, origin);
      const body = (await rendered.json().catch(() => null)) as { error?: string } | null;
      const what = describeFailed(failed);
      await finish(
        rendered.ok,
        rendered.ok
          ? `Making ${what} again — everything else is kept as it is. The video is cut again with ${failed.size === 1 ? "it" : "them"} as soon as ${failed.size === 1 ? "it lands" : "they land"}, usually a minute or two.`
          : `Could not start ${what} again: ${(body?.error ?? "try again in a moment").replace(/\.+$/, "")}.`,
      );
      return;
    }

    let plan: { version?: number; plan?: { scenes?: unknown[]; target?: number }; error?: string } | null;
    if (renderOnly) {
      const { data: current } = await writer.from("video_versions").select("version, plan").eq("video_id", video.id).eq("version", video.current_version).maybeSingle();
      plan = current ? { version: current.version as number, plan: current.plan as { scenes?: unknown[] } } : null;
    } else {
      /* A video already made is edited, not planned again: only what the
         message asks for changes, and every clip and line that was right is
         reused (apply-edit.ts). Null means it is not an edit — plan it. */
      if (!first) {
        /* The preview's Sound control: free and instant, no model asked. */
        const audio = soundCommand(prompt);
        const lip = audio ? null : lipSyncCommand(prompt);
        const edited = audio
          ? await setSound({ writer, userId, videoId: video.id, audio, origin })
          : lip !== null
            ? await setLipSync({ writer, userId, videoId: video.id, on: lip, origin })
            : await editVideo({ writer, userId, videoId: video.id, instruction: prompt, origin, model: input.model });
        if (edited) {
          await finish(edited.ok, edited.message);
          return;
        }
      }
      /* Before the first plan, a message other than the brief itself is the
         person filling in its blanks. */
      const fill = first && prompt.trim() && prompt.trim() !== (video.brief ?? "").trim() ? prompt : undefined;
      const planned = await planVideo(writer, userId, video.id, first ? { fill, model: input.model } : { note: prompt, model: input.model });
      plan = (await planned.json().catch(() => null)) as typeof plan;
      if (!planned.ok) plan = { error: plan?.error };
    }
    if (!plan?.version) {
      await finish(false, plan?.error ?? "The video could not be planned this time. Nothing was charged — try again in a moment.");
      return;
    }
    const scenes = plan.plan?.scenes?.length ?? 0;
    const rendered = await startRender(writer, userId, video.id, {}, origin);
    const render = (await rendered.json().catch(() => null)) as { error?: string; missing?: { label: string }[] } | null;
    if (!rendered.ok) {
      const why =
        rendered.status === 402
          ? `${(render?.error ?? "You don't have enough credits to generate it.").replace(/\.+$/, "")} — you have ${await balanceOf(writer, userId)}. Top up, then say "generate it" and it generates this exact plan.`
          : `Generating could not start: ${(render?.error ?? "try again in a moment").replace(/\.+$/, "")}${render?.missing?.length ? ` (needs ${render.missing.map((m) => m.label).join(", ")})` : ""}. Say "render it" to try again.`;
      await finish(true, `Planned version ${plan.version} — ${scenes} scenes. ${why} Until then the preview plays the plan as text, without clips or voice.`);
      return;
    }
    /* What would make it better, said once, where the person already is; the board offers each as a tap. */
    const ideas = suggestionsFor(plan.plan as unknown as ProductionPlan, [], 2).filter((idea) => idea.id !== "music");
    const ideaLine = ideas.length ? ` Ideas to make it better: ${ideas.map((idea) => `"${idea.label}"`).join(", ")} — they are under the video when it is made.` : "";
    await finish(
      true,
      `${first ? "Planned" : "Changed"} — version ${plan.version}, ${scenes} scenes. The clips are generating now and appear in the preview as each one lands, usually 2–4 minutes.${ideaLine} Tell me anything to change.`,
    );
  });

  return {
    ok: true,
    message: first
      ? "Planning your video, then generating every scene…"
      : retry
        ? `Trying ${describeFailed(failed)} again…`
        : renderOnly
        ? "Generating this version…"
        : "Working on that change…",
  };
}

/* "the 7 voice lines and the music", from failed "engine:scene" keys. Pure. */
export function describeFailed(failed: Set<string>): string {
  const count = (engine: string) => [...failed].filter((key) => key.startsWith(`${engine}:`)).length;
  const parts: string[] = [];
  const scenes = count("video");
  const voices = count("voice");
  const lips = count("avatar");
  if (scenes) parts.push(scenes === 1 ? "the scene that failed" : `the ${scenes} scenes that failed`);
  if (voices) parts.push(voices === 1 ? "the voice line" : `the ${voices} voice lines`);
  if (lips) parts.push(lips === 1 ? "the lip sync" : `the ${lips} lip-sync shots`);
  if (count("music")) parts.push("the music");
  if (!parts.length) return "what failed";
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/* ── The preview document ─────────────────────────────────────────────── */

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

/** The live, interactive preview of one video. Pure: the page fetches its own state.
 *
 * While a version generates, the board is a live generation view: a tile per
 * scene that shimmers with an estimated progress and the model making it,
 * and turns into the playing clip the moment it lands; a status line with
 * the overall progress and a running clock; and the pipeline's steps
 * (script, scenes, voice, lip sync, music, the cut) lighting up in turn. A
 * script that was never sent to generate offers one button to generate it.
 * The finished cut replaces all of it with the player and its downloads. */
export function videoBoardHtml(input: { videoId: string | null; token: string; origin: string; title: string }): string {
  const feed = input.videoId ? `${input.origin}/api/video/${input.videoId}/board?t=${input.token}` : "";
  return `<!doctype html><html lang="en" data-qs-video-board><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(input.title || "Video")}</title>
<style>
:root{color-scheme:dark;--bg:#09090b;--panel:#111114;--line:#232329;--mute:#8b8b95;--text:#f4f4f5;--accent:#c6f432;--accent2:#7c5cff}
*{box-sizing:border-box}html,body{overflow-x:hidden;max-width:100%}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:16px 14px 40px}
.wrap{width:100%;max-width:1040px;margin:0 auto;min-width:0}
.eyebrow{margin:0;color:var(--mute);font-size:11.5px;letter-spacing:.08em;text-transform:uppercase}
h1{margin:4px 0 10px;font-size:22px;line-height:1.25;overflow-wrap:anywhere;letter-spacing:-.01em}
.studio{margin:0 0 14px}.studio a{display:inline-flex;align-items:center;height:32px;padding:0 12px;border-radius:999px;border:1px solid #33333b;color:#e4e4e7;font-size:12.5px;text-decoration:none}
/* Status */
.status{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin:0 0 10px}
.pill{display:inline-flex;align-items:center;gap:8px;height:30px;padding:0 12px;border-radius:999px;background:var(--panel);border:1px solid var(--line);font-size:13px;color:#e4e4e7}
.pill .lamp{width:8px;height:8px;border-radius:9px;background:var(--mute)}
.pill.live .lamp{background:var(--accent);box-shadow:0 0 0 0 rgba(198,244,50,.6);animation:ping 1.6s infinite}
.pill.ok .lamp{background:#22c55e}.pill.bad .lamp{background:#f87171}
@keyframes ping{0%{box-shadow:0 0 0 0 rgba(198,244,50,.55)}70%{box-shadow:0 0 0 8px rgba(198,244,50,0)}100%{box-shadow:0 0 0 0 rgba(198,244,50,0)}}
.clock{font:600 13px ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--mute)}
.pct{font:700 13px ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--accent)}
.meter{position:relative;height:6px;background:#1c1c21;border-radius:6px;overflow:hidden;margin:0 0 12px}
.meter i{position:absolute;inset:0 auto 0 0;width:0;background:linear-gradient(90deg,var(--accent2),var(--accent));border-radius:6px;transition:width .8s ease}
.meter i:after{content:"";position:absolute;inset:0;background:linear-gradient(90deg,transparent,rgba(255,255,255,.45),transparent);transform:translateX(-100%);animation:sweep 1.8s infinite}
@keyframes sweep{to{transform:translateX(100%)}}
.steps{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 16px}
.step{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border-radius:999px;border:1px solid var(--line);color:var(--mute);font-size:12px}
.step b{font-weight:600;color:inherit}.step.done{color:#d4d4d8;border-color:#2f3b22}.step.done:before{content:"\\2713";color:#22c55e;font-size:11px}
.step.run{color:var(--text);border-color:#4b5320;background:rgba(198,244,50,.06)}.step.run:before{content:"";width:10px;height:10px;border-radius:9px;border:2px solid #3f3f46;border-top-color:var(--accent);animation:r .8s linear infinite}
.step.fail{color:#fca5a5;border-color:#4c1d1d}
@keyframes r{to{transform:rotate(360deg)}}
#note{margin:-4px 0 14px;color:var(--mute);font-size:12.5px}
.ideas{margin:0 0 16px;padding:12px;border:1px solid var(--line);border-radius:14px;background:#111114}.ideas>b{display:block;font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:var(--mute);margin:0 0 8px}.idea{display:block;width:100%;text-align:left;margin:0 0 6px;padding:9px 12px;border:1px solid #2a2a30;border-radius:10px;background:#18181c;color:var(--ink,#f4f4f5);cursor:pointer;font:inherit;min-height:40px}.idea:last-child{margin-bottom:0}.idea:hover{border-color:#3f3f46}.idea strong{display:block;font-size:13.5px}.idea span{display:block;margin-top:2px;font-size:12px;color:var(--mute);line-height:1.35}.idea:disabled{opacity:.55;cursor:default}
/* Scene tiles */
.grid{display:grid;gap:10px;grid-template-columns:repeat(auto-fill,minmax(var(--tile,180px),1fr))}
.tile{position:relative;border-radius:14px;overflow:hidden;background:#141418;border:1px solid var(--line);cursor:default;isolation:isolate}
.tile video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;filter:blur(14px) saturate(1.4);transform:scale(1.06);transition:opacity .9s ease,filter 1.2s ease,transform 1.2s ease}
.tile.done video{opacity:1;filter:none;transform:none}.tile.done{cursor:pointer}
.tile .fx{position:absolute;inset:0;opacity:0;transition:opacity .6s}
.tile.run .fx{opacity:1;background:radial-gradient(120% 90% at 20% 10%,rgba(124,92,255,.55),transparent 60%),radial-gradient(110% 90% at 90% 90%,rgba(198,244,50,.28),transparent 55%),radial-gradient(80% 60% at 60% 40%,rgba(56,189,248,.25),transparent 60%),#121217;background-size:180% 180%;animation:drift 6s ease-in-out infinite alternate}
.tile.run .fx:after{content:"";position:absolute;inset:-50%;background:linear-gradient(115deg,transparent 40%,rgba(255,255,255,.14) 50%,transparent 60%);animation:scan 2.4s linear infinite}
.tile.run .fx:before{content:"";position:absolute;inset:0;opacity:.18;background-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='120' height='120'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2'/></filter><rect width='120' height='120' filter='url(%23n)'/></svg>");mix-blend-mode:overlay}
@keyframes drift{0%{background-position:0% 0%}100%{background-position:100% 100%}}
@keyframes scan{0%{transform:translateX(-40%)}100%{transform:translateX(40%)}}
.tile .hud{position:absolute;inset:0;display:flex;flex-direction:column;justify-content:space-between;padding:10px;z-index:2}
.tile .top{display:flex;justify-content:space-between;align-items:center;gap:6px}
.chip{flex:none;display:inline-flex;align-items:center;height:22px;padding:0 8px;border-radius:999px;background:rgba(0,0,0,.55);backdrop-filter:blur(6px);font-size:11px;color:#e4e4e7;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.chip.ok{color:#bbf7d0}.chip.model{color:#d9f99d;flex:0 1 auto;min-width:0;display:block;line-height:22px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tile .mid{align-self:center;text-align:center}
.tile .big{font:700 30px/1 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:-.02em;text-shadow:0 2px 18px rgba(0,0,0,.6)}
.tile .sub{margin-top:6px;font-size:11.5px;color:#d4d4d8;opacity:.85}
.tile .line{font-size:12px;color:#d4d4d8;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;text-shadow:0 1px 8px rgba(0,0,0,.8)}
.tile .bar{height:3px;background:rgba(255,255,255,.12);border-radius:3px;overflow:hidden}.tile .bar i{display:block;height:100%;width:0;background:var(--accent);transition:width 1s linear}
.tile.wait{opacity:.6}.tile.fail .mid{color:#fca5a5}
.tile.done .mid,.tile.done .bar{display:none}.tile.done .line{display:none}
/* Ready to generate */
.gpu{display:inline-flex;align-items:center;gap:8px;height:30px;padding:0 6px 0 12px;border-radius:999px;background:var(--panel);border:1px solid var(--line);font-size:12.5px;color:#d4d4d8}.gpu[hidden]{display:none}
.gpu .lamp{width:8px;height:8px;border-radius:9px;background:var(--mute)}.gpu.g-ready .lamp{background:#22c55e}.gpu.g-starting .lamp{background:var(--accent);animation:ping 1.6s infinite}
.gpu button{height:22px;padding:0 10px;border:0;border-radius:999px;background:#f4f4f5;color:#111;font-size:12px;font-weight:600;cursor:pointer}.gpu button:disabled{opacity:.6;cursor:default}.gpu:not(.g-stopped){padding-right:12px}
.why{border:1px solid #4c1d1d;background:linear-gradient(160deg,#1a1012,#110c0d);border-radius:16px;padding:16px 18px;margin:0 0 18px}.why[hidden]{display:none}
.why b{display:block;font-size:15px;margin:0 0 8px}.why ul{margin:0 0 14px;padding:0;list-style:none;display:grid;gap:6px}
.why li{display:flex;gap:10px;font-size:13px;color:#e4e4e7;line-height:1.45}.why li span{flex:none;min-width:74px;color:#fca5a5;font-weight:600}
.why .go{height:40px;font-size:14px}
.tile .err{font-size:11.5px;color:#fecaca;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden;margin-top:6px;padding:0 4px}
.ready{border:1px solid var(--line);background:linear-gradient(160deg,#141419,#0e0e11);border-radius:18px;padding:22px;text-align:center;margin:0 0 18px}
.ready b{display:block;font-size:17px;margin:0 0 4px}.ready p{margin:0 0 16px;color:var(--mute);font-size:13.5px}
.go{display:inline-flex;align-items:center;gap:8px;height:46px;padding:0 24px;border-radius:999px;border:0;background:var(--accent);color:#0b0b0d;font-weight:700;font-size:15px;cursor:pointer;box-shadow:0 8px 30px rgba(198,244,50,.25)}
.go:disabled{opacity:.6;cursor:default}
/* Player */
.stage{position:relative;margin:0 auto 12px;background:#000;border-radius:16px;overflow:hidden;max-width:100%}
.stage video{width:100%;height:100%;object-fit:cover;display:block;background:#000}
.ost{position:absolute;left:0;right:0;top:12%;text-align:center;padding:0 16px;font-weight:800;font-size:clamp(18px,4.5vw,30px);text-shadow:0 2px 12px rgba(0,0,0,.8)}
.cap{position:absolute;left:8%;right:8%;bottom:7%;text-align:center;background:rgba(0,0,0,.6);border-radius:10px;padding:6px 10px;font-size:14px}
.pbar{display:flex;align-items:center;gap:10px;margin:0 auto 18px;max-width:100%}.play{width:44px;height:44px;border-radius:999px;border:0;background:#f4f4f5;color:#111;font-size:16px;cursor:pointer}
.track{flex:1;height:4px;background:#27272a;border-radius:4px;overflow:hidden}.track i{display:block;height:100%;width:0;background:var(--accent)}
.time{color:var(--mute);font-size:12px;min-width:64px;text-align:right}
h2{margin:6px 0 10px;font-size:13px;color:var(--mute);font-weight:600;letter-spacing:.04em;text-transform:uppercase}
.empty{max-width:420px;margin:70px auto;text-align:center;color:var(--mute)}
.sound{margin:18px auto 0;max-width:460px;text-align:center}.sound>span{display:block;color:var(--mute);font-size:12px;margin:0 0 6px}.seg{display:inline-flex;flex-wrap:wrap;justify-content:center;gap:4px;padding:4px;border-radius:999px;background:#18181b;border:1px solid #27272a}.seg button{height:32px;padding:0 12px;border:0;border-radius:999px;background:transparent;color:#a1a1aa;font-size:13px;cursor:pointer}.seg button.on{background:#f4f4f5;color:#111}.seg button:disabled{opacity:.6;cursor:default}@media (pointer:coarse),(max-width:600px){.seg button{height:40px;padding:0 14px}}#soundnote{margin:6px 0 0;color:#71717a;font-size:12px;min-height:1em}
.exports{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin:12px 0 0}.exports:empty{display:none}.exports a{display:inline-flex;align-items:center;height:36px;padding:0 14px;border-radius:999px;border:1px solid #3f3f46;color:#e4e4e7;font-size:13px;text-decoration:none}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
</style></head><body><div class="wrap">
<p class="eyebrow">Video</p><h1 id="title">${escape(input.title || "Your video")}</h1>
<div class="status"><span class="pill" id="pill"><span class="lamp"></span><span id="status">Loading…</span></span><span class="pct" id="pct" hidden></span><span class="clock" id="clock" hidden></span><span class="gpu" id="gpu" hidden><span class="lamp"></span><span id="gputext"></span></span></div>
<div class="meter" id="meter" hidden><i id="meteri"></i></div>
<div class="steps" id="steps"></div>
<p id="note" hidden></p>
<div class="why" id="why" hidden><b id="whytitle">What happened</b><ul id="whylist"></ul><button class="go" id="retry">&#8635; Try again</button></div>
<div class="ready" id="ready" hidden><b>Your script is ready to film</b><p id="readyline"></p><button class="go" id="go">&#9889; Generate video</button></div>
<div id="player" hidden><div class="stage" id="stage"><video id="clip" playsinline muted></video><div class="ost" id="ost"></div><div class="cap" id="cap" hidden></div></div>
<div class="pbar" id="pbar"><button class="play" id="play" aria-label="Play">▶</button><div class="track"><i id="prog"></i></div><span class="time" id="time">0s</span></div>
<audio id="voice"></audio></div>
<div id="final" hidden><video id="finalv" controls playsinline style="width:100%;max-height:70vh;border-radius:16px;background:#000"></video><p style="margin:12px 0 0;text-align:center"><a id="finaldl" class="dl" target="_blank" rel="noopener" style="display:inline-flex;align-items:center;height:42px;padding:0 20px;border-radius:999px;background:var(--accent);color:#111;font-weight:700;text-decoration:none">Download MP4</a></p><div id="exports" class="exports"></div><div class="sound" id="sound"><span>Sound</span><div class="seg" role="group" aria-label="Sound"><button data-s="voiceover">Voice-over</button><button data-s="original">Original</button><button data-s="mix">Both</button><button data-s="none">No sound</button></div><p id="soundnote"></p></div></div>
<div class="ideas" id="ideas" hidden><b>Ideas to make it better</b><div id="ideaslist"></div></div>
<h2 id="sh" hidden>Scenes</h2><div class="grid" id="grid"></div>
<p class="empty" id="empty" hidden>Describe your video in the chat to plan it.</p>
</div>
<script>
(function(){
  var FEED=${JSON.stringify(feed)};
  /* Download goes to the app's own file route, which saves the MP4 itself. */
  var FILE=${JSON.stringify(input.videoId ? `${input.origin}/api/video/${input.videoId}/file` : "")};
  var $=function(id){return document.getElementById(id)};
  var state=null,scenes=[],i=0,playing=false,t0=0,timer=null,lastKey='',asking=0;
  var phone=/iphone|ipad|ipod|android/i.test(navigator.userAgent)||(navigator.maxTouchPoints>1&&/macintosh/i.test(navigator.userAgent));
  var saved={};
  function esc(t){return String(t==null?'':t).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
  function base(){return(($('title').textContent||'video').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'')||'video')}
  function share(f){
    var ok=false;try{ok=typeof navigator.share==='function'&&navigator.canShare&&navigator.canShare({files:[f]})}catch(x){}
    if(ok){navigator.share({files:[f],title:f.name}).catch(function(){});return}
    var u=URL.createObjectURL(f),a=document.createElement('a');a.href=u;a.download=f.name;document.body.appendChild(a);a.click();a.remove();setTimeout(function(){URL.revokeObjectURL(u)},60000);
  }
  if(phone)document.addEventListener('click',function(e){
    var dl=e.target&&e.target.closest&&e.target.closest('a.dl');if(!dl)return;
    var src=dl.getAttribute('data-src')||(state&&state.final);if(!src)return;
    e.preventDefault();
    var label=dl.getAttribute('data-label')||dl.textContent,name=base()+(dl.getAttribute('data-kind')?'-'+dl.getAttribute('data-kind'):'')+'.mp4';
    var s=saved[src]||(saved[src]={file:null,loading:null});
    if(s.file){share(s.file);return}
    if(s.loading)return;
    dl.setAttribute('data-label',label);dl.textContent='Preparing\\u2026';
    s.loading=fetch(src).then(function(r){if(!r.ok)throw new Error(r.status);return r.blob()}).then(function(b){s.file=new File([b],name,{type:b.type||'video/mp4'});dl.textContent='Save to Photos'}).catch(function(){s.loading=null;dl.textContent=label;window.open(dl.href,'_blank')});
  });
  /* Generate: the workspace sends the fixed message "Generate it" to the chat.
     With our own GPU asleep nobody has to wake it: a render wakes it and waits
     for it on the server (gpu-engine.ts readyGpu), so the scenes go to it, not
     to a paid engine. */
  var waking=0,pending=false,autoTried=false;
  function gpuUp(){return!state||!state.gpu||state.gpu.power==='ready'}
  function generate(){asking=Date.now();$('go').disabled=true;$('go').textContent='Starting\\u2026';try{parent.postMessage({source:'quickstark-preview',state:'ask',detail:{generate:true}},'*')}catch(x){}setTimeout(load,2500)}
  function retry(){asking=Date.now();try{parent.postMessage({source:'quickstark-preview',state:'ask',detail:{retry:true}},'*')}catch(x){}setTimeout(load,2500)}
  $('go').addEventListener('click',function(){
    if(asking&&Date.now()-asking<120000)return;
    generate();
  });
  $('retry').addEventListener('click',function(){
    if(asking&&Date.now()-asking<120000)return;
    $('retry').disabled=true;$('retry').textContent='Starting\\u2026';retry();
  });
  function paintGpu(){
    var g=state&&state.gpu;$('gpu').hidden=!g;if(!g)return;
    var p=g.power==='ready'?'ready':g.power==='stopped'?'stopped':'starting';
    $('gpu').className='gpu g-'+p;
    /* Nothing to press: generating wakes it, and waits for it, by itself. */
    $('gputext').textContent=p==='ready'?'GPU ready':p==='stopped'?'GPU asleep \\u2014 wakes by itself':'GPU waking up \\u2014 about a minute';
  }
  var asked=null,askedAt=0;
  document.querySelectorAll('#sound button').forEach(function(b){b.addEventListener('click',function(){
    var s=b.getAttribute('data-s');if(!state||!state.latest||b.classList.contains('on')||asked)return;
    asked={sound:s,version:state.latest.version};askedAt=Date.now();
    try{parent.postMessage({source:'quickstark-preview',state:'ask',detail:{sound:s}},'*')}catch(x){}
    paintSound();setTimeout(load,1500);
  })});
  function soundNow(){var p=state&&state.latest&&state.latest.plan;if(!p)return'voiceover';var c=p.cut&&p.cut.audio;if(c)return c;return(p.scenes||[]).some(function(s){return s.voiceover})?'voiceover':'original'}
  function paintSound(){
    if(asked&&state&&state.latest&&state.latest.version!==asked.version)asked=null;
    if(asked&&Date.now()-askedAt>180000)asked=null;
    var now=asked?asked.sound:soundNow();
    document.querySelectorAll('#sound button').forEach(function(b){b.classList.toggle('on',b.getAttribute('data-s')===now);b.disabled=Boolean(asked)});
    $('soundnote').textContent=asked?'Making the new cut \\u2014 about a minute. 1 credit per started minute of video.':now==='none'?'Muted. The captions stay; turn the sound back on any time.':'Switch any time \\u2014 nothing is filmed again; the new cut is 1 credit per started minute.';
  }
  var RATIO={'9:16':'9 / 16','1:1':'1 / 1','16:9':'16 / 9','4:5':'4 / 5'};
  /* Typical seconds for one clip, by the model making it: the tiles' estimate. */
  function expected(model){var m=String(model||'').toLowerCase();if(m.indexOf('ltx')>=0)return 150;if(m.indexOf('wan')>=0)return 480;if(m.indexOf('hunyuan')>=0)return 600;if(m.indexOf('own gpu')>=0)return 300;return 180}
  function rows(n){return(state.renders||[]).filter(function(x){return x.scene===n&&(x.engine==='video'||x.engine==='avatar')})}
  /* The picture of a scene: its lip-synced clip, unless lip sync is off (then the clip as filmed). */
  function pic(n){var off=((((state||{}).latest||{}).plan||{}).cut||{}).lipSync===false;return(off?null:media(n,'avatar'))||media(n,'video')}
  function media(n,engine){var r=(state.renders||[]).find(function(x){return x.scene===n&&x.engine===engine&&x.status==='done'&&x.url});return r?r.url:null}
  function job(n){var rs=rows(n);if(!rs.length)return'';if(rs.some(function(x){return x.status==='done'}))return'done';if(rs.some(function(x){return x.status==='failed'})&&!rs.some(function(x){return x.status==='running'}))return'fail';return'run'}
  /* Clips, voice lines, lip sync and music that failed and were not made since: they can be tried again even once the cut exists (a scene whose new clip failed is cut with its older one meanwhile). */
  function linesFailed(){var R=state.renders||[];return R.filter(function(r){return r.status==='failed'&&(r.engine==='video'||r.engine==='voice'||r.engine==='avatar'||r.engine==='music')&&!R.some(function(x){return x.engine===r.engine&&x.scene===r.scene&&(x.status==='done'||x.status==='running'||x.status==='queued')})}).length}
  function running(n){return rows(n).filter(function(x){return x.status==='running'||x.status==='queued'}).sort(function(a,b){return a.created_at<b.created_at?1:-1})[0]||null}
  /* An estimate, never 100 until the clip is in: elapsed over the model's usual time, eased. */
  /* Where a waiting job stands, in words: its place in the GPU's line, or the scene it continues from. */
  function waitText(r){if(!r)return'';if(r.progress&&r.progress.position)return r.progress.position===1?'Next on the GPU':'In line \\u00b7 #'+r.progress.position;if(r.status==='queued')return'After the scene before';return''}
  function estimate(r){if(r&&r.progress&&typeof r.progress.pct==='number')return Math.max(2,r.progress.pct);if(r&&(r.status==='queued'||(r.progress&&r.progress.position)))return 0;if(!r||!r.created_at)return 3;var s=(Date.now()-Date.parse(r.created_at))/1000;var x=s/expected(r.model);return Math.max(3,Math.min(96,Math.round(100*(1-Math.exp(-2.2*x)))))}
  function total(){return scenes.reduce(function(a,s){return a+(s.duration||3)},0)}
  function startedAt(k){var x=0;for(var j=0;j<k;j++)x+=scenes[j].duration||3;return x}
  function show(k){
    i=k;var s=scenes[k];if(!s)return;
    var clip=pic(s.n),v=$('clip');
    /* No words over the picture: the clip plays clean, with its voice. */
    $('ost').textContent='';$('cap').hidden=true;
    if(clip){if(v.getAttribute('src')!==clip)v.src=clip;v.currentTime=0;if(playing)v.play().catch(function(){})}else{v.removeAttribute('src');v.load()}
    var a=$('voice'),vo=media(s.n,'voice');if(vo){if(a.getAttribute('src')!==vo)a.src=vo;a.currentTime=0;if(playing)a.play().catch(function(){})}else{a.pause();a.removeAttribute('src')}
  }
  function tick(){
    if(!playing)return;var s=scenes[i];var spent=(performance.now()-t0)/1000;
    var at=startedAt(i)+spent;$('prog').style.width=Math.min(100,at/Math.max(1,total())*100)+'%';$('time').textContent=Math.floor(at)+'s / '+total()+'s';
    if(spent>=(s.duration||3)){var nx=i+1;while(nx<scenes.length&&!(pic(scenes[nx].n)))nx++;if(nx<scenes.length){t0=performance.now();show(nx)}else{stop();show(0);$('prog').style.width='0'}}
    timer=requestAnimationFrame(tick);
  }
  function play(){playing=true;$('play').textContent='\\u275A\\u275A';t0=performance.now();show(i);timer=requestAnimationFrame(tick)}
  function stop(){playing=false;$('play').textContent='\\u25B6';cancelAnimationFrame(timer);$('clip').pause();$('voice').pause()}
  $('play').addEventListener('click',function(){playing?stop():play()});
  /* The pipeline's steps, from the rows that exist: only the ones this video has. */
  function steps(){
    var R=state.renders||[],n=scenes.length;
    function st(engine){var rs=R.filter(function(r){return r.engine===engine});if(!rs.length)return null;if(rs.some(function(r){return r.status==='running'||r.status==='queued'}))return'run';if(rs.every(function(r){return r.status==='failed'}))return'fail';return'done'}
    var clipsDone=scenes.filter(function(s){return job(s.n)==='done'}).length;
    var out=[['Script','done']];
    var sc=st('video');out.push(['Scenes '+clipsDone+'/'+n,clipsDone===n&&n?'done':sc==='run'?'run':sc==='fail'||sc==='done'&&clipsDone<n?'fail':'']);
    var v=st('voice');if(v)out.push(['Voice',v]);
    var a=st('avatar');if(a)out.push(['Lip sync',a]);
    var m=st('music');if(m)out.push(['Music',m]);
    var c=st('compose');out.push(['Final cut',state.final?'done':c||'']);
    return out.map(function(x){return'<span class="step '+x[1]+'"><b>'+esc(x[0])+'</b></span>'}).join('');
  }
  /* What went wrong, by stage, in the words the engines' answers were recorded in. */
  var STAGE={video:'Scenes',avatar:'Lip sync',voice:'Voice',music:'Music',compose:'Final cut'};
  function reasons(){
    var seen={},out=[];
    (state.renders||[]).forEach(function(r){if(r.status!=='failed'||!r.error)return;var k=r.engine+'|'+r.error;if(seen[k])return;seen[k]=1;
      var n=(state.renders||[]).filter(function(x){return x.engine===r.engine&&x.status==='failed'&&x.error===r.error}).length;
      out.push('<li><span>'+esc(STAGE[r.engine]||r.engine)+(n>1?' \\u00d7'+n:'')+'</span>'+esc(String(r.error).slice(0,300))+'</li>')});
    return out;
  }
  function since(){var t=(state.renders||[]).map(function(r){return Date.parse(r.created_at)}).filter(function(x){return x>0});return t.length?Math.min.apply(null,t):0}
  function clock(){if(!state)return;var from=since();var live=state.video.status==='rendering'||(state.renders||[]).some(function(r){return r.status==='running'||r.status==='queued'});if(!from||state.final||!live){$('clock').hidden=true;return}var s=Math.max(0,Math.floor((Date.now()-from)/1000));$('clock').hidden=false;$('clock').textContent=(s>=3600?Math.floor(s/3600)+':':'')+String(Math.floor(s/60)%60).padStart(2,'0')+':'+String(s%60).padStart(2,'0')}
  setInterval(function(){clock();paintTiles(false)},1000);
  function tileHtml(s){
    var j=job(s.n),r=running(s.n),clip=pic(s.n),pct=estimate(r);
    var model=String((r&&r.model)||((rows(s.n).find(function(x){return x.model})||{}).model)||'').replace(' A14B','').replace(' (own GPU)',' \\u00b7 GPU').replace(' (Higgsfield)','').replace(' (Runware)','').replace(' (fal)','');
    var line=s.voiceover||s.onScreenText||'';
    var cls=j==='done'?'done':j==='run'?'run':j==='fail'?'fail':'wait';
    var badge=j==='done'?'<span class="chip ok">\\u2713 Scene '+s.n+'</span>':'<span class="chip">Scene '+s.n+'</span>';
    var err=j==='fail'?((rows(s.n).filter(function(x){return x.status==='failed'&&x.error}).pop()||{}).error||''):'';
    var wt=j==='run'?waitText(r):'';
    var mid=j==='run'&&wt?'<div class="big" style="font-size:19px" data-pct-wait>'+esc(wt)+'</div><div class="sub">Waiting\\u2026</div>':j==='run'?'<div class="big" data-pct>'+pct+'%</div><div class="sub" data-el="'+esc(r&&r.created_at||'')+'">Generating\\u2026</div>':j==='fail'?'<div class="sub">Couldn\\u2019t make this scene</div>'+(err?'<div class="err">'+esc(String(err).slice(0,220))+'</div>':''):j===''&&state.video.status==='rendering'?'<div class="sub">In line</div>':'<div class="sub">Waiting</div>';
    return'<div class="tile '+cls+'" data-n="'+s.n+'" style="aspect-ratio:'+(RATIO[(state.latest.plan||{}).aspect]||'9 / 16')+'">'
      +(clip?'<video muted loop playsinline autoplay preload="metadata" src="'+esc(clip)+'"></video>':'')
      +'<div class="fx"></div><div class="hud"><div class="top">'+badge+(model?'<span class="chip model">'+esc(model)+'</span>':'')+'</div>'
      +'<div class="mid">'+mid+'</div><div><div class="line">'+esc(line)+'</div>'+(j==='run'?'<div class="bar"><i data-bar style="width:'+pct+'%"></i></div>':'')+'</div></div></div>';
  }
  /* Every second: only the estimates move; a full repaint happens when a row changes. */
  function paintTiles(full){
    if(!state||!state.latest)return;
    if(full){
      $('grid').innerHTML=scenes.map(tileHtml).join('');
      document.querySelectorAll('.tile').forEach(function(el){el.addEventListener('click',function(){var n=+el.getAttribute('data-n');var k=scenes.findIndex(function(s){return s.n===n});if(k<0||!pic(n))return;stop();$('player').hidden=false;show(k);play();$('stage').scrollIntoView({behavior:'smooth',block:'center'})})});
      document.querySelectorAll('.tile video').forEach(function(v){v.play().catch(function(){})});
    }
    var sum=0;
    scenes.forEach(function(s){var j=job(s.n),p=j==='done'?100:j==='run'?estimate(running(s.n)):0;sum+=p;
      var el=document.querySelector('.tile[data-n="'+s.n+'"]');if(!el||j!=='run')return;var b=el.querySelector('[data-pct]'),bar=el.querySelector('[data-bar]'),sub=el.querySelector('[data-el]');if(b)b.textContent=p+'%';if(bar)bar.style.width=p+'%';
      var rr=running(s.n),pg=rr&&rr.progress;
      if(sub){var at=Date.parse(sub.getAttribute('data-el'));var e=pg&&typeof pg.elapsed==='number'?pg.elapsed:(at>0?Math.max(0,Math.floor((Date.now()-at)/1000)):0);var clock=Math.floor(e/60)+':'+String(e%60).padStart(2,'0');sub.textContent=pg&&pg.total?'Step '+pg.step+'/'+pg.total+' \\u00b7 '+clock:'Generating \\u00b7 '+clock}});
    var filming=!state.final&&(state.video.status==='rendering'||scenes.some(function(s){return job(s.n)==='run'}));
    var overall=scenes.length?Math.round(sum/scenes.length*(state.final?1:.92)):0;
    $('pct').hidden=!filming;$('pct').textContent=overall+'%';$('meter').hidden=!filming;$('meteri').style.width=Math.max(3,overall)+'%';
  }
  function render(){
    var latest=state.latest;if(!latest){$('status').textContent='Writing your script\\u2026';$('pill').className='pill live';$('empty').hidden=false;return}
    $('empty').hidden=true;var plan=latest.plan;scenes=plan.scenes||[];$('title').textContent=plan.title||$('title').textContent;
    var st=state.video.status,n=scenes.length,done=scenes.filter(function(s){return job(s.n)==='done'}).length,failed=scenes.filter(function(s){return job(s.n)==='fail'}).length;
    var started=(state.renders||[]).length>0||st==='rendering';
    var filming=!state.final&&(st==='rendering'||scenes.some(function(s){return job(s.n)==='run'}));
    $('status').textContent=state.final?'Your video is ready'
      :filming?'Generating \\u2014 '+done+' of '+n+' scenes in'
      :failed&&!done?'This video couldn\\u2019t be generated just now'
      :failed?done+' of '+n+' scenes are ready'
      :done?'Your scenes are ready \\u2014 press play'
      :'Script ready';
    $('pill').className='pill '+(state.final||(!filming&&done&&!failed)?'ok':filming?'live':failed?'bad':'');
    var note=filming?'Each scene appears here the moment it\\u2019s made. You can leave this page \\u2014 the finished video will be in the chat.'
      :failed&&!done?'You haven\\u2019t been charged for the scenes. Ask in the chat to try again in a little while.'
      :failed?(failed===1?'One scene':failed+' scenes')+' couldn\\u2019t be made \\u2014 ask in the chat to try '+(failed===1?'it':'them')+' again.':'';
    var lf=linesFailed();
    /* A clip that failed only because the box was still booting: tried once more, by itself, when it answers. */
    if(lf&&!filming&&gpuUp()&&!autoTried&&(!asking||Date.now()-asking>120000)&&(state.renders||[]).some(function(r){var e=String(r.error||'');return r.status==='failed'&&e.indexOf('GPU box')>=0&&e.indexOf('answer')>=0})){autoTried=true;retry()}
    var why=!filming&&((!state.final&&failed)||lf)?reasons():[];
    $('why').hidden=!why.length;
    if(why.length){$('whytitle').textContent=!failed&&lf?'Some sound couldn\\u2019t be made':done?'Some scenes couldn\\u2019t be made':'Why this video couldn\\u2019t be generated';var wl=why.join('');if($('whylist').getAttribute('data-k')!==wl){$('whylist').innerHTML=wl;$('whylist').setAttribute('data-k',wl)}
      if(!pending&&(!asking||Date.now()-asking>120000)){$('retry').disabled=false;$('retry').innerHTML='&#8635; Try again'}
      note=failed&&!done?'Nothing was charged for the scenes that failed.':note}
    $('note').textContent=note;$('note').hidden=!note;
    /* What would make it better (suggest.ts): one tap sends it to the chat as the person's own message, and the plan is changed. */
    var sg=state.suggestions||[];
    $('ideas').hidden=!sg.length||filming;
    if(sg.length&&!filming){
      var sk=sg.map(function(x){return x.id}).join('|');
      if($('ideaslist').getAttribute('data-k')!==sk){
        $('ideaslist').innerHTML=sg.map(function(x,i){return'<button class="idea" data-i="'+i+'"><strong>'+esc(x.label)+'</strong><span>'+esc(x.note)+'</span></button>'}).join('');
        $('ideaslist').setAttribute('data-k',sk);
        document.querySelectorAll('.idea').forEach(function(b){b.addEventListener('click',function(){
          var x=sg[+b.getAttribute('data-i')];if(!x||(asking&&Date.now()-asking<120000))return;
          asking=Date.now();document.querySelectorAll('.idea').forEach(function(o){o.disabled=true});
          try{parent.postMessage({source:'quickstark-preview',state:'ask',detail:{ask:String(x.note).slice(0,400)}},'*')}catch(e){}
          setTimeout(load,2500)})});
      }else if(!asking||Date.now()-asking>120000){document.querySelectorAll('.idea').forEach(function(o){o.disabled=false})}
    }
    $('steps').innerHTML=started||state.final?steps():'';
    /* A script nobody has sent to generate yet: one button, not a dead card. */
    $('ready').hidden=started||Boolean(state.final);
    paintGpu();
    if(!$('ready').hidden&&!pending){$('readyline').textContent=n+' scene'+(n===1?'':'s')+' \\u00b7 about '+total()+' seconds \\u00b7 '+(plan.aspect||'9:16');if(!asking||Date.now()-asking>120000){$('go').disabled=false;$('go').innerHTML='&#9889; Generate video'}}
    var ratio=RATIO[plan.aspect]||'9 / 16',p=ratio.split(' / ');
    document.documentElement.style.setProperty('--tile',p[0]/p[1]>1.2?'260px':'150px');
    if(state.final){$('final').hidden=false;$('player').hidden=true;if($('finalv').getAttribute('src')!==state.final){$('finalv').src=state.final;$('finaldl').href=FILE?FILE+'?v='+latest.version+'&download=1':state.final}
      var ex=(state.exports||[]).map(function(x){return'<a class="dl" target="_blank" rel="noopener" data-kind="'+esc(x.kind)+'" data-src="'+esc(x.url)+'" href="'+esc(FILE?FILE+'?v='+latest.version+'&download=1&format='+x.kind:x.url)+'">'+esc(x.label)+'</a>'}).join('');
      if($('exports').getAttribute('data-k')!==ex){$('exports').innerHTML=ex;$('exports').setAttribute('data-k',ex)}
      paintSound()}
    else{$('final').hidden=true;$('player').hidden=!done;$('stage').style.aspectRatio=ratio;
      $('stage').style.width='min(100%, calc(62vh * '+p[0]+' / '+p[1]+'))';$('pbar').style.width=$('stage').style.width;
      if(done&&!playing){var first=scenes.findIndex(function(s){return pic(s.n)});if(first>=0&&!$('clip').getAttribute('src'))show(first)}}
    $('sh').hidden=!n;
    var key=JSON.stringify((state.renders||[]).map(function(r){return[r.scene,r.engine,r.status,r.model]}))+latest.version+st+(state.final?1:0);
    if(key!==lastKey){lastKey=key;paintTiles(true)}else paintTiles(false);
    clock();
  }
  function load(){
    if(!FEED){$('status').textContent='';$('empty').hidden=false;return}
    fetch(FEED,{cache:'no-store'}).then(function(r){return r.json()}).then(function(s){if(!s||!s.video)throw 0;state=s;render();
      var busy=s.video.status==='rendering'||s.video.status==='planning'||(s.renders||[]).some(function(r){return r.status==='running'||r.status==='queued'})||(asking&&Date.now()-asking<120000)||pending||Boolean(waking)||(s.gpu&&s.gpu.power==='starting');
      setTimeout(load,busy?5000:30000)}).catch(function(){$('status').textContent='Could not load the video just now \\u2014 retrying\\u2026';setTimeout(load,10000)});
  }
  load();
})();
</script></body></html>`;
}
