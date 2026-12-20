import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { presignUpload } from "@/lib/upload-presign";
import {
  useBlob,
  APP_URL,
  UPLOAD_MIME,
  MAX_UPLOAD_BYTES,
  normalizeMime,
  saveLocalStream,
} from "@/lib/media";

/**
 * Directe uploads vanuit de browser.
 *
 * - Blob-modus (Vercel): de browser vraagt hier een presigned PUT-URL op
 *   (handleUploadPresigned + issueSignedToken, werkt met OIDC/BLOB_STORE_ID)
 *   en uploadt het bestand daarna rechtstreeks naar Vercel Blob. Deze route
 *   ziet het bestand zelf dus nooit (geen 4,5 MB-limiet).
 * - Lokale modus (ontwikkelen zonder Blob): POST ?local=1 met het ruwe bestand
 *   als body; wordt in .data/media opgeslagen.
 *
 * Let op: deze route staat buiten de proxy-matcher (die buffert bodies tot
 * 10 MB), daarom controleert hij de sessie hier zelf.
 */

export const runtime = "nodejs";

function bad(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

export async function GET(req: Request) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  return NextResponse.json({ mode: useBlob ? "blob" : "local" });
}

export async function POST(req: Request) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  if (new URL(req.url).searchParams.get("local") === "1") {
    return localUpload(req);
  }

  return presignUpload(req);
}

/** Lokale modus: ruwe body → .data/media → publieke /api/media-URL. */
async function localUpload(req: Request) {
  if (useBlob || process.env.VERCEL) {
    return bad("Lokale upload is uitgeschakeld op deze server", 403);
  }
  const mime = normalizeMime(req.headers.get("content-type"));
  if (!UPLOAD_MIME[mime]) {
    return bad("Bestandstype niet toegestaan (alleen JPG, PNG, MP4 of MOV)");
  }
  const len = Number(req.headers.get("content-length") || "0");
  if (len > MAX_UPLOAD_BYTES) return bad("Bestand te groot (max 500 MB)", 413);
  if (!req.body) return bad("Leeg bestand");
  try {
    const id = await saveLocalStream(req.body, mime);
    return NextResponse.json({ url: `${APP_URL}/api/media/${id}` });
  } catch (e) {
    return bad(e instanceof Error ? e.message : "Opslaan mislukt");
  }
}
