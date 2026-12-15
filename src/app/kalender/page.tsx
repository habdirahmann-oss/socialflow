"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import AppShell from "@/components/AppShell";
import { postJson } from "@/lib/client-fetch";
import type { ContentPlan, PlanPost, WeekProgress } from "@/lib/content-plan";
import { LS_ACCOUNT_KEY } from "../_components/composer-lib";

type PlansResponse = {
  weeks: string[];
  accounts: Record<string, { name: string; plan: ContentPlan; weeks: WeekProgress[] }>;
};

type Slot = { kind: PlanPost["kind"]; post?: PlanPost; extra?: boolean };

const KIND_LABEL: Record<PlanPost["kind"], string> = {
  visual: "Foto of carrousel",
  video: "Video",
};

function remember(id: string) {
  try {
    localStorage.setItem(LS_ACCOUNT_KEY, id);
  } catch {
    /* geen opslag: niet erg */
  }
}

/** Maandag (YYYY-MM-DD) → "1 dec t/m 7 dec". */
function weekRange(monday: string): string {
  const start = new Date(`${monday}T12:00:00Z`);
  const end = new Date(start.getTime() + 6 * 86_400_000);
  const f = (d: Date) => d.toLocaleDateString("nl-NL", { day: "numeric", month: "short", timeZone: "UTC" });
  return `${f(start)} t/m ${f(end)}`;
}

function weekTitle(offset: number): string {
  if (offset === 0) return "Deze week";
  if (offset === 1) return "Volgende week";
  if (offset === -1) return "Vorige week";
  return offset > 0 ? `Over ${offset} weken` : `${-offset} weken geleden`;
}

/** Vakjes uit het plan, gevuld met de posts van die week (geplaatst eerst). */
function slotsFor(plan: ContentPlan, week: WeekProgress): Slot[] {
  const out: Slot[] = [];
  for (const kind of ["visual", "video"] as const) {
    const posts = week.posts
      .filter((p) => p.kind === kind)
      .sort((a, b) => (a.state === b.state ? a.when - b.when : a.state === "posted" ? -1 : 1));
    const target = kind === "visual" ? plan.visual : plan.video;
    for (let i = 0; i < Math.max(target, posts.length); i++) {
      out.push({ kind, post: posts[i], extra: i >= target });
    }
  }
  return out;
}

/**
 * Contentkalender: per klant een checklist voor de week, op basis van het
 * weekdoel (standaard 1 foto/carrousel + 2 video's). Gevuld = geplaatst of
 * ingepland, leeg = moet nog gemaakt worden.
 */
