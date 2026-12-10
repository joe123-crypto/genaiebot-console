"use client";
import Link from "next/link";
import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { plural } from "@/src/lib/format";
import { lineWithheld, stoppedLines } from "@/src/domains/line-availability";
import type { LineAvailabilityState } from "@/app/_components/use-line-availability";
import { SummaryWarningCard } from "./summary-warning";

/**
 * The lines that are posting nothing, said once at the top of a screen rather
 * than inferred from the rows.
 *
 * Its counts come from the `lines` view's own `groupCount`, so they are exact
 * whatever the table has paged in -- which is what lets the Groups table hide
 * rows without having to pretend it knows a total it cannot see.
 */
export function StoppedLinesNotice({ state, onShowHidden, pager, compact = false }: {
  state: LineAvailabilityState;
  /** Home only: the stack's pager, on this card's first line. */
  pager?: ReactNode;
  compact?: boolean;
  /** The Groups page only, and only while it is hiding them: offers to list
   *  the rows it is holding back. */
  onShowHidden?: () => void;
}) {
  const stopped = stoppedLines(state.map, state.summaries);
  if (stopped.length === 0) return null;
  const hiding = Boolean(onShowHidden) && stopped.some(({ line }) => lineWithheld(line));
  const rows = stopped.map(({ id, line, groupCount }) => (
    <span key={id} className="line-notice-item">
      <strong>{id} is {line.label.replace(/…$/, "").toLowerCase()}.</strong>{" "}
      {groupCount === null
        ? "Its groups are not being posted to."
        : `${plural(groupCount, "group")} on it ${groupCount === 1 ? "is" : "are"} not being posted to${hiding && lineWithheld(line) ? ", and hidden below" : ""}.`}{" "}
    </span>
  ));
  const action = <span className="line-notice-item">
    {hiding ? <><button type="button" className="link" onClick={onShowHidden}>Show them</button>{" · "}</> : null}
    <Link prefetch={false} className="link" href="/channels">WhatsApp lines</Link> is where to start or relink.
  </span>;

  if (compact) return <SummaryWarningCard heading={`${plural(stopped.length, "line")} not posting`} warning pager={pager}
    rows={rows} footer={action} />;

  return (
    <div className="banner banner-warning line-notice" role="status">
      <AlertTriangle size={17} aria-hidden style={{ flex: "0 0 auto", marginTop: 1 }} />
      <span>
        {rows}
        {action}
      </span>
      {pager}
    </div>
  );
}

/**
 * Facebook accounts whose sign-in has stopped working: their groups get
 * nothing until the account is reconnected with fresh cookies. Home only.
 */
export function SignedOutFacebookNotice({ lines, pager }: {
  lines: { line: string; name: string; groupCount: number; hasSession: boolean }[];
  pager?: ReactNode;
}) {
  return <SignedOutAccountsNotice channel="Facebook" group="Facebook group" lines={lines} pager={pager} />;
}

/** The same for Telegram accounts and their chats. */
export function SignedOutTelegramNotice({ lines, pager }: {
  lines: { line: string; name: string; groupCount: number; hasSession: boolean }[];
  pager?: ReactNode;
}) {
  return <SignedOutAccountsNotice channel="Telegram" group="Telegram chat" lines={lines} pager={pager} />;
}

function SignedOutAccountsNotice({ channel, group, lines, pager }: {
  channel: string;
  group: string;
  lines: { line: string; name: string; groupCount: number; hasSession: boolean }[];
  pager?: ReactNode;
}) {
  if (lines.length === 0) return null;
  const rows = lines.map(({ line, name, groupCount, hasSession }) => (
    <span key={line} className="line-notice-item">
      <strong>{name} is {hasSession ? `signed out of ${channel}` : "disconnected"}.</strong>{" "}
      {`${plural(groupCount, group)} on it ${groupCount === 1 ? "is" : "are"} not being posted to.`}{" "}
    </span>
  ));
  return <SummaryWarningCard heading={`${plural(lines.length, `${channel} account`)} not posting`} warning pager={pager}
    rows={rows} footer={<span className="line-notice-item"><Link prefetch={false} className="link" href="/channels">Channels</Link> is where to reconnect {lines.length === 1 ? "it" : "them"}.</span>} />;
}
