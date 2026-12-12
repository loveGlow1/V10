"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Clapperboard, Image as ImageIcon, Laptop, Pin, Radio } from "lucide-react";
import Image from "next/image";
import { PIPELINES, isPipelineId } from "@/lib/video/pipelines";

import { isPublished, useProjects } from "../ProjectsContext";
import { useMediaQuery } from "@/hooks/use-media-query";
import PageThumbnail from "./PageThumbnail";
import { FlierThumb, type FlierCard } from "./FlierThumb";
import ProjectLifecycleMenu from "./ProjectLifecycleMenu";
import { browserAccessToken, byRank, isArchived, patchProject } from "@/lib/projects/client";
import { listContinueWorking, type ProjectListItem } from "@/lib/projects/queries";
import { isPublishedProject } from "@/lib/project-status";
import { publishedLabel, publishedShortLabel, publishedUrl } from "@/lib/publish/naming";
import { safeHttpUrl } from "@/lib/safe-url";

/* Rounded to the unit a person would say out loud; anything under a minute is
   "just now" rather than a count of seconds nobody reads. */
function updatedAgo(iso: string) {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "Updated recently";
  const seconds = Math.max(0, Math.round((Date.now() - then) / 1000));
  if (seconds < 60) return "Updated just now";
  const units: [number, string][] = [
    [60, "min"],
    [3600, "hr"],
    [86400, "day"],
    [604800, "week"],
    [2592000, "month"],
    [31536000, "year"],
  ];
  let unit = units[0];
  for (const candidate of units) if (seconds >= candidate[0]) unit = candidate;
  const value = Math.floor(seconds / unit[0]);
  return `Updated ${value} ${unit[1]}${value === 1 ? "" : "s"} ago`;
}

/* What is worth coming back to, at most three of them.
 *
 * Two sources, deliberately. Which projects and in what order is
 * listContinueWorking's answer — pinned first, then last opened, deleted rows
 * already gone — and that ordering is the whole point of the section. What each
 * row shows is the projects list this dashboard already holds: the built page
 * for the tile, the status for the Published badge, the time it was last
 * changed. Asking the lifecycle query for those columns too would give two
 * loaders for one row and a tile that flickers when they disagree, so the
 * ranking selects and the list renders.
 *
 * ── The three views ────────────────────────────────────────────────────────
 *
 * All / Apps / Published was here once and was taken out, on the reasoning that
 * a control filtering a list capped at three rows had nothing to do. That
 * reasoning was right about the old shape and wrong about the idea: the fault
 * was that the query fetched three rows and the filter then narrowed THOSE, so
 * pressing Published on an account whose three most recent apps happened to be
 * unpublished showed nothing at all — while the sidebar insisted there were
 * published apps. A filter that can show an empty list to somebody who owns the
 * thing they asked for is worse than no filter.
 *
 * So the cap moved to the other side of the filter. The query returns the whole
 * ranked list, each view takes its own rows out of it, and the three that show
 * are the top three OF THAT VIEW. Published now always shows published apps if
 * there are any, and the count on the chip is a count of what you own rather
 * than of what happened to survive a slice. One read serves both views, so
 * switching between them is instant and costs nothing.
 *
 * There were three chips at first, All among them. It is gone, because it was
 * the odd one out: Apps and Published are two ways of looking at this section,
 * and All was a way of leaving it — a third of everything you own, which is a
 * worse answer to "show me everything" than the page that exists to answer it.
 * That job belongs to View all, which is why the grid mark All wore now sits in
 * that link. The two chips left are a real toggle, so they get the middle. */

type View = "apps" | "published" | "videos" | "fliers";

const VIEWS: { id: View; label: string; heading: string; icon: typeof Laptop }[] = [
  { id: "apps", label: "Apps", heading: "Continue working", icon: Laptop },
  { id: "published", label: "Published", heading: "Live apps", icon: Radio },
  { id: "videos", label: "Videos", heading: "Your videos", icon: Clapperboard },
  { id: "fliers", label: "Flyers", heading: "Your flyers", icon: ImageIcon },
];

/* Says what to do rather than what is absent — an empty state that only reports
   the emptiness leaves the question it raised unanswered. The published line is
   word for word the Projects page's, because they answer the same question. */
const EMPTY: Record<View, string> = {
  apps: "No active apps.",
  published: "Nothing published yet. Open an app and press Publish to put it online.",
  videos: "No videos yet. Pick the Video tab above and choose what to create.",
  fliers: "No flyers yet. Pick the Flyers tab above and describe one.",
};

