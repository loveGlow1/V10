"use client";

import { isMediaIntent } from "@/lib/media-intent";
import { useProjectDownload } from "@/components/DownloadDialog";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Blocks,
  Check,
  Code2,
  Copy,
  Eye,
  Info,
  ChevronLeft,
  CreditCard,
  Database,
  Download,
  Scissors,
  ExternalLink,
  AlertTriangle,
  Loader2,
  Link2,
  MousePointerClick,
  PanelLeft,
  RotateCw,
  Rocket,
  Settings,
  SlidersHorizontal,
  Upload,
  UploadCloud,
  X,
} from "lucide-react";

import { isProjectSummary } from "@/lib/builder/project-summary";
import { withAuthSeed } from "@/lib/builder/preview/auth-seed";
import { VersionControls } from "./VersionControls";
import { EditHint, PreviewToolbar, TypingStatus, VisualEditPrompt } from "./VisualEditOverlay";
import { CODE_CHANNEL } from "./CodeEditor";
import VSCodeDialog from "./VSCodeDialog";
import { useHeldWhileTyping, usePreviewBridge } from "./preview-bridge";
import { avatarFor } from "../../projectColours";
import { creditCostOf, formatCredits } from "../../credits";
import { isPublished, useProjects, type Project } from "../../ProjectsContext";
import type { IntegrationCategory } from "../../integrations";
import { useMediaQuery } from "@/hooks/use-media-query";
import { SITE_URL } from "@/lib/site";
import { publishedLabel, publishedUrl, previewUrl as projectPreviewUrl } from "@/lib/publish/naming";
import type { Diagnosis } from "@/lib/publish/diagnosis";
import PublishPanel, { type PublishRun } from "./PublishPanel";
import { askChat, composerImageUsed, thumbnailOf } from "./visual-ask";
import { useComposerImages } from "./useComposerImages";
import { uploadAttachment } from "@/lib/project-attachments";
import { createSupabaseBrowserClient, isSupabaseConfigured } from "@/lib/supabase";
import { SOUND_COMMANDS, isSound } from "@/lib/video/sound";
import ServerKeys from "./ServerKeys";
import { safeHttpUrl } from "@/lib/safe-url";
import Integrations from "./Integrations";
import BackendPanel from "./BackendPanel";
import { ManageMark } from "./panelMarks";
import { isSafeExternalOrigin } from "@/lib/preview/safe-frame";
import PageThumbnail from "../PageThumbnail";
import Popover from "./Popover";

type ManageSection = "settings" | "database" | "integrations" | "payments";

const PUBLISH_LABEL = {
  never: "Publish",
  live: "Live",
  pending: "Publish changes",
  deploying: "Deploying…",
  failed: "Deploy failed",
} as const;

/* A request from the other half of the workspace to show a particular drawer.
   The counter is what makes a second, identical request register: pressing the
   composer's GitHub button twice should bring the pane back both times. */
export type ManageRequest = {
  section: ManageSection;
  category: IntegrationCategory;
  n: number;
};

/* Settings: one fact in a small card. */
function Tile({ label, wide = false, children }: { label: string; wide?: boolean; children: React.ReactNode }) {
  return (
    <div className={`rounded-2xl border border-line/[0.09] bg-layer/[0.02] p-4 ${wide ? "col-span-2 sm:col-span-1" : ""}`}>
      <p className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-muted">{label}</p>
      <div className="mt-2 text-[14px] font-medium text-ink">{children}</div>
    </div>
  );
}

/* Settings: an address, opened in a new tab — or said plainly that there is none. */
function LinkRow({ label, href, text, empty }: { label: string; href: string | null; text: string | null; empty: string }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-line/[0.07] px-4 py-3.5 last:border-b-0">
      <span className="shrink-0 text-[13px] text-muted">{label}</span>
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="group flex min-w-0 items-center gap-1.5 text-[13px] text-accent"
        >
          <span className="truncate group-hover:underline">{text ?? href}</span>
          <ExternalLink className="h-3.5 w-3.5 shrink-0 opacity-70" />
        </a>
      ) : (
        <span className="min-w-0 truncate text-[13px] text-soft">{empty}</span>
      )}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-line/[0.06] py-3 last:border-b-0">
      <span className="shrink-0 text-[13px] text-muted">{label}</span>
      <span className="min-w-0 text-right text-[13px] text-ink">{children}</span>
    </div>
  );
}

/* The three places a link gets posted, drawn as their own marks (Simple Icons,
   CC0) in currentColor so they take the panel's tone. */
function SocialMark({ d, className }: { d: string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className={className}>
      <path d={d} />
    </svg>
  );
}
const XLogo = ({ className }: { className?: string }) => (
  <SocialMark
    className={className}
    d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z"
  />
);
const FacebookLogo = ({ className }: { className?: string }) => (
  <SocialMark
    className={className}
    d="M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647Z"
  />
);
const LinkedInLogo = ({ className }: { className?: string }) => (
  <SocialMark
    className={className}
    d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.71 1.637-2.452 3.37-2.452 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"
  />
);

