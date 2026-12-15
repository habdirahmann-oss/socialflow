/**
 * Contentplan per klant: hoeveel posts er per week moeten komen, en hoeveel
 * daarvan foto/carrousel en video. Standaard 3 per week: 1 foto of carrousel
 * en 2 video's. De voortgang wordt berekend uit wat er al gepost of ingepland
 * is (directe posts + de wachtrij), per week van maandag t/m zondag
 * (Nederlandse tijd).
 */
import { kvGet, kvUpdate } from "./store";
import { listHistory } from "./history";
import { listScheduled, type ScheduledPost } from "./schedule";
import type { Account } from "./accounts";

export interface ContentPlan {
  /** Telt deze klant mee voor het weekdoel? */
  active: boolean;
  /** Aantal foto- of carrouselposts per week. */
  visual: number;
  /** Aantal video's (reels/shorts/TikToks) per week. */
  video: number;
  /** Eerste week (maandag, YYYY-MM-DD) die meetelt; leeg = altijd. */
  from?: string;
}

export const DEFAULT_PLAN: ContentPlan = { active: true, visual: 1, video: 2 };
const KEY = "content-plans";
const MAX_PER_TYPE = 21;

export async function getPlans(): Promise<Record<string, ContentPlan>> {
  return (await kvGet<Record<string, ContentPlan>>(KEY)) ?? {};
}

export function planFor(plans: Record<string, ContentPlan>, accountId: string): ContentPlan {
  return { ...DEFAULT_PLAN, ...(plans[accountId] ?? {}) };
}

/** Valideert een (gedeeltelijk) plan uit een request; null bij ongeldige invoer. */
export function parsePlan(v: unknown): Partial<ContentPlan> | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const out: Partial<ContentPlan> = {};
  if (o.active !== undefined) {
    if (typeof o.active !== "boolean") return null;
    out.active = o.active;
  }
  if (o.from !== undefined) {
    // leeg = startweek wissen; anders de maandag van de week van die datum
    if (o.from === "" || o.from === null) out.from = undefined;
    else {
      const ts =
        typeof o.from === "string" && /^\d{4}-\d{2}-\d{2}$/.test(o.from)
          ? Date.parse(`${o.from}T12:00:00Z`)
          : NaN;
      if (Number.isNaN(ts)) return null;
      out.from = weekKey(ts);
    }
  }
  for (const k of ["visual", "video"] as const) {
    if (o[k] === undefined) continue;
    const n = Number(o[k]);
    if (!Number.isInteger(n) || n < 0 || n > MAX_PER_TYPE) return null;
    out[k] = n;
  }
  return out;
}

export async function savePlan(accountId: string, patch: Partial<ContentPlan>): Promise<ContentPlan> {
  let saved = DEFAULT_PLAN;
  await kvUpdate<Record<string, ContentPlan>>(KEY, (cur) => {
    const all = cur && typeof cur === "object" ? cur : {};
    saved = { ...planFor(all, accountId), ...patch };
    all[accountId] = saved;
    return all;
  });
  return saved;
}

/* ---------------- weken (Europe/Amsterdam) ---------------- */

const TZ = "Europe/Amsterdam";
const DAY = 86_400_000;

/** Datum (YYYY-MM-DD) en weekdag (0 = maandag) van een tijdstip in NL-tijd. */
function nlDay(ts: number): { date: string; weekday: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  }).formatToParts(new Date(ts));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const wd = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(get("weekday"));
  return { date: `${get("year")}-${get("month")}-${get("day")}`, weekday: wd < 0 ? 0 : wd };
}

/** Maandag (YYYY-MM-DD) van de week waarin `ts` valt. */
export function weekKey(ts: number): string {
  const { date, weekday } = nlDay(ts);
  const d = new Date(`${date}T12:00:00Z`).getTime() - weekday * DAY;
  return new Date(d).toISOString().slice(0, 10);
}

/** `count` opeenvolgende weken (maandagen), beginnend `offset` weken vanaf nu. */
export function weekKeys(now: number, count: number, offset = 0): string[] {
  const first = new Date(`${weekKey(now)}T12:00:00Z`).getTime() + offset * 7 * DAY;
  return Array.from({ length: count }, (_, i) =>
    new Date(first + i * 7 * DAY).toISOString().slice(0, 10),
  );
}

