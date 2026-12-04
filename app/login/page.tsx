import { InfoPopover } from "@/app/_components/info-popover";
import { getOperator } from "@/src/lib/auth";
import { safeReturnTo } from "@/src/lib/auth-types";
import { previewInvite, validToken } from "@/src/lib/workspace-members";
import { redirect } from "next/navigation";
import { LoginForm } from "./sign-in";
export const dynamic = "force-dynamic";
/**
 * Who is inviting, when sign-in was reached from an invite link, so the person
 * knows what the sign-in is for. Holding the link is the invitation, so its
 * workspace and inviter are shown; a closed or unreadable invite shows the plain card.
 */
async function inviteFor(returnTo: string) {
  const token = /^\/join\/([^/?#]+)$/.exec(returnTo)?.[1];
  if (!validToken(token)) return null;
  try {
    const invite = await previewInvite(token);
    return invite.state === "valid" ? invite : null;
  } catch { return null; }
}
export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const returnTo = safeReturnTo((await searchParams).returnTo);
  let unavailable = false;
  let operator;
  try { operator = await getOperator(); } catch { unavailable = true; }
  if (operator) redirect(returnTo);
  const invite = await inviteFor(returnTo);
  return <main className="login-page"><div className="login-aurora" aria-hidden="true">
    <span className="login-aurora-sky" />
    <span className="login-aurora-glow" />
    <span className="login-aurora-ember" />
    <span className="login-aurora-drift" />
    <span className="login-aurora-grain" />
  </div><section className="login-card" aria-labelledby="login-title">
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src="/logo.png" alt="" width="44" height="100" />
    <span className="login-brand">Genaie</span>
    {invite ? <>
      <h1 id="login-title">Sign in to join {invite.workspaceName}</h1>
      <p>{invite.inviterName} invited you. Sign in with Google to accept.</p>
    </> : <>
      <div className="heading-with-info"><h1 id="login-title">Sign in to your console</h1><InfoPopover label="Your console">Manage your WhatsApp groups, campaigns and lines.</InfoPopover></div>
    </>}
    <LoginForm returnTo={returnTo} unavailable={unavailable} />
  </section></main>;
}