export default function PreviewPanel({
  project,
  onUpgradeClick,
  request,
  publishRequest,
  onBackToChat,
  onClose,
  chatOpen = true,
  onToggleChat,
}: {
  project: Project | null;
  onUpgradeClick: () => void;
  request: ManageRequest | null;
  /* A counter, bumped when something outside asks for the publish flow — the
     chat's result card. A counter rather than a boolean for the same reason
     ManageRequest carries one: asking twice has to register twice. */
  publishRequest?: number;
  /* Puts this half away and gives the whole workspace to the conversation.
     Desktop only — a phone shows one at a time already. */
  onClose?: () => void;
  /* Whether the conversation column is showing beside this pane, and the way
     to put it away or bring it back. Desktop only, like onClose. */
  chatOpen?: boolean;
  onToggleChat?: () => void;
  /* The way out of this pane on a phone. The bar above no longer carries the
     preview/chat pair — an open app names itself there instead — so without
     this, arriving here from the composer's GitHub button would be a one-way
     trip. Unused from md up, where both halves are on screen at once. */
  onBackToChat: () => void;
}) {
  const router = useRouter();
  const { rename, remove, refresh } = useProjects();
  /* How a GitHub sign-in went, on arrival back from github.com. */
  const githubReturned = useSearchParams().get("github");
  const isDesktop = useMediaQuery("(min-width: 768px)");
  const [view, setView] = useState<"preview" | "manage">("preview");
  const [section, setSection] = useState<ManageSection>("settings");
  const [integrationsCategory, setIntegrationsCategory] = useState<IntegrationCategory>("All");
  const [shared, setShared] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  /* Publish puts a website online. A video or a flier has nothing to publish
     (it is downloaded and shared), so the control is not shown for them. */
  const publishable = !isMediaIntent(project?.intent);
  const [shareOpen, setShareOpen] = useState(false);
  /* Running the app, for a build that is a project rather than a page.
   *
   * A project build's preview is a written summary of its files — honest, and
   * not an app. The files were always there; nothing in the system could
   * compile them. This asks the server to take the newest build's stored tree
   * and have Vercel build and host it, which costs no credits and regenerates
   * nothing: it is the same source, run.
   *
   * The failure is shown rather than swallowed. The commonest one by far is
   * this deployment having no VERCEL_API_TOKEN, and that sentence in front of
   * the person who can add it is worth more than a disabled button. */
  const [deployed, setDeployed] = useState<string | null>(null);
  /* Whether the site at that address is still this project.
   *
   * False means the newest build has not been deployed — which is now the
   * ordinary state of an edited project, because building is not publishing.
   * The frame must show the newest SOURCE in that case, not the older site.
   * See the note on `current` in /api/projects/[id]/deploy. */
  const [liveIsCurrent, setLiveIsCurrent] = useState(true);
  /* Whether the live site can be displayed in this pane at all.
   *
   * Up and framable are different questions. A deployment behind Vercel's
   * Deployment Protection opens perfectly in a tab — the team's cookie goes
   * with it — and answers 401 in a cross-site frame, where it does not. The
   * browser's only feedback is a blank rectangle. Asked of the server, which
   * can go and look. See lib/publish/framable.ts. */
  const [liveViewable, setLiveViewable] = useState(true);
  const [liveBlockedReason, setLiveBlockedReason] = useState<string | null>(null);
  /* The address exists and the site behind it does not, yet.
   *
   * Vercel answers as soon as it has ACCEPTED the upload; installing and
   * compiling a Next.js project takes another one to three minutes. The pane
   * used to swap to that address the instant the response came back, so
   * pressing Deploy replaced a working preview of the landing page with a
   * blank white rectangle for the length of the build — the app was fine, it
   * simply was not there yet.
   *
   * So the two things are separated. The ADDRESS is shown the moment there is
   * one, because it is real and people want to copy it. The PANE keeps showing
   * what it was showing until the site is actually up. */
  const [building, setBuilding] = useState(false);
  const [deployError, setDeployError] = useState<string | null>(null);
  /* The same failure, read rather than printed.
   *
   * `deployError` is the build log — evidence, and correct to keep. This is
   * what it MEANS: a sentence about what happened, a sentence about what
   * happens next, and whether QuickStark can simply fix it. The log goes behind
   * a disclosure, which is where a log belongs. See lib/publish/diagnosis.ts. */
  const [diagnosis, setDiagnosis] = useState<Diagnosis | null>(null);
  /* The newest build did not deploy and the site is still up on an older one.
     Held apart from `diagnosis` because it must never replace the preview —
     see the deploy route's `behind`. */
  const [behind, setBehind] = useState<Diagnosis | null>(null);
  /* "Your live site is behind this preview" is said once per version: it can
     be dismissed, and it goes by itself after a few seconds. A newer version
     shows it again. */
  const behindNoteKey = `${project?.id ?? ""}#${project?.last_build_at ?? ""}`;
  const [behindNoteFor, setBehindNoteFor] = useState<string | null>(null);
  const showBehindNote = behindNoteFor !== behindNoteKey;
  useEffect(() => {
    if (!showBehindNote) return;
    const timer = setTimeout(() => setBehindNoteFor(behindNoteKey), 10_000);
    return () => clearTimeout(timer);
  }, [behindNoteKey, showBehindNote]);
  /* The banner can be put away, and the deploy tried again from it. Put away
     for this failure only: a new one shows itself. The retry is the deploy
     route's POST — the same stored files, no model and no credits. */
  const [dismissedBehind, setDismissedBehind] = useState<string | null>(null);
  const [redeploying, setRedeploying] = useState(false);
  const [redeployError, setRedeployError] = useState<string | null>(null);
  const [deployNonce, setDeployNonce] = useState(0);
  /* The publish in flight or just finished, held here so it outlives the
     panel: closing the panel does not stop it, and the header button keeps
     saying where it is. See PublishPanel. */
  const [publishRun, setPublishRun] = useState<PublishRun | null>(null);
  /* The last deployment attempt failed (the build row's own failure, not this
     deployment's configuration). */
  const [deployFailed, setDeployFailed] = useState(false);
  /* The status request failed while a deploy was building; asking again. */
  const [deployReconnecting, setDeployReconnecting] = useState(false);
  const buildingRef = useRef(false);
  buildingRef.current = building;
  /* Whether the technical panel is open. Closed by default and per failure: a
     log that unfurls itself has taken the place of the summary again. */
  const [showLog, setShowLog] = useState(false);

  /* Reset per project: the previous one's answer is not this one's. Kept
     apart from the check below, which now runs again on every new version of
     the SAME project — and wiping the address there would blank the pane for
     the length of a fetch each time somebody made an edit. */
  useEffect(() => {
    setDeployed(null);
    setLiveIsCurrent(true);
    setLiveViewable(true);
    setLiveBlockedReason(null);
    setBuilding(false);
    setDeployError(null);
    setDeployFailed(false);
    setDeployReconnecting(false);
    setPublishRun(null);
    setDiagnosis(null);
    setShowLog(false);
  }, [project?.id]);

  useEffect(() => {
    const id = project?.id;
    if (!id) return;

    let current = true;

    /* Asked again while it is still compiling.
     *
     * This used to be one fetch. `building` was set from it and never looked at
     * again, so the banner it drives — "Building your app … in a minute or two"
     * — outlived the build that justified it: the deployment finished, the site
     * came up, and the pane kept spinning until somebody switched project or
     * reloaded the page. A progress indicator that cannot notice it is done is
     * worse than none, because it teaches people to ignore it.
     *
     * So it re-asks while, and only while, the answer says a build is in
     * flight. A project that is not deploying asks once and stops — this is not
     * a poll the pane runs in the background; it is the tail of an answer that
     * was incomplete when it arrived.
     *
     * And it gives up. Ten minutes is well past any deployment this builds, so
     * past that the honest thing is to stop claiming a build is running: the
     * banner goes rather than spinning forever on a deployment that died
     * somewhere we cannot see. The address stays either way. */
    const POLL_MS = 8_000;
    const MAX_POLLS = 75;
    let polls = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const check = () => {
      fetch(`/api/projects/${id}/deploy`)
        .then((response) => (response.ok ? response.json() : { available: false }))
        .then((body: {
          available?: boolean;
          ready?: boolean;
          url?: string | null;
          /* Whether that address is serving the newest build. */
          current?: boolean;
          /* True while the newest deployment is still compiling. The address is
             real; the site behind it is not up yet. */
          building?: boolean;
          /* Whether it can be shown in this pane, and why not when it cannot. */
          viewable?: boolean;
          viewableReason?: string | null;
          /* Why the last attempt produced no address. Distinct from `reason`,
             which is about this DEPLOYMENT's configuration rather than about
             this project's last build. */
          failure?: string | null;
          /* The readable form of `failure`, built on the server so the workspace
             and the chat say the same thing about the same failure. */
          diagnosis?: Diagnosis | null;
          /* A failure that did NOT take the site down: the newest build would
             not deploy and an older one is still serving. Separate from
             `failure` on purpose — see the deploy route. The pane keeps framing
             the site that works and says this beside it. */
          behind?: Diagnosis | null;
          reason?: string | null;
        }) => {
          if (!current) return;
          setDeployReconnecting(false);
          setDeployFailed(Boolean(body.failure));
          /* Straight into the pane. This runs when the workspace opens, so a
             project that was deployed an hour ago is showing its app before
             anybody presses anything. */
          if (body.url) setDeployed(body.url);
          setLiveIsCurrent(body.current !== false);
          setBuilding(body.building === true);
          setLiveViewable(body.viewable !== false);
          setLiveBlockedReason(body.viewableReason ?? null);
          /* Carried before anything is pressed. If hosting is not configured, the
             account that can configure it should be able to read that from the
             button rather than from a failed attempt. */
          if (body.available === true && body.ready === false && body.reason) {
            setDeployError(body.reason);
            setDiagnosis(body.diagnosis ?? null);
          } else if (body.failure) {
            /* The last attempt's own diagnosis, from the build row. Read on load
               so somebody returning to a project that did not host still finds
               out why — it used to exist only in the tab where it happened and
               then be gone. */
            setDeployError(body.failure);
            setDiagnosis(body.diagnosis ?? null);
          } else {
            /* Asked again after a new version, so an answer with no failure in
               it clears the previous version's, rather than leaving an old
               error over a build that deployed. */
            setDeployError(null);
            setDiagnosis(null);
          }
          /* Set whatever the two above decided. It is not an error state: the
             address stays, the frame stays, and nothing about the pane changes
             except that one line appears over it. */
          setBehind(body.behind ?? null);

          /* Done, failed, or never started: nothing more to ask. */
          if (body.building !== true) return;

          polls += 1;
          if (polls >= MAX_POLLS) {
            setBuilding(false);
            return;
          }
          timer = setTimeout(check, POLL_MS);
        })
        .catch(() => {
          /* The workspace works without this answer: it only decides what is
             said about a live address, and there is not one. While a deploy
             is building, though, the publish button is following it — so it
             says it is reconnecting and asks again rather than going blank. */
          if (!current || polls >= MAX_POLLS) return;
          if (!buildingRef.current) return;
          setDeployReconnecting(true);
          polls += 1;
          timer = setTimeout(check, POLL_MS);
        });
    };

    check();

    return () => {
      current = false;
      if (timer) clearTimeout(timer);
    };
    /* ── Asked again whenever the project has a new version ──────────────
     *
     * This depended on the id alone, so it was asked once, when the workspace
     * opened. For a published project that answer decides the whole pane: it
     * frames the LIVE site while the live site is current. After an edit the
     * newest build was saved and a redeploy started, and the pane — still
     * holding "current, not building" from when it opened — went on framing the
     * old live page and never noticed the redeploy finish. The preview only
     * appeared to update before a project was published.
     *
     * With the build stamp here, a new version re-asks: the answer is "behind,
     * building", so the pane shows the newest preview straight away, and the
     * poll above follows the redeploy until the live site catches up. */
  }, [project?.id, project?.last_build_at, project?.published_at, deployNonce]);

  async function redeploy() {
    if (!project?.id || redeploying) return;
    setRedeploying(true);
    setRedeployError(null);
    try {
      const response = await fetch(`/api/projects/${project.id}/deploy`, { method: "POST" });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string; message?: string } | null;
        setRedeployError(body?.error ?? body?.message ?? "The deploy could not be started. Try again in a moment.");
      } else {
        setDismissedBehind(null);
      }
    } catch {
      setRedeployError("The deploy could not be started. Check your connection and try again.");
    } finally {
      setRedeploying(false);
      /* Ask again, so the pane follows the new deploy as it builds. */
      setDeployNonce((n) => n + 1);
    }
  }

  /* ── Noticing a new version, whoever made it ─────────────────────────────
   *
   * Everything above reacts to the project row, and the row only moved when
   * THIS tab made the change and was still waiting when it landed. A build
   * that finished after the chat stopped watching, a change from another tab,
   * a stage the orchestrator completed — each was saved, and the pane kept the
   * old version until somebody reloaded the browser.
   *
   * So the open project's row is re-read while the pane is on screen: every
   * ten seconds, and at once when the tab comes back into view. One row, a
   * handful of columns, and refresh() folds it in only when something shown
   * has moved — so an unchanged project re-renders nothing. */
  useEffect(() => {
    const id = project?.id;
    if (!id) return;

    const look = () => {
      if (document.visibilityState === "visible") void refresh(id).catch(() => undefined);
    };
    const every = setInterval(look, 10_000);
    document.addEventListener("visibilitychange", look);
    window.addEventListener("focus", look);

    return () => {
      clearInterval(every);
      document.removeEventListener("visibilitychange", look);
      window.removeEventListener("focus", look);
    };
  }, [project?.id, refresh]);

  const [draft, setDraft] = useState(project?.name ?? "");
  const [confirming, setConfirming] = useState(false);
  /* Bumped by the reload button and used as the frame's key, which is what
     remounts it. Reaching into the frame to call location.reload() is not
     available here: it is another origin, and deliberately sandboxed. */
  const [reloads, setReloads] = useState(0);

  /* ── Reaching the screens a visitor cannot click to ────────────────────
   *
   * An admin area, an account page, a dynamic route: built, and unreachable
   * from the home page. That used to be a bar of chips drawn ON the project,
   * which is our furniture over somebody's own design, and it is gone.
   *
   * So the routes come out of the document instead — the runtime sends them
   * with its boot report — and the control lives here, in the pane's own
   * strip. Ours in our furniture; the page itself left alone.
   *
   * Cleared whenever the document changes, because a route list belongs to the
   * build that reported it. */
  const [routes, setRoutes] = useState<{ pattern: string; href: string }[]>([]);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [route, setRoute] = useState("/");
  /* Download, with the choices this project's kind has; "page as shown" is
     read from this frame, so it is what is on screen. */
  const download = useProjectDownload({ projectId: project?.id, frame: () => frameRef.current });

  /* ── The visual editor ─────────────────────────────────────────────────
   *
   * Edit mode is the preview's: the frame outlines and selects what is
   * clicked (see preview/runtime.ts) and reports it here; a prompt opens
   * beside it and sends the request to the chat. See VisualEditOverlay. */
  const { editMode, setEditMode, picked, setPicked, picks, deselect, selectParent, editText, stopTyping, typing, saveState, reloadAfterSave, applyStyle, removePicked, swapImage, coverBelow, typingText, typeLive, cancelTyping } = usePreviewBridge(frameRef, project?.id, !isDesktop);
  /* "Use this picture here": the pictures attached in the composer, offered
     on any image picked in the preview, and a new one uploaded from the
     editor itself. Either way it is swapped in by hand — no AI, no credits. */
  const composerImages = useComposerImages(project?.id);
  const [uploadingImage, setUploadingImage] = useState(false);
  const putPicture = useCallback(
    (image: { attachmentId: string; thumb: string | null }, fromComposer: boolean) => {
      if (!project?.id || !swapImage(image)) return;
      if (fromComposer) composerImageUsed(project.id, image.attachmentId);
      setPicked(null);
      deselect();
    },
    [project?.id, swapImage, setPicked, deselect],
  );
  const uploadPicture = useCallback(
    async (file: File) => {
      if (!project?.id || !isSupabaseConfigured) return;
      setUploadingImage(true);
      try {
        const { data } = await createSupabaseBrowserClient().auth.getUser();
        if (!data.user) return;
        const [result, thumb] = await Promise.all([uploadAttachment(file, project.id, data.user.id), thumbnailOf(file)]);
        if (result.attachment) putPicture({ attachmentId: result.attachment.id, thumb }, false);
        else if (result.error) window.alert(result.error);
      } finally {
        setUploadingImage(false);
      }
    },
    [project?.id, putPicture],
  );
  useEffect(() => {
    if (reloadAfterSave > 0) setReloads((count) => count + 1);
  }, [reloadAfterSave]);
  const bumpReload = useCallback(() => setReloads((count) => count + 1), []);

  /* A save in the code editor (another tab) lands as a new build; pick it up
     at once rather than on the next refresh. */
  useEffect(() => {
    const id = project?.id;
    if (!id || typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(CODE_CHANNEL);
    channel.onmessage = (event: MessageEvent) => {
      if ((event.data as { projectId?: unknown } | null)?.projectId !== id) return;
      void refresh(id).catch(() => undefined);
      setReloads((count) => count + 1);
    };
    return () => channel.close();
  }, [project?.id, refresh]);

  /* The floating toolbar's other two controls: the width the preview is shown
     at, and full screen for the frame's own box. */
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const frameBoxRef = useRef<HTMLDivElement | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  /* The "where to open the code" choice — see VSCodeDialog. */
  const [codeOpen, setCodeOpen] = useState(false);
  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === frameBoxRef.current && frameBoxRef.current !== null);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  function toggleFullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void frameBoxRef.current?.requestFullscreen?.().catch(() => {});
  }
  /* Editing happens on the project rendered from its source, never on the
     live site, which knows nothing of where its elements were written. */
  const framesLive = !editMode;

  /* What the preview says about itself.
   *
   * report() in the runtime has been posting 'ready', 'error' and 'navigate'
   * since it was written and NOTHING was listening — the messages went into
   * the void. This reads the one that matters: the routes, on boot.
   *
   * Filtered on the shape rather than the origin, because a sandboxed frame
   * has an opaque origin and there is no origin to compare against. It carries
   * no authority either way: the worst a forged message can do is offer a
   * route that does not exist, and clicking it renders the project's own
   * not-found. */
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const data = event.data as
        | { source?: string; state?: string; detail?: { routes?: { pattern: string; href: string }[] } }
        | null;
      if (!data || data.source !== "quickstark-preview") return;
      /* The visible frame's routes, not the hidden one loading the next version. */
      if (event.source !== frameRef.current?.contentWindow) return;
      if (data.state !== "ready") return;
      const offered = Array.isArray(data.detail?.routes) ? data.detail.routes : [];
      setRoutes(
        offered.filter(
          (entry) =>
            entry && typeof entry.pattern === "string" && typeof entry.href === "string",
        ),
      );
    }

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  /* A video project's own editor: the Editor button in the toolbar opens it. */
  const [videoId, setVideoId] = useState<string | null>(null);
  useEffect(() => {
    setVideoId(null);
    if (!project?.id || project.intent !== "video") return;
    let live = true;
    fetch(`/api/video?project=${project.id}`, { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { videos?: { id: string }[] } | null) => {
        if (live) setVideoId(body?.videos?.[0]?.id ?? null);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [project?.id, project?.intent, project?.last_build_at]);

  /* A video's Sound control, from its preview board. Only the four fixed
     sound choices are relayed — words from the frame never reach the chat
     as they are — and only for a video, whose board is this app's own page. */
  useEffect(() => {
    if (!project?.id || project.intent !== "video") return;
    const projectId = project.id;
    function onMessage(event: MessageEvent) {
      const data = event.data as { source?: string; state?: string; detail?: { sound?: unknown; generate?: unknown; wake?: unknown } } | null;
      if (!data || data.source !== "quickstark-preview") return;
      if (event.source !== frameRef.current?.contentWindow) return;
      /* The board's "Open the editor": the preview is sandboxed, so a tab it
         opened itself would be sandboxed too — no sign-in, and the editor
         could not load the video. The workspace opens it instead, in this
         tab: a new tab opened from a message is not a tap, and a phone's
         browser blocks it as a pop-up — the link did nothing on mobile. */
      if (data.state === "open-editor") {
        const path = (data.detail as { path?: unknown } | undefined)?.path;
        if (typeof path === "string" && /^\/dashboard\/video\/[0-9a-f-]{36}\/edit$/i.test(path)) router.push(path);
        return;
      }
      if (data.state !== "ask") return;
      /* The board's Wake GPU: starts the self-hosted GPU box, which sleeps when idle. */
      if (data.detail?.wake === true) {
        void fetch("/api/gpu/wake", { method: "POST" }).catch(() => {});
        return;
      }
      /* The board's Generate button: a fixed message, which renders the plan as it is. */
      if (data.detail?.generate === true) {
        askChat({ projectId, texts: ["Generate it"] });
        return;
      }
      if (isSound(data.detail?.sound)) askChat({ projectId, texts: [SOUND_COMMANDS[data.detail.sound]] });
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [project?.id, project?.intent, router]);

  useEffect(() => setDraft(project?.name ?? ""), [project?.name]);

  /* These come from the build orchestrator by way of the projects row, so they
     are checked before they reach an href or an iframe src — see
     src/lib/safe-url.ts. Null means "do not render a link", never "render a
     broken one". */
  /* Derived from the project, not read from preview_url.
   *
   * The stored column is written when a build finishes, so it lags: a project
   * that had an address reserved after its last build still held the old long
   * form, and the panel showed it. Deriving means the address shown is always
   * the address the project has now — and it upgrades from /preview/<id> to
   * /<slug>/preview the moment a slug exists, with no rebuild and no backfill.
   *
   * safeHttpUrl still guards the result: it is built from SITE_URL, but a
   * misconfigured environment should not put a broken href on the page. */
  /* ── The live address, and when a customer is allowed to see it ─────────
   *
   * Only after an actual publish. A deployment can exist without one — the
   * workspace's own "run this project" control creates one, and so did every
   * build back when a build deployed itself — and showing that address before
   * anybody pressed Publish offers a public URL for something the customer has
   * not agreed to make public. It also makes Publish look like it did nothing,
   * because the address was already there.
   *
   * So before publishing, the only address on offer is the QuickStark preview,
   * which is private to its owner and is what a preview should be. The Vercel
   * domain appears when the project is published and not one moment sooner.
   *
   * `deployed` is kept as it was because the FRAME still uses it: a published
   * project shows its real compiled site, and the checks around it — current,
   * viewable — are about that. This is the narrower question of what address is
   * put in front of a person. */
  const publishedLive = project && isPublished(project) ? deployed : null;
  /* What Share hands out for a published project. A published PAGE has no
     deployment — this app serves it — so `deployed` is null for it and Share
     fell back to the private preview link. Its address is its slug's, which
     follows a rename. Kept apart from publishedLive, which also decides what
     the frame shows: a page's unpublished edits belong in the preview. */
  const publicLink = project && isPublished(project) ? deployed ?? (project.slug ? publishedUrl(project.slug) : null) : null;

  /* The live frame keeps allow-same-origin only for an address that is
     provably another origin — see lib/preview/safe-frame. */
  const liveSandbox = useMemo(() => {
    if (!publishedLive || typeof window === "undefined") return "allow-scripts allow-forms allow-popups allow-downloads";
    if (isSafeExternalOrigin(publishedLive, window.location.origin)) {
      return "allow-scripts allow-forms allow-popups allow-downloads allow-same-origin";
    }
    console.warn("[preview] live address is not a separate origin; dropping allow-same-origin:", publishedLive);
    return "allow-scripts allow-forms allow-popups allow-downloads";
  }, [publishedLive]);

  const previewUrl = safeHttpUrl(project ? projectPreviewUrl(project) : null);
  const repoUrl = safeHttpUrl(project?.repo_url);

  /* The page is fetched here and handed to the frame as srcdoc, rather than
     pointed at with src.
     A build's page is private: /preview/<id> reads it under the caller's own
     session so RLS answers for it. But the frame is sandboxed without
     allow-same-origin — it has to be, because the page runs scripts a prompt
     asked for — and a frame in an opaque origin is a fragile place to depend on
     a cookie reaching. Fetching from the panel is an ordinary same-origin
     request that certainly carries the session, and srcdoc keeps the result
     opaque exactly as before.

     By path rather than by the stored address: preview_url is absolute and
     points at the canonical site, which is not necessarily the host this is
     being browsed on — a preview deployment would fetch cross-origin and get
     nothing. The link below still uses the stored address, because opening it
     in a tab is a real navigation and should land on the real site. */
  const previewPath = project?.id ? `/preview/${project.id}` : null;

  /* When the page behind that path last changed. Watched rather than the path
     itself, which is the same string for every build this project ever has. */
  const lastBuiltAt = project?.last_build_at ?? null;
  const [pageHtml, setPageHtml] = useState<string | null>(null);
  const pageHtmlRef = useRef<string | null>(null);
  pageHtmlRef.current = pageHtml;

  /* A route list belongs to the document that reported it. */
  useEffect(() => {
    setRoutes([]);
    setRoute("/");
  }, [pageHtml]);

  /* Signed in to the previewed app across reloads of the frame: the session
     it reported is written back in ahead of its scripts. Read when the page
     changes, not on every report, so a sign-in does not reload the frame it
     happened in. See lib/builder/preview/auth-seed.ts. */
  const framedHtml = useMemo(() => {
    if (pageHtml === null || !project?.id) return pageHtml;
    let store: Storage | null = null;
    try {
      store = window.sessionStorage;
    } catch {
      store = null;
    }
    return withAuthSeed(pageHtml, store, project.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageHtml, reloads]);



  /* ── The previous version stays until the next one is ready ──────────
   *
   * A build writes files one after another, and a version caught halfway —
   * a component declared twice, an import not written yet — fails to render.
   * Framing it replaced a working preview with "This screen could not be
   * rendered" for the length of the build. So a new version is loaded in a
   * hidden frame first, and swapped in only when it reports 'ready'. One that
   * reports 'error' is held back and the working one stays, with a quiet line
   * saying so. A document that reports nothing is swapped in after a while
   * rather than never. */
  const [shownHtml, setShownHtml] = useState<string | null>(null);
  const [heldBack, setHeldBack] = useState<string | null>(null);
  const [showHeldBack, setShowHeldBack] = useState(false);
  const stagingRef = useRef<HTMLIFrameElement | null>(null);
  const framedRef = useRef<string | null>(null);
  framedRef.current = framedHtml;
  const staging = framedHtml !== null && shownHtml !== null && framedHtml !== shownHtml;

  /* Held still while words are being typed into it; see useHeldWhileTyping. */
  const heldHtml = useHeldWhileTyping((shownHtml ?? framedHtml) ?? "", typing, saveState, bumpReload);

  useEffect(() => {
    setShownHtml(null);
    setHeldBack(null);
  }, [project?.id]);

  useEffect(() => {
    /* Nothing shown yet: the first version goes straight in, whatever it is. */
    if (framedHtml !== null && shownHtml === null) setShownHtml(framedHtml);
  }, [framedHtml, shownHtml]);

  useEffect(() => {
    if (!staging) return;
    const target = framedHtml;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== stagingRef.current?.contentWindow) return;
      const data = event.data as { source?: string; state?: string; detail?: unknown } | null;
      if (!data || data.source !== "quickstark-preview") return;
      if (data.state === "ready" && framedRef.current === target) {
        setShownHtml(target);
        setHeldBack(null);
      } else if (data.state === "error") {
        setHeldBack(String(data.detail ?? "It failed to render."));
      }
    };
    window.addEventListener("message", onMessage);
    /* Silence is not an error: swap it in. */
    const timer = window.setTimeout(() => {
      if (framedRef.current === target) setShownHtml((shown) => (heldBackRef.current ? shown : target));
    }, 12_000);
    return () => {
      window.removeEventListener("message", onMessage);
      window.clearTimeout(timer);
    };
  }, [staging, framedHtml]);
  const heldBackRef = useRef<string | null>(null);
  heldBackRef.current = heldBack;

  const [pageFailed, setPageFailed] = useState(false);
  /* Whether what came back is a receipt rather than a page.
   *
   * A Next.js project stores its .tsx in project_files and a SUMMARY of itself
   * in the html column. This pane fetched that column and framed whatever it
   * got — so a customer who asked for a real-estate platform was shown a
   * document headed "A web app built as a Next.js project — 19 files", listing
   * routes and file counts, with their actual application nowhere on screen.
   * That is a receipt for the work, not the work, and it is not what a preview
   * pane is for.
   *
   * WHAT CHANGED UNDER THIS. The reason the receipt existed — that nothing here
   * runs `next build`, so a tree of source cannot be shown to anybody — is no
   * longer true. /preview/[projectId] compiles the tree in the browser and
   * serves the running application instead (see lib/builder/preview), so for
   * almost every project this flag is now false and the frame holds the real
   * thing.
   *
   * It is kept because the fallback is kept: a tree this renderer cannot route
   * still falls through to the summary on the server, and framing a receipt
   * would be as wrong then as it was before. So this stays as the guard for
   * that case — rarer now, and no longer the ordinary path. See
   * isProjectSummary. */
  const [isReceipt, setIsReceipt] = useState(false);

  useEffect(() => {
    if (!previewUrl || !previewPath) {
      setPageHtml(null);
      setPageFailed(false);
      setIsReceipt(false);
      return;
    }

    let cancelled = false;
    /* The page on screen stays while the next one is fetched: blanking it
       here flashed "Loading the page…" on every build. A failed fetch keeps
       it too — a page that could not be re-read is not a page that is gone. */
    setPageFailed(false);

    void fetch(previewPath, { cache: "no-store" })
      .then((response) => (response.ok ? response.text() : null))
      .then((html) => {
        if (cancelled) return;
        if (html === null) {
          if (pageHtmlRef.current === null) setPageFailed(true);
          return;
        }
        setPageHtml(html);
        setPageFailed(false);
        setIsReceipt(isProjectSummary(html));
      })
      .catch(() => {
        if (!cancelled && pageHtmlRef.current === null) setPageFailed(true);
      });

    return () => {
      cancelled = true;
    };
    /* `reloads` is a dependency on purpose: the refresh button rebuilds the
       page rather than only remounting a frame around the same copy.

       `lastBuiltAt` is here for the reason that matters more. A rebuild of the
       same project produces the SAME preview_url and the same path — the id
       never changes — so neither of those moves when a new page lands, and this
       frame went on showing the previous version until somebody reloaded the
       browser. The build stamp is the only thing in the row that says "this is
       a different page now", which makes it the only honest dependency for
       "fetch it again". */
  }, [previewUrl, previewPath, reloads, lastBuiltAt]);

  useEffect(() => {
    if (!publishRequest) return;
    /* The preview half, with the publish panel open — the same one the header
       button opens, rather than a second flow that would have to say the same
       things about cost and readiness. */
    setView("preview");
    setPublishOpen(true);
  }, [publishRequest]);

  useEffect(() => {
    if (!request) return;
    setView("manage");
    setSection(request.section);
    setIntegrationsCategory(request.category);
  }, [request]);

  /* The outside-press handler that used to live here is gone, and its absence
     is the fix rather than a simplification.
   *
     It was written when the publish card was an absolutely-positioned child of
     publishRef, so "not inside publishRef" meant "outside the menu". The card
     is portalled into the body now — see AnchoredPanel — which makes every
     press inside it, the Publish button included, read as outside. The panel
     unmounted on mousedown, mouseup landed on nothing, and no click was ever
     born: the button was dead, silently, with no error to report because
     nothing had run. Popover passes onClose down to AnchoredPanel, whose own
     handler excludes both the card and the control it hangs off. */

  /* A phone puts Manage over the whole screen, so the page behind it must not
     scroll with it — the same lock the drawer takes. */
  useEffect(() => {
    if (isDesktop || view !== "manage") return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [isDesktop, view]);

  /* What Share hands out: the public address once the app is published, and
     until then the preview's address — which opens only for its owner, so the
     panel says so rather than offering a link that would show a stranger a
     sign-in page. */
  const shareLink = publicLink ?? previewUrl ?? (project ? `${SITE_URL}/dashboard/project/${project.id}` : null);

  async function share() {
    if (!project) return;
    const url = shareLink ?? `${SITE_URL}/dashboard/project/${project.id}`;
    try {
      await navigator.clipboard.writeText(url);
      setShared(true);
      window.setTimeout(() => setShared(false), 2000);
    } catch {
      // Clipboard permission can be refused; leave the label alone rather than
      // claiming a copy that did not happen.
    }
  }

  const shareTargets = shareLink
    ? [
        { label: "Share on X", icon: XLogo, href: `https://twitter.com/intent/tweet?url=${encodeURIComponent(shareLink)}` },
        { label: "Share on Facebook", icon: FacebookLogo, href: `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareLink)}` },
        { label: "Share on LinkedIn", icon: LinkedInLogo, href: `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(shareLink)}` },
      ]
    : [];

  /* The Share panel: a picture of the app, its link with a copy button, the
     three places people post links, and the way to a permanent public address.
     Social sharing only once the app is published — before that the link opens
     for nobody but its owner, so posting it would be posting a sign-in page. */
  const shareBody = (
    <div className="space-y-3">
      {isDesktop && (
        <div className="flex items-center justify-between">
          <p className="text-[15px] font-semibold tracking-tight text-ink">
            {publicLink ? "Share app" : "Share Preview"}
          </p>
          <button
            onClick={() => setShareOpen(false)}
            aria-label="Close"
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-layer/[0.06] hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {project && (
        <PageThumbnail
          projectId={project.id}
          hasPage={Boolean(previewUrl)}
          name={project.name}
          stamp={project.last_build_at}
          className="h-[156px] w-full rounded-xl ring-1 ring-line/[0.08]"
        />
      )}

      <div className="flex items-center gap-2 rounded-xl border border-line/[0.10] bg-sunken/60 p-1.5 pl-3">
        <span className="min-w-0 flex-1 truncate text-[13px] text-soft">{shareLink ?? "No link yet"}</span>
        <button
          onClick={share}
          disabled={!shareLink}
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-solid/[0.92] px-3 text-[13px] font-medium text-onSolid transition-colors hover:bg-solid disabled:opacity-40"
        >
          {shared ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
          {shared ? "Copied" : "Copy link"}
        </button>
      </div>

      <div className="grid grid-cols-3 gap-2">
        {(shareTargets.length ? shareTargets : [
          { label: "Share on X", icon: XLogo, href: "" },
          { label: "Share on Facebook", icon: FacebookLogo, href: "" },
          { label: "Share on LinkedIn", icon: LinkedInLogo, href: "" },
        ]).map(({ label, icon: Icon, href }) =>
          publicLink && href ? (
            <a
              key={label}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={label}
              title={label}
              className="flex h-9 items-center justify-center rounded-lg bg-layer/[0.06] text-soft transition-colors hover:bg-layer/[0.10] hover:text-ink"
            >
              <Icon className="h-4 w-4" />
            </a>
          ) : (
            <button
              key={label}
              disabled
              aria-label={label}
              title="Publish first so anyone can open the link"
              className="flex h-9 items-center justify-center rounded-lg bg-layer/[0.06] text-soft opacity-50"
            >
              <Icon className="h-4 w-4" />
            </button>
          ),
        )}
      </div>

      <button
        onClick={() => {
          setShareOpen(false);
          setPublishOpen(true);
        }}
        className="flex h-10 w-full items-center justify-center rounded-lg bg-layer/[0.06] text-[13.5px] font-medium text-ink transition-colors hover:bg-layer/[0.10]"
      >
        {publishedLive ? "Publish an update" : "Publish your app"}
      </button>

      {!publishedLive && (
        <div className="flex gap-2.5 rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-2.5 text-[12.5px] leading-relaxed text-amber-200/90">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          <p>
            This preview link only opens for you while you're signed in.{" "}
            <button
              onClick={() => {
                setShareOpen(false);
                setPublishOpen(true);
              }}
              className="underline underline-offset-2 hover:text-amber-100"
            >
              Publish your app
            </button>{" "}
            to get a link anyone can open.
          </p>
        </div>
      )}
    </div>
  );

  /* The desktop bar's tiles: 32px, a hairline outline, no fill until hovered.
     `tab` is the same tile that fills in when it is the view on screen. */
  const tile =
    "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line/[0.10] text-soft transition-colors hover:bg-layer/[0.06] hover:text-ink active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40";
  const labelled =
    "flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-line/[0.10] px-2.5 text-[13px] font-medium text-soft transition-colors hover:bg-layer/[0.06] hover:text-ink active:scale-[0.98]";
  const tab = (active: boolean) =>
    `flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium transition-colors active:scale-[0.98] ${
      active
        ? "border border-transparent bg-layer/[0.10] text-ink"
        : "border border-line/[0.10] text-soft hover:bg-layer/[0.06] hover:text-ink"
    }`;

  /* The material of the four controls in the phone Manage screen's header.
     Squarer and quieter than `glass` above: that one sits over the workspace's
     blue and has to hold its own against it, while these sit on a flat panel
     over the whole screen. 32px, which is what lets four of them and a title
     share a 390px line; disabled reads as dimmed rather than as missing, the
     way the desktop row's dead controls do. */
  const manageAction =
    "flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-line/[0.06] bg-layer/[0.04] text-ink/70 transition-all hover:bg-layer/[0.08] hover:text-ink disabled:pointer-events-none disabled:opacity-40";

  /* Glass over the blue, the material every control in the phone header is made
     of: a translucent fill, a hairline rim, one pixel of light along the top. */
  const glass =
    "flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full border border-line/[0.14] bg-layer/[0.08] text-ink shadow-[inset_0_1px_0_rgba(255,255,255,0.16)] transition-colors active:scale-[0.98]";

  const sections: { id: ManageSection; label: string; icon: typeof Blocks }[] = [
    { id: "settings", label: "App settings", icon: SlidersHorizontal },
    /* Between the app's own settings and the services it can be wired to,
       which is where it belongs: the database is not an integration to go
       shopping for, it is the one every generated app already has. */
    { id: "database", label: "Database", icon: Database },
    { id: "integrations", label: "Integrations", icon: Blocks },
    { id: "payments", label: "Payments", icon: CreditCard },
  ];

  /* The publish flow, which is a real one now: it calls /api/publish, reports
     what came back, and only says an app is live when the server said so. See
     PublishPanel — the button used to be disabled with a note promising it
     would work once a build finished. */
  /* ── Whether this app is live, and where ───────────────────────────────
   *
   * Both headers below showed the same "Publish" button whether a project had
   * been live for a month or had never been deployed, and the address was two
   * clicks away inside a popover. So the one thing somebody wants after
   * publishing — to look at the thing they published — was the one thing the
   * button did not offer.
   *
   * Read from the project row rather than from publish state held in the panel:
   * the panel is unmounted until its popover opens, so a header that waited for
   * it would show "Publish" on a live app until somebody clicked to find out.
   *
   * isPublished rather than the status, deliberately. Every build overwrites
   * status, so a published app that has since been edited reads as unpublished
   * while its site is still up — see lib/project-status.ts. */
  const liveSlug = project && isPublished(project) ? project.slug : null;

  /* ── What the Publish button says ──────────────────────────────────────
   *
   * Five states, from what is already known here: never published, live and
   * up to date, live with changes the site does not have, deploying, and a
   * last deploy that failed. A Web App (one with a deployment) is behind when
   * its deployment is not serving the newest build; a Website when it was
   * built again after it was published. */
  const changesPending = Boolean(liveSlug) &&
    (deployed
      ? !liveIsCurrent
      : Boolean(project?.last_build_at && project?.published_at && new Date(project.last_build_at) > new Date(project.published_at)));
  const publishState: "never" | "live" | "pending" | "deploying" | "failed" =
    publishRun?.phase === "running" || building || redeploying
      ? "deploying"
      : publishRun?.phase === "failed" || deployFailed || behind
        ? "failed"
        : liveSlug
          ? changesPending
            ? "pending"
            : "live"
          : "never";

  /* A finished run has been seen once the panel closes: next time it opens on
     its normal view. One still running carries on. */
  const closePublish = () => {
    setPublishOpen(false);
    if (publishRun && publishRun.phase !== "running") setPublishRun(null);
  };

  const publishBody = (
    <PublishPanel
      projectId={project?.id ?? null}
      hasBuild={Boolean(project?.last_build_at)}
      buildStamp={project?.last_build_at ?? null}
      slug={project?.slug ?? null}
      publishedAt={project?.published_at ?? null}
      pending={changesPending}
      run={publishRun}
      setRun={setPublishRun}
      deploy={{
        building,
        reconnecting: deployReconnecting,
        failure: deployFailed ? diagnosis : null,
        failureText: deployFailed ? deployError : null,
        behind,
      }}
      onPublished={() => {
        if (project?.id) void refresh(project.id).catch(() => undefined);
        setDeployNonce((n) => n + 1);
      }}
      onRetry={() => void redeploy()}
      retrying={redeploying}
      retryError={redeployError}
      onUnpublished={() => {
        if (project?.id) void refresh(project.id).catch(() => undefined);
      }}
      onOpenDatabase={() => {
        setPublishOpen(false);
        setView("manage");
        setSection("database");
      }}
      onAsk={(texts) => {
        if (!project?.id) return;
        setPublishOpen(false);
        askChat({ projectId: project.id, texts });
      }}
      priceNote={
        project && isPublished(project)
          ? `Redeploying costs ${formatCredits(creditCostOf("publish", { alreadyPublished: true }))} credit.`
          : `Going live costs ${formatCredits(creditCostOf("publish"))} credits, then ${formatCredits(
              creditCostOf("publish", { alreadyPublished: true }),
            )} per deploy after that.`
      }
    />
  );

  /* Once a build has somewhere to look, this is where it is looked at. The
     frame is sandboxed: what it loads is generated from someone's prompt, and
     it is served from another origin, so it gets scripts and forms and nothing
     else — no same-origin access to the dashboard around it.

     Until then the panel says there is nothing rather than showing an empty
     frame that reads as a build that rendered blank. */
  const preview = (
    <div className="min-h-0 flex-1 overflow-y-auto p-3">
      {previewUrl ? (
        <div className="flex h-full min-h-[280px] gap-3">
        <div
          ref={frameBoxRef}
          className="relative flex min-h-[280px] min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-line/[0.07] bg-layer/[0.02]"
        >
          {/* Nothing is written across the top of the frame. What used to sit
              here was a private preview URL — nothing to click, nothing to do
              with it, and on every screenshot and screen-share of somebody's
              own build; the project's name in its place said no more, in a
              panel that is already inside that project. The browser shows an
              address when the preview is opened in a tab, which is where an
              address belongs.

              So the strip exists only for the two controls a phone has no
              header room for. From md up the header above carries both and the
              whole strip stands down rather than reserving nine pixels of
              border for nothing. */}
          <div className="flex h-9 shrink-0 items-center justify-end gap-2 border-b border-line/[0.06] px-2.5 md:hidden">
            <button
              onClick={() => setEditMode((on) => !on)}
              aria-pressed={editMode}
              aria-label={editMode ? "Stop editing" : "Edit"}
              className={`mr-auto flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[12.5px] font-medium transition-colors ${
                editMode ? "bg-[#2563eb] text-white hover:bg-[#1d4ed8]" : "text-ink hover:bg-layer/[0.06]"
              }`}
            >
              <MousePointerClick className="h-3.5 w-3.5" />
              Edit
            </button>
            {project?.id ? (
              <VersionControls
                projectId={project.id}
                lastBuildAt={project.last_build_at ?? null}
                buttonClassName="shrink-0 rounded-md p-1 text-ink transition-colors hover:bg-layer/[0.06] disabled:opacity-40"
                iconClassName="h-3.5 w-3.5"
              />
            ) : null}
            <button
              onClick={() => setReloads((count) => count + 1)}
              aria-label="Reload the preview"
              className="shrink-0 rounded-md p-1 text-ink transition-colors hover:bg-layer/[0.06]"
            >
              <RotateCw className="h-3.5 w-3.5" />
            </button>
          </div>
          {/* ── Why it is not hosted, where somebody will read it ───────────
           *
           * This diagnosis existed and lived in a `title` attribute on the Run
           * app button — which is to say it was a tooltip on a control that
           * says "Couldn't host", requiring somebody to hover a button they
           * have already been told did not work, on a device that may not have
           * a pointer at all. The comment beside that tooltip says a failure
           * living only in a tooltip is a failure most people never read. It
           * was right, and it was describing itself.
           *
           * What it is hiding is worth reading: Deployment Protection with the
           * setting to turn off, a type error with the file and line, or the
           * tail of the build log. Shown, not hovered.
           *
           * Above the pane rather than instead of it: the summary underneath is
           * still the honest account of what was built, and replacing it with
           * an error would take away the one thing that did work. */}
          {deployError && !deployed ? (
            <div className="shrink-0 border-b border-line/[0.06] bg-layer/[0.03] px-3 py-2.5">
              <p className="text-[12px] font-medium text-ink">
                {diagnosis?.headline ?? "Deployment needs attention"}
              </p>
              {/* ── What happened, not what was printed ───────────────────
               *
               * This used to be the build log, verbatim, in the pane: thirty
               * lines beginning "Running build in Washington, D.C." and ending
               * in a type error, shown to somebody who typed a sentence about
               * a bakery. They cannot act on it and cannot tell whether their
               * project is broken or this platform is.
               *
               * So it is the diagnosis now, and the log is behind the
               * disclosure below — kept in full, filed where a log belongs.
               * When the server could not make sense of the failure it says
               * so rather than guessing, and the raw text is still one click
               * away. See lib/publish/diagnosis.ts. */}
              <p className="mt-1 break-words text-[12px] leading-relaxed text-muted">
                {diagnosis?.summary ?? deployError.replace(/\n\nFull build log: https?:\/\/\S+/, "")}
              </p>
              {diagnosis?.next ? (
                <p className="mt-1 break-words text-[12px] leading-relaxed text-muted">{diagnosis.next}</p>
              ) : null}
              {/* The file it is about, when the build named one. Worth its own
                  line: it is the one piece of the log a person can match
                  against something they asked for. */}
              {diagnosis?.file ? (
                <p className="mt-1 font-mono text-[11px] leading-relaxed text-muted/80">{diagnosis.file}</p>
              ) : null}

              {/* ── The project is still here ─────────────────────────────
               *
               * Said explicitly, because the failure is the loudest thing on
               * the screen and somebody reading it has every reason to assume
               * their work is gone. It is not: the pane below this is
               * rendering their project from its own source, and has been the
               * whole time. A deployment is a copy of the project going to a
               * public address, and a copy that did not arrive leaves the
               * original exactly where it was. */}
              <p className="mt-1.5 text-[12px] leading-relaxed text-muted">
                Your project is unaffected — what you see below is still it.
              </p>

              <div className="mt-2 flex flex-wrap items-center gap-2">
                {/* Offered only where pressing it would do something. A button
                    that says it can fix this and then cannot is worse than no
                    button, so the server decides — see Diagnosis.automatic. */}
                {/* Offered only where pressing it would do something, and it
                    opens PUBLISH rather than deploying by itself: the repair
                    happens on the way out of a publish, so retrying one is how
                    this class of failure is actually fixed. A second deploying
                    control here would be a public address without a publish. */}
                {diagnosis?.automatic ? (
                  <button
                    type="button"
                    onClick={() => setPublishOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-line/[0.10] bg-layer/[0.06] px-2 py-1 text-[12px] font-medium text-ink transition-colors hover:bg-layer/[0.10]"
                  >
                    Fix and publish again
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => setShowLog((open) => !open)}
                  className="rounded-md px-1.5 py-1 text-[12px] font-medium text-muted underline underline-offset-2 transition-colors hover:bg-layer/[0.06] hover:text-ink"
                  aria-expanded={showLog}
                >
                  {showLog ? "Hide technical details" : "View technical details"}
                </button>
                {/* Vercel's own page for the deployment, when the reason
                    carried one. A tail is not always where the cause is, and
                    this is the whole log. */}
                {(() => {
                  const log = deployError.match(/https?:\/\/vercel\.com\/\S+/)?.[0];
                  return log ? (
                    <a
                      href={log}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[12px] font-medium text-muted underline underline-offset-2 transition-colors hover:bg-layer/[0.06] hover:text-ink"
                    >
                      Full build log
                      <ExternalLink className="h-3 w-3 shrink-0" />
                    </a>
                  ) : null;
                })()}
              </div>

              {showLog ? (
                <pre className="mt-2 max-h-48 overflow-auto rounded-md border border-line/[0.08] bg-layer/[0.05] p-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words text-muted">
                  {diagnosis?.detail ?? deployError}
                </pre>
              ) : null}
            </div>
          ) : null}

          {/* ── The live site is behind this preview ──────────────────────
           *
           * Shown when the project is deployed and the newest build is not the
           * one that was deployed, which is the ordinary state of an edited
           * project now that an edit no longer publishes itself.
           *
           * The frame below is showing the NEWEST source, which is the true
           * state of the project and the right thing to show. But the customer
           * also has a site up at an address they have given people, and that
           * site is now older than what they are looking at. Leaving that
           * unsaid would be its own quiet lie — they would reasonably assume
           * the thing on screen is what visitors get. So both facts are on
           * screen: this is your project, that is your site, and Publish is
           * what closes the gap. */}
          {/* ── The live site is up, and cannot be shown here ─────────────
           *
           * The one that reads as a broken product when it is not. The address
           * opens cleanly in a tab and refuses to be framed, so the pane used
           * to hold a blank white rectangle with nothing anywhere saying why —
           * and the customer's reasonable conclusion was that the app this
           * platform built them is broken. It is not: it is running, and the
           * browser is declining to display somebody else's page inside ours.
           *
           * The frame below now shows the project rendered from its own source
           * instead, so there is something real to look at either way. This
           * says what happened and gives them the link, because opening it in
           * a tab is the one thing that definitely works. */}
          {publishedLive && !building && !liveViewable ? (
            <div className="shrink-0 border-b border-line/[0.06] bg-layer/[0.03] px-3 py-2.5">
              <p className="text-[12px] font-medium text-ink">Your site is live, but cannot be shown here</p>
              <p className="mt-1 break-words text-[12px] leading-relaxed text-muted">
                {liveBlockedReason ??
                  "The site refuses to be displayed inside another page, which is a setting on the host rather than a problem with your project."}
              </p>
              <p className="mt-1 text-[12px] leading-relaxed text-muted">
                It opens normally in its own tab, and the preview below is your project rendered
                from its own files.
              </p>
              <a
                href={publishedLive}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-1.5 inline-flex items-center gap-1 rounded-md text-[12px] font-medium text-ink underline underline-offset-2 transition-colors hover:bg-layer/[0.06]"
              >
                Open it in a tab
                <ExternalLink className="h-3 w-3 shrink-0" />
              </a>
            </div>
          ) : null}

          {/* ── The newest build would not deploy, and the site is still up ──
           *
           * Deliberately NOT an error state. The address is unchanged, the
           * frame below goes on showing the site that works, and this is a
           * line over the top of it — because the thing that is wrong is not
           * the site, it is that somebody's last change is not on it, and
           * replacing a working preview with a red panel would be reporting
           * the opposite.
           *
           * Amber rather than red for the same reason. See the deploy route's
           * `behind`, which is what decides that this is the current build's
           * failure rather than an old one nobody needs reminding of. */}
          {behind && !building && dismissedBehind !== behind.summary ? (
            <div className="relative shrink-0 border-b border-amber-500/20 bg-amber-500/[0.06] px-3 py-2.5 pr-10">
              <button
                type="button"
                onClick={() => setDismissedBehind(behind.summary)}
                aria-label="Dismiss"
                className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-md text-amber-200/70 transition-colors hover:bg-amber-500/10 hover:text-amber-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
              <p className="text-[12px] font-medium text-amber-200">
                Your last change didn&apos;t reach the live site
              </p>
              <p className="mt-1 text-[12px] leading-relaxed text-amber-200/80">
                {behind.summary}
              </p>
              {behind.next ? (
                <p className="mt-1 text-[12px] leading-relaxed text-amber-200/70">{behind.next}</p>
              ) : null}
              <p className="mt-1.5 text-[12px] leading-relaxed text-muted">
                The site below is still running, on the last version that deployed. Nothing your
                visitors see has changed.
              </p>
              <button
                type="button"
                onClick={() => void redeploy()}
                disabled={redeploying}
                className="mt-2 inline-flex h-8 items-center rounded-md bg-amber-500/15 px-3 text-[12px] font-medium text-amber-100 transition-colors hover:bg-amber-500/25 disabled:opacity-60"
              >
                {redeploying ? "Starting the deploy…" : "Deploy again — no credits"}
              </button>
              {redeployError ? (
                <p className="mt-1.5 text-[12px] leading-relaxed text-amber-200">{redeployError}</p>
              ) : null}
            </div>
          ) : null}

          {/* Edits stay here until they are published; said for as long as
              the live site differs from this preview. */}
          {publishable && changesPending && publishState !== "deploying" ? (
            <div className="flex shrink-0 items-center gap-2 border-b border-line/[0.06] bg-layer/[0.03] px-3 py-1.5 text-[11.5px] text-muted">
              <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />
              <span className="min-w-0 flex-1">Preview: changes not live yet</span>
              <button onClick={() => setPublishOpen(true)} className="shrink-0 font-medium text-ink underline underline-offset-2">
                Publish changes
              </button>
            </div>
          ) : null}

          {publishedLive && !building && !liveIsCurrent && showBehindNote ? (
            <div className="relative shrink-0 border-b border-line/[0.06] bg-layer/[0.03] px-3 py-2.5 pr-10">
              <button
                type="button"
                onClick={() => setBehindNoteFor(behindNoteKey)}
                aria-label="Dismiss"
                title="Dismiss"
                className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-layer/[0.06] hover:text-ink"
              >
                <X className="h-3.5 w-3.5" />
              </button>
              <p className="text-[12px] font-medium text-ink">Your live site is behind this preview</p>
              <p className="mt-1 text-[12px] leading-relaxed text-muted">
                You are looking at the newest version of your project. The site at the address
                below is still serving the last version you published.
              </p>
              <a
                href={publishedLive}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-1.5 inline-flex items-center gap-1 rounded-md text-[12px] font-medium text-ink underline underline-offset-2 transition-colors hover:bg-layer/[0.06]"
              >
                {publishedLive.replace(/^https?:\/\//, "")}
                <ExternalLink className="h-3 w-3 shrink-0" />
              </a>
            </div>
          ) : null}

          {/* The address, while the site behind it is still being built.
           *
           * This is the half that was missing. Deploy handed back a real
           * address and the only thing the panel did with it was point the
           * frame at a site that did not exist yet — so the one moment
           * somebody wants to copy their link is the moment the pane went
           * blank and gave them nothing to copy.
           *
           * The domain, not the deployment. Vercel gives a build two hosts:
           * the per-build one carrying a hash, which its team settings put
           * behind a login, and the project's own alias, which is public. The
           * second is what arrives here — see stableHost — and it is the one
           * worth putting in front of somebody.
           *
           * AND ONLY ONCE IT IS PUBLISHED. This read `deployed`, which is the
           * raw deployment and exists long before anybody agrees to be public:
           * the workspace's own run control makes one, and a build used to make
           * one by itself. So a customer who had published nothing was handed
           * quickstark-app-2.quickstark.tech — a live address on the wildcard
           * domain, for a project they had not decided to show anyone — and
           * pressing Publish then appeared to do nothing, because the address
           * was already sitting there.
           *
           * The rule is written out at `publishedLive` above and this was the
           * one place that went around it. Published: the public domain, which
           * is what Publish is for and what a custom domain is bought on top
           * of. Not published: the QuickStark preview, private to its owner,
           * which is the only address they have actually asked for. */}
          {building ? (
            <div className="shrink-0 border-b border-line/[0.06] bg-layer/[0.03] px-3 py-2.5">
              <p className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
                <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                Building your app
              </p>
              <p className="mt-1 text-[12px] leading-relaxed text-muted">
                {publishedLive
                  ? "It will answer at the address below in a minute or two. Until then this pane keeps showing what you already had."
                  : "Until it finishes, this pane keeps showing what you already had. Publish it when you want an address anyone can open."}
              </p>
              {(publishedLive ?? previewUrl) ? (
                <a
                  href={(publishedLive ?? previewUrl) as string}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-1.5 inline-flex items-center gap-1 break-all text-[12px] font-medium text-emerald-300 underline underline-offset-2"
                >
                  {((publishedLive ?? previewUrl) as string).replace(/^https?:\/\//, "")}
                  <ExternalLink className="h-3 w-3 shrink-0" />
                </a>
              ) : null}
            </div>
          ) : null}

          {/* The running app wins over the receipt.
           *
           * A project build's stored page is a written summary of its files —
           * honest, and not the app. Once the project has been built and hosted
           * there is a real address, and showing the summary beside it would be
           * describing something the visitor could simply be looking at.
           *
           * `src` rather than `srcDoc`: this is a real site on its own origin,
           * which is a stronger boundary than the opaque one srcDoc gets, and
           * the app needs its own origin anyway to hold a Supabase session. */}
          {publishedLive && !building && liveIsCurrent && liveViewable && framesLive ? (
            <iframe
              /* The build stamp as well: a live frame that stays mounted
                 across a redeploy would otherwise keep the page it loaded
                 before the new version went up. */
              key={`${publishedLive}#${reloads}#${project?.last_build_at ?? ""}`}
              src={publishedLive}
              title={`${project?.name ?? "App"} — live`}
              sandbox={liveSandbox}
              className={`min-h-0 flex-1 border-0 bg-white ${
                device === "mobile" ? "w-[390px] max-w-full self-center" : ""
              }`}
            />
          ) : isReceipt ? (
            /* The summary came back, which now means the renderer could not
               route this tree — a scaffold that stopped halfway, or a shape it
               does not know. Framing the receipt would be showing somebody an
               inventory of their application instead of their application, so
               this goes here instead.
               
               WHAT THIS MUST NOT SAY is that the project has to be put online
               to be looked at. That was true when deployment was the only
               renderer and it is not true now: the ordinary path renders the
               application in this frame without deploying anything. Saying it
               here would send somebody to Vercel for something the builder can
               already do, and would be the exact confusion — deployment as the
               price of seeing your own work — that the preview renderer exists
               to end. So it says what actually happened, and offers the two
               things that are genuinely useful: the file-by-file account, and
               putting it online if that is what they wanted anyway. */
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-white px-6 text-center">
              <p className="text-[15px] font-semibold text-slate-900">
                {project?.name ?? "Your app"} is built
              </p>
              <p className="max-w-[340px] text-[13px] leading-relaxed text-slate-500">
                This one could not be rendered in the preview, so here is everything that was
                made instead. Your files are all there, and the project can still be put online.
              </p>
              {previewPath ? (
                <a
                  href={`${previewPath}${previewPath.includes("?") ? "&" : "?"}diagnostics=1`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[13px] font-medium text-slate-900 underline underline-offset-2"
                >
                  See what was built
                </a>
              ) : null}
              {/* Publish, rather than a deploy of its own. Putting a project
                  online is one act with one control; a second one here would
                  be a way to get a public address without publishing. */}
              <button
                onClick={() => setPublishOpen(true)}
                className="mt-1 flex h-9 items-center gap-2 rounded-lg bg-slate-900 px-4 text-[13px] font-medium text-white transition-opacity"
              >
                Publish it
              </button>
            </div>
          ) : pageHtml !== null ? (
            /* The frame's own box, so the edit prompt can be placed in the
               frame's coordinates — see VisualEditPrompt. */
            <div
              className={`relative flex min-h-0 flex-1 flex-col ${
                device === "mobile" ? "w-[390px] max-w-full self-center border-x border-line/[0.08]" : "w-full"
              }`}
            >
              {heldBack && staging ? (
                <div className="shrink-0 border-b border-line/[0.06] bg-layer/[0.03] px-3 py-1.5 text-[11.5px] text-muted">
                  <div className="flex items-center gap-2">
                    <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />
                    <span className="min-w-0 flex-1">The latest change isn&apos;t showing yet, so this is the previous version.</span>
                    <button
                      onClick={() => setShowHeldBack((open) => !open)}
                      className="shrink-0 font-medium text-ink underline underline-offset-2"
                    >
                      {showHeldBack ? "Hide why" : "Why?"}
                    </button>
                  </div>
                  {showHeldBack ? (
                    <pre className="mt-1.5 max-h-28 overflow-auto whitespace-pre-wrap font-mono text-[10.5px] leading-relaxed">{heldBack}</pre>
                  ) : null}
                </div>
              ) : null}
              {staging ? (
                <iframe
                  key={`staging#${reloads}`}
                  ref={stagingRef}
                  srcDoc={framedHtml ?? ""}
                  title="Next version, loading"
                  aria-hidden
                  tabIndex={-1}
                  sandbox="allow-scripts allow-forms allow-popups allow-downloads"
                  allow="web-share"
                  className="pointer-events-none absolute inset-0 h-full w-full border-0 opacity-0"
                />
              ) : null}
              <iframe
                key={`${previewUrl}#${reloads}`}
                ref={frameRef}
                srcDoc={heldHtml}
                title={`${project?.name ?? "App"} preview`}
                /* No allow-same-origin, deliberately: this document was written by
                   a model from someone's prompt, and it runs its own scripts. An
                   opaque origin is what keeps it away from the session cookie and
                   the API routes on this domain. */
                sandbox="allow-scripts allow-forms allow-popups allow-downloads"
                allow="web-share"
                className="min-h-0 flex-1 border-0 bg-white"
              />
              {/* On a phone the editor sheet carries Done while typing, so the
                  pill would only sit on top of it; it still says how a save went. */}
              <TypingStatus
                typing={typing && !(!isDesktop && editMode && picked && picks.length > 0 && project?.id)}
                saveState={saveState}
                onDone={stopTyping}
                docked={!isDesktop}
              />
              {/* Up while typing too: style the words and ask the AI without
                  leaving the sentence. */}
              {editMode && picked && picks.length > 0 && project?.id ? (
                <VisualEditPrompt
                  projectId={project.id}
                  picked={picked}
                  picks={picks}
                  docked={!isDesktop}
                  onSelectParent={selectParent}
                  onEditText={editText}
                  onStyle={applyStyle}
                  onRemove={removePicked}
                  typing={typing}
                  onDoneTyping={stopTyping}
                  onCover={coverBelow}
                  typingText={typingText}
                  onTypeLive={typeLive}
                  onCancelTyping={cancelTyping}
                  onSent={() => {
                    setPicked(null);
                    deselect();
                  }}
                  onCancel={deselect}
                  images={composerImages}
                  onUseImage={(image) => putPicture({ attachmentId: image.id, thumb: image.thumb }, true)}
                  onUploadImage={(file) => void uploadPicture(file)}
                  uploadingImage={uploadingImage}
                />
              ) : editMode && !typing ? (
                <EditHint docked={!isDesktop} />
              ) : null}
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 items-center justify-center bg-white px-6 text-center">
              <p className="text-[13px] leading-relaxed text-slate-500">
                {/* A project opened blank from the tab strip has nothing to
                    load yet, which is not a failure. */}
                {pageFailed && !project?.last_build_at
                  ? "Nothing built yet. Describe your app in the chat and it will appear here."
                  : pageFailed
                    ? "This page could not be loaded. Try refreshing."
                    : "Loading the page…"}
              </p>
            </div>
          )}
          {/* Edit, the width it is shown at, full screen — floating over the
              foot of the frame, the way the preview's own controls do in
              other builders. Not on a phone: the strip across the top carries
              Edit there, and phone width and full screen are what a phone
              already is — the bar would only sit on the page. */}
          <div className="hidden md:contents">
          <PreviewToolbar
            editMode={editMode}
            canEdit={Boolean(previewUrl) && !isReceipt}
            onToggleEdit={() => setEditMode((on) => !on)}
            device={device}
            onDevice={setDevice}
            fullscreen={fullscreen}
            onFullscreen={toggleFullscreen}
          />
          </div>
        </div>
        </div>
      ) : (
        <div className="flex h-full min-h-[280px] flex-col items-center justify-center rounded-2xl border border-line/[0.07] bg-layer/[0.02] px-6 text-center">
          <span className={`h-12 w-12 rounded-2xl bg-gradient-to-br ${avatarFor(project?.id)}`} />
          <p className="mt-4 text-[15px] text-ink">
            {project?.status === "Building" ? "Building…" : "Nothing to preview yet"}
          </p>
          <p className="mt-1.5 max-w-[320px] text-[13px] leading-relaxed text-muted">
            {project?.status === "Building"
              ? "Your app renders here as soon as this build returns a preview."
              : "Your app renders here the moment the first build finishes."}
          </p>
        </div>
      )}
    </div>
  );

  /* One body, drawn beside the preview on a pointer and over the screen on a
     phone. Writing it twice is how the two would drift. */
  const manage = (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      {/* A rail from lg up, where this pane is wide enough to give 190px to
          navigation. Below that it is a scrolling row of pills: the chat half
          takes 420px of the screen, so at md the pane itself is barely wider
          than the rail would be. */}
      <nav className="flex shrink-0 gap-1 overflow-x-auto border-b border-line/[0.06] p-2 [scrollbar-width:none] lg:w-[190px] lg:flex-col lg:overflow-visible lg:border-b-0 lg:border-r [&::-webkit-scrollbar]:hidden">
        <p className="hidden px-2.5 py-2 text-[13px] text-muted lg:block">Manage your app</p>
        {sections.map((item) => {
          const Icon = item.icon;
          const active = section === item.id;
          return (
            <button
              key={item.id}
              onClick={() => setSection(item.id)}
              aria-current={active ? "page" : undefined}
              className={`flex h-9 shrink-0 items-center gap-2 rounded-lg px-2.5 text-[13px] transition-colors ${
                active
                  ? "bg-layer/[0.08] text-ink"
                  : "text-muted hover:bg-layer/[0.04] hover:text-ink"
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span className="whitespace-nowrap">{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[max(16px,env(safe-area-inset-bottom))]">
        {section === "settings" && (
          <div className="w-full max-w-[720px] px-4 py-6 lg:pl-5">
            <header className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">Project</p>
                <h2 className="mt-2 text-[22px] font-semibold tracking-tight text-ink">Settings</h2>
                <p className="mt-1.5 text-[13.5px] leading-relaxed text-muted">
                  The name, addresses and keys for this app.
                </p>
              </div>
              {project && (
                <span className="mt-0.5 inline-flex shrink-0 items-center gap-2 rounded-full border border-line/[0.12] bg-layer/[0.03] px-3 py-1.5 font-mono text-[11.5px] text-ink">
                  <span className={`h-1.5 w-1.5 rounded-full ${isPublished(project) ? "bg-accent" : "bg-amber-400"}`} />
                  {isPublished(project) ? "Live" : "Not published"}
                </span>
              )}
            </header>

            <form
              className="mt-7"
              onSubmit={async (event) => {
                event.preventDefault();
                if (!project || !draft.trim() || draft.trim() === project.name) return;
                await rename(project.id, draft.trim());
              }}
            >
              <label className="block text-[13px] font-medium text-ink" htmlFor="workspace-name">
                App name
              </label>
              <div className="mt-2 flex gap-2">
                <input
                  id="workspace-name"
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  className="h-11 min-w-0 flex-1 rounded-xl border border-line/[0.12] bg-layer/[0.03] px-3.5 text-[14px] text-ink outline-none transition-colors focus-visible:border-accent/60"
                />
                <button
                  type="submit"
                  disabled={!draft.trim() || draft.trim() === project?.name}
                  className="h-11 shrink-0 rounded-xl bg-accent px-5 text-[13.5px] font-semibold text-[#04110b] transition-opacity hover:opacity-90 disabled:opacity-40"
                >
                  Save
                </button>
              </div>
            </form>

            <section className="mt-8">
              <h3 className="text-[16px] font-semibold text-ink">Overview</h3>
              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
                <Tile label="Status">
                  <span className="flex items-center gap-2">
                    <span className={`h-1.5 w-1.5 rounded-full ${project?.status === "failed" ? "bg-danger" : "bg-accent"}`} />
                    {project ? project.status.charAt(0).toUpperCase() + project.status.slice(1) : "—"}
                  </span>
                </Tile>
                <Tile label="Build type">
                  <span className="rounded-md border border-line/[0.12] bg-layer/[0.05] px-1.5 py-0.5 font-mono text-[12px] text-soft">
                    {project?.intent ?? "—"}
                  </span>
                </Tile>
                <Tile label="Last updated" wide>
                  {project
                    ? new Date(project.updated_at).toLocaleString([], {
                        day: "numeric",
                        month: "short",
                        year: "numeric",
                        hour: "numeric",
                        minute: "2-digit",
                      })
                    : "—"}
                </Tile>
              </div>

              <div className="mt-3 overflow-hidden rounded-2xl border border-line/[0.09] bg-layer/[0.02]">
                {/* The real address, or nothing. This used to derive an address
                    from the project's name and show it whether or not anything
                    was live — so a project that had never been published
                    displayed a confident URL that resolved to nothing, and
                    renaming it appeared to move a site that did not exist. */}
                <LinkRow
                  label="Address"
                  href={project?.slug ? publishedUrl(project.slug) : null}
                  text={project?.slug ? publishedLabel(project.slug) : null}
                  empty="Gets one when you publish"
                />
                <LinkRow label="Preview" href={previewUrl ?? null} text={previewUrl ? previewUrl.replace(/^https?:\/\//, "") : null} empty="Not built yet" />
                <LinkRow label="Code" href={repoUrl ?? null} text={repoUrl ? repoUrl.replace(/^https?:\/\//, "") : null} empty="Not on GitHub yet" />
              </div>
            </section>

            {/* Below the facts and above the delete box, which is where it
                belongs: it is a thing you configure about the app, not a thing
                you read about it. See ServerKeys — the value never comes back
                here, because it never comes here at all. */}
            <ServerKeys projectId={project?.id ?? null} />

            <div className="mt-8 border-t border-line/[0.07]" />

            <section className="mt-7">
              <h3 className="text-[16px] font-semibold text-ink">Danger zone</h3>
              <div className="mt-3 flex flex-col gap-3 rounded-2xl border border-danger/25 bg-danger/[0.03] p-5 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="text-[14px] font-semibold text-ink">Delete this app</p>
                  <p className="mt-1 text-[13px] leading-relaxed text-muted">
                    Removes the project and everything in it. This cannot be undone.
                  </p>
                </div>
                {confirming ? (
                  <div className="flex shrink-0 gap-2">
                    <button
                      onClick={() => setConfirming(false)}
                      className="h-11 flex-1 rounded-xl border border-line/[0.12] px-4 text-[13.5px] font-medium text-ink transition-colors hover:bg-layer/[0.05] sm:flex-none"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={async () => {
                        if (!project) return;
                        if (await remove(project.id)) {
                          router.push("/dashboard");
                        }
                      }}
                      className="h-11 flex-1 rounded-xl bg-danger px-4 text-[13.5px] font-semibold text-white transition-opacity hover:opacity-90 sm:flex-none"
                    >
                      Delete for good
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => setConfirming(true)}
                    className="h-11 shrink-0 rounded-xl border border-danger/40 px-4 text-[13.5px] font-medium text-danger transition-colors hover:bg-danger/10"
                  >
                    Delete app
                  </button>
                )}
              </div>
            </section>
          </div>
        )}

        {section === "database" && <BackendPanel projectId={project?.id ?? null} />}

        {section === "integrations" && (
          // Keyed on the category so arriving from Payments opens on that drawer
          // rather than on whatever was last chosen.
          <Integrations
            key={integrationsCategory}
            initialCategory={integrationsCategory}
            projectId={project?.id ?? null}
            githubReturned={githubReturned}
            onUpgrade={onUpgradeClick}
            onAdded={onBackToChat}
          />
        )}

        {section === "payments" && (
          <div className="w-full max-w-[520px] px-4 py-4 lg:pl-5">
            <h2 className="text-[17px] font-semibold text-ink">Payments</h2>
            <p className="mt-1 text-[13px] text-muted">
              What you pay to build here, and what your app charges for.
            </p>

            <div className="mt-4 rounded-[18px] border border-line/[0.07] bg-layer/[0.02] p-3.5 md:rounded-xl">
              <p className="text-[14px] font-medium text-ink">Your plan and credits</p>
              <p className="mt-1 text-[12px] leading-relaxed text-muted">
                Billing for building on QuickStark.Ai — the plan, the credit balance and top-ups.
              </p>
              <button
                onClick={onUpgradeClick}
                className="mt-3 h-10 rounded-xl bg-solid px-3.5 text-[13px] font-medium text-onSolid transition-colors hover:bg-layer/90 md:h-8 md:rounded-lg"
              >
                Manage plan
              </button>
            </div>

            <div className="mt-3 rounded-[18px] border border-line/[0.07] bg-layer/[0.02] p-3.5 md:rounded-xl">
              <p className="text-[14px] font-medium text-ink">Charging in this app</p>
              <p className="mt-1 text-[12px] leading-relaxed text-muted">
                To take card payments from the people who use your app, add a payments provider.
              </p>
              <button
                onClick={() => {
                  setIntegrationsCategory("Payments");
                  setSection("integrations");
                }}
                className="mt-3 h-10 rounded-xl border border-line/[0.09] px-3.5 text-[13px] text-soft transition-colors hover:bg-layer/[0.05] hover:text-ink md:h-8 md:rounded-lg"
              >
                Browse payment integrations
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );

  /* The phone.

     The pair in the header up top already switches chat and app, so this header
     does not carry a second one — two segmented controls stacked, one of them
     also labelled Preview, is a desktop layout shrunk rather than a phone
     screen. It names the app and offers the three things you do to it, in the
     glass the phone header is already made of.

     Manage is a screen of its own for the same reason: at 414px a navigation
     column beside a preview is neither of them. */
  if (!isDesktop) {
    return (
      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex h-[53px] shrink-0 items-center gap-2 px-3">
          <button onClick={onBackToChat} aria-label="Back to the conversation" className={glass}>
            <ChevronLeft className="h-4 w-4" />
          </button>
          <p className="min-w-0 flex-1 truncate text-sm font-medium text-ink">
            {project?.name ?? "Loading…"}
          </p>

          <button onClick={() => setShareOpen(true)} aria-label="Share this app" className={glass}>
            <Upload className="h-4 w-4" />
          </button>
          <button
            onClick={() => setView("manage")}
            aria-label="Manage your app"
            className={glass}
          >
            <ManageMark className="h-4 w-4" />
          </button>
          <div className="relative">
            {/* Live: the pill IS the published site.
             *
             * The phone is where this matters most. On a laptop the address is
             * a click away in the panel and there is a browser around it; on a
             * phone the workspace is the whole screen, and "it published" and
             * "here it is" were the same two-step nobody completed. So the left
             * half is a real anchor carrying the address — one tap and you are
             * looking at the thing you published.
             *
             * Split rather than replaced, because publishing again and
             * connecting a domain still have to be reachable here: the right
             * half keeps the panel. The halves are about 62px and 36px at
             * 390px, both comfortably past the 24px a finger needs, and the
             * pair is no wider than the Publish button it stands in for — so
             * the project name beside it keeps the room it had.
             *
             * One shell rather than two pills: they are one object about one
             * thing, and the rounded ends belong to the pair. */}
            {/* Publishing is for websites: a video or a flier is downloaded and shared, never put online as an app. */}
            {publishable && (<>
            {publishState === "deploying" || publishState === "failed" ? (
              <button
                onClick={() => setPublishOpen(true)}
                aria-expanded={publishOpen}
                aria-busy={publishState === "deploying"}
                className={`flex h-[30px] shrink-0 items-center gap-1.5 rounded-full border px-3 text-[12px] font-semibold transition-all active:scale-[0.98] ${
                  publishState === "failed"
                    ? "border-rose-500/30 bg-rose-500/[0.10] text-rose-300"
                    : "border-line/[0.14] bg-layer/[0.10] text-ink"
                }`}
              >
                {publishState === "deploying" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <AlertTriangle className="h-3.5 w-3.5" />}
                {publishState === "deploying" ? "Deploying…" : "Deploy failed"}
              </button>
            ) : publishState === "pending" ? (
              <button
                onClick={() => setPublishOpen(true)}
                aria-expanded={publishOpen}
                className="relative flex h-[30px] shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-b from-[#FFE998] to-[#FFE07A] px-3 text-[12px] font-semibold text-[#3a2e00] shadow-[inset_0_1px_0_rgba(255,255,255,0.5),0_6px_18px_rgba(255,224,122,0.14)] transition-all active:scale-[0.98]"
              >
                <Rocket className="h-3.5 w-3.5" />
                Publish changes
                <span aria-hidden className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-[#2F6BFF] ring-2 ring-canvas" />
              </button>
            ) : liveSlug ? (
              <div className="flex h-[30px] shrink-0 items-stretch overflow-hidden rounded-full border border-line/[0.14] bg-layer/[0.10]">
                <a
                  href={publishedUrl(liveSlug)}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`Open the published site, ${publishedLabel(liveSlug)}`}
                  className="flex items-center gap-1.5 pl-3 pr-2 text-[12px] font-semibold text-ink transition-opacity active:opacity-70"
                >
                  <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#4ADE80]" />
                  {/* The word, not the address.
                   *
                   * The address was tried here first and it does not fit: at
                   * 390px a legible slug leaves the project name as "Pe…", and
                   * a slug cut to fit — "peckham-sou…" — is worse than not
                   * showing one, because a truncated address tells you nothing
                   * and still costs the room. The word says the state, the
                   * arrow says it leaves, and the tap does the rest. The full
                   * address is in the panel and in the label below, where
                   * there is room for it to be read. */}
                  <span>Live</span>
                  <ExternalLink className="h-3 w-3 shrink-0 opacity-60" />
                </a>

                <span aria-hidden className="my-1 w-px shrink-0 bg-line/[0.16]" />

                <button
                  onClick={() => setPublishOpen(true)}
                  aria-expanded={publishOpen}
                  aria-label="Publish again, or connect a domain"
                  className="flex items-center px-2.5 text-soft transition-opacity active:opacity-70"
                >
                  <Rocket className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <button
                onClick={() => setPublishOpen(true)}
                aria-expanded={publishOpen}
                className="flex h-[30px] shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-b from-[#FFE998] to-[#FFE07A] px-3 text-[12px] font-semibold text-[#3a2e00] shadow-[inset_0_1px_0_rgba(255,255,255,0.5),0_6px_18px_rgba(255,224,122,0.14)] transition-all active:scale-[0.98]"
              >
                <Rocket className="h-3.5 w-3.5" />
                Publish
              </button>
            )}
            </>)}
            <Popover
              open={publishOpen}
              onClose={closePublish}
              title="Publish this app"
            >
              {publishBody}
            </Popover>
            <Popover
              open={shareOpen}
              onClose={() => setShareOpen(false)}
              title={publicLink ? "Share app" : "Share Preview"}
              width="w-[340px]"
            >
              {shareBody}
            </Popover>
          </div>
        </header>

        {preview}

        {view === "manage" &&
          createPortal(
            <div className="fixed inset-0 z-[70] flex flex-col bg-canvas">
              {/* The same four things a desktop keeps beside this pane.
               *
               * On a pointer the pane's header stays put while Manage is open,
               * so opening it in one column and copying its link in the next is
               * one screen. A phone draws Manage over everything, which took
               * that header away with it — so Manage there was the four sections
               * and nothing else, and the actions were somewhere behind it: the
               * link on the header underneath, opening the app in the preview
               * sheet, and Download nowhere on a phone at all.
               *
               * They are here now, in the order the desktop row has them. The
               * two that need something built are dead controls rather than
               * links to a 404 when there is nothing, exactly as they are on the
               * desktop. Publish stays out: it is a flow with its own panel and
               * its own state, and a second copy of that Popover in here would
               * be a second thing to keep in step — it is one tap away, on the
               * header this screen closes back onto. */}
              <header className="flex shrink-0 items-center gap-1.5 border-b border-line/[0.06] px-4 pb-3 pt-[max(12px,env(safe-area-inset-top))]">
                <h2 className="min-w-0 flex-1 truncate text-base font-semibold tracking-tight text-ink">
                  Manage your app
                </h2>


                <button onClick={share} aria-label="Copy a link to this app" className={manageAction}>
                  {shared ? <Check className="h-4 w-4 text-accent" /> : <Link2 className="h-4 w-4" />}
                </button>

                {previewUrl ? (
                  <button type="button" onClick={download.open} aria-label="Download this project" className={manageAction}>
                    <Download className="h-4 w-4" />
                  </button>
                ) : (
                  <button disabled aria-label="Nothing to download yet" className={manageAction}>
                    <Download className="h-4 w-4" />
                  </button>
                )}

                <button
                  onClick={() => setView("preview")}
                  aria-label="Close"
                  className={manageAction}
                >
                  <X className="h-4 w-4" />
                </button>
              </header>
              {manage}
            </div>,
            document.body,
          )}
      </section>
    );
  }

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* The workspace's own bar, drawn after the builder people already know:
          on the left, what you are looking at — the conversation toggle, Preview
          and Manage, and the code; on the right, what you do to the app — open
          it, reload it, point at it, share it, ship it — and then the way out
          of the pane. Every control is the same 32px outlined tile, so the row
          reads as one set with Publish the only filled one. */}
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-line/[0.06] px-3">
        <div className="flex min-w-0 shrink-0 items-center gap-1.5">
          {onToggleChat && (
            <button
              onClick={onToggleChat}
              aria-pressed={!chatOpen}
              title={chatOpen ? "Hide the conversation" : "Show the conversation"}
              aria-label={chatOpen ? "Hide the conversation" : "Show the conversation"}
              className={tile}
            >
              <PanelLeft className="h-4 w-4" />
            </button>
          )}

          <button
            onClick={() => setView("preview")}
            aria-pressed={view === "preview"}
            title="Preview"
            className={tab(view === "preview")}
          >
            <Eye className="h-4 w-4 shrink-0" />
            <span className="hidden lg:inline">Preview</span>
          </button>
          <button
            onClick={() => setView("manage")}
            aria-pressed={view === "manage"}
            title="Manage"
            className={tab(view === "manage")}
          >
            <Settings className="h-4 w-4 shrink-0" />
            <span className="hidden lg:inline">Manage</span>
          </button>

          {/* The code: a choice of the built-in editor in a tab of its own or
              the real VS Code in a GitHub Codespace — see VSCodeDialog. A
              project with nothing built has no code to open, so it is a dead
              control. */}
          {previewUrl && project?.id ? (
            <button
              onClick={() => setCodeOpen(true)}
              title="Open the code in VS Code"
              aria-label="Open the code in VS Code"
              className={tile}
            >
              <Code2 className="h-4 w-4" />
            </button>
          ) : (
            <button disabled title="No code yet" aria-label="No code yet" className={tile}>
              <Code2 className="h-4 w-4" />
            </button>
          )}
          {project?.id ? (
            <VSCodeDialog
              projectId={project.id}
              lastBuildAt={project.last_build_at ?? null}
              open={codeOpen}
              onClose={() => setCodeOpen(false)}
              onUpgrade={onUpgradeClick}
            />
          ) : null}
        </div>

        <div className="relative flex min-w-0 shrink-0 items-center gap-1.5">
          {/* Open it in a tab of its own: the live site once it is published,
              the private preview before that. */}
          {publishedLive || previewUrl ? (
            <a
              href={publishedLive ?? `/preview/${project?.id}`}
              target="_blank"
              rel="noopener noreferrer"
              title={publishedLive ? `Open ${publishedLive}` : "Open the preview in a new tab"}
              aria-label={publishedLive ? "Open the published app" : "Open the preview in a new tab"}
              className={tile}
            >
              <ExternalLink className="h-4 w-4" />
            </a>
          ) : (
            <button disabled title="Nothing to open yet" aria-label="Nothing to open yet" className={tile}>
              <ExternalLink className="h-4 w-4" />
            </button>
          )}

          {/* Undo, and every version, read from the project's history. */}
          {project?.id ? (
            <VersionControls projectId={project.id} lastBuildAt={project.last_build_at ?? null} buttonClassName={tile} />
          ) : null}

          {/* A build writes to the same address, so the frame has to be told to
              look again. Disabled until there is something to look at, so it
              cannot promise a refresh of nothing. */}
          <button
            onClick={() => setReloads((count) => count + 1)}
            disabled={!previewUrl}
            title="Reload the preview"
            aria-label="Reload the preview"
            className={tile}
          >
            <RotateCw className="h-4 w-4" />
          </button>


          {/* A video's editor — clips, timeline, music, voice — never hidden
              behind the preview: named in full at every width. */}
          {project?.intent === "video" && videoId ? (
            <a
              href={`/dashboard/video/${videoId}/edit`}
              title="Open the video editor — media, timeline, text, transitions, filters, music and voice"
              className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-accent/40 bg-accent/[0.10] px-3 text-[13px] font-medium text-accent transition-colors hover:bg-accent/[0.16]"
            >
              <Scissors className="h-4 w-4 shrink-0" />
              Editor
            </a>
          ) : null}

          <button
            onClick={() => {
              setShareOpen((open) => !open);
              setPublishOpen(false);
            }}
            aria-expanded={shareOpen}
            title="Share this app"
            className={`${labelled} ${shareOpen ? "bg-layer/[0.08] text-ink" : ""}`}
          >
            <Upload className="h-4 w-4 shrink-0" />
            <span className="hidden lg:inline">Share</span>
          </button>

          {publishable && (
          <button
            onClick={() => (publishOpen ? closePublish() : setPublishOpen(true))}
            aria-expanded={publishOpen}
            aria-busy={publishState === "deploying"}
            title={PUBLISH_LABEL[publishState]}
            className={`relative flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium transition-colors active:scale-[0.98] ${
              publishState === "failed"
                ? "border border-rose-500/30 bg-rose-500/[0.10] text-rose-300"
                : publishState === "live" || publishState === "deploying"
                  ? "bg-layer/[0.08] text-ink hover:bg-layer/[0.14]"
                  : "bg-solid/[0.88] text-onSolid hover:bg-solid"
            }`}
          >
            {publishState === "deploying" ? (
              <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
            ) : publishState === "failed" ? (
              <AlertTriangle className="h-4 w-4 shrink-0" />
            ) : publishState === "live" ? (
              <span aria-hidden className="mx-1 h-2 w-2 shrink-0 rounded-full bg-[#4ADE80]" />
            ) : (
              <UploadCloud className="h-4 w-4 shrink-0" />
            )}
            <span className="hidden lg:inline">{PUBLISH_LABEL[publishState]}</span>
            {publishState === "pending" ? (
              <span aria-hidden className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-[#2F6BFF] ring-2 ring-canvas" />
            ) : null}
          </button>
          )}

          {/* The way out of this half. The conversation takes the whole
              workspace and a button on the edge brings the pane back — see
              Workspace. Only where there is a second half to fall back on. */}
          {onClose && (
            <button
              onClick={onClose}
              title="Close the preview"
              aria-label="Close the preview"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-layer/[0.08] text-soft transition-colors hover:bg-layer/[0.14] hover:text-ink active:scale-[0.98]"
            >
              <X className="h-4 w-4" />
            </button>
          )}

          <Popover open={publishOpen} onClose={closePublish} title="Publish this app">
            {publishBody}
          </Popover>
          <Popover
            open={shareOpen}
            onClose={() => setShareOpen(false)}
            title={publicLink ? "Share app" : "Share Preview"}
            width="w-[340px]"
          >
            {shareBody}
          </Popover>
        </div>
      </header>

      {view === "preview" ? preview : manage}
    </section>
  );
}
