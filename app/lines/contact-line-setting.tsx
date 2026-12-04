'use client';

import { InfoPopover } from "@/app/_components/info-popover";

import type { LineSummary } from '@/src/domains/console';
import type { WriteGate } from '@/src/lib/write-capabilities';

export const CONTACT_LINE_LABEL = 'Number adverts give customers';

/**
 * The one number every advert gives, or each line's own. It is a single choice
 * for the whole workspace, so it is asked once here rather than as a button on
 * every line. Choosing only asks: the caller confirms before anything is written.
 */
export function ContactLineSetting({ lines, gate, pending, onChoose }: {
  lines: LineSummary[];
  gate: WriteGate;
  pending: boolean;
  /** `null` for each advert to give the number of the line that posts it. */
  onChoose: (line: LineSummary | null, current: LineSummary | null) => void;
}) {
  const current = lines.find((line) => line.isContact) ?? null;
  const choices = lines.filter((line) => line.number || line.isContact);
  return (
    <section className="card section settings-card" aria-label="Contact number">
      <div className="section-body">
        <div className="setting-row">
          <div className="setting-label">
            <div className="heading-with-info"><label className="setting-name" htmlFor="contact-line">{CONTACT_LINE_LABEL}</label>
              <InfoPopover label="Advert contact number">{current ? `Every advert gives ${current.number}, whichever line posts it.` : 'Each advert gives the number of the line that posts it.'}</InfoPopover></div>
            {!gate.allowed ? <span className="setting-hint">{gate.reason}</span> : null}
          </div>
          <div className="setting-control">
            <select id="contact-line" className="modal-input" value={current?.id ?? ''}
              disabled={!gate.allowed || pending} title={gate.allowed ? undefined : gate.reason}
              onChange={(event) => onChoose(lines.find((line) => line.id === event.target.value) ?? null, current)}>
              <option value="">Each line’s own number</option>
              {choices.map((line) => <option key={line.id} value={line.id}>{line.id} · {line.number}</option>)}
            </select>
          </div>
        </div>
      </div>
    </section>
  );
}
