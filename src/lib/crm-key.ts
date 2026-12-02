import { timingSafeEqual } from "crypto";

/**
 * Toegang voor het HAVISIONZ Command Center (CRM): server-naar-server met
 * `Authorization: Bearer <CRM_API_KEY>`. Alleen-lezen routes onder /api/crm/.
 * Zonder CRM_API_KEY is alles dicht.
 */
export function checkCrmKey(req: Request): Response | null {
  const key = process.env.CRM_API_KEY || "";
  if (key.length < 32) return Response.json({ error: "CRM-koppeling niet ingesteld" }, { status: 503 });
  const got = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const a = Buffer.from(got);
  const b = Buffer.from(key);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return Response.json({ error: "Geen toegang" }, { status: 401 });
  }
  return null;
}
