import { kvGet, kvSet, kvUpdate, withLock } from "./store";
import { APP_URL } from "./config";
import { fetchCover, fetchJson, fetchRaw, sleep, videoContentType, HttpError } from "./http";
import type { MediaCover } from "./types";
import {
  REFRESH_LOCK,
  errorText,
  isTransientError,
  toHealth,
  type ChannelHealth,
  type TokenHealthFields,
} from "./token-status";

/* ---------------- Config ---------------- */

export const YT = {
  clientId: process.env.GOOGLE_CLIENT_ID || "",
  clientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
  appUrl: APP_URL,
};

export const YT_REDIRECT_URI = `${YT.appUrl}/api/auth/youtube/callback`;
export const YT_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
].join(" ");

export function youtubeConfigured(): boolean {
  return Boolean(YT.clientId && YT.clientSecret);
}

/* ---------------- OAuth ---------------- */

export function youtubeLoginUrl(state: string): string {
  const params = new URLSearchParams({
    client_id: YT.clientId,
    redirect_uri: YT_REDIRECT_URI,
    response_type: "code",
    scope: YT_SCOPES,
    access_type: "offline",
    prompt: "consent",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

interface GoogleTokens {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

export async function youtubeExchangeCode(code: string): Promise<GoogleTokens> {
  const data = await fetchJson<Partial<GoogleTokens>>(
    "https://oauth2.googleapis.com/token",
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: YT.clientId,
        client_secret: YT.clientSecret,
        code,
        grant_type: "authorization_code",
        redirect_uri: YT_REDIRECT_URI,
      }),
    },
    { label: "Google token-uitwisseling" },
  );
  if (!data.access_token) throw new Error("Google token-uitwisseling mislukt");
  return data as GoogleTokens;
}

export async function youtubeRefresh(refreshToken: string): Promise<GoogleTokens> {
  const data = await fetchJson<Partial<GoogleTokens>>(
    "https://oauth2.googleapis.com/token",
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: YT.clientId,
        client_secret: YT.clientSecret,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }),
    },
    { label: "Google token-verversing" },
  );
  if (!data.access_token) throw new Error("Google token-verversing mislukt");
  return data as GoogleTokens;
}

export async function youtubeChannel(
  accessToken: string,
): Promise<{ id: string; title: string }> {
  const data = await fetchJson<{
    items?: { id: string; snippet?: { title?: string } }[];
  }>(
    "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true",
    { headers: { authorization: `Bearer ${accessToken}` } },
    { label: "YouTube-kanaal ophalen" },
  );
  const ch = data.items?.[0];
  if (!ch) throw new Error("Geen YouTube-kanaal gevonden op dit Google-account");
  return { id: ch.id, title: ch.snippet?.title || "YouTube-kanaal" };
}

/** Lees-only controle (testmodus): werkt het YouTube-token nog? */
export async function checkYouTube(accessToken: string, timeoutMs = 5000): Promise<void> {
  const data = await fetchJson<{ items?: unknown[] }>(
    "https://www.googleapis.com/youtube/v3/channels?part=id&mine=true",
    { headers: { authorization: `Bearer ${accessToken}` } },
    { label: "YouTube-koppeling", timeoutMs },
  );
  if (!data.items?.length) {
    throw new Error("YouTube-koppeling: geen kanaal gevonden op dit Google-account");
  }
}

/* ---------------- Opslag per account ---------------- */

export interface YouTubeConnection extends TokenHealthFields {
  accessToken: string;
  refreshToken: string;
  /** Verloopmoment van het access-token (ms) — wordt automatisch ververst. */
  expiresAt: number;
  channelId: string;
  channelTitle: string;
  obtainedAt: number;
}

type YtStoreMap = Record<string, YouTubeConnection>;
const KEY = "youtube-tokens";

export async function saveYouTubeConnection(
  accountId: string,
  conn: YouTubeConnection,
): Promise<void> {
  await kvUpdate<YtStoreMap>(KEY, (cur) => ({ ...(cur ?? {}), [accountId]: conn }));
}

/** Leest de opgeslagen koppeling zónder te verversen (bv. in de OAuth-callback). */
export async function peekYouTubeConnection(
  accountId: string,
): Promise<YouTubeConnection | null> {
  const map = (await kvGet<YtStoreMap>(KEY)) ?? {};
  return map[accountId] || null;
}

/** Zet de YouTube-koppeling van dit account op 'opnieuw verbinden nodig'. */
export async function markYouTubeNeedsReauth(
  accountId: string,
  lastError: string,
): Promise<void> {
  await kvUpdate<YtStoreMap>(KEY, (cur) => {
    const map = cur ?? {};
    const c = map[accountId];
    if (c) map[accountId] = { ...c, status: "needs_reauth", lastError, checkedAt: Date.now() };
    return map;
  });
}

