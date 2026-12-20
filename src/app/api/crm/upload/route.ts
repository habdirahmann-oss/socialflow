import { checkCrmKey } from "@/lib/crm-key";
import { presignUpload } from "@/lib/upload-presign";

export const runtime = "nodejs";

/**
 * POST /api/crm/upload: tijdelijke upload-URL voor media vanaf de Mac
 * (Command Center / scripts). Zet alleen een bestand klaar, plaatst niets.
 */
export async function POST(req: Request) {
  const denied = checkCrmKey(req);
  if (denied) return denied;
  return presignUpload(req);
}
