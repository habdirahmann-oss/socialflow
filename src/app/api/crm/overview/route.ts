import { NextResponse } from "next/server";
import { checkCrmKey } from "@/lib/crm-key";
import { listAccounts } from "@/lib/accounts";
import { accountHealth } from "@/lib/token-health";
import { contentProgress, weekKeys } from "@/lib/content-plan";
import { APP_URL } from "@/lib/config";

export const runtime = "nodejs";

/**
 * GET /api/crm/overview — voor het Command Center: per klant de kanalen
 * (alleen status, nooit tokens) en het weekdoel voor deze en volgende week.
 */
export async function GET(req: Request) {
  const denied = checkCrmKey(req);
  if (denied) return denied;
  const accounts = await listAccounts();
  const weeks = weekKeys(Date.now(), 2);
  const progress = await contentProgress(accounts, weeks);
  const clients = await Promise.all(
    accounts.map(async (a) => {
      const health = await accountHealth(a.id).catch(() => ({}));
      return {
        id: a.id,
        name: a.name,
        channels: Object.fromEntries(
          Object.entries(health as Record<string, { status?: string } | undefined>).map(([k, v]) => [
            k,
            v?.status ?? "ok",
          ]),
        ),
        plan: progress[a.id].plan,
        weeks: progress[a.id].weeks.map(({ posts, ...w }) => ({
          ...w,
          posts: posts.map((p) => ({ kind: p.kind, state: p.state, when: p.when, subject: p.subject })),
        })),
        links: {
          post: `${APP_URL}/?account=${encodeURIComponent(a.id)}`,
          planning: `${APP_URL}/planning?account=${encodeURIComponent(a.id)}`,
        },
      };
    }),
  );
  return NextResponse.json({ weeks, clients });
}
