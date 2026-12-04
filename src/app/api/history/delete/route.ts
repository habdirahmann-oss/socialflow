import { NextResponse } from "next/server";
import { listHistory, markHistoryDeleted } from "@/lib/history";
import { requireAuth } from "@/lib/auth";
import { activePage, deleteFacebookObject, loadMetaStore } from "@/lib/meta";
import { postView } from "@/lib/post-view";

export const runtime = "nodejs";

/**
 * POST /api/history/delete {id}
 * Haalt een geplaatste post weg: Facebook via de Graph API (paginatoken),
 * daarna wordt de entry als verwijderd gemarkeerd zodat hij niet meer
 * meetelt voor het weekdoel. Instagram en TikTok hebben (nog) geen
 * verwijder-API in deze koppeling: die doe je in de app zelf.
 */
export async function POST(req: Request) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  let body: { id?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Ongeldige aanvraag" }, { status: 400 });
  }
  const id = typeof body?.id === "string" ? body.id : "";
  if (!id) return NextResponse.json({ error: "id ontbreekt" }, { status: 400 });

  const entry = (await listHistory()).find((e) => e.id === id);
  if (!entry) return NextResponse.json({ error: "Post niet gevonden" }, { status: 404 });

  const done: string[] = [];
  const manual: string[] = [];
  const errors: string[] = [];
  for (const r of entry.results ?? []) {
    if (!r.ok) continue;
    if (r.platform !== "facebook") {
      manual.push(r.platform);
      continue;
    }
    try {
      const page = activePage(await loadMetaStore(entry.accountId));
      if (!page) throw new Error("Facebook-verwijderen: geen pagina gekoppeld");
      if (!r.id) throw new Error("Facebook-verwijderen: geen post-id bekend");
      await deleteFacebookObject(page, r.id);
      done.push("facebook");
    } catch (e) {
      errors.push(e instanceof Error ? e.message : "Facebook-verwijderen mislukt");
    }
  }
  if (errors.length) {
    return NextResponse.json({ ok: false, done, manual, errors }, { status: 502 });
  }
  const updated = await markHistoryDeleted(id);
  return NextResponse.json({ ok: true, done, manual, post: updated ? postView(updated) : null });
}
