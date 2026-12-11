"use client";

/* The editor's simple view — what most edits need, and nothing else.
 *
 * Under the preview: a strip of the video's scenes (each one's picture, its
 * length and whether it is made), then one box to ask for a change in plain
 * words, with a few one-tap asks. The answer lands on the plan the way the AI
 * editor's always has (VideoEditor assistWith): only what was asked changes,
 * and Undo takes it back. The library, inspector and timeline are one tap
 * away behind "Advanced editing"; nothing here replaces them. */

import { Check, Loader2, SlidersHorizontal, Sparkles, X } from "lucide-react";
import { useEffect, useRef } from "react";

import type { Segment } from "@/lib/video/editor-timeline";
import type { ProductionPlan } from "@/lib/video/plan";

type RenderRow = { scene: number | null; engine: string; status: string; error: string | null; url: string | null };
type Chat = { who: "you" | "ai"; text: string };
type Suggestion = { title: string; why: string; refilm: number[] };

/* The asks people make most, one tap each. */
const QUICK = ["Make it shorter and punchier", "Use a deeper, calmer voice", "Add upbeat background music", "Make the first scene more dramatic", "End on the QuickStark.Ai logo"];

function sceneState(n: number, renders: RenderRow[]): "done" | "run" | "fail" | "" {
  const rows = renders.filter((r) => r.scene === n && (r.engine === "video" || r.engine === "avatar"));
  if (!rows.length) return "";
  if (rows.some((r) => r.status === "done")) return "done";
  if (rows.some((r) => r.status === "running" || r.status === "queued")) return "run";
  return rows.some((r) => r.status === "failed") ? "fail" : "";
}

