import { requireOperator } from "@/src/lib/auth";
import { loadWorkspace, requireWorkspace } from "@/src/lib/workspace";
import { listInvites, peopleOf, type InviteSummary } from "@/src/lib/workspace-members";
import { MAX_MEMBERS, canManageMembers, memberOf } from "@/src/domains/workspace-access";
import { Shell } from "@/app/_components/shell-wrapper";
import { PageHead } from "@/app/_components/ui";
import { MembersManager } from "./_components/members-manager";

export const dynamic = "force-dynamic";

/**
 * Who is in this workspace and what each of them can change. Everyone in it
 * can see the list; the owner and admins can invite, change and remove people.
 * It asks the bot nothing: every value is the console's own registry.
 */
export default async function MembersPage() {
  const operator = await requireOperator();
  // Past the cache: who is in the workspace is what this page is for, and
  // someone may have accepted an invite a moment ago.
  const workspace = await requireWorkspace().then((cached) =>
    loadWorkspace(operator, { fresh: true }).then((fresh) => fresh.id === cached.id ? fresh : cached, () => cached));
  const viewer = memberOf(workspace, operator.uid);
  const manages = canManageMembers(viewer);
  const [people, invites] = await Promise.all([
    peopleOf(workspace),
    manages ? listInvites(workspace).catch((): InviteSummary[] | null => null) : Promise.resolve([] as InviteSummary[]),
  ]);
  return (
    <Shell contentMaxWidth={980}>
      <PageHead title="Members" subtitle={`Up to ${MAX_MEMBERS} people can share this workspace: its bot, WhatsApp lines, groups, campaigns and schedule.`} />
      <MembersManager
        self={operator.uid}
        viewerRole={viewer?.role ?? "member"}
        workspaceName={workspace.name}
        people={people}
        invites={invites}
      />
    </Shell>
  );
}
