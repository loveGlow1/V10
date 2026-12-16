"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import {
  ArrowLeftToLine,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Coins,
  Eye,
  EyeOff,
  Gift,
  Github,
  Globe,
  Clapperboard,
  FileImage,
  LayoutGrid,
  LifeBuoy,
  LogOut,
  Plus,
  Repeat2,
  Settings,
  Sparkles,
  Users,
} from "lucide-react";
import QMark from "../../QMark";
import Q3DCanvas from "../../Q3DCanvas";
import { maskEmail } from "../account";
import AccountAvatar, { useAccountAvatar } from "./AccountAvatar";
import ProjectRowMenu from "./ProjectRowMenu";
import { ManageMark } from "./workspace/panelMarks";
import ThemeSwitch from "./ThemeSwitch";
import { avatarFor } from "../projectColours";
import { useProjects } from "../ProjectsContext";
import { useMediaQuery } from "@/hooks/use-media-query";
import { KIND_LABEL } from "@/lib/builder/kinds";
import { createSupabaseBrowserClient, isSupabaseConfigured } from "@/lib/supabase";
import { connectGitHubHref } from "@/lib/github/connect-link";

/* What kind of thing a task is, from the intent a build recorded.
 *
 * Four of the keys are the build kinds the app now decides between and builds
 * from (src/lib/builder/kinds.ts, where these words come from). "wordpress" is
 * the fifth and is history: WordPress briefs are built as publications now, and
 * the key stays only so rows written before that still name themselves. */
const TASK_KIND: Record<string, string> = {
  ...KIND_LABEL,
  wordpress: "WordPress site",
};

/* The line under a task's name.
 *
 * Status comes first, and that ordering is the whole of this function. In the
 * live table `intent` is null on exactly the rows whose status is "Draft" — a
 * project nobody has built yet has nothing to have classified — and that is
 * nine of nineteen. Reading the kind first would leave half the drawer with a
 * blank line, and blank on precisely the rows worth telling apart.
 *
 * It also puts the states that matter where they can be seen: a build that
 * failed or is still running says so, which is more use than "Web app". Only
 * an ordinary finished project falls through to its kind. */
function taskKind(project: { status: string; intent: string | null }) {
  if (project.status && project.status !== "Built") return project.status;
  return project.intent ? TASK_KIND[project.intent] : undefined;
}

/* How many recent tasks the drawer carries, unfolded and folded.
   
   Three, the same as the dashboard's own list: enough to recognise what you
   were last doing, and past it you are browsing rather than resuming — which is
   what the Projects page is for. Folded it keeps one, because a section that
   collapses to nothing loses the thing it is for: the last app is what you are
   most likely to want, and it should never take a press to see it.
   
   Two numbers rather than a hardcoded 3 and 1, so the shape of this list is one
   edit in one place. */
const RECENT_LIMIT = 3;
const RECENT_FOLDED = 1;

/* Short enough for a narrow row, and it stops counting once a date says it
   better: "3 days ago" is not more useful than "Aug 24", and it gets less
   useful the further back it goes. */
