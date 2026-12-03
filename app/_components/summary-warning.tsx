"use client";

import type { ReactNode } from "react";
import { plural } from "@/src/lib/format";

/** Home keeps a bounded preview; the full warning list opens over the timeline. */
export function SummaryWarningCard({ heading, rows, pager, footer, warning = false }: {
  heading: string; rows: ReactNode[]; pager?: ReactNode; footer?: ReactNode; warning?: boolean;
}) {
  return <div className={`banner summary-warning${warning ? " banner-warning" : ""}`}>
    <div className="card-stack-head"><strong>{heading}</strong>{pager}</div>
    <div className="summary-warning-preview" role="status">{rows[0]}</div>
    <details className="summary-warning-disclosure" onKeyDown={(event) => {
      if (event.key !== "Escape" || !event.currentTarget.open) return;
      event.stopPropagation();
      event.currentTarget.open = false;
      event.currentTarget.querySelector("summary")?.focus();
    }}>
      <summary><span>{rows.length > 1 ? `Show all ${plural(rows.length, "warning")}` : "Show details"}</span><span>Show fewer</span></summary>
      <div className="summary-warning-extra" role="region" aria-label="All warnings" tabIndex={0}>
        {rows}
        {footer}
      </div>
    </details>
  </div>;
}
