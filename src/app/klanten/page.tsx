"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import AppShell from "@/components/AppShell";
import PlatformBadge from "@/components/PlatformBadge";
import { postJson } from "@/lib/client-fetch";
import type { PostView } from "@/lib/post-view";
import type { AccountInfo, AccountsResponse, HealthStatus } from "@/lib/types";
import type { ContentPlan, WeekProgress } from "@/lib/content-plan";
import {
  CHANNEL_ORDER,
  LS_ACCOUNT_KEY,
  channelHandle,
  formatWhen,
  healthWarnings,
  isConnected,
  platformName,
} from "../_components/composer-lib";

const DOT: Record<HealthStatus | "off", string> = {
  ok: "bg-accent",
  expiring: "bg-amber-500",
  needs_reauth: "bg-red-500",
  off: "bg-border",
};

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}

/** Vaste, rustige kleur per klant (op basis van het id). */
function avatarHue(id: string): number {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

function remember(id: string) {
  try {
    localStorage.setItem(LS_ACCOUNT_KEY, id);
  } catch {
    /* geen opslag: niet erg */
  }
}

/**
 * Bureau-overzicht: alle klanten in één scherm, met per klant de gekoppelde
 * kanalen, wat er gepland staat en wat aandacht nodig heeft.
 */
export default function KlantenPage() {
  const [data, setData] = useState<AccountsResponse | null>(null);
  const [pending, setPending] = useState<PostView[]>([]);
  const [recent, setRecent] = useState<PostView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(0);
  const [plans, setPlans] = useState<PlansResponse | null>(null);

  useEffect(() => {
    let alive = true;
    Promise.all([
      postJson<AccountsResponse>("/api/accounts", undefined, "GET"),
      postJson<{ posts?: PostView[] }>("/api/schedule?status=pending,processing", undefined, "GET"),
      postJson<{ entries?: PostView[] }>("/api/history", undefined, "GET").catch(() => ({
        entries: [] as PostView[],
      })),
    ])
      .then(([acc, sched, hist]) => {
        if (!alive) return;
        setData(acc);
        setPending(sched.posts || []);
        setRecent(hist.entries || []);
        setNow(Date.now());
        setError(null);
      })
      .then(() => postJson<PlansResponse>("/api/content-plan?weeks=2", undefined, "GET"))
      .then((p) => {
        if (alive && p) setPlans(p);
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : "Laden mislukt");
      });
    return () => {
      alive = false;
    };
  }, []);

  const accounts = useMemo(() => data?.accounts ?? [], [data]);

  const perAccount = useMemo(() => {
    const map = new Map<string, { next?: PostView; count: number; last?: PostView }>();
    for (const p of pending) {
      const cur = map.get(p.accountId) ?? { count: 0 };
      cur.count += 1;
      if (!cur.next || p.scheduledFor < cur.next.scheduledFor) cur.next = p;
      map.set(p.accountId, cur);
    }
    for (const p of recent) {
      const cur = map.get(p.accountId) ?? { count: 0 };
      // history komt nieuwste eerst binnen
      if (!cur.last) cur.last = p;
      map.set(p.accountId, cur);
    }
    return map;
  }, [pending, recent]);

  const attention = useMemo(
    () =>
      accounts.filter(
        (a) =>
          healthWarnings(a, now).length > 0 ||
          a.pageChoiceRequired ||
          !CHANNEL_ORDER.some((pid) => isConnected(a, pid)),
      ).length,
    [accounts, now],
  );

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? accounts.filter((a) => a.name.toLowerCase().includes(q)) : accounts;
    return [...list].sort((a, b) => a.name.localeCompare(b.name, "nl"));
  }, [accounts, query]);

  const max = data?.maxAccounts ?? 50;
  const atMax = accounts.length >= max;

  const addClient = async () => {
    if (!newName.trim() || busy) return;
    setBusy(true);
    try {
      const created = await postJson<{ id: string }>("/api/accounts", { name: newName.trim() });
      remember(created.id);
      // meteen door naar Kanalen om de socials van de nieuwe klant te koppelen
      window.location.href = `/verbindingen?account=${encodeURIComponent(created.id)}`;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Klant toevoegen mislukt");
      setBusy(false);
    }
  };

  const savePlan = async (accountId: string, patch: Partial<ContentPlan>) => {
    try {
      await postJson("/api/content-plan", { accountId, ...patch }, "PUT");
      setPlans(await postJson<PlansResponse>("/api/content-plan?weeks=2", undefined, "GET"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Weekdoel opslaan mislukt");
    }
  };

  const activePlans = plans
    ? Object.values(plans.accounts).filter((p) => p.plan.active && p.weeks[0]?.started)
    : [];
  const onTrack = activePlans.filter((p) => p.weeks[0]?.ok).length;

  const connectedTotal = accounts.reduce(
    (n, a) => n + CHANNEL_ORDER.filter((pid) => isConnected(a, pid)).length,
    0,
  );

  return (
    <AppShell
      active="/klanten"
      title="Klanten"
      subtitle="Al je klanten in één overzicht. Kies een klant om te posten, te plannen of kanalen te koppelen."
      wide
      actions={
        <button
          type="button"
          disabled={atMax}
          onClick={() => setAdding(true)}
          className="rounded-lg bg-brand px-3.5 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-40"
          title={atMax ? `Maximaal ${max} klanten` : undefined}
        >
          + Klant toevoegen
        </button>
      }
    >
      {error && (
        <p className="mb-4 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-600">
          {error}
        </p>
      )}

      {adding && (
        <form
          className="card mb-5 flex flex-wrap items-center gap-2 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            void addClient();
          }}
        >
          <input
            autoFocus
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Naam van de klant of het merk"
            maxLength={80}
            className="min-w-0 flex-1 rounded-lg border border-border bg-surface px-3 py-2 text-sm"
          />
          <button
            type="submit"
            disabled={!newName.trim() || busy}
            className="rounded-lg bg-brand px-3.5 py-2 text-sm font-semibold text-white disabled:opacity-40"
          >
            {busy ? "Bezig…" : "Toevoegen en kanalen koppelen"}
          </button>
          <button
            type="button"
            onClick={() => {
              setAdding(false);
              setNewName("");
            }}
            className="rounded-lg border border-border px-3 py-2 text-sm hover:bg-surface-2"
          >
            Annuleren
          </button>
        </form>
      )}

      {/* kerncijfers */}
      <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Klanten" value={data ? `${accounts.length}` : "…"} hint={`max. ${max}`} />
        <Stat label="Kanalen gekoppeld" value={data ? `${connectedTotal}` : "…"} />
        <Stat
          label="Weekdoel deze week"
          value={plans ? `${onTrack}/${activePlans.length}` : "…"}
          hint="klanten op schema"
          tone={plans && onTrack < activePlans.length ? "warn" : undefined}
        />
        <Stat
          label="Aandacht nodig"
          value={data ? `${attention}` : "…"}
          tone={attention > 0 ? "warn" : undefined}
        />
      </div>

      {accounts.length > 6 && (
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Zoek een klant…"
          className="mb-4 w-full max-w-sm rounded-lg border border-border bg-surface px-3 py-2 text-sm"
        />
      )}

      {!data && !error && <p className="text-sm text-muted">Klanten laden…</p>}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {shown.map((a) => (
          <ClientCard
            key={a.id}
            account={a}
            info={perAccount.get(a.id)}
            now={now}
            plan={plans?.accounts[a.id]}
            onSavePlan={(patch) => savePlan(a.id, patch)}
          />
        ))}
      </div>

      {data && shown.length === 0 && (
        <p className="text-sm text-muted">Geen klant gevonden voor &lsquo;{query}&rsquo;.</p>
      )}
    </AppShell>
  );
}

