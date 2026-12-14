"use client";

import { PageNotice } from "@/app/_components/console-status";
import { InfoPopover } from "@/app/_components/info-popover";

import { IconButton } from "@/app/_components/icon-button";
import { RotateCcw, Save } from "lucide-react";
import { useState, useTransition } from "react";
import { ConfirmDialog } from "@/app/_components/confirm-dialog";
import { Section } from "@/app/_components/ui";
import { saveCapSettingsAction } from "@/app/settings/actions";
import {
  MAX_DAILY_CAP, capChange, capDraftProblems, describeCapChange, draftFromSettings, storedSettings,
  type CapDraft,
} from "@/src/domains/cap-settings";
import type { WriteGate } from "@/src/lib/write-capabilities";
import type { CapSettings } from "@/src/lib/types";

export const ROTATION_OFF_NOTE =
  "With turns off, the same campaigns are held back every day — and they stop posting to that group until this is switched back on.";
export const NEXT_RUN_NOTE = "Changes apply from each campaign's next run.";

export function CapSettingsForm({ settings, gate, rotationGate }: {
  settings: CapSettings;
  gate: WriteGate;
  /** The rotation switch is a separate field to the bot, so it carries its own
   *  gate: an older bot refuses it by name while accepting the rest. */
  rotationGate?: WriteGate;
}) {
  const [draft, setDraft] = useState<CapDraft>(() => draftFromSettings(settings));
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<{ detail: string; problems?: string[] } | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();

  // When the bot's settings change under the form -- this save landing, or
  // another tab's -- start again from them. Keeps the "Saved" note, which a
  // remount would lose.
  const settingsKey = JSON.stringify(settings);
  const [loadedKey, setLoadedKey] = useState(settingsKey);
  if (loadedKey !== settingsKey) {
    setLoadedKey(settingsKey);
    setDraft(draftFromSettings(settings));
  }

  const problems = capDraftProblems(draft, settings);
  const change = problems.length === 0 ? capChange(draft, settings) : {};
  const changes = describeCapChange(change, settings);
  const editable = gate.allowed && !pending;
  const rotationEditable = editable && (rotationGate?.allowed ?? true);

  function update(next: Partial<CapDraft>) {
    setDraft((current) => ({ ...current, ...next }));
    setSaved(false);
    setError(null);
  }

  function setBand(tier: string, end: 0 | 1, value: string) {
    setDraft((current) => {
      const band: [string, string] = [...current.bands[tier]];
      band[end] = value;
      return { ...current, bands: { ...current.bands, [tier]: band } };
    });
    setSaved(false);
    setError(null);
  }

  function save() {
    startTransition(async () => {
      const outcome = await saveCapSettingsAction(draft, storedSettings(settings));
      if (outcome.ok) {
        setConfirming(false);
        setSaved(true);
      } else {
        setError({ detail: outcome.detail, problems: outcome.problems });
      }
    });
  }

  const tiers = Object.keys(settings.bands);
  const dirty = changes.length > 0 || problems.length > 0;
  // The bars under each tier share one scale -- the largest "at most" -- so
  // busy reads as busier than quiet at a glance, not only in its numbers.
  const number = (value: string) => Math.max(0, Number.isFinite(Number(value)) ? Number(value) : 0);
  const scale = Math.max(1, ...tiers.map((tier) => number(draft.bands[tier][1])));
  const bandInput = (tier: string, end: 0 | 1) => (
    <input disabled={!editable} className="modal-input" inputMode="numeric" type="number" min={0} max={MAX_DAILY_CAP} step={1}
      aria-label={`${tier} ${end === 0 ? "at least" : "at most"}`}
      value={draft.bands[tier][end]}
      onChange={(event) => setBand(tier, end, event.target.value)} />
  );

  const footer = (
    <>
      <div className={dirty ? "setting-foot-text is-dirty" : "setting-foot-text"}>
        {problems.length > 0 ? (
          <ul className="modal-error" role="alert">{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>
        ) : !gate.allowed ? <PageNotice heading="Daily cap controls limited" priority={90}>{gate.reason}</PageNotice>
          : dirty ? <p className="setting-unsaved">Unsaved changes</p>
          : <p>{NEXT_RUN_NOTE}</p>}
        {saved ? <PageNotice heading="Daily caps saved" tone="success">Saved. {NEXT_RUN_NOTE}</PageNotice> : null}
      </div>
      <div className="section-foot-end setting-foot-actions">
        <IconButton type="button" label="Reset" tooltip="Reset" icon={RotateCcw} disabled={!editable || changes.length === 0} onClick={() => { setDraft(draftFromSettings(settings)); setError(null); }} />
        <IconButton type="button" label="Save changes" tooltip={(gate.allowed ? undefined : gate.reason) ?? ("Save changes")} icon={Save} variant="primary" disabled={!editable || changes.length === 0 || problems.length > 0} onClick={() => setConfirming(true)} />
      </div>
    </>
  );

  return (
    <Section className="settings-card cap-settings" busy={pending} footer={footer}>
      <fieldset className="setting-fields" data-read-only={!editable || undefined}>
        <div className="setting-row is-toggle">
          <div className="setting-label">
            <div className="heading-with-info"><label className="setting-name" htmlFor="cap-enabled">Cap how many adverts each group gets a day</label><InfoPopover label="Cap how many adverts each group gets a day">{draft.enabled
              ? "Each group posts within its tier's range below."
              : "With caps off, every campaign that targets a group posts there every day."}</InfoPopover></div>

          </div>
          <span className="setting-control">
            <input id="cap-enabled" disabled={!editable} type="checkbox" className="setting-switch" checked={draft.enabled}
              onChange={(event) => update({ enabled: event.target.checked })} />
          </span>
        </div>

        <div className={draft.enabled ? "cap-detail" : "cap-detail is-off"}>
          <div className="setting-row is-stacked">
            <div className="setting-label">
              <div className="heading-with-info"><span className="setting-name" id="cap-bands-title">Adverts a day, for each tier</span><InfoPopover label="Adverts a day, for each tier">Replies to a group&apos;s adverts move its allowance within its range.</InfoPopover></div>

            </div>
            <div className="cap-tiers" role="list" aria-labelledby="cap-bands-title">
              {tiers.map((tier) => {
                const low = Math.min(number(draft.bands[tier][0]), scale);
                const high = Math.min(Math.max(number(draft.bands[tier][1]), low), scale);
                const isDefault = draft.defaultActivity === tier;
                return (
                  <div role="listitem" key={tier} className={isDefault ? "cap-tier-card is-default" : "cap-tier-card"}>
                    <div className="cap-tier-head">
                      <span className="cap-tier">{tier}</span>
                      {isDefault ? <span className="cap-tier-badge">Default</span> : null}
                    </div>
                    <div className="cap-tier-range">
                      <span className="cap-tier-field"><span aria-hidden="true">At least</span>{bandInput(tier, 0)}</span>
                      <span className="cap-tier-dash" aria-hidden="true">–</span>
                      <span className="cap-tier-field"><span aria-hidden="true">At most</span>{bandInput(tier, 1)}</span>
                    </div>
                    <span className="cap-tier-bar" aria-hidden="true">
                      <span style={{ left: `${(low / scale) * 100}%`, width: `${Math.max(((high - low) / scale) * 100, 2)}%` }} />
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="setting-row">
            <div className="setting-label">
              <div className="heading-with-info"><label className="setting-name" htmlFor="cap-default-tier">Tier for groups without one</label><InfoPopover label="Tier for groups without one">Which range a group you haven&apos;t tiered falls in.</InfoPopover></div>

            </div>
            <div className="setting-control">
              <select id="cap-default-tier" disabled={!editable} className="modal-input" value={draft.defaultActivity}
                onChange={(event) => update({ defaultActivity: event.target.value })}>
                {tiers.map((tier) => <option key={tier} value={tier}>{tier}</option>)}
              </select>
            </div>
          </div>

          {/* Only while caps are on: with them off nothing is ever held back,
              so there are no turns to take and the control would be inert. */}
          {draft.enabled ? (
            <>
              <div className="setting-row is-toggle">
                <div className="setting-label">
                  <div className="heading-with-info"><label className="setting-name" htmlFor="cap-rotation">Let a capped group&apos;s campaigns take turns</label><InfoPopover label="Let a capped group&apos;s campaigns take turns">So a full group still sees every campaign over a few days.</InfoPopover></div>

                </div>
                <span className="setting-control">
                  <input id="cap-rotation" type="checkbox" className="setting-switch" checked={draft.rotation} disabled={!rotationEditable}
                    onChange={(event) => update({ rotation: event.target.checked })} />
                </span>
              </div>
              {/* Only when this one field is the thing standing in the way. A
                  form that is read-only altogether has already said so once, and
                  saying it again beside one checkbox suggests a second cause. */}
              {gate.allowed && rotationGate && !rotationGate.allowed ? (
                <p className="setting-callout">{rotationGate.reason}</p>
              ) : null}
              {!draft.rotation ? <PageNotice heading="Campaign rotation is off">{ROTATION_OFF_NOTE}</PageNotice> : null}
            </>
          ) : null}
        </div>
      </fieldset>

      {confirming && gate.allowed ? (
        <ConfirmDialog title="Save cap settings?" confirmLabel="Save" warning={gate.warning}
          pending={pending} error={error} onConfirm={save}
          onClose={() => { setConfirming(false); setError(null); }}>
          <ul>{changes.map((line) => <li key={line}>{line}</li>)}</ul>
          <p>These decide what every campaign sends. {NEXT_RUN_NOTE}</p>
        </ConfirmDialog>
      ) : null}
    </Section>
  );
}