export default function KalenderPage() {
  const [offset, setOffset] = useState(0);
  const [loaded, setLoaded] = useState<{ offset: number; data: PlansResponse } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const data = loaded?.data ?? null;
  const loading = loaded?.offset !== offset;

  useEffect(() => {
    let alive = true;
    postJson<PlansResponse>(`/api/content-plan?weeks=1&offset=${offset}`, undefined, "GET")
      .then((d) => {
        if (!alive) return;
        setLoaded({ offset, data: d });
        setError(null);
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : "Laden mislukt");
      });
    return () => {
      alive = false;
    };
  }, [offset]);

  const rows = useMemo(() => {
    if (!data) return [];
    return Object.entries(data.accounts)
      .filter(([, a]) => a.plan.active)
      .map(([id, a]) => ({ id, name: a.name, plan: a.plan, week: a.weeks[0] }))
      .filter((r) => r.week?.started)
      .sort((x, y) => Number(x.week.ok) - Number(y.week.ok) || x.name.localeCompare(y.name, "nl"));
  }, [data]);

  const inactive = data ? Object.values(data.accounts).filter((a) => !a.plan.active).length : 0;
  const later = data
    ? Object.values(data.accounts).filter((a) => a.plan.active && a.weeks[0] && !a.weeks[0].started)
    : [];
  const openSlots = rows.reduce((n, r) => n + r.week.total.missing, 0);
  const done = rows.filter((r) => r.week.ok).length;
  const monday = data?.weeks[0];

  return (
    <AppShell
      active="/kalender"
      title="Contentkalender"
      subtitle="Per klant de checklist voor de week. Vink af door te posten of in te plannen in SocialFlow."
      wide
    >
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1 rounded-xl border border-border bg-surface p-1">
          <button
            type="button"
            onClick={() => setOffset((o) => o - 1)}
            className="rounded-lg px-3 py-1.5 text-sm hover:bg-surface-2"
            aria-label="Vorige week"
          >
            ←
          </button>
          <span className="min-w-44 px-2 text-center text-sm">
            <span className="font-semibold">{weekTitle(offset)}</span>
            {monday && <span className="ml-1.5 text-muted">{weekRange(monday)}</span>}
          </span>
          <button
            type="button"
            onClick={() => setOffset((o) => o + 1)}
            className="rounded-lg px-3 py-1.5 text-sm hover:bg-surface-2"
            aria-label="Volgende week"
          >
            →
          </button>
        </div>
        {offset !== 0 && (
          <button type="button" onClick={() => setOffset(0)} className="text-sm text-muted underline-offset-2 hover:underline">
            Naar deze week
          </button>
        )}
        {data && (
          <p className="ml-auto text-sm">
            <span className={`font-semibold ${done < rows.length ? "text-amber-600" : "text-accent"}`}>
              {done}/{rows.length} klanten op schema
            </span>
            <span className="text-muted"> · nog {openSlots} {openSlots === 1 ? "post" : "posts"} te maken</span>
          </p>
        )}
      </div>

      {error && (
        <p className="mb-4 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-600">{error}</p>
      )}
      {!data && loading && <p className="text-sm text-muted">Kalender laden…</p>}

      <div className={`grid gap-4 md:grid-cols-2 xl:grid-cols-3 ${loading && data ? "opacity-60" : ""}`}>
        {rows.map((r) => (
          <div key={r.id} className="card flex flex-col gap-3 p-4">
            <div className="flex items-center justify-between gap-2">
              <p className="truncate font-semibold">{r.name}</p>
              <span
                className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                  r.week.ok ? "bg-accent/15 text-accent" : "bg-amber-500/15 text-amber-700"
                }`}
              >
                {r.week.ok ? "Op schema" : `Nog ${r.week.total.missing}`}
              </span>
            </div>

            <ul className="flex flex-col gap-1.5">
              {slotsFor(r.plan, r.week).map((s, i) => (
                <SlotRow key={i} slot={s} accountId={r.id} past={offset < 0} />
              ))}
            </ul>

            <div className="mt-auto flex gap-2 border-t border-border pt-3">
              <Link
                href={`/?account=${encodeURIComponent(r.id)}`}
                onClick={() => remember(r.id)}
                className="flex-1 rounded-lg bg-brand px-2 py-2 text-center text-xs font-semibold text-white hover:opacity-90"
              >
                Post maken
              </Link>
              <Link
                href={`/planning?account=${encodeURIComponent(r.id)}`}
                onClick={() => remember(r.id)}
                className="flex-1 rounded-lg border border-border px-2 py-2 text-center text-xs font-medium hover:bg-surface-2"
              >
                Planning
              </Link>
            </div>
          </div>
        ))}
      </div>

      {later.map((a) => (
        <p key={a.name} className="mt-5 text-xs text-muted">
          {a.name} telt mee vanaf de week van {a.plan.from && weekRange(a.plan.from)}.
        </p>
      ))}

      {data && rows.length === 0 && later.length === 0 && (
        <p className="text-sm text-muted">Geen klanten met een weekdoel. Zet het aan bij Klanten via &lsquo;Wijzig&rsquo;.</p>
      )}
      {inactive > 0 && (
        <p className="mt-5 text-xs text-muted">
          {inactive} {inactive === 1 ? "klant heeft" : "klanten hebben"} het weekdoel uit staan (zie Klanten).
        </p>
      )}
    </AppShell>
  );
}

function SlotRow({ slot, accountId, past }: { slot: Slot; accountId: string; past: boolean }) {
  const p = slot.post;
  const when = p
    ? new Date(p.when).toLocaleString("nl-NL", {
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: p.state === "planned" ? "2-digit" : undefined,
        minute: p.state === "planned" ? "2-digit" : undefined,
      })
    : "";
  return (
    <li
      className={`flex items-center gap-2.5 rounded-lg border px-2.5 py-2 text-xs ${
        p ? "border-border bg-surface" : past ? "border-red-500/30 bg-red-500/5" : "border-dashed border-border"
      }`}
    >
      <span
        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border text-[11px] font-bold ${
          p?.state === "posted"
            ? "border-accent bg-accent text-white"
            : p
              ? "border-accent bg-accent/15 text-accent"
              : "border-border"
        }`}
        title={p?.state === "posted" ? "Geplaatst" : p ? "Ingepland" : "Nog te maken"}
      >
        {p?.state === "posted" ? "✓" : p ? "◷" : ""}
      </span>
      {p?.thumb ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={p.thumb} alt="" className="h-8 w-8 shrink-0 rounded object-cover" />
      ) : null}
      <span className="min-w-0 flex-1">
        <span className="block font-medium">
          {KIND_LABEL[slot.kind]}
          {slot.extra && <span className="ml-1 font-normal text-muted">(extra)</span>}
        </span>
        <span className="block truncate text-muted">
          {p
            ? `${p.state === "posted" ? "Geplaatst" : "Ingepland"} · ${when}${p.subject && p.subject !== "(zonder onderwerp)" ? ` · ${p.subject}` : ""}`
            : past
              ? "Niet gehaald"
              : "Nog te maken"}
        </span>
      </span>
      {!p && !past && (
        <Link
          href={`/?account=${encodeURIComponent(accountId)}`}
          onClick={() => remember(accountId)}
          className="shrink-0 rounded-md border border-border px-2 py-1 font-medium hover:bg-surface-2"
        >
          Maken
        </Link>
      )}
    </li>
  );
}
