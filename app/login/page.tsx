import type { Metadata } from "next";
import Image from "next/image";
import { InfoPopover } from "@/app/_components/info-popover";
import { displayTheme } from "@/src/lib/display-theme";
import { getOperator } from "@/src/lib/auth";
import { safeReturnTo } from "@/src/lib/auth-types";
import { previewInvite, validToken } from "@/src/lib/workspace-members";
import { redirect } from "next/navigation";
import { LoginForm } from "./sign-in";
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Genaie — Built for commission marketers.",
  description: "Manage your WhatsApp groups, campaigns, and schedules in one place. Sign in to Genaie with Google.",
};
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
  const [invite, theme] = await Promise.all([inviteFor(returnTo), displayTheme()]);
  return <main className="login-page login-landing-page"><div className="login-aurora" aria-hidden="true">
    <span className="login-aurora-sky" />
    <span className="login-aurora-glow" />
    <span className="login-aurora-ember" />
    <span className="login-aurora-drift" />
    <span className="login-aurora-grain" />
  </div><section className="login-card login-landing-card" aria-labelledby="landing-title">
    <div className="login-landing-brand">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/logo.png" alt="" width="24" height="54" />
      <span>Genaie</span>
    </div>
    <div className="login-landing-message">
      <h1 id="landing-title">Built for <span className="login-landing-emphasis">commission marketers.</span></h1>
      <p>Manage your WhatsApp groups, campaigns, and schedules in one place.</p>
    </div>
    <section className="login-landing-sign-in" aria-labelledby="login-title">
      <div className="login-landing-sign-in-content">
        {invite ? <>
          <h2 id="login-title">Sign in to join {invite.workspaceName}</h2>
          <p>{invite.inviterName} invited you. Sign in with Google to accept.</p>
        </> : <>
          <div className="heading-with-info"><h2 id="login-title">Sign in to your console</h2><InfoPopover label="Your console">Manage your WhatsApp groups, campaigns and lines.</InfoPopover></div>
        </>}
        <LoginForm returnTo={returnTo} unavailable={unavailable} />
      </div>
    </section>
    <div className="login-landing-art" aria-hidden="true">
      <Image src={theme === "dark" ? "/images/social-stack-dark.png" : "/images/social-stack-light.png"}
        alt="" width={1254} height={1254} sizes="(max-width: 799px) calc(100vw - 34px), (max-width: 1136px) 55vw, 600px" priority />
    </div>
  </section></main>;
}
