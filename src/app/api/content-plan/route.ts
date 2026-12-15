import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { listAccounts } from "@/lib/accounts";
import { contentProgress, parsePlan, savePlan, weekKeys } from "@/lib/content-plan";

export const runtime = "nodejs";

/**
 * GET /api/content-plan?weeks=2&offset=0 — per klant het weekdoel en de
 * voortgang (geplaatst / ingepland / nog nodig) voor de gevraagde weken.
 */
export async function GET(req: Request) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  const params = new URL(req.url).searchParams;
  const count = Math.min(8, Math.max(1, Number(params.get("weeks")) || 2));
  const offset = Math.min(8, Math.max(-8, Number(params.get("offset")) || 0));
  const weeks = weekKeys(Date.now(), count, offset);
  const accounts = await listAccounts();
  const progress = await contentProgress(accounts, weeks);
  const names = Object.fromEntries(accounts.map((a) => [a.id, a.name]));
  return NextResponse.json({
    weeks,
    accounts: Object.fromEntries(
      Object.entries(progress).map(([id, p]) => [id, { name: names[id], ...p }]),
    ),
  });
}

/** PUT {accountId, active?, visual?, video?, from?} — weekdoel van een klant aanpassen. */
export async function PUT(req: Request) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const accountId = typeof body?.accountId === "string" ? body.accountId : "";
  if (!accountId || !(await listAccounts()).some((a) => a.id === accountId)) {
    return NextResponse.json({ error: "Onbekende klant" }, { status: 400 });
  }
  const patch = parsePlan(body);
  if (!patch) return NextResponse.json({ error: "Ongeldig weekdoel" }, { status: 400 });
  return NextResponse.json({ ok: true, plan: await savePlan(accountId, patch) });
}