/* A Video Studio project as /api/video lists it. */
type VideoRow = { id: string; title: string; pipeline: string; status: string; current_version: number; updated_at: string; project_id?: string | null };

const VIDEO_STATUS: Record<string, string> = {
  planning: "Planning",
  planned: "Plan ready",
  rendering: "Rendering",
  ready: "Ready",
  failed: "Needs attention",
};

/** The dashboard shows three of whatever is being looked at. */
const SHOWN = 3;

export default function ProjectList() {
  const router = useRouter();
  const { projects, rename: renameInList } = useProjects();

  /* The chips are a pointer's control. A phone shows this section the way it
     always did — heading, three rows, View all — because the room the toggle
     needs is room a handset spends on the rows themselves, and because Apps is
     the only view a phone was ever going to be on.

     From md up is deliberately not "desktop only": 768px takes in an iPad in
     portrait, a MacBook, and a television, which are all screens with room for
     it. It is the same breakpoint the tab strip and the support widget already
     split on, so there is one idea of wide in this app rather than three. */
  const isWide = useMediaQuery("(min-width: 768px)");

  const [ranked, setRanked] = useState<ProjectListItem[] | null>(null);
  const [view, setView] = useState<View>("apps");
  /* Videos live in their own table and their own route, so they are read
     beside the apps rather than out of the same ranked list. */
  const [videos, setVideos] = useState<VideoRow[]>([]);
  useEffect(() => {
    let live = true;
    fetch("/api/video", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => {
        if (live && Array.isArray(body?.videos)) setVideos(body.videos as VideoRow[]);
      })
      /* Quietly empty: the Videos view says how to make one. */
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  /* Fliers likewise: their own table, read beside the apps. */
  const [fliers, setFliers] = useState<FlierCard[]>([]);
  useEffect(() => {
    let live = true;
    fetch("/api/flyers", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => {
        if (live && Array.isArray(body?.fliers)) setFliers(body.fliers as FlierCard[]);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  const [error, setError] = useState<string | null>(null);
  /* Held so the row's click handler has it without awaiting: opening a project
     touches it, and that write must start before the navigation, not after a
     round trip to find out who is asking. */
  const token = useRef<string | null>(null);

  const load = useCallback(async () => {
    token.current = await browserAccessToken();
    if (!token.current) {
      setRanked([]);
      return;
    }
    try {
      const rows = await listContinueWorking(token.current);
      setError(null);
      setRanked(rows);
    } catch (loadError) {
      setRanked([]);
      setError(loadError instanceof Error ? loadError.message : "Could not read your projects.");
    }
  }, []);

  /* On mount, and again whenever a project is created or removed elsewhere on
     this page — that is what changes which three belong here. A rename is
     folded in below without a read, so it deliberately does not trigger one. */
  useEffect(() => {
    void load();
  }, [projects.length, load]);

  /* The three views, cut from the one ranked list.
   *
   * `isArchived` and `isPublishedProject` rather than a second query: they are
   * the same tests the Projects page and the workspace use, so a project cannot
   * read as live or as archived on one screen and not on another.
   *
   * Published re-sorts by when it went up. The question that view answers is
   * "what have I put out", and the answer to that is chronological — an app
   * published in March does not become less published by being opened
   * yesterday. It is the rule the Projects page's Live tab already sorts by. */
  const buckets = useMemo(() => {
    const rows = ranked ?? [];
    return {
      apps: rows.filter((row) => !isArchived(row)),
      published: rows
        .filter((row) => isPublishedProject(row))
        .sort((a, b) => Date.parse(b.published_at ?? "") - Date.parse(a.published_at ?? "")),
    } satisfies Record<Exclude<View, "videos" | "fliers">, ProjectListItem[]>;
  }, [ranked]);

  /* Pin and archive both move a row, so both change the list in place first and
     tell the server after. A pin that waited on a round trip to move would look
     like it had not worked. */
  const change = useCallback(
    async (id: string, next: Partial<ProjectListItem>, patch: Parameters<typeof patchProject>[1]) => {
      const before = ranked;
      setRanked((current) =>
        (current ?? [])
          .map((row) => (row.id === id ? { ...row, ...next } : row))
          .sort(byRank),
      );

      const failure = await patchProject(id, patch);
      if (failure) {
        setError(failure);
        setRanked(before);
        return;
      }
      setError(null);
      /* An archive leaves a gap, and the fourth project is the one that fills
         it. Re-read rather than reload the page — the composer above keeps
         whatever is typed in it. */
      void load();
    },
    [ranked, load],
  );

  /* Until the first read is in: the section's own shape, in placeholder rows
     the same size as the real ones, so nothing below moves when they arrive —
     and a slow network shows "loading", never a list that looks empty. After
     that it stays, empty or not, because the link in its corner is the only
     way to the Projects page from here. */
  if (ranked === null) {
    return (
      <section aria-busy="true" aria-label="Loading your projects" className="mt-[120px] w-full max-w-[720px] md:mt-16">
        <div className="flex items-center justify-between gap-4 px-1">
          <div className="qs-skeleton h-5 w-40 rounded-md" />
          <div className="qs-skeleton h-9 w-24 rounded-full md:h-8 md:w-20 md:rounded-lg" />
        </div>
        <div className="mt-5 divide-y divide-line/[0.08] border-b border-line/[0.08] md:mt-4 md:space-y-1 md:divide-y-0 md:border-b-0">
          {Array.from({ length: SHOWN }, (_, index) => (
            <div key={index} className="flex items-center gap-5 px-2 py-5 md:gap-4 md:px-3 md:py-3">
              <div className="qs-skeleton h-11 w-11 shrink-0 rounded-xl" />
              <div className="min-w-0 flex-1 space-y-2">
                <div className="qs-skeleton h-4 rounded-md" style={{ width: `${62 - index * 12}%` }} />
                <div className="qs-skeleton h-3 w-28 rounded-md" />
              </div>
            </div>
          ))}
        </div>
      </section>
    );
  }

  /* Derived rather than read straight out of state, so a window narrowed from
     a desktop that had chosen Published does not leave a phone-width layout
     showing live sites under a heading it has no control to change. Below md
     this section is Apps and nothing else. */
  const active: View = isWide ? view : "apps";
  const current = VIEWS.find((option) => option.id === active) ?? VIEWS[0];
  const shown = active === "videos" || active === "fliers" ? [] : buckets[active].slice(0, SHOWN);
  const shownVideos = active === "videos" ? videos.slice(0, SHOWN) : [];
  /* Pictures, so a row of them rather than three: four fit the column. */
  const shownFliers = active === "fliers" ? fliers.slice(0, 4) : [];
  const count = (id: View) => (id === "videos" ? videos.length : id === "fliers" ? fliers.length : buckets[id].length);

  return (
    <section className="mt-[120px] w-full max-w-[720px] md:mt-16">
      {/* On a phone the list stands well clear of the composer — a full breath
          of empty dark between them, as Emergent spaces it — and its rows are
          tall, ruled off one from the next, so each reads as its own thing. */}
      {/* What a phone had before the chips existed, restored exactly: the
          heading only when there are rows to name, the link in the corner, and
          nothing else competing for a 360px line. */}
      {!isWide && (
        <div
          className={`flex items-center gap-4 px-1 ${
            shown.length === 0 ? "justify-end" : "justify-between"
          }`}
        >
          {shown.length > 0 && (
            <h2 className="text-[18px] font-medium tracking-tight text-ink">
              Continue working
            </h2>
          )}

          <Link
            href="/dashboard/projects"
            className="flex h-9 shrink-0 items-center rounded-full bg-layer/[0.06] px-4 text-[14px] text-soft transition-colors hover:bg-layer/[0.1] hover:text-ink"
          >
            View all →
          </Link>
        </div>
      )}

      {isWide && (
        <div className="px-1">
          <div className="flex items-center justify-between gap-3">
            {/* The heading names the rows under it, so it follows the view rather
                than standing over both: "Continue working" above a list of live
                apps is naming something else. */}
            <h2 className="min-w-0 truncate text-[17px] font-semibold tracking-tight text-ink md:text-lg">
              {current.heading}
            </h2>

            {/* What All used to be. Shown always: it was once held back until
                there were more than three projects, on the reasoning that three
                rows already showed everything, which was true and beside the
                point. It made the Projects page reachable only from a dashboard
                that no longer needed it and unreachable from the one that did,
                and archived apps, the search and delete all live behind it.
                `all` rather than the selected view, because this is now the way
                out to everything rather than a wider version of what is on
                screen.

                Words and an arrow, nothing else — the same link a phone gets.
                It briefly carried All's grid mark, on the reasoning that the
                chip's icon should follow the job to wherever the job went; but
                two glyphs on a four-character link is a lot of furniture for a
                link, and the arrow was already saying the only thing that
                needed saying. */}
            <Link
              href={active === "videos" ? "/dashboard/video" : active === "fliers" ? "/dashboard/fliers" : "/dashboard/projects?filter=all"}
              className="flex h-8 shrink-0 items-center rounded-lg px-2 text-[13px] text-muted transition-colors hover:bg-layer/[0.04] hover:text-ink"
            >
              View all →
            </Link>
          </div>

          {/* Centred on its own line rather than tucked in beside the link. Two
              chips are a choice about what you are looking at, and a choice reads
              as one when it sits over the middle of the thing it changes — pushed
              into a corner it reads as another control in the corner's pile. Its
              own line also means the centring is true at every width instead of
              being whatever is left between a heading and a link. */}
          <div className="mt-3 flex justify-center">
            {/* aria-pressed rather than a tablist, and the same control the
                Projects page draws. role="tab" owes the reader a tabpanel to
                point at, and there is none here — the rows below are the section
                they were always in, filtered. A pressed toggle is what this
                actually is.

                The count rides on the selected chip only. Two counts side by side
                is a readout; one is an answer to the question the press just
                asked — how many of these do I have. */}
            <div
              role="group"
              aria-label="Which apps to show"
              className="flex items-center gap-1 rounded-full border border-line/[0.07] bg-layer/[0.03] p-1"
            >
              {VIEWS.map((option) => {
                const Icon = option.icon;
                const selected = option.id === view;
                return (
                  <button
                    key={option.id}
                    aria-pressed={selected}
                    onClick={() => setView(option.id)}
                    className={`flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[13px] transition-colors ${
                      selected
                        ? "bg-layer/[0.08] text-ink"
                        : "text-muted hover:bg-layer/[0.04] hover:text-ink"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    {option.label}
                    {selected && <span className="text-muted">({count(option.id)})</span>}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      <div className="mt-5 divide-y divide-line/[0.08] border-b border-line/[0.08] md:mt-4 md:space-y-1 md:divide-y-0 md:border-b-0">
        {error && <p className="py-8 text-center text-sm text-danger">{error}</p>}

        {/* Wide only, because a phone never had it: below md this section is
            Apps, and an empty Apps is the state the heading already disappears
            for. A line of explanation under a heading that is not there would
            be new furniture on the screen with the least room for it. */}
        {isWide && !error && shown.length === 0 && shownVideos.length === 0 && shownFliers.length === 0 && (
          <p className="px-3 py-8 text-center text-sm text-muted">{EMPTY[active]}</p>
        )}

        {shownFliers.length > 0 && (
          <div className="grid grid-cols-4 items-start gap-3 px-3 py-2">
            {shownFliers.map((flier) => (
              <div key={flier.id} className="min-w-0">
                <FlierThumb flier={flier} className="rounded-xl" />
                <p className="mt-1.5 truncate text-[12.5px] text-soft">{flier.headline || "Flyer"}</p>
              </div>
            ))}
          </div>
        )}

        {shownVideos.map((video) => {
          const pipeline = isPipelineId(video.pipeline) ? PIPELINES[video.pipeline] : null;
          return (
            <button
              key={video.id}
              onClick={() => router.push(video.project_id ? `/dashboard/project/${video.project_id}` : `/dashboard/video/${video.id}/edit`)}
              className="flex w-full min-w-0 items-center gap-5 px-2 py-5 text-left transition-colors hover:bg-layer/[0.03] md:gap-4 md:rounded-2xl md:px-3 md:py-3"
            >
              {/* The type's own picture, the same one its card shows. */}
              <span className="relative h-11 w-[70px] shrink-0 overflow-hidden rounded-[10px] bg-layer/[0.06]">
                {pipeline && <Image src={`/video-types/${video.pipeline}.jpg`} alt="" fill sizes="70px" className="object-cover" />}
              </span>
              <span className="min-w-0">
                <span className="flex items-center gap-2">
                  <span className="truncate text-[17px] text-ink md:text-[15px]">{video.title}</span>
                  {video.status === "ready" && (
                    <span className="shrink-0 rounded-full bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent">Ready</span>
                  )}
                </span>
                <span className="mt-1.5 block truncate text-[15px] text-muted md:mt-1 md:text-[13px]">
                  {pipeline?.label ?? "Video"} · {VIDEO_STATUS[video.status] ?? video.status} · {updatedAgo(video.updated_at)}
                </span>
              </span>
            </button>
          );
        })}

        {shown.map((row) => {
          const project = projects.find((candidate) => candidate.id === row.id);
          /* Ranked but not loaded yet. It appears on the next read rather than
             as a row with no name in it. */
          if (!project) return null;

          const live = isPublished(project) || isPublishedProject(row);
          /* The badge states a fact and the link needs an address, which are
             not the same question: a live row whose slug has not come back
             should still say it is live rather than quietly look unpublished.
             Same split as the Projects page. */
          const address = live ? row.slug : null;
          /* Published is a list of sites, so a row in it opens the site. Every
             other view is a list of work, and work opens in the workspace.
             That is the whole difference between the two, and it is why this is
             an anchor there and a button everywhere else — the row goes where
             the view says it goes. */
          const toLive = active === "published" && address !== null;

          const inside = (
            <>
              {/* The page itself, drawn small — not a screenshot and not a
                  stand-in. An app that has never been built has nothing to
                  draw, so it keeps the colour and initial it always had. */}
              <PageThumbnail
                projectId={project.id}
                hasPage={Boolean(safeHttpUrl(project.preview_url))}
                name={project.name}
                /* The build that drew it. Holding the tile still between
                   visits and redrawing it when a build lands are the same
                   question, and this is the answer to both. */
                stamp={project.last_build_at}
                intent={project.intent}
                className="h-[72px] w-[115px] rounded-[10px] ring-1 ring-line/[0.1] md:h-[70px] md:w-[110px] md:rounded-lg md:ring-0"
              />
              <span className="min-w-0">
                <span className="flex items-center gap-2">
                  {row.pinned && <Pin className="h-3.5 w-3.5 shrink-0 text-muted" />}
                  <span className="truncate text-[17px] text-ink md:text-[15px]">{project.name}</span>
                  {live && (
                    <span className="shrink-0 rounded-full bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent">
                      Published
                    </span>
                  )}
                </span>
                {/* Where it went, on the view that is about where things went.
                    Somebody looking at Live apps wants the address, and
                    "updated 3 days ago" is not it. The other views keep the
                    timestamp. */}
                <span className="mt-1.5 block truncate text-[15px] text-muted md:mt-1 md:text-[13px]">
                  {toLive && address ? (
                    <>
                      {/* The path alone on a phone. The host is the same on
                          every row, so at this width it is what survives the
                          truncation while the slug — the only half that says
                          which site this is — gets cut. */}
                      <span className="sm:hidden">{publishedShortLabel(address)}</span>
                      <span className="hidden sm:inline">{publishedLabel(address)}</span>
                    </>
                  ) : (
                    updatedAgo(project.updated_at)
                  )}
                </span>
              </span>
            </>
          );

          const rowClass = "flex min-w-0 flex-1 items-center gap-5 text-left md:gap-4";

          return (
            <div
              key={row.id}
              className="flex items-center gap-4 px-2 py-5 transition-colors hover:bg-layer/[0.03] md:rounded-2xl md:px-3 md:py-3"
            >
              {toLive && address ? (
                <a
                  href={publishedUrl(address)}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`Open ${project.name}, ${publishedLabel(address)}`}
                  className={rowClass}
                >
                  {inside}
                </a>
              ) : (
                <button
                  /* Straight to the preview. Opening an app from this list means
                     wanting to look at it, not to talk about it — the conversation
                     is one close away underneath, and the sheet is raised again
                     from there whenever it is wanted.

                     The opening itself is recorded on arrival, by the workspace,
                     rather than here — every other way into an app would need its
                     own copy of this line otherwise. See Workspace.tsx. */
                  onClick={() => router.push(`/dashboard/project/${project.id}?view=preview`)}
                  className={rowClass}
                >
                  {inside}
                </button>
              )}

              {/* No Delete. This row sits under the composer, close enough to a
                  thumb on the way past, and the deliberate version of that
                  action lives on the Projects page. */}
              <ProjectLifecycleMenu
                project={{
                  id: row.id,
                  name: project.name,
                  pinned: row.pinned,
                  archived: row.archived_at !== null,
                }}
                onPin={(pinned) => void change(row.id, { pinned }, { pinned })}
                onArchive={(archived) =>
                  void change(
                    row.id,
                    { archived_at: archived ? new Date().toISOString() : null },
                    { archived },
                  )
                }
                onRename={(name) => {
                  /* Through the projects list, so the tab strip and the switcher
                     are relabelled with it, then the same change on the server. */
                  void renameInList(row.id, name);
                }}
              />
            </div>
          );
        })}
      </div>
    </section>
  );
}
