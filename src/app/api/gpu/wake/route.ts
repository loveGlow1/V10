/* Wakes the self-hosted GPU box (lib/gpu-engine.ts wakeGpu), which stops
 * itself when idle. Signed-in people with a card on file only: a woken box
 * is billed by the hour until it goes idle again. GET says whether it is up. */

import { NextResponse } from "next/server";

import { refuseWithoutCard } from "@/lib/card-gate";
import { gpuConfigured, gpuPower, wakeGpu, gpuWakeable } from "@/lib/gpu-engine";
import { createSupabaseServiceClient } from "@/lib/supabase-service";

import { videoSession } from "../../video/shared";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await videoSession();
  if ("error" in session) return session.error;
  if (!gpuConfigured()) return NextResponse.json({ configured: false });
  return NextResponse.json({ configured: true, wakeable: gpuWakeable(), power: await gpuPower() });
}

export async function POST() {
  const session = await videoSession();
  if ("error" in session) return session.error;
  const noCard = await refuseWithoutCard(createSupabaseServiceClient(), session.userId);
  if (noCard) return noCard;
  if (!gpuConfigured()) return NextResponse.json({ error: "The GPU engine is not connected." }, { status: 404 });
  const woken = await wakeGpu();
  return woken.ok ? NextResponse.json({ ok: true, power: woken.power }) : NextResponse.json({ error: woken.error }, { status: 502 });
}
