import { readConfig } from '@/lib/config';
import { buildHealthPayload } from '@/lib/health';
import { VERSION } from '@/lib/version';

// Opt out of static prerendering so the build machine's PROFILE is never baked
// into the image; the same digest must work for every profile at runtime.
export const dynamic = 'force-dynamic';

export function GET(): Response {
  return Response.json(buildHealthPayload(readConfig(process.env), VERSION));
}
