/* Where the GPU box reports its current address (lib/gpu-engine.ts).
 *
 * The box is reached through a Cloudflare quick tunnel whose address changes
 * every time it starts, so it reports the address here when it starts and
 * every few minutes. No session: the box is calling. It proves itself with
 * the GPU_ENGINE_TOKEN both sides hold, compared in constant time, and only a
 * tunnel or Brev address is ever stored. */

import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { isGpuAddress, recordGpuAddress } from "@/lib/gpu-engine";

export const dynamic = "force-dynamic";

function authorised(header: string | null): boolean {
  const token = process.env.GPU_ENGINE_TOKEN;
  if (!token || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(`Bearer ${token}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(request: Request) {
  if (!authorised(request.headers.get("authorization"))) return NextResponse.json({ error: "Unauthorised." }, { status: 401 });
  const body = (await request.json().catch(() => null)) as { url?: unknown } | null;
  const url = typeof body?.url === "string" ? body.url.trim().replace(/\/+$/, "") : "";
  if (!isGpuAddress(url)) return NextResponse.json({ error: "Not a GPU tunnel address." }, { status: 400 });
  const ok = await recordGpuAddress(url);
  return ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "Could not record the address." }, { status: 503 });
}