function Stat({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: "warn";
}) {
  return (
    <div className="card px-4 py-3">
      <p className="text-xs text-muted">{label}</p>
      <p className={`mt-1 text-2xl font-semibold ${tone === "warn" ? "text-amber-600" : ""}`}>
        {value}
        {hint && <span className="ml-1.5 text-xs font-normal text-muted">{hint}</span>}
      </p>
    </div>
  );
}

function ClientCard({
  account: a,
  info,
  now,
  plan,
  onSavePlan,
}: {
  account: AccountInfo;
  info?: { next?: PostView; count: number; last?: PostView };
  now: number;
  plan?: { plan: ContentPlan; weeks: WeekProgress[] };
  onSavePlan: (patch: Partial<ContentPlan>) => Promise<void>;
}) {
  const warnings = healthWarnings(a, now);
  const connected = CHANNEL_ORDER.filter((pid) => isConnected(a, pid));
  const id = encodeURIComponent(a.id);
  const hue = avatarHue(a.id);

  return (
    <div className="card flex flex-col gap-4 p-4">
      <div className="flex items-center gap-3">
        <span
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-sm font-semibold"
          style={{ background: `hsl(${hue} 70% 94%)`, color: `hsl(${hue} 55% 35%)` }}
        >
          {initials(a.name)}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold">{a.name}</p>
          <p className="text-xs text-muted">
            {connected.length === 0
              ? "Nog geen kanalen gekoppeld"
              : `${connected.length} van ${CHANNEL_ORDER.length} kanalen gekoppeld`}
          </p>
        </div>
      </div>

      <ul className="flex flex-col gap-1.5">
        {CHANNEL_ORDER.map((pid) => {
          const on = isConnected(a, pid);
          const status: HealthStatus | "off" = on ? (a.health?.[pid]?.status ?? "ok") : "off";
          const handle = on ? channelHandle(a, pid) : null;
          return (
            <li key={pid} className="flex items-center gap-2 text-xs">
              <span className={on ? "" : "opacity-35 grayscale"}>
                <PlatformBadge id={pid} />
              </span>
              <span className={`min-w-0 flex-1 truncate ${on ? "" : "text-muted"}`}>
                {handle || (on ? platformName(pid) : "niet gekoppeld")}
              </span>
              <span className={`h-2 w-2 shrink-0 rounded-full ${DOT[status]}`} />
            </li>
          );
        })}
      </ul>

      {(warnings.length > 0 || a.pageChoiceRequired) && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800">
          {a.pageChoiceRequired && <p>Facebook: kies welke pagina bij deze klant hoort</p>}
          {warnings.map((w) => (
            <p key={w.platform + w.text}>{w.text}</p>
          ))}
        </div>
      )}

      {plan && <WeekGoal data={plan} onSave={onSavePlan} />}

      <div className="flex flex-col gap-1 border-t border-border pt-3 text-xs">
        <p>
          <span className="text-muted">Volgende post: </span>
          {info?.next ? (
            <span className="font-medium">{formatWhen(info.next.scheduledFor)}</span>
          ) : (
            <span className="text-muted">niets gepland</span>
          )}
          {info && info.count > 1 && <span className="text-muted"> (+{info.count - 1} meer)</span>}
        </p>
        <p className="truncate">
          <span className="text-muted">Laatste post: </span>
          {info?.last ? (
            <span title={info.last.subject}>
              {new Date(info.last.createdAt ?? info.last.scheduledFor).toLocaleDateString("nl-NL", {
                day: "numeric",
                month: "short",
              })}
              {info.last.subject ? `, ${info.last.subject}` : ""}
            </span>
          ) : (
            <span className="text-muted">nog niets</span>
          )}
        </p>
      </div>

      <div className="mt-auto grid grid-cols-3 gap-2">
        <Link
          href={`/?account=${id}`}
          onClick={() => remember(a.id)}
          className="rounded-lg bg-brand px-2 py-2 text-center text-xs font-semibold text-white hover:opacity-90"
        >
          Nieuwe post
        </Link>
        <Link
          href={`/planning?account=${id}`}
          onClick={() => remember(a.id)}
          className="rounded-lg border border-border px-2 py-2 text-center text-xs font-medium hover:bg-surface-2"
        >
          Planning
        </Link>
        <Link
          href={`/verbindingen?account=${id}`}
          onClick={() => remember(a.id)}
          className="rounded-lg border border-border px-2 py-2 text-center text-xs font-medium hover:bg-surface-2"
        >
          Kanalen
        </Link>
      </div>
    </div>
  );
}

