import type { ReactNode, Ref } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeft } from "lucide-react";
import type { GroupStatus } from "@/src/lib/types";
import { InfoPopover } from "./info-popover";
import { StatusLabel } from "./status-label";

/**
 * A screen's own heading.
 *
 * A screen about one thing -- a campaign, a caption, the customer bot -- also
 * says where it was reached from (`back`) and what state the thing is in
 * (`status`, an inline state beside the title), and its actions wrap under the title
 * on a narrow window instead of squeezing it. That is opt-in: the list
 * screens tune their heads inside the clipped Home, Campaigns and Groups
 * shells, and are left exactly as they were.
 *
 * The back link is inside the header rather than above it so the sky wash
 * behind the header runs under it too.
 */
export function PageHead({
  title,
  subtitle,
  actions,
  back,
  status,
  help,
  meta,
}: {
  title?: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  back?: { href: string; label: string };
  status?: ReactNode;
  help?: ReactNode;
  /** Values and timestamps that must remain visible, separate from help. */
  meta?: ReactNode;
}) {
  const detail = Boolean(back || status);
  return (
    <header className={detail ? "page-head page-head-detail" : "page-head"}>
      {back ? (
        <div className="page-back-row">
          <Link prefetch={false} className="page-back link" href={back.href}>
            <ArrowLeft size={15} aria-hidden /> {back.label}
          </Link>
        </div>
      ) : null}
      <div className="page-heading">
        {title || status || subtitle || help ? (
          <div className="page-title-row">
            <div className="heading-with-info">
              <h1 className={title ? "page-title" : "sr-only"}>{title ?? "Today"}</h1>
              {help || subtitle ? <InfoPopover label={title ?? "Today’s schedule"}>{help ?? subtitle}</InfoPopover> : null}
            </div>
            {status}
          </div>
        ) : null}
        {meta ? <div className="page-sub">{meta}</div> : null}
      </div>
      {detail && actions ? <div className="page-actions">{actions}</div> : actions}
    </header>
  );
}

/**
 * One card shape for the whole console.
 *
 * A block used to be either `.card .card-pad` with its heading inside the
 * padding, or `.card` with a ruled `.card-head` above it, chosen per
 * component -- so two cards on the same screen rarely agreed on where their
 * title sat. The ruled head is the shape that survives: it separates what
 * this is from what is in it, which is most of what hierarchy is.
 *
 * `id` is passed rather than generated because the title's id is also what
 * names the region to a screen reader, and this file is imported by server
 * components, where a hook cannot run. A section with neither a title nor an
 * aria-label is not a region at all, so the id is what makes it findable.
 */
export function Section({
  id, title, description, helpLabel, actions, footer, flush, busy, className, titleRef, children,
}: {
  id?: string;
  /** A node, not a string: a field's own <label> lives in its card's title. */
  title?: ReactNode;
  /** Supporting detail, opened by the info button beside the title. */
  description?: ReactNode;
  helpLabel?: string;
  actions?: ReactNode;
  /** Status, counts, and the reasons a control above is off. */
  footer?: ReactNode;
  /** The body brings its own edges: a table, a grid of tiles, a scroller. */
  flush?: boolean;
  busy?: boolean;
  className?: string;
  /** Review screens move focus to the heading they have just revealed. */
  titleRef?: Ref<HTMLHeadingElement>;
  children?: ReactNode;
}) {
  const titleId = id && title ? `${id}-title` : undefined;
  return (
    <section className={className ? `card section ${className}` : "card section"}
      aria-labelledby={titleId} aria-busy={busy || undefined}>
      {title || description || actions ? (
        <div className="card-head section-head">
          <div className="section-heading">
            <div className="heading-with-info">
              {title ? <h2 className="card-title" id={titleId} ref={titleRef}
                tabIndex={titleRef ? -1 : undefined}>{title}</h2> : null}
              {description ? <InfoPopover label={helpLabel ?? (typeof title === "string" ? title : id ? id.replaceAll("-", " ") : "this section")}>{description}</InfoPopover> : null}
            </div>
          </div>
          {actions ? <div className="section-actions">{actions}</div> : null}
        </div>
      ) : null}
      {children ? <div className={flush ? "section-body is-flush" : "section-body"}>{children}</div> : null}
      {footer ? <div className="section-foot">{footer}</div> : null}
    </section>
  );
}

export function Stat({
  label,
  value,
  note,
  plain,
}: {
  label: string;
  value: ReactNode;
  note?: string;
  /** Inside a Section, where the card chrome is already the Section's own. */
  plain?: boolean;
}) {
  return (
    <div className={plain ? "stat" : "stat stat-inline"}>
      <div className="stat-label heading-with-info">{label}{note ? <InfoPopover label={label}>{note}</InfoPopover> : null}</div>
      <div className="stat-value">{value}</div>
    </div>
  );
}

const STATUS_TONE: Record<GroupStatus, string> = {
  active: "pill-success",
  "on-hold": "pill-warning",
  "admin-only": "pill-danger",
  "not-a-member": "",
};

/** Shared with the Groups filter so its labels match the displayed states. */
export const STATUS_LABEL: Record<GroupStatus, string> = {
  active: "Active",
  "on-hold": "On hold",
  "admin-only": "Admins only",
  "not-a-member": "Not a member",
};

export function StatusPill({ status }: { status: GroupStatus }) {
  return <StatusLabel tone={STATUS_TONE[status]}>{STATUS_LABEL[status] ?? status}</StatusLabel>;
}

/** Shown instead of a screen's content when the bot's state is unreachable. */
export function BotError({ detail }: { detail: string }) {
  return (
    <div className="banner">
      <AlertTriangle size={17} aria-hidden style={{ flex: "0 0 auto", marginTop: 1 }} />
      <span>
        <strong>Could not read the bot&apos;s state.</strong>{" "}
        <InfoPopover label="Connection error"><p>Live data is unavailable. Try again when the bot reconnects.</p><pre>{detail}</pre></InfoPopover>
      </span>
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}
