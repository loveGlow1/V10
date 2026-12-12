/* No separate video editor: a video is made and changed only in its project's
 * workspace — the AI chat beside the live preview. An old link lands there;
 * a video from before projects goes to Home. */

import { redirect } from "next/navigation";

import { createSupabaseServerClient } from "@/lib/supabase-server";

export const dynamic = "force-dynamic";

export default async function VideoEditorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createSupabaseServerClient();
  const { data } = supabase ? await supabase.from("video_projects").select("project_id").eq("id", id).maybeSingle<{ project_id: string | null }>() : { data: null };
  redirect(data?.project_id ? `/dashboard/project/${data.project_id}` : "/dashboard");
}