type PlansResponse = {
  weeks: string[];
  accounts: Record<string, { plan: ContentPlan; weeks: WeekProgress[] }>;
};

const WEEK_LABEL = ["Deze week", "Volgende week"];

/** Weekdoel: per week de vakjes foto/carrousel en video, gevuld = geplaatst, half = ingepland. */
function WeekGoal({
  data,
  onSave,
}: {
  data: { plan: ContentPlan; weeks: WeekProgress[] };
  onSave: (patch: Partial<ContentPlan>) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [visual, setVisual] = useState(data.plan.visual);
  const [video, setVideo] = useState(data.plan.video);
  const [active, setActive] = useState(data.plan.active);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    await onSave({ visual, video, active });
    setSaving(false);
    setEditing(false);
  };

  return (
    <div className="flex flex-col gap-2 border-t border-border pt-3 text-xs">
      <div className="flex items-center justify-between">
        <p className="font-medium">
          Weekdoel{" "}
          <span className="font-normal text-muted">
            {data.plan.active
              ? `${data.plan.visual + data.plan.video} posts: ${data.plan.visual} foto/carrousel, ${data.plan.video} video`
              : "uit"}
          </span>
        </p>
        <button
          type="button"
          onClick={() => setEditing((v) => !v)}
          className="text-muted underline-offset-2 hover:underline"
        >
          {editing ? "Sluiten" : "Wijzig"}
        </button>
      </div>

      {editing && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-2/60 p-2">
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            Aan
          </label>
          <label className="flex items-center gap-1">
            Foto/carrousel
            <input
              type="number"
              min={0}
              max={21}
              value={visual}
              onChange={(e) => setVisual(Math.max(0, Math.min(21, Number(e.target.value) || 0)))}
              className="w-12 rounded border border-border bg-surface px-1 py-0.5"
            />
          </label>
          <label className="flex items-center gap-1">
            Video
            <input
              type="number"
              min={0}
              max={21}
              value={video}
              onChange={(e) => setVideo(Math.max(0, Math.min(21, Number(e.target.value) || 0)))}
              className="w-12 rounded border border-border bg-surface px-1 py-0.5"
            />
          </label>
          <button
            type="button"
            disabled={saving}
            onClick={() => void save()}
            className="rounded bg-brand px-2 py-1 font-semibold text-white disabled:opacity-40"
          >
            {saving ? "Opslaan…" : "Opslaan"}
          </button>
        </div>
      )}

      {data.plan.active &&
        data.weeks.map((w, i) => (
          <div key={w.week} className="flex items-center gap-2">
            <span className="w-24 shrink-0 text-muted">{WEEK_LABEL[i] ?? w.week}</span>
            <Slots label="Foto" p={w.visual} />
            <Slots label="Video" p={w.video} />
            <span
              className={`ml-auto shrink-0 font-medium ${!w.started ? "text-muted" : w.ok ? "text-accent" : i === 0 ? "text-amber-600" : "text-muted"}`}
            >
              {!w.started ? "telt nog niet mee" : w.ok ? "op schema" : `nog ${w.total.missing}`}
            </span>
          </div>
        ))}
    </div>
  );
}

/** Vakjes per type: vol = geplaatst, gestreept = ingepland, leeg = nog nodig. */
function Slots({ label, p }: { label: string; p: WeekProgress["visual"] }) {
  const n = Math.max(p.target, p.posted + p.planned);
  return (
    <span className="flex items-center gap-1" title={`${label}: ${p.posted} geplaatst, ${p.planned} ingepland, doel ${p.target}`}>
      <span className="text-muted">{label}</span>
      {Array.from({ length: n }, (_, i) => (
        <span
          key={i}
          className={`h-2.5 w-2.5 rounded-sm border ${
            i < p.posted
              ? "border-accent bg-accent"
              : i < p.posted + p.planned
                ? "border-accent bg-accent/35"
                : "border-border bg-transparent"
          }`}
        />
      ))}
    </span>
  );
}
