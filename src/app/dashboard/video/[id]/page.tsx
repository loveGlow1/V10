/* There is no separate Video Studio any more: a video is made and changed in
 * its project's workspace — the AI chat beside the live preview — the way an
 * AI studio is used. An old link to a video lands there. "Edit my clips"
 * before anything is cut, and a video from before projects, open in the
 * editor, where the person's own clips are added. */

import { redirect } from "next/navigation";

import { createSupabaseServerClient } from "@/lib/supabase-server";

export const dynamic = "force-dynamic";

export default async function VideoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createSupabaseServerClient();
  const { data } = supabase
    ? await supabase.from("video_projects").select("project_id, pipeline, current_version").eq("id", id).maybeSingle<{ project_id: string | null; pipeline: string; current_version: number | null }>()
    : { data: null };
  const ownClips = data?.pipeline === "clip_edit" && !data.current_version;
  redirect(data?.project_id && !ownClips ? `/dashboard/project/${data.project_id}` : `/dashboard/video/${id}/edit`);
}
