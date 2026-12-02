import type { ReactNode } from "react";

/**
 * One band of a settings-style page (Settings, WhatsApp lines): what it is
 * about on the left, held in place while its cards scroll by on the right. The explanation lives here once, so
 * the cards beside it can be nothing but rows of controls.
 */
export function SettingsGroup({ id, title, description, meta, children }: {
  id: string;
  title: string;
  description?: ReactNode;
  /** A few facts under the description: what the band holds, at a glance. */
  meta?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="settings-group" id={id} aria-labelledby={`${id}-title`}>
      <header className="settings-group-head">
        <h2 className="settings-group-title" id={`${id}-title`}>{title}</h2>
        {description ? <p className="settings-group-description">{description}</p> : null}
        {meta ? <div className="settings-group-meta">{meta}</div> : null}
      </header>
      <div className="settings-group-body">{children}</div>
    </section>
  );
}
