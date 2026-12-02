import { readOnlyNotice } from "@/src/lib/workspace-view";
import type { Area } from "@/src/domains/workspace-access";

/** One line under a page's heading when this person can look but not change. */
export async function ReadOnlyNotice({ area }: { area: Area }) {
  const notice = await readOnlyNotice(area);
  return notice ? <p className="banner banner-warning banner-slim" role="status">{notice}</p> : null;
}