const refreshDue = (c: YouTubeConnection, now: number) =>
  c.status !== "needs_reauth" && now > c.expiresAt - 5 * 60_000;

/**
 * Laadt de koppeling en ververst het access-token als het (bijna) verlopen is,
 * onder `lock:youtube-tokens`. Definitieve fout (invalid_grant, geen
 * refresh-token) → status needs_reauth + lastError.
 */
export async function loadYouTubeConnection(
  accountId: string,
): Promise<YouTubeConnection | null> {
  const map = (await kvGet<YtStoreMap>(KEY)) ?? {};
  const conn = map[accountId] || null;
  if (!conn) return null;
  if (!refreshDue(conn, Date.now())) return conn;
  try {
    return await withLock(
      `lock:${KEY}`,
      async () => {
        const fresh = (await kvGet<YtStoreMap>(KEY)) ?? {};
        const cur = fresh[accountId];
        if (!cur) return null;
        const now = Date.now();
        if (!refreshDue(cur, now)) return cur; // al ververst door een ander
        let updated: YouTubeConnection;
        if (!cur.refreshToken) {
          updated = {
            ...cur,
            checkedAt: now,
            status: "needs_reauth",
            lastError: "Geen refresh-token opgeslagen — opnieuw koppelen",
          };
        } else {
          try {
            const t = await youtubeRefresh(cur.refreshToken);
            updated = {
              ...cur,
              accessToken: t.access_token,
              // Google stuurt zelden een nieuw refresh-token; anders het oude houden
              refreshToken: t.refresh_token || cur.refreshToken,
              expiresAt: now + (t.expires_in || 3600) * 1000,
              checkedAt: now,
              status: "ok",
            };
            delete updated.lastError;
          } catch (e) {
            updated = isTransientError(e)
              ? { ...cur, checkedAt: now, lastError: errorText(e) } // later opnieuw
              : { ...cur, checkedAt: now, status: "needs_reauth", lastError: errorText(e) };
          }
        }
        fresh[accountId] = updated;
        await kvSet(KEY, fresh);
        return updated;
      },
      REFRESH_LOCK,
    );
  } catch {
    return conn; // opslag bezet: laat de post-poging de echte fout tonen
  }
}

/** Lees-only controle (dagelijkse health-run). HTTP 401 → needs_reauth. */
export async function checkYouTubeTokenHealth(accountId: string): Promise<void> {
  const conn = await loadYouTubeConnection(accountId); // ververst indien nodig
  if (!conn || conn.status === "needs_reauth") return;
  try {
    await checkYouTube(conn.accessToken, 5000);
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) {
      await markYouTubeNeedsReauth(accountId, errorText(e));
    }
  }
}

/** Gezondheid: refresh-tokens van Google verlopen niet vanzelf. */
export function youtubeHealth(conn: YouTubeConnection, now = Date.now()): ChannelHealth {
  return toHealth(
    { status: conn.status, lastError: conn.lastError, connectedAt: conn.obtainedAt },
    now,
  );
}

export async function clearYouTubeConnection(accountId: string): Promise<void> {
  await kvUpdate<YtStoreMap>(KEY, (cur) => {
    const map = cur ?? {};
    delete map[accountId];
    return map;
  });
}

/* ---------------- Short / video uploaden ---------------- */

export type YouTubePlacement = "short" | "video";

/** YouTube weigert '<' en '>' in titel en beschrijving. */
const clean = (s: string) => s.replace(/[<>]/g, "").trim();

/** Kort af op tekens (niet halverwege een emoji). */
function cutChars(s: string, max: number): string {
  const chars = Array.from(s);
  return chars.length <= max ? s : chars.slice(0, max).join("").trimEnd();
}

/** Kort af op UTF-8 bytes (YouTube: beschrijving max 5000 bytes). */
function cutBytes(s: string, max: number): string {
  if (Buffer.byteLength(s, "utf8") <= max) return s;
  let out = "";
  let bytes = 0;
  for (const ch of s) {
    const b = Buffer.byteLength(ch, "utf8");
    if (bytes + b > max) break;
    out += ch;
    bytes += b;
  }
  return out;
}

export function youtubeMetadata(
  title: string,
  description: string,
  placement: YouTubePlacement,
): { title: string; description: string } {
  let t = clean(title) || "Nieuwe video";
  if (placement === "short") {
    // #Shorts in de titel helpt verticale video's als Short te laten verschijnen
    t = /#shorts/i.test(t) ? cutChars(t, 100) : `${cutChars(t, 92)} #Shorts`;
  } else {
    t = cutChars(t, 100);
  }
  return { title: t, description: cutBytes(clean(description), 5000) };
}

