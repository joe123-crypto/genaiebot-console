import { requireOperator } from "@/src/lib/auth";
import { currentHome, previewInvite, validToken, type InviteState } from "@/src/lib/workspace-members";
import { AREAS, AREA_LABELS, roleLabel } from "@/src/domains/workspace-access";
import { AcceptInvite } from "./accept-invite";

export const dynamic = "force-dynamic";

const CLOSED: Record<Exclude<InviteState, "valid">, string> = {
  used: "This invite link has already been used.",
  expired: "This invite link has expired.",
  revoked: "This invite link was withdrawn.",
  missing: "This invite link is not valid.",
  full: "This workspace already has as many people as it can.",
};

/**
 * Where an invite link lands. It reads the invite and where the person is now,
 * and makes nothing: in particular it never calls getWorkspace, which would give
 * a first-time visitor a workspace of their own only for them to leave it.
 */
export default async function JoinPage({ params }: { params: Promise<{ token: string }> }) {
  const operator = await requireOperator();
  const { token } = await params;
  const [invite, home] = await Promise.all([
    validToken(token) ? previewInvite(token) : null,
    currentHome(operator),
  ]).catch(() => [undefined, null] as const);

  const card = (body: React.ReactNode) => <main className="login-page"><section className="login-card join-card" aria-labelledby="join-title">
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src="/logo.png" alt="" width="44" height="100" />
    <span className="login-brand">Genaie</span>
    {body}
  </section></main>;

  if (invite === undefined) return card(<><h1 id="join-title">Invite unavailable</h1>
    <p>The invite could not be read right now. Try the link again shortly.</p></>);
  if (!invite || invite.state !== "valid") return card(<><h1 id="join-title">Invite closed</h1>
    <p>{CLOSED[invite?.state === undefined || invite.state === "valid" ? "missing" : invite.state]} Ask whoever sent it for a new one.</p>
    <a className="btn" href="/">Go to your console</a></>);

  const writes = AREAS.filter((area) => invite.access[area] === "write");
  return card(<>
    <h1 id="join-title">Join {invite.workspaceName}</h1>
    <p>{invite.inviterName} invited you as {invite.role === "admin" ? "an admin" : "a member"}. You are signed in as {operator.email}.</p>
    <dl className="join-access">
      <dt>Role</dt><dd>{roleLabel(invite.role)}</dd>
      <dt>Can change</dt><dd>{writes.length ? writes.map((area) => AREA_LABELS[area]).join(", ") : "Nothing: view only"}</dd>
    </dl>
    <p>You will see this workspace&apos;s campaigns, groups, schedule and WhatsApp lines, and the other people in it will see
      any WhatsApp number you link.</p>
    {home && home.owns && home.others > 0 ? <p className="banner" role="alert">Other people are in the workspace you own,
      {` ${home.name}`}. Hand it over to one of them, or remove them, before you join another.</p>
      : home ? <p className="banner banner-warning">Joining takes you out of {home.name}.
        {home.owns ? home.hasBot ? " It is kept as it is, and its bot keeps running; you can go back to it by leaving this workspace."
          : " It is kept as it is; you can go back to it by leaving this workspace." : ""}</p> : null}
    {home && home.owns && home.others > 0 ? <a className="btn" href="/members">Manage your workspace</a>
      : <AcceptInvite token={token} workspaceName={invite.workspaceName} />}
  </>);
}