function taskTime(iso: string | null) {
  if (!iso) return "";
  const then = new Date(iso);
  const ms = Date.now() - then.getTime();
  if (Number.isNaN(ms)) return "";
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  if (hours < 48) return "Yesterday";
  const sameYear = then.getFullYear() === new Date().getFullYear();
  return then.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

interface SidebarProps {
  open: boolean;
  onClose: () => void;
  onUpgradeClick: () => void;
  /** The same figure the rest of the app shows, rather than a second hardcoded one. */
  credits?: string;
  onNewTask?: () => void;
  onAccountSettings?: () => void;
  /* Opens the Manage pane for the app currently on screen — its settings, its
     database, its integrations, its payments.

     Optional, and its absence is what tells the Manage row which way to go:
     the workspace passes it and the row opens the pane in place, while Home
     passes nothing and the row links to the app you were last in instead. Same
     destination either way, so there is one Manage on a phone rather than one
     per screen. */
  onManageApp?: () => void;
}

/* How long the drawer takes to slide in; the className below says the same. */
const SLIDE_MS = 280;

export default function Sidebar({
  open,
  onClose,
  onUpgradeClick,
  credits = "0.00",
  onNewTask,
  onAccountSettings,
  onManageApp,
}: SidebarProps) {
  const router = useRouter();
  /* The drawer is md:hidden, so the lock below must be too — otherwise widening the
     window while it is open leaves the page frozen with no drawer to close. */
  const isDesktop = useMediaQuery("(min-width: 768px)");
  const [account, setAccount] = useState<{ name: string; email: string }>({ name: "", email: "" });
  /* Folded by default: the drawer's job on opening is to say what you were last
     doing, and one row says it. The other two are a press away and stay put
     while the drawer is open. */
  const [tasksOpen, setTasksOpen] = useState(false);
  const avatarUrl = useAccountAvatar();
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [emailRevealed, setEmailRevealed] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  /* The 3D mark, kept out of the slide. `settled` is true once the drawer has
     finished sliding in, and only then does the mark draw: the first open
     slides in with the flat mark (QMark, the same one the landing page shows
     before its 3D mark is ready) and starts the 3D one when it lands, which
     then fades in over it exactly as it does there; later opens slide with
     the 3D mark held on its last frame and set it spinning on arrival. Drawn
     during the slide, the renderer cost up to half a second of frozen frames
     on a phone. */
  const [settled, setSettled] = useState(false);
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!open) {
      setSettled(false);
      return;
    }
    /* The slide's own length (duration-[280ms] below), plus a frame. A timer
       rather than transitionend, which a browser may never fire. */
    const timer = window.setTimeout(() => {
      setSettled(true);
      setArmed(true);
    }, SLIDE_MS + 20);
    return () => window.clearTimeout(timer);
  }, [open]);
  /* The project the panel names. Read from the same place the switcher and the
     list read it, so the drawer cannot name a project the rest of the app has
     moved on from. */
  const { selected, projects, loading: projectsLoading } = useProjects();
  /* Newest first and capped. Sorted here rather than trusted from the context:
     the list is ordered for the apps grid, and "recent" has to mean recent
     however that ordering changes. */
  const recent = [...projects]
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
    .slice(0, RECENT_LIMIT);

  // The card used to show one hardcoded person, which every visitor would have
  // seen as their own. Read the signed-in user instead.
  useEffect(() => {
    if (!isSupabaseConfigured) return;
    let cancelled = false;

    createSupabaseBrowserClient()
      .auth.getUser()
      .then(({ data: { user } }) => {
        if (cancelled || !user) return;
        const metadata = user.user_metadata ?? {};
        setAccount({
          name: (metadata.full_name as string) || (metadata.name as string) || "",
          email: user.email ?? "",
        });
      })
      .catch(() => {
        // Leave the card blank rather than showing someone else's name.
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // Reopening the drawer should not reopen the menu on top of it, and an address
  // uncovered once should not still be uncovered the next time it is opened.
  useEffect(() => {
    if (!open) {
      setAccountMenuOpen(false);
      setEmailRevealed(false);
    }
  }, [open]);

  useEffect(() => {
    if (!accountMenuOpen) setEmailRevealed(false);
  }, [accountMenuOpen]);

  /* Hold the page still while the drawer is open.
     `overflow: hidden` on the root and the body stops the page scrolling
     (iOS Safari honours it on both since 16) without moving it: pinning the
     body with `position: fixed` relaid the whole page out in the same frame
     the slide started, which was a visible hitch on opening, and threw the
     scroll position about on close. A drag that starts on the backdrop does
     nothing (touch-none), and one inside the drawer stays there
     (overscroll-contain). */
  useEffect(() => {
    if (!open || isDesktop) return;
    const root = document.documentElement;
    const { body } = document;
    const previous = { root: root.style.overflow, body: body.style.overflow };
    root.style.overflow = "hidden";
    body.style.overflow = "hidden";
    return () => {
      root.style.overflow = previous.root;
      body.style.overflow = previous.body;
    };
  }, [open, isDesktop]);

  async function handleSignOut() {
    if (!isSupabaseConfigured) return;
    setSigningOut(true);
    try {
      await createSupabaseBrowserClient().auth.signOut();
      // refresh() re-runs the layout, which redirects once the cookies are gone.
      router.push("/");
      router.refresh();
    } catch {
      setSigningOut(false);
    }
  }

  /* Nearly the same rows the desktop header's account panel carries. Only
     Manage and Account Settings have somewhere real to go; the rest stay inert
     rather than pointing at routes this application does not have.

     ── Manage ────────────────────────────────────────────────────────────────

     This row was "Manage Plan" and it opened a plan sheet asking for crypto.
     On a phone it was the only thing anywhere with Manage on it, so somebody
     looking for their app's database pressed it and got asked to pay.

     It is the whole Manage pane now — App settings, Database, Integrations,
     Payments — which is what the word means on a desktop, and billing is not
     lost by the change: it is one level in, at Payments → Manage plan, exactly
     where a desktop finds it. One gateway rather than two rows arguing over a
     word.

     Where it goes depends on where it is opened from, and both are the same
     destination:

       in an app   onManageApp() opens the pane over this screen
       on Home     a link to the app you were last in, on ?view=manage

     Absent when there is no app at all. There is nothing to manage before the
     first build, and the plan is still two taps away by the Upgrade button in
     the card above and by Account Settings below. */
  const manageTarget = selected?.id ?? recent[0]?.id ?? null;
  const menuItems: {
    /* Wide enough for both: the rest of these are lucide icons, and Manage
       carries the workspace's own mark so the two read as one destination. */
    icon: React.ComponentType<{ className?: string }>;
    label: string;
    trailing?: "chevron" | "external";
    onClick?: () => void;
  }[] = [
    { icon: Gift, label: "Refer and Earn" },
    ...(onManageApp || manageTarget
      ? [
          {
            icon: ManageMark,
            label: "Manage",
            onClick: () => {
              setAccountMenuOpen(false);
              onClose();
              if (onManageApp) {
                onManageApp();
                return;
              }
              router.push(`/dashboard/project/${manageTarget}?view=manage`);
            },
          },
        ]
      : []),
    ...(onAccountSettings
      ? [
          {
            icon: Settings,
            label: "Account Settings",
            onClick: () => {
              setAccountMenuOpen(false);
              onClose();
              onAccountSettings();
            },
          },
        ]
      : []),
    { icon: Globe, label: "Language", trailing: "chevron" as const },
    {
      icon: Github,
      label: "Connect to GitHub",
      trailing: "external" as const,
      onClick: () => {
        window.location.assign(connectGitHubHref());
      },
    },
    { icon: Users, label: "Community", trailing: "external" as const },
    { icon: LifeBuoy, label: "Help Center", trailing: "external" as const },
  ];

  return (
    /* Always mounted, slid in and out by the compositor.
     *
     * It used to be built on every open: the whole tree mounted, the 3D mark
     * started a WebGL renderer and compiled its shaders, and the account card
     * fetched the signed-in user — all in the frames the slide was meant to
     * play in, behind a full-screen backdrop blur. That is the stutter on
     * opening, and the name popping in after. Now it is built once with the
     * page and an open is a transform: nothing to mount, nothing to fetch.
     * Closed, it is off screen, invisible once the slide has finished, and
     * inert, so it takes no taps, no focus and is not read out. */
    <>
          <div
            aria-hidden
            onClick={onClose}
            className={`fixed inset-0 z-40 touch-none bg-black/60 transition-opacity duration-200 ease-out md:hidden ${
              open ? "opacity-100" : "pointer-events-none opacity-0"
            }`}
          />
          <aside
            inert={!open}
            aria-hidden={!open}
            /* The panel is lit rather than outlined: a hairline down its open edge,
               a pixel of light along the top, and a wide soft shadow thrown onto the
               page behind it. Nothing here reads as a border on its own.

               dvh rather than h-full so the panel tracks Safari's collapsing toolbar
               instead of standing taller than the visible area. The backdrop-blur that
               used to sit here was doing nothing visible behind an opaque panel and
               cost a full-height filter pass on every frame of the page behind it —
               which is what made scrolling feel heavy. */
            className={`fixed top-0 left-0 z-50 flex h-[100dvh] w-[min(300px,84vw)] flex-col overflow-hidden overscroll-contain transition-[transform,visibility] duration-[280ms] ease-[cubic-bezier(0.32,0.72,0,1)] will-change-transform ${open ? "visible translate-x-0" : "invisible -translate-x-full"} border-r border-line/[0.09] bg-panel p-4 pt-[max(16px,env(safe-area-inset-top))] pb-[max(16px,env(safe-area-inset-bottom))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06),18px_0_60px_rgba(0,0,0,0.55)] md:hidden`}
          >
            {/* Header: 3D Canvas Logo & QuickStark.Ai Brand */}
            <div className="mb-5 flex shrink-0 items-center justify-between">
              <div className="flex min-w-0 items-center gap-2.5">
                {/* The size has to be given to the canvas itself — the component passes
                    className through to it, so without one the mark had no box and the
                    36px frame clipped it to a sliver. */}
                <div className="flex h-9 w-9 shrink-0 items-center justify-center">
                  {/* Flat until the first slide has landed, then the 3D
                      mark, paused while it slides. Not on a desktop, where
                      the drawer never shows. */}
                  {armed && !isDesktop ? (
                    <Q3DCanvas scale={0.65} paused={!settled} lit className="qs-mark-glow h-9 w-9" />
                  ) : (
                    <QMark scale={0.65} className="qs-mark-glow h-9 w-9" />
                  )}
                </div>
                <span className="text-lg font-bold tracking-tight text-ink">
                  QuickStark<span className="text-accent">.Ai</span>
                </span>
              </div>

              {/* A soft, borderless square with an arrow back to the edge the
                  panel slid out of — it says "tuck this away" rather than "x". */}
              <button
                onClick={onClose}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[14px] bg-layer/[0.07] text-ink/55 transition-all hover:bg-layer/[0.11] hover:text-ink active:scale-95"
                aria-label="Close menu"
              >
                <ArrowLeftToLine className="h-[18px] w-[18px]" strokeWidth={2.25} />
              </button>
            </div>

            {/* New Task Button */}
            <button
              onClick={() => {
                onClose();
                onNewTask?.();
              }}
              className="group mb-4 flex shrink-0 items-center gap-3 text-left"
            >
              <span className="w-8 h-8 rounded-full bg-accent flex items-center justify-center flex-shrink-0 shadow-[0_0_15px_rgba(52,245,160,0.2)]">
                <Plus className="w-4 h-4 text-onSolid stroke-[2.5]" />
              </span>
              <span className="text-accent font-semibold text-base">New Task</span>
            </button>

            {/* Nav items */}
            {/* min-h-11 keeps each row at a thumb-sized target while the gaps close up. */}
            <nav className="mb-5 shrink-0 space-y-1">
              {/* Published Apps was a button with no onClick — it looked like
                  navigation and did nothing, which is worse than not being
                  there: somebody looking for the sites they had put online
                  pressed the thing named after them and got silence.

                  It goes to the projects list on its Live view. Not a page of
                  its own: published projects are the same projects, and a
                  second list of them would be a second place to keep in step
                  with renames, archiving and deletion. The filter is in the
                  address so the view survives a reload and can be linked to —
                  see /dashboard/projects, which reads it. */}
              <button
                onClick={() => {
                  onClose();
                  router.push("/dashboard/projects?filter=published");
                }}
                className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-muted transition-colors hover:bg-layer/[0.04] hover:text-ink"
              >
                <LayoutGrid className="h-4 w-4 shrink-0" />
                <span className="text-sm font-medium">Published Apps</span>
              </button>
              {/* Fliers: every flier, newest first, each opening its Flier Studio. */}
              <button
                onClick={() => {
                  onClose();
                  router.push("/dashboard/fliers");
                }}
                className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-muted transition-colors hover:bg-layer/[0.04] hover:text-ink"
              >
                <FileImage className="h-4 w-4 shrink-0" />
                <span className="text-sm font-medium">Flyers</span>
              </button>
              {/* Videos: every video, its studio and its editor — a section of
                  its own rather than a chip on Home that is easy to miss. */}
              <button
                onClick={() => {
                  onClose();
                  router.push("/dashboard/video");
                }}
                className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-muted transition-colors hover:bg-layer/[0.04] hover:text-ink"
              >
                <Clapperboard className="h-4 w-4 shrink-0" />
                <span className="text-sm font-medium">Videos</span>
              </button>
              <button className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-muted transition-colors hover:bg-layer/[0.04] hover:text-ink">
                <Sparkles className="h-4 w-4 shrink-0" />
                <span className="text-sm font-medium">Showcase</span>
              </button>
            </nav>

            {/* Recent Tasks Section */}
            <div className="flex min-h-0 flex-1 flex-col">
              {/* The way to the whole list lives on the heading, where a
                  section-level link belongs and where the dashboard already
                  puts the same words. The button below it folds; this one
                  leaves. Two jobs, two controls, neither pretending to be the
                  other. */}
              <div className="mb-3 flex shrink-0 items-center justify-between gap-3 px-1">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted/70">
                  Recent Tasks
                </h3>
                <button
                  onClick={() => {
                    onClose();
                    router.push("/dashboard/projects");
                  }}
                  className="shrink-0 rounded-md px-1 py-0.5 text-xs text-muted transition-colors hover:text-ink"
                >
                  View all →
                </button>
              </div>
              {/* Once there are tasks this is what scrolls; nothing else in the panel
                  does, so a drag anywhere else cannot start a scroll at all. */}
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                {projectsLoading ? (
                  <p className="px-1 py-6 text-center text-xs text-muted/60">Loading…</p>
                ) : recent.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center px-4 text-center">
                    <p className="mb-1 text-sm font-medium text-muted">No tasks yet</p>
                    <p className="text-xs leading-relaxed text-muted/60">
                      Create your first task to start building
                    </p>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {(tasksOpen ? recent : recent.slice(0, RECENT_FOLDED)).map((project) => {
                      const kind = taskKind(project);
                      return (
                        <div
                          key={project.id}
                          className="flex items-center gap-3 rounded-2xl border border-line/[0.06] bg-layer/[0.03] px-3 py-2.5 transition-colors hover:bg-layer/[0.06]"
                        >
                          <button
                            onClick={() => {
                              onClose();
                              router.push(`/dashboard/project/${project.id}`);
                            }}
                            className="flex min-w-0 flex-1 items-center gap-3 text-left"
                          >
                            {/* The mark, not a page thumbnail: these rows are
                                26px tall and a scaled-down document at that size
                                is a grey smudge. The apps list is where a page
                                is worth drawing. */}
                            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line/[0.07] bg-layer/[0.06]">
                              <QMark scale={1.85} className="qs-mark-glow h-5 w-5" />
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-medium text-ink">
                                {project.name}
                              </span>
                              <span className="mt-0.5 flex items-baseline gap-2">
                                {kind && (
                                  <span className="min-w-0 truncate text-xs text-muted">{kind}</span>
                                )}
                                <span className="ml-auto shrink-0 text-xs text-muted/70">
                                  {taskTime(project.updated_at)}
                                </span>
                              </span>
                            </span>
                          </button>
                          <ProjectRowMenu project={project} />
                        </div>
                      );
                    })}

                    {/* Always, and to the Projects page. It was drawn only when
                        there were more tasks than the drawer showed, and it went
                        to the dashboard — which is where you already were, and
                        which shows three of them rather than all. Both halves of
                        that were wrong: this is the way to the full list, and
                        the full list is somewhere else. */}
                    {/* Only when there is something folded away. With one task
                        in the list there is no second state to offer, and a
                        control that expands nothing is a control that lies. */}
                    {recent.length > RECENT_FOLDED && (
                      <button
                        onClick={() => setTasksOpen((open) => !open)}
                        aria-expanded={tasksOpen}
                        className="mt-1 flex min-h-11 w-full items-center justify-between rounded-2xl border border-line/[0.06] px-3 text-left transition-colors hover:bg-layer/[0.04]"
                      >
                        <span className="text-sm font-medium text-ink">
                          {tasksOpen ? "Show fewer" : "View all tasks"}
                        </span>
                        <ChevronDown
                          className={`h-4 w-4 shrink-0 text-muted transition-transform ${tasksOpen ? "rotate-180" : ""}`}
                        />
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Bottom Stack: Credits Card on top, User Profile Dock below */}
            <div className="mt-3 shrink-0 space-y-2 border-t border-line/[0.06] pt-3">
              {/* Credits & Upgrade Card */}
              <div className="rounded-[20px] bg-layer/[0.03] border border-line/[0.08] p-3.5 flex items-center justify-between shadow-lg">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-full bg-warn/15 flex items-center justify-center">
                    <Coins className="w-4 h-4 text-warn" />
                  </div>
                  <span className="text-ink text-sm font-semibold tracking-wide">{credits}</span>
                </div>
                <button
                  onClick={onUpgradeClick}
                  className="text-xs font-semibold text-black bg-gradient-to-r from-[#F4D96B] to-[#E2C244] px-4 py-2 rounded-full hover:brightness-105 transition-all flex items-center gap-1.5 shadow-[0_0_15px_rgba(244,217,107,0.25)]"
                >
                  <span>Upgrade</span>
                  <span className="w-4 h-4 rounded-full bg-black/15 flex items-center justify-center text-[10px] font-bold">+</span>
                </button>
              </div>

              {/* User Profile Card */}
              <div className="relative">
                {/* The chevron was inert; it now opens the account menu that holds
                    sign-out, which the drawer otherwise had nowhere to live. */}
                {/* The account panel, the one the desktop header already opens —
                    the same address line, project, credits and actions — brought
                    to the drawer, where a phone has no header to open it from.

                    The address stays covered: the panel identifies the account
                    by name, and the address itself is not something to leave on
                    screen over someone's shoulder. The eye uncovers it for as
                    long as the panel is open. */}
                <AnimatePresence>
                  {accountMenuOpen && (
                    <motion.div
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: 6 }}
                      transition={{ duration: 0.15 }}
                      className="absolute bottom-full left-0 right-0 mb-2 max-h-[calc(100dvh-220px)] overflow-y-auto overscroll-contain rounded-[16px] border border-line/[0.08] bg-panel/[0.98] shadow-xl backdrop-blur-xl"
                    >
                      <div className="flex items-center gap-2 px-4 pb-3 pt-3.5">
                        <p className="min-w-0 flex-1 truncate text-sm text-muted">
                          {account.email
                            ? emailRevealed
                              ? account.email
                              : maskEmail(account.email)
                            : "Signed in"}
                        </p>
                        {account.email && (
                          <button
                            onClick={() => setEmailRevealed((value) => !value)}
                            aria-label={
                              emailRevealed ? "Hide email address" : "Show email address"
                            }
                            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted transition-colors hover:bg-layer/[0.06] hover:text-ink"
                          >
                            {emailRevealed ? (
                              <EyeOff className="h-3.5 w-3.5" />
                            ) : (
                              <Eye className="h-3.5 w-3.5" />
                            )}
                          </button>
                        )}
                      </div>

                      {/* Project */}
                      <div className="flex items-center gap-2.5 px-4 pb-3">
                        <span
                          className={`h-6 w-6 shrink-0 rounded-full bg-gradient-to-br ${avatarFor(
                            selected?.id,
                          )}`}
                        />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium leading-tight text-ink">
                            {selected?.name ?? "No project yet"}
                          </p>
                          <p className="truncate text-xs leading-tight text-muted">
                            Owner · 1 member
                          </p>
                        </div>
                        <Repeat2 className="h-4 w-4 shrink-0 text-muted" />
                      </div>

                      {/* Credits */}
                      <div className="mx-3 mb-3 rounded-xl border border-line/[0.06] bg-layer/[0.03] p-3">
                        <div className="flex items-center justify-between">
                          <span className="text-sm text-muted">Credits</span>
                          <span className="text-sm font-semibold text-ink">{credits}</span>
                        </div>
                        <button
                          onClick={() => {
                            setAccountMenuOpen(false);
                            onUpgradeClick();
                          }}
                          className="mt-2.5 h-9 w-full rounded-lg bg-gradient-to-b from-[#F9E58A] to-[#F4D96B] text-[13px] font-semibold text-[#3a2e00] transition-all hover:brightness-105 active:scale-[0.99]"
                        >
                          Upgrade
                        </button>
                      </div>

                      {/* Actions. The same rows the header's panel carries, and the
                          same two that lead anywhere: the rest stay inert rather
                          than pointing at routes this application does not have. */}
                      <div className="px-1.5 pb-1.5">
                        {menuItems.map((item) => {
                          const Icon = item.icon;
                          return (
                            <button
                              key={item.label}
                              onClick={item.onClick}
                              className="flex min-h-11 w-full items-center gap-2.5 rounded-xl px-2.5 text-left text-soft transition-colors hover:bg-layer/[0.05] hover:text-ink"
                            >
                              <Icon className="h-4 w-4 shrink-0 text-muted" />
                              <span className="flex-1 truncate text-[13px]">{item.label}</span>
                              {item.trailing === "chevron" && (
                                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted" />
                              )}
                              {item.trailing === "external" && (
                                <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-muted" />
                              )}
                            </button>
                          );
                        })}
                      </div>

                      {/* Logout, set apart from the rest, with the theme beside
                          it: the two things on this panel that belong to you
                          rather than to the app. */}
                      <div className="flex items-center gap-2 border-t border-line/[0.06] px-1.5 py-1.5">
                        <button
                          onClick={handleSignOut}
                          disabled={signingOut}
                          className="flex min-h-11 flex-1 items-center gap-2.5 rounded-xl px-2.5 text-left text-danger transition-colors hover:bg-danger/[0.08] disabled:opacity-60"
                        >
                          <LogOut className="h-4 w-4 shrink-0" />
                          <span className="text-[13px]">
                            {signingOut ? "Signing out…" : "Logout"}
                          </span>
                        </button>
                        <ThemeSwitch />
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>

                <div className="rounded-[20px] bg-layer/[0.02] border border-line/[0.06] p-3 flex items-center justify-between">
                  <div className="flex items-center gap-3 overflow-hidden">
                    <AccountAvatar
                      url={avatarUrl}
                      initial={(account.name || account.email || "?").charAt(0).toUpperCase()}
                      className="h-9 w-9 text-sm shadow-inner"
                    />
                    {/* The name identifies the account; the address itself is not
                        something to leave on screen over someone's shoulder. It stays
                        in Account Settings, where it is the subject rather than a
                        caption. An account with no name falls back to the address —
                        an unlabelled card identifies nobody. */}
                    <div className="overflow-hidden">
                      <p className="truncate text-sm font-medium leading-tight text-ink">
                        {account.name || account.email || "Your account"}
                      </p>
                      <p className="truncate text-xs leading-tight text-muted">Signed in</p>
                    </div>
                  </div>
                  <button
                    onClick={() => setAccountMenuOpen((value) => !value)}
                    aria-expanded={accountMenuOpen}
                    aria-label="Account menu"
                    className="w-7 h-7 rounded-full bg-layer/[0.04] border border-line/[0.08] flex items-center justify-center text-muted hover:text-ink transition-all flex-shrink-0"
                  >
                    <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-200 ${accountMenuOpen ? "rotate-180" : ""}`} />
                  </button>
                </div>
              </div>
            </div>
          </aside>
    </>
  );
}
