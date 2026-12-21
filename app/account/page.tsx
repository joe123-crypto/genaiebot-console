import { InfoPopover } from "@/app/_components/info-popover";

import type { ReactNode } from "react";
import { requireOperator } from "@/src/lib/auth";
import { requireWorkspace } from "@/src/lib/workspace";
import { signUpDate } from "@/src/lib/account-profile";
import { botRemovalOf } from "@/src/lib/bot-teardown";
import { displayTimezone } from "@/src/lib/display-timezone";
import { avatarInitial } from "@/src/lib/format";
import { Shell } from "@/app/_components/shell-wrapper";
import { PageHead, Section } from "@/app/_components/ui";
import { DeleteAccountCard, type SharedStanding } from "@/app/_components/delete-account-card";
import { ownedLeftBehind } from "@/src/lib/account-deletion";
import { headcount, memberOf, roleLabel } from "@/src/domains/workspace-access";
import { SignOut } from "@/app/_components/sign-out";

export const dynamic = "force-dynamic";

/** A date the way a person says it, on the clock this browser is reading. */
function Day({ at, zone }: { at: string | null; zone: string }) {
  if (!at) return <>Not recorded</>;
  return (
    <time dateTime={at}>
      {new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: zone }).format(new Date(at))}
    </time>
  );
}

/** One part of the page: its name, then the card it names. */
function Band({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="account-band" id={id} aria-labelledby={`${id}-title`}>
      <h2 className="account-band-title" id={`${id}-title`}>{title}</h2>
      {children}
    </section>
  );
}

/** One fact: what it is on the left, what it says on the right. The shape is
 *  the Settings card's own row, so the two screens are read the same way. */
function Fact({ name, hint, children }: { name: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="setting-row">
      <div className="setting-label">
        <div className="heading-with-info"><h3 className="setting-name">{name}</h3>
          {hint ? <InfoPopover label={name}>{hint}</InfoPopover> : null}</div>
      </div>
      <div className="setting-control"><span className="account-fact-value">{children}</span></div>
    </div>
  );
}

/**
 * The screen about the person rather than about their adverts: who the console
 * knows them as, when they signed up, which workspace that put them in, and
 * the two things they can do about it all -- sign out, or leave for good.
 *
 * It asks the bot nothing. Every value here comes from the session and the
 * workspace registry, so it renders the same for someone who never set a bot
 * up as for someone whose bot is down.
 */
export default async function AccountPage() {
  const operator = await requireOperator();
  const workspace = await requireWorkspace({ allowExpired: true });
  const botRemoval = await botRemovalOf(workspace);
  const role = memberOf(workspace, operator.uid)?.role ?? "member";
  const people = headcount(workspace);
  // Only someone who joined another's workspace has one of their own waiting.
  const behind = role === "owner" ? null : await ownedLeftBehind(operator).catch(() => null);
  const shared: SharedStanding | undefined = people > 1 || role !== "owner" ? {
    role, others: people - 1, workspaceName: workspace.name,
    leftBehind: behind ? { name: behind.name, bot: await botRemovalOf(behind) } : null,
  } : undefined;
  const zone = await displayTimezone();
  // The registry has the date for everyone who signed up after it began
  // writing one, and it is already in hand. Auth is asked only for the few
  // workspaces registered before that, and is never allowed to fail the page.
  const signedUp = workspace.createdAt ?? await signUpDate(operator.uid);

  return (
    <Shell registryOnly contentMaxWidth={820}>
      <div className="account-page-head"><PageHead title="Account" /></div>

      <div className="account-page">
        <section className="account-hero" aria-label="Signed in as">
          <span className="account-hero-avatar" aria-hidden>{avatarInitial(operator.name)}</span>
          <div className="account-hero-who">
            <h2 className="account-hero-name">{operator.name}</h2>
            <span className="account-hero-email">{operator.email}</span>
            <span className="account-hero-meta">
              <span className="inline-meta pill-info">Google</span>
              {signedUp ? <span>Member since <Day at={signedUp} zone={zone} /></span> : null}
            </span>
          </div>
        </section>

        <Band id="profile" title="Profile">
          <Section className="settings-card">
            <Fact name="Name">{operator.name}</Fact>
            <Fact name="Email address">{operator.email}</Fact>
            <Fact name="Signed in with" hint="The console offers no other way in, and holds no password of its own.">
              Google
            </Fact>
            <Fact
              name="Signed up"
              hint={signedUp
                ? "The day your Google sign-in made this workspace."
                : "This workspace was registered before the console wrote the date down."}
            >
              <Day at={signedUp} zone={zone} />
            </Fact>
          </Section>
        </Band>

        <Band id="workspace" title="Workspace">
          <Section className="settings-card">
            <Fact name="Name">{workspace.name}</Fact>
            {shared ? <Fact name="Your role" hint="Who is in this workspace, and what each can change, is on the Members page.">
              {roleLabel(role)} · <a className="link" href="/members">{people} {people === 1 ? "person" : "people"}</a>
            </Fact> : null}
            <Fact name="Workspace ID" hint="Share this with whoever sets up your bot, and quote it when you report a problem.">
              <span className="account-fact-ref">{workspace.id}</span>
            </Fact>
          </Section>
        </Band>

        <Band id="session" title="Session">
          <Section className="settings-card">
            <div className="setting-row">
              <div className="setting-label">
                <div className="heading-with-info"><h3 className="setting-name">Signed in</h3><InfoPopover label="Signed in">
                  A sign-in lasts seven days in this browser. Signing out ends it now, and leaves your
                  workspace and everything in it exactly as they are.
                </InfoPopover></div>

              </div>
              <SignOut className="setting-control account-sign-out" />
            </div>
          </Section>
        </Band>

        <Band id="closing" title="Closing your account">
          <DeleteAccountCard email={operator.email} bot={botRemoval} shared={shared} />
        </Band>
      </div>
    </Shell>
  );
}
