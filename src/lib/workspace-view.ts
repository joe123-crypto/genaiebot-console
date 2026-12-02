import "server-only";
import { getOperator } from "./auth";
import { getWorkspace, type Workspace } from "./workspace";
import { can, headcount, memberOf, noWriteReason, roleLabel, type Area, type Member } from "@/src/domains/workspace-access";

/**
 * What a page shows the signed-in person about their own access. The screens'
 * half only: every write is checked again on the server (`./workspace-guard`),
 * so this decides what is offered, never what is allowed.
 */

export async function viewerOf(workspace?: Workspace | null): Promise<Pick<Member, "role" | "access"> | null> {
  const [operator, current] = await Promise.all([getOperator(), workspace === undefined ? getWorkspace() : workspace]);
  return operator && current ? memberOf(current, operator.uid) : null;
}

/** Whether the signed-in person may change `area`, before the console's own switch. */
export async function mayWrite(area: Area, workspace?: Workspace | null): Promise<boolean> {
  return can(await viewerOf(workspace), area, "write");
}

/** The sentence a page shows above controls it has turned off for this person, or null. */
export async function readOnlyNotice(area: Area, workspace?: Workspace | null): Promise<string | null> {
  const viewer = await viewerOf(workspace);
  return viewer && !can(viewer, area, "write") ? noWriteReason(area) : null;
}

/**
 * The line under the person's name in the sidebar. Someone alone in their
 * workspace sees their email, as everyone did before teammates; someone who
 * shares one sees their role in it too.
 */
export async function sidebarMeta(email: string, workspace?: Workspace | null): Promise<string> {
  const current = workspace === undefined ? await getWorkspace().catch(() => null) : workspace;
  if (!current || headcount(current) < 2) return email;
  const viewer = await viewerOf(current);
  return viewer ? `${roleLabel(viewer.role)} · ${email}` : email;
}