/* ---------------- voortgang ---------------- */

export interface PlanPost {
  id: string;
  kind: "visual" | "video";
  state: "posted" | "planned";
  when: number;
  subject: string;
  thumb?: string;
}

export interface TypeProgress {
  /** Al geplaatst (of bezig). */
  posted: number;
  /** Ingepland, nog niet geplaatst. */
  planned: number;
  /** Doel uit het plan. */
  target: number;
  /** Wat er nog ingepland moet worden om het doel te halen. */
  missing: number;
}

export interface WeekProgress {
  week: string; // maandag, YYYY-MM-DD
  /** false = vóór de startweek van deze klant: telt nog niet mee (doel 0). */
  started: boolean;
  visual: TypeProgress;
  video: TypeProgress;
  total: { done: number; target: number; missing: number };
  /** Doel gehaald met geplaatste + ingeplande posts. */
  ok: boolean;
  posts: PlanPost[];
}

/** Alleen een story telt niet als post voor het weekdoel. */
function isFeedPost(p: ScheduledPost): boolean {
  return Object.values(p.targets || {}).some((placements) =>
    ((placements as string[] | undefined) || []).some((pl: string) => pl !== "story"),
  );
}

function progress(posted: number, planned: number, target: number): TypeProgress {
  return { posted, planned, target, missing: Math.max(0, target - posted - planned) };
}

/**
 * Voortgang per klant per week. Eén post die naar meerdere kanalen ging telt
 * één keer; een post die los is nagepost naar een kanaal (zelfde media) ook.
 */
export async function contentProgress(
  accounts: Account[],
  weeks: string[],
): Promise<Record<string, { plan: ContentPlan; weeks: WeekProgress[] }>> {
  const [plans, history, scheduled] = await Promise.all([getPlans(), listHistory(), listScheduled()]);
  const wanted = new Set(weeks);
  const all: ScheduledPost[] = [...history, ...scheduled];

  // per klant + week de unieke posts
  const buckets = new Map<string, Map<string, PlanPost>>();
  for (const p of all) {
    if (p.dryRun || p.deletedAt || p.status === "failed" || !isFeedPost(p)) continue;
    const when = p.scheduledFor || p.createdAt;
    const week = weekKey(when);
    if (!wanted.has(week)) continue;
    const key = `${p.accountId}|${week}`;
    const seen = buckets.get(key) ?? new Map<string, PlanPost>();
    const dedup = p.mediaUrl || p.id;
    const state: PlanPost["state"] = p.status === "pending" ? "planned" : "posted";
    const prev = seen.get(dedup);
    if (!prev || (prev.state === "planned" && state === "posted")) {
      seen.set(dedup, {
        id: p.id,
        kind: p.mediaType === "image" ? "visual" : "video",
        state,
        when,
        subject: p.subject,
        thumb: p.thumb,
      });
    }
    buckets.set(key, seen);
  }

  const out: Record<string, { plan: ContentPlan; weeks: WeekProgress[] }> = {};
  for (const a of accounts) {
    const plan = planFor(plans, a.id);
    out[a.id] = {
      plan,
      weeks: weeks.map((week) => {
        const started = !plan.from || week >= plan.from;
        const posts = [...(buckets.get(`${a.id}|${week}`)?.values() ?? [])].sort(
          (x, y) => x.when - y.when,
        );
        const n = (kind: PlanPost["kind"], state: PlanPost["state"]) =>
          posts.filter((p) => p.kind === kind && p.state === state).length;
        const visual = progress(n("visual", "posted"), n("visual", "planned"), started ? plan.visual : 0);
        const video = progress(n("video", "posted"), n("video", "planned"), started ? plan.video : 0);
        const target = visual.target + video.target;
        // extra foto's tellen niet als video en andersom: elk type z'n eigen doel
        const missing = visual.missing + video.missing;
        return {
          week,
          started,
          visual,
          video,
          total: { done: posts.length, target, missing },
          ok: missing === 0,
          posts,
        };
      }),
    };
  }
  return out;
}