/** Upload-tijd: genoeg voor grote video's, maar binnen de functie-limiet (300 s). */
const YT_UPLOAD_TIMEOUT_MS = 200_000;

/**
 * Upload via YouTube's resumable upload, met de video als stream: de video
 * gaat in stukjes van Blob door naar YouTube en staat nooit in z'n geheel in
 * het geheugen (een video van ~230 MB liet de functie anders vastlopen).
 */
export async function postToYouTube(
  conn: YouTubeConnection,
  videoUrl: string,
  title: string,
  description: string,
  placement: YouTubePlacement = "short",
  cover?: MediaCover,
  deadline: number = Date.now() + 265_000,
): Promise<{ id: string; url: string; privacyStatus?: string; note?: string }> {
  const src = await fetchRaw(videoUrl, {}, { label: "Video ophalen", timeoutMs: YT_UPLOAD_TIMEOUT_MS });
  const length = Number(src.headers.get("content-length") || "0");
  if (!src.body || !length) throw new Error("Video ophalen: onbekende bestandsgrootte");
  const contentType = videoContentType(src.headers.get("content-type"), videoUrl);
  const meta = youtubeMetadata(title, description, placement);

  // 1. Uploadsessie starten met de metadata.
  const init = await fetchRaw(
    "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${conn.accessToken}`,
        "content-type": "application/json; charset=UTF-8",
        "x-upload-content-type": contentType,
        "x-upload-content-length": String(length),
      },
      body: JSON.stringify({
        snippet: { title: meta.title, description: meta.description },
        status: { privacyStatus: "public", selfDeclaredMadeForKids: false },
      }),
    },
    { label: "YouTube-upload starten" },
  );
  const uploadUrl = init.headers.get("location");
  if (!uploadUrl) throw new Error("YouTube-upload starten: geen upload-adres ontvangen");

  // 2. De video zelf als stream doorsturen.
  const data = await fetchJson<{ id?: string; status?: { privacyStatus?: string } }>(
    uploadUrl,
    {
      method: "PUT",
      headers: { "content-type": contentType, "content-length": String(length) },
      body: src.body,
      duplex: "half",
    } as RequestInit,
    { label: "YouTube-upload", timeoutMs: YT_UPLOAD_TIMEOUT_MS },
  );
  if (!data.id) throw new Error("YouTube-upload: geen video-id ontvangen");
  // De video staat er al: een mislukte thumbnail is een opmerking, geen fout.
  const note = cover
    ? await setYouTubeThumbnail(conn, data.id, cover, deadline).then(
        () => undefined,
        thumbnailNote,
      )
    : undefined;
  return {
    id: data.id,
    url:
      placement === "short"
        ? `https://youtube.com/shorts/${data.id}`
        : `https://www.youtube.com/watch?v=${data.id}`,
    privacyStatus: data.status?.privacyStatus,
    ...(note ? { note } : {}),
  };
}

function thumbnailNote(e: unknown): string {
  if (e instanceof HttpError && e.status === 403) {
    return "thumbnail niet gezet: dit kanaal mag dat nog niet, bevestig het telefoonnummer op youtube.com/verify";
  }
  return `thumbnail niet gezet (${errorText(e)})`;
}

/** Zoveel tijd houden we over voor het instellen van de thumbnail zelf. */
const THUMB_SET_MS = 30_000;
/** Langer dan dit wachten we niet tot YouTube de video verwerkt heeft. */
const THUMB_WAIT_MS = 90_000;

/**
 * Zet de thumbnail. Bij Shorts blijft hij alleen staan als YouTube de video al
 * verwerkt heeft, dus daar wachten we eerst op (zolang er tijd is).
 */
async function setYouTubeThumbnail(
  conn: YouTubeConnection,
  videoId: string,
  cover: MediaCover,
  deadline: number,
): Promise<void> {
  const headers = { authorization: `Bearer ${conn.accessToken}` };
  const image = await fetchCover(cover);
  const until = Math.min(Date.now() + THUMB_WAIT_MS, deadline - THUMB_SET_MS);
  const qs = new URLSearchParams({ part: "processingDetails", id: videoId });
  while (Date.now() + 5000 < until) {
    await sleep(5000);
    const d = await fetchJson<{
      items?: { processingDetails?: { processingStatus?: string } }[];
    }>(`https://www.googleapis.com/youtube/v3/videos?${qs}`, { headers }, {
      label: "YouTube-verwerking",
      timeoutMs: 10_000,
    }).catch(() => null);
    const status = d?.items?.[0]?.processingDetails?.processingStatus;
    if (status && status !== "processing") break;
  }
  await fetchJson(
    `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?${new URLSearchParams({ videoId })}`,
    { method: "POST", headers: { ...headers, "content-type": "image/jpeg" }, body: image },
    { label: "YouTube-thumbnail", timeoutMs: 25_000 },
  );
}
