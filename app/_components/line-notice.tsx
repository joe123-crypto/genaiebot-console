"use client";
import Link from "next/link";
import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { plural } from "@/src/lib/format";
import { lineWithheld, stoppedLines } from "@/src/domains/line-availability";
import type { LineAvailabilityState } from "@/app/_components/use-line-availability";

/**
 * The lines that are posting nothing, said once at the top of a screen rather
 * than inferred from the rows.
 *
 * Its counts come from the `lines` view's own `groupCount`, so they are exact
 * whatever the table has paged in -- which is what lets the Groups table hide
 * rows without having to pretend it knows a total it cannot see.
 */
export function StoppedLinesNotice({ state, onShowHidden, pager }: {
  state: LineAvailabilityState;
  /** Home only: the stack's pager, on this card's first line. */
  pager?: ReactNode;
  /** The Groups page only, and only while it is hiding them: offers to list
   *  the rows it is holding back. */
  onShowHidden?: () => void;
}) {
  const stopped = stoppedLines(state.map, state.summaries);
  if (stopped.length === 0) return null;
  const hiding = Boolean(onShowHidden) && stopped.some(({ line }) => lineWithheld(line));

  return (
    <div className="banner banner-warning line-notice" role="status">
      <AlertTriangle size={17} aria-hidden style={{ flex: "0 0 auto", marginTop: 1 }} />
      <span>
        {stopped.map(({ id, line, groupCount }) => (
          <span key={id} className="line-notice-item">
            <strong>{id} is {line.label.replace(/…$/, "").toLowerCase()}.</strong>{" "}
            {/* Null is "nothing could be counted", which is not zero and must
                not be printed as one. */}
            {groupCount === null
              ? "Its groups are not being posted to."
              : `${plural(groupCount, "group")} on it ${groupCount === 1 ? "is" : "are"} not being posted to${hiding && lineWithheld(line) ? ", and hidden below" : ""}.`}{" "}
          </span>
        ))}
        <span className="line-notice-item">
          {hiding ? <><button type="button" className="link" onClick={onShowHidden}>Show them</button>{" · "}</> : null}
          <Link prefetch={false} className="link" href="/lines">WhatsApp lines</Link> is where to start or relink.
        </span>
      </span>
      {pager}
    </div>
  );
}
