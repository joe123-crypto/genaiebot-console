"use client";

import { InfoPopover } from "@/app/_components/info-popover";

import { useState, useId } from "react";
import { ConfirmDialog } from "@/app/_components/confirm-dialog";
import { Section } from "@/app/_components/ui";
import { announceSignOut, authMutation } from "@/src/lib/auth-browser";
import type { BotRemoval } from "@/src/domains/bot-provisioning";

export const DELETE_ACCOUNT_EXPLAINER =
  "Deleting your account removes your workspace and everything in it. This cannot be undone, and nothing here can bring it back.";
/**
 * What happens to the bot, said on the one screen where the user cannot check
 * afterwards. A bot this console created goes with the account, except that
 * Railway holds its storage for a few days before erasing it. A bot set up by
 * hand is not this console's to remove, and claiming the account was wholly
 * gone while it kept running would be a half-truth.
 */
export const DELETE_ACCOUNT_BOT_NOTES: Record<Exclude<BotRemoval, "none">, string> = {
  removed: "Your bot is shut down and removed with your account. Our hosting keeps its storage for a few days before erasing it.",
  manual: "Your bot was set up by hand, so it is not removed by this. It keeps running until an operator takes it down.",
};

/** Where the person stands in a workspace other people use too. */
export type SharedStanding = {
  role: "owner" | "admin" | "member";
  /** Everyone else in the workspace. */
  others: number;
  workspaceName: string;
  /** The workspace a member left to join this one, which goes with their account. */
  leftBehind: { name: string; bot: BotRemoval } | null;
};

export function DeleteAccountCard({ email, bot, shared }: { email: string; bot: BotRemoval; shared?: SharedStanding }) {
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<{ detail: string } | null>(null);
  const [pending, setPending] = useState(false);
  const inputId = useId();
  const member = shared && shared.role !== "owner" ? shared : null;
  const ownBot = member ? member.leftBehind?.bot ?? "none" : bot;
  const note = ownBot === "none" ? null : DELETE_ACCOUNT_BOT_NOTES[ownBot];
  const othersLose = shared?.role === "owner" && shared.others > 0
    ? `${shared.others === 1 ? "One other person uses" : `${shared.others} other people use`} this workspace, and lose it too. To keep it for them, make one of them its owner on the Members page first.`
    : null;

  // Typing the address is the pause. The button beside Cancel is one click
  // from unrecoverable, and a dialog alone is too cheap a gate for that.
  const matches = typed.trim().toLowerCase() === email.trim().toLowerCase();

  function close() {
    setConfirming(false);
    setTyped("");
    setError(null);
  }

  async function remove() {
    setPending(true);
    setError(null);
    try {
      await authMutation("DELETE", {}, "/api/workspace");
      // Drafts, pictures held for a new campaign, and any other open tab.
      announceSignOut();
      window.location.replace("/login");
    } catch (failure) {
      setError({ detail: failure instanceof Error ? failure.message : "Your account could not be deleted. Try again shortly." });
      setPending(false);
    }
  }

  return (
    <Section className="settings-card settings-danger">
      <div className="setting-row">
        <div className="setting-label">
          <div className="heading-with-info"><h3 className="setting-name" id="delete-account-title">Delete account</h3><InfoPopover label="Deleting your account">
          {member ? <>
            <span className="setting-hint">Deleting your account takes you out of {member.workspaceName}, which stays as it is for the
              people in it. This cannot be undone.</span>
            <ul className="settings-danger-list">
              <li>Your place in {member.workspaceName}. What you made there stays with it.</li>
              {member.leftBehind ? <li>Your own workspace, {member.leftBehind.name}, and everything in it</li> : null}
              {member.leftBehind?.bot === "removed" ? <li>Its bot, and the WhatsApp connection it holds</li> : null}
              <li>Your sign-in to this console</li>
            </ul>
          </> : <>
            <span className="setting-hint">{DELETE_ACCOUNT_EXPLAINER}</span>
            <ul className="settings-danger-list">
              <li>Your groups, campaigns, schedule, lines and cap settings</li>
              <li>The pictures stored for your campaigns</li>
              {bot === "removed" ? <li>Your bot, and the WhatsApp connection it holds</li> : null}
              <li>The workspace itself</li>
              <li>Your sign-in to this console</li>
            </ul>
          </>}
          </InfoPopover></div>
          <span className="setting-hint">This cannot be undone.</span>
          {othersLose ? <span className="setting-hint">{othersLose}</span> : null}
          {note ? <span className="setting-hint">{note}</span> : null}
        </div>
        <div className="setting-control">
          <button type="button" className="btn btn-danger" onClick={() => setConfirming(true)}>Delete account</button>
        </div>
      </div>

      {confirming ? (
        <ConfirmDialog title="Delete your account?" confirmLabel="Delete account" pendingLabel="Deleting…"
          danger confirmDisabled={!matches} pending={pending} error={error}
          onConfirm={remove} onClose={close}>
          <p>{member ? `You leave ${member.workspaceName}${member.leftBehind ? `, your own workspace ${member.leftBehind.name} is deleted` : ""} and your sign-in is deleted. This cannot be undone.`
            : bot === "removed"
            ? "Your workspace, everything in it, your bot and your sign-in are deleted. This cannot be undone."
            : "Your workspace, everything in it and your sign-in are deleted. This cannot be undone."}</p>
          {othersLose ? <p>{othersLose}</p> : null}
          {note ? <p>{note}</p> : null}
          <div className="delete-account-confirm">
            <label className="modal-label" htmlFor={inputId}>Type <code>{email}</code> to confirm</label>
            <input id={inputId} className="modal-input" type="email" autoComplete="off"
              spellCheck={false} disabled={pending} value={typed}
              onChange={(event) => setTyped(event.target.value)} />
          </div>
        </ConfirmDialog>
      ) : null}
    </Section>
  );
}
