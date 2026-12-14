import { readOnlyNotice } from "@/src/lib/workspace-view";
import { PageNotice } from "./console-status";
import type { Area } from "@/src/domains/workspace-access";

/** Publish access restrictions to the shared console deck. */
export async function ReadOnlyNotice({ area }: { area: Area }) {
  const notice = await readOnlyNotice(area);
  return notice ? <PageNotice id={`read-only:${area}`} heading="Controls are read-only" priority={90}>{notice}</PageNotice> : null;
}
