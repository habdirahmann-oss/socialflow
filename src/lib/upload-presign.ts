import { NextResponse } from "next/server";
import {
  handleUploadPresigned,
  type HandleUploadPresignedBody,
} from "@vercel/blob/client";
import { issueSignedToken } from "@vercel/blob";
import { useBlob, UPLOAD_CONTENT_TYPES, UPLOAD_PATH_RE, MAX_UPLOAD_BYTES } from "@/lib/media";

const SIGNED_TOKEN_TTL_MS = 15 * 60_000;

function bad(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

/**
 * Geeft een tijdelijke upload-URL voor één nieuw bestand (media/<uuid>.<ext>).
 * De aanroeper controleert zelf eerst de toegang (sessie of CRM-sleutel).
 */
export async function presignUpload(req: Request): Promise<Response> {
  let body: HandleUploadPresignedBody;
  try {
    body = await req.json();
  } catch {
    return bad("Ongeldige aanvraag");
  }
  // Alleen URL-uitgifte; upload-completed callbacks gebruiken we niet.
  if (!body || body.type !== "blob.generate-presigned-url") {
    return bad("Ongeldige aanvraag");
  }
  const pathname = body.payload?.pathname;
  if (typeof pathname !== "string" || !UPLOAD_PATH_RE.test(pathname)) {
    return bad("Ongeldig bestandspad");
  }
  if (!useBlob) {
    return bad("Blob-opslag is hier niet beschikbaar (lokale modus)");
  }

  try {
    const result = await handleUploadPresigned({
      body,
      request: req,
      webhookPublicKey: process.env.BLOB_WEBHOOK_PUBLIC_KEY || "unused",
      getSignedToken: async (path) => {
        if (!UPLOAD_PATH_RE.test(path)) throw new Error("Ongeldig bestandspad");
        const validUntil = Date.now() + SIGNED_TOKEN_TTL_MS;
        const token = await issueSignedToken({
          pathname: path,
          operations: ["put"],
          validUntil,
          allowedContentTypes: UPLOAD_CONTENT_TYPES,
          maximumSizeInBytes: MAX_UPLOAD_BYTES,
        });
        return {
          token,
          urlOptions: {
            validUntil,
            allowedContentTypes: UPLOAD_CONTENT_TYPES,
            maximumSizeInBytes: MAX_UPLOAD_BYTES,
          },
        };
      },
    });
    return NextResponse.json(result);
  } catch (e) {
    return bad(e instanceof Error ? e.message : "Upload-URL aanmaken mislukt");
  }
}
