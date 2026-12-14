"use client";

import { useState } from "react";
import type { ReactNode } from "react";
import { plural } from "@/src/lib/format";

/** A bounded console preview; complete details open without consuming page space. */
export function SummaryWarningCard({ heading, rows, pager, footer, warning = false, tone, alert = false }: {
  heading: string; rows: ReactNode[]; pager?: ReactNode; footer?: ReactNode; warning?: boolean;
  tone?: "neutral" | "success"; alert?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  return <div className={`banner summary-warning${warning ? " banner-warning" : ""}`} data-tone={tone}>
    <div className="card-stack-head"><strong>{heading}</strong>{pager}</div>
    <div className="summary-warning-preview" role={alert ? "alert" : "status"}>{rows[0]}</div>
    <details className="summary-warning-disclosure" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)} onKeyDown={(event) => {
      if (event.key !== "Escape" || !event.currentTarget.open) return;
      event.stopPropagation();
      setExpanded(false);
      event.currentTarget.querySelector("summary")?.focus();
    }}>
      <summary aria-expanded={expanded} aria-label={`${expanded ? "Collapse" : "Expand"} ${heading}`}
        onClick={event => { event.preventDefault(); setExpanded(!expanded); }}><span>{rows.length > 1 ? `Show all ${plural(rows.length, "warning")}` : "Show details"}</span><span>Show fewer</span></summary>
      <div className="summary-warning-extra" role="region" aria-label="All warnings" tabIndex={0}>
        {expanded ? rows : null}
        {expanded ? footer : null}
      </div>
    </details>
  </div>;
}
