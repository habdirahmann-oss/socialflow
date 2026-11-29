import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import {
  TTB_MEDIA_PREFIX,
  ttbAddMediaProperty,
  ttbConfigured,
  ttbListProperties,
  ttbVerifyMediaProperty,
} from "@/lib/tiktok-business";

export const runtime = "nodejs";

/** Geen signatuur teruggeven aan de browser: alleen wat nodig is om de stand te zien. */
const safe = (p: { url?: string; property_type?: number; property_status?: number; file_name?: string }) => ({
  url: p.url,
  type: p.property_type,
  status: p.property_status,
  file: p.file_name,
});

/** GET: welke URL's zijn bij de TikTok Business-app aangemeld. */
export async function GET(req: Request) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  if (!ttbConfigured()) return NextResponse.json({ error: "TikTok Business niet geconfigureerd" }, { status: 500 });
  try {
    const list = await ttbListProperties();
    return NextResponse.json({ prefix: TTB_MEDIA_PREFIX, properties: list.map(safe) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "fout" }, { status: 502 });
  }
}

/** POST {action: "add" | "verify"}: media-prefix aanmelden of verifiëren. */
export async function POST(req: Request) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  if (!ttbConfigured()) return NextResponse.json({ error: "TikTok Business niet geconfigureerd" }, { status: 500 });
  const { action } = await req.json().catch(() => ({}));
  try {
    if (action === "add") return NextResponse.json({ ok: true, property: safe(await ttbAddMediaProperty()) });
    if (action === "verify") return NextResponse.json({ ok: true, property: safe(await ttbVerifyMediaProperty()) });
    return NextResponse.json({ error: "action moet add of verify zijn" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "fout" }, { status: 502 });
  }
}