export default function SimpleEdit(props: {
  plan: ProductionPlan;
  segments: Segment[];
  renders: RenderRow[];
  current: number | null;
  chat: Chat[];
  ask: string;
  busy: string | null;
  suggestions: Suggestion[];
  onAsk: (text: string) => void;
  onSend: (text: string) => void;
  onApply: (index: number) => void;
  onDismiss: (index: number) => void;
  onSeek: (n: number) => void;
  onAdvanced: () => void;
}) {
  const { plan, segments, renders, current, chat, ask, busy, suggestions } = props;
  const thread = useRef<HTMLUListElement>(null);
  useEffect(() => {
    thread.current?.scrollTo({ top: thread.current.scrollHeight, behavior: "smooth" });
  }, [chat.length]);
  const thinking = busy === "assist";
  const send = (text: string) => {
    const t = text.trim();
    if (t && !busy) props.onSend(t);
  };

  return (
    <>
      {/* Scenes */}
      <section aria-label="Scenes" className="rounded-[16px] border border-line/[0.08] bg-panel p-3">
        <div className="flex items-baseline justify-between">
          <p className="text-[12px] font-medium uppercase tracking-[0.06em] text-muted">Scenes</p>
          <p className="text-[11.5px] text-muted">Tap one to watch it</p>
        </div>
        <ol className="mt-2 flex gap-2 overflow-x-auto pb-1 [scrollbar-width:thin]">
          {plan.scenes.map((scene, i) => {
            const seg = segments.find((s) => s.n === scene.n);
            const state = sceneState(scene.n, renders);
            const on = current === scene.n;
            return (
              <li key={scene.n} className="shrink-0">
                <button
                  type="button"
                  onClick={() => props.onSeek(scene.n)}
                  aria-label={`Scene ${i + 1}`}
                  aria-current={on}
                  className={`group relative block h-[112px] w-[84px] overflow-hidden rounded-[12px] border text-left transition ${on ? "border-accent" : "border-line/[0.1] hover:border-line/[0.25]"}`}
                >
                  {seg?.posterUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={seg.posterUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
                  ) : (
                    <span className={`absolute inset-0 ${state === "run" ? "animate-pulse bg-gradient-to-br from-[#7c5cff]/40 via-[#121217] to-[#c6f432]/20" : "bg-layer/[0.06]"}`} />
                  )}
                  <span className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/80 to-transparent px-1.5 pb-1 pt-4 text-[10.5px] text-white">
                    <span className="font-semibold">{i + 1}</span>
                    <span className="tabular-nums opacity-80">{Math.round(scene.duration)}s</span>
                  </span>
                  {state === "done" && <Check className="absolute right-1 top-1 h-3.5 w-3.5 rounded-full bg-emerald-500 p-0.5 text-white" />}
                  {state === "run" && <Loader2 className="absolute right-1 top-1 h-3.5 w-3.5 animate-spin text-white" />}
                  {state === "fail" && <X className="absolute right-1 top-1 h-3.5 w-3.5 rounded-full bg-danger p-0.5 text-white" />}
                </button>
              </li>
            );
          })}
        </ol>
      </section>

      {/* Ask for a change */}
      <section aria-label="Ask for a change" className="rounded-[18px] border border-line/[0.1] bg-panel p-3 shadow-[0_10px_40px_-20px_rgba(0,0,0,0.6)]">
        {suggestions.length > 0 && (
          <ul className="mb-2 space-y-1.5">
            {suggestions.map((s, i) => (
              <li key={`${s.title}-${i}`} className="flex items-start gap-2 rounded-[12px] border border-accent/25 bg-accent/[0.05] p-2.5">
                <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[12.5px] font-medium text-ink">{s.title}</span>
                  <span className="block text-[12px] leading-snug text-soft">{s.why}</span>
                </span>
                <button onClick={() => props.onApply(i)} className="h-7 shrink-0 rounded-full bg-solid px-3 text-[11.5px] font-medium text-onSolid">Apply</button>
                <button onClick={() => props.onDismiss(i)} aria-label="Dismiss" className="h-7 w-7 shrink-0 rounded-full text-muted hover:text-ink">
                  <X className="mx-auto h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}

        {chat.length > 0 && (
          <ul ref={thread} className="mb-2 max-h-56 space-y-2 overflow-y-auto pr-1">
            {chat.map((m, i) => (
              <li key={i} className={`flex ${m.who === "you" ? "justify-end" : "justify-start"}`}>
                <span className={`max-w-[85%] rounded-[14px] px-3 py-2 text-[13px] leading-snug ${m.who === "you" ? "bg-solid text-onSolid" : "bg-layer/[0.07] text-ink"}`}>{m.text}</span>
              </li>
            ))}
            {thinking && (
              <li className="flex justify-start">
                <span className="flex items-center gap-2 rounded-[14px] bg-layer/[0.07] px-3 py-2 text-[13px] text-soft">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Working on it…
                </span>
              </li>
            )}
          </ul>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            send(ask);
          }}
          className="flex items-end gap-2 rounded-[14px] border border-line/[0.1] bg-canvas/40 p-2 focus-within:border-line/[0.25]"
        >
          <textarea
            value={ask}
            onChange={(e) => props.onAsk(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send(ask);
              }
            }}
            rows={2}
            placeholder="Describe a change… e.g. swap scenes 2 and 3, and make the voice warmer"
            className="max-h-40 min-h-[44px] flex-1 resize-none bg-transparent px-1.5 py-1 text-[14px] leading-snug text-ink outline-none placeholder:text-muted"
          />
          <button type="submit" disabled={!ask.trim() || busy !== null} aria-label="Send" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-solid text-onSolid disabled:opacity-40">
            {thinking ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
          </button>
        </form>

        <div className="mt-2 flex gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] sm:flex-wrap sm:overflow-visible">
          {QUICK.map((q) => (
            <button key={q} type="button" onClick={() => send(q)} disabled={busy !== null} className="h-7 shrink-0 whitespace-nowrap rounded-full border border-line/[0.1] px-3 text-[12px] text-soft hover:border-line/[0.25] hover:text-ink disabled:opacity-40">
              {q}
            </button>
          ))}
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line/[0.06] pt-2.5 text-[11.5px] text-muted">
          <span>Only what you ask changes. Undo takes it back. Save is free; Export makes what&apos;s new.</span>
          <button type="button" onClick={props.onAdvanced} className="flex items-center gap-1 text-soft hover:text-ink">
            <SlidersHorizontal className="h-3.5 w-3.5" /> Advanced editing
          </button>
        </div>
      </section>
    </>
  );
}
