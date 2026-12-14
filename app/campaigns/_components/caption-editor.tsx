"use client";

import { PageNotice } from "@/app/_components/console-status";
import { InfoPopover } from "@/app/_components/info-popover";

import { IconButton } from "@/app/_components/icon-button";
import { RefreshCw, Save, RotateCcw, Eye, Pencil } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState, useTransition, type ReactNode } from "react";

import { PageHead } from "@/app/_components/ui";
import { ConfirmDialog } from "@/app/_components/confirm-dialog";
import { SyncNotice } from "@/app/_components/live-page";
import { CaptionAssistant } from "@/app/campaigns/_components/caption-assistant";
import { saveCaptionsAction } from "@/app/campaigns/actions";
import { captionDraftKey, editedCaptions, parseCaptionDraft, type CaptionDraft } from "@/src/lib/caption-editor";
import { campaignTitle } from "@/src/lib/format";
import { sameTracking } from "@/src/lib/tracked-caption-link";
import { canWrite } from "@/src/lib/write-capabilities";
import type { Tracking } from "@/src/lib/types";
import type { CaptionEditorDetail } from "@/src/domains/campaign-detail";

const UNAVAILABLE = "Saving is unavailable until the required campaign data refreshes successfully. Your draft is kept here.";

export function CaptionEditorScreen({ slug, variant, detail, writable, saveUnavailableReason, aiUnavailableReason, images }: {
  slug: string; variant: string; detail: CaptionEditorDetail; writable: boolean;
  saveUnavailableReason?: string; aiUnavailableReason?: string; images?: string[];
}) {
  // Retain successful reads across polling failures without leaving saves armed.
  const [lastPreview, setLastPreview] = useState(detail.preview.ok ? detail.preview : null);
  const [lastCampaign, setLastCampaign] = useState(detail.campaign.ok ? detail.campaign : null);
  if (detail.preview.ok && detail.preview !== lastPreview) setLastPreview(detail.preview);
  if (detail.campaign.ok && detail.campaign !== lastCampaign) setLastCampaign(detail.campaign);
  const preview = detail.preview.ok ? detail.preview : lastPreview;
  const campaign = detail.campaign.ok ? detail.campaign : lastCampaign;
  const fresh = detail.preview.ok && detail.campaign.ok && detail.writes.ok;
  const reason = !writable ? "Editing is off because the console is in read-only mode."
    : !fresh ? UNAVAILABLE : saveUnavailableReason;
  const router = useRouter();
  const trackingGate = canWrite(writable, detail.writes.ok ? detail.writes.data ?? undefined : undefined, "campaigns", "captions", "tracking");
  const trackingReason = !fresh || preview?.data.tracking === undefined ? "Refresh campaign tracking settings before adding a tracked link."
    : !trackingGate.allowed ? trackingGate.reason : undefined;

  return <><SyncNotice sync={detail.sync} />
    {!detail.preview.ok || !detail.campaign.ok || !detail.writes.ok ? <PageNotice heading="Caption editor data unavailable" priority={80} actions={<IconButton type="button" label="Retry" tooltip="Retry" icon={RefreshCw} onClick={() => router.refresh()} />}>
      <div><strong>Could not refresh caption editor.</strong> {preview && campaign ? "Showing the last loaded data. " : "Required campaign data is unavailable. "}
        {!detail.campaign.ok ? detail.campaign.error.detail : !detail.preview.ok ? detail.preview.error.detail : !detail.writes.ok ? detail.writes.error.detail : ""}</div>
    </PageNotice> : null}
    {preview && campaign?.data ? <CaptionEditor key={`${slug}:${variant}`} slug={slug} variant={variant}
      name={campaign.data.source === "console" ? campaign.data.name : campaignTitle(slug)} captions={preview.data.captions} tracking={preview.data.tracking} trackingUnavailableReason={trackingReason}
      writable={writable} saveUnavailableReason={reason} aiUnavailableReason={aiUnavailableReason} images={images} />
      : <><PageHead title="Caption editor" subtitle="Load the campaign to edit its caption." />
        <section className="card card-pad"><p>Caption data is unavailable. Retry to load the editor.</p>
          <Link prefetch={false} className="link" href={`/campaigns/${encodeURIComponent(slug)}`}>Back to campaign</Link></section></>}
  </>;
}

/** The writing surface itself: text, its live preview, and the AI assistant.
 *  Undo and the assistant's revision guard are its own; remount it to reset. */
export function CaptionWorkspace({ name, variantLabel, text, disabled, autoFocus, aiUnavailableReason, images, slug, tracking = {}, trackingUnavailableReason, footer, onTracking, onText }: {
  name: string; variantLabel: string; text: string; disabled: boolean; autoFocus?: boolean;
  aiUnavailableReason?: string; images?: string[]; slug?: string; tracking?: Tracking; trackingUnavailableReason?: string;
  /** More for the surface's own last line, after its placeholder help: the
   *  editor's Reset to latest. The wizard has nothing to add. */
  footer?: ReactNode;
  onTracking?: (tracking: Tracking) => void; onText: (text: string) => void;
}) {
  const [view, setView] = useState<"write" | "preview">("write");
  const [revision, setRevision] = useState(0);
  const [undo, setUndo] = useState<{ text: string; tracking: Tracking } | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  // The box grows with the caption, so the whole of it can be read without
  // a second scrollbar inside the page's own. Measured, because Firefox does
  // not size a textarea to its content; again whenever the width it wraps at
  // changes. A hidden panel measures as nothing, so only the visible one.
  useLayoutEffect(() => {
    const element = input.current;
    if (!element || view !== "write") return;
    const fit = () => {
      element.style.height = "auto";
      element.style.height = `${element.scrollHeight}px`;
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [text, view]);

  function change(next: string) {
    onText(next);
    setRevision((previous) => previous + 1);
    setUndo(null);
  }

  return <div className="caption-editor-split">
    {/* One writing surface, two views of it: the column beside it goes to
        the assistant, so a conversation about the caption can be had while
        looking at it. */}
    <div className="card caption-surface">
      <div className="card-head section-head">
        <div className="seg caption-surface-tabs" role="group" aria-label="Caption view">
          {([["write", "Write", Pencil], ["preview", "Preview", Eye]] as const).map(([value, label, Icon]) =>
            <button type="button" key={value} id={`caption-tab-${value}`} className="caption-section-title"
              aria-current={view === value} onClick={() => setView(value)}>
              <Icon size={15} aria-hidden /> {label}
            </button>)}
        </div>
        <span className="card-note section-actions heading-with-info">{Array.from(text).length.toLocaleString()} characters
          <InfoPopover label="Caption placeholders" contentId="caption-template-help">Keep placeholders such as <code>{"{bot_number}"}</code>, <code>{"{ref_link}"}</code> and <code>{"{direct_ref_link}"}</code>. Each group’s reference and WhatsApp links are filled in when sent.</InfoPopover>
        </span>
      </div>
      {/* Both panels stay mounted: toggling the view must not cost the
          caret, the scroll position or an in-progress selection. */}
      <section className="caption-surface-panel caption-surface-write" aria-labelledby="caption-tab-write" hidden={view !== "write"}>
        <label className="sr-only" htmlFor="caption-editor-text">Caption text</label>
        <textarea ref={input} id="caption-editor-text" className="caption-editor-input" rows={15} value={text} disabled={disabled} autoFocus={autoFocus}
          placeholder="Write your caption here…" aria-describedby="caption-template-help" onChange={(event) => change(event.target.value)} />
      </section>
      {/* What a group will see: the message as WhatsApp lays it out, with
          the campaign's first picture above it when there is one. */}
      <section className="caption-surface-panel caption-surface-preview" aria-labelledby="caption-tab-preview" hidden={view !== "preview"}>
        <div className="caption-bubble">
          {images?.[0] ? <img className="caption-bubble-image" src={images[0]} alt="" /> : null}
          <pre className={`caption-editor-preview${text ? "" : " is-empty"}`}>{text || "Your caption preview will appear here."}</pre>
          <span className="caption-bubble-meta">{name} · Variant {variantLabel}</span>
        </div>
      </section>
      <div className="section-foot caption-surface-foot">
        {undo !== null || footer ? <span className="caption-surface-foot-actions">
          {undo !== null ? <button type="button" className="btn btn-sm caption-undo" disabled={disabled} onClick={() => { onTracking?.(undo.tracking); change(undo.text); }}><RotateCcw size={14} aria-hidden /> Undo AI edit</button> : null}
          {footer}
        </span> : null}
      </div>
    </div>
    <CaptionAssistant text={text} revision={revision} disabled={disabled} unavailableReason={aiUnavailableReason} images={images}
      linkContext={slug && onTracking ? { slug, name, tracking, unavailableReason: trackingUnavailableReason } : undefined}
      onApply={(suggestion, sourceRevision, nextTracking) => {
        if (disabled || sourceRevision !== revision || (nextTracking && trackingUnavailableReason)) return;
        const previous = { text, tracking };
        if (nextTracking) onTracking?.(nextTracking);
        change(suggestion);
        setUndo(previous);
      }} />
  </div>;
}

export function CaptionEditor({ slug, variant, name, captions, writable, saveUnavailableReason, aiUnavailableReason, images, tracking = {}, trackingUnavailableReason }: {
  slug: string; variant: string; name: string; captions: string[]; writable: boolean;
  saveUnavailableReason?: string; aiUnavailableReason?: string; images?: string[]; tracking?: Tracking; trackingUnavailableReason?: string;
}) {
  const router = useRouter();
  const index = variant === "new" ? captions.length : Number(variant) - 1;
  const [draft, setDraft] = useState<CaptionDraft>(() => ({ version: 1, base: captions, text: variant === "new" ? "" : captions[index] ?? "", baseTracking: tracking, tracking }));
  const [ready, setReady] = useState(false);
  const [storageNotice, setStorageNotice] = useState<string | null>(null);
  // A draft kept from an earlier visit looks exactly like the saved caption,
  // and the assistant is handed whatever is on screen. Say which this is.
  const [fromEarlierVisit, setFromEarlierVisit] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [resetCount, setResetCount] = useState(0);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [conflict, setConflict] = useState<{ received: string[]; receivedTracking: Tracking; latest: string[]; tracking?: Tracking } | null>(null);
  const finished = useRef(false);
  const submitting = useRef(false);
  const initialCaptions = useRef(captions);
  const key = captionDraftKey(slug, variant);
  const back = `/campaigns/${encodeURIComponent(slug)}`;
  const currentConflict = conflict && JSON.stringify(conflict.received) === JSON.stringify(captions) && sameTracking(conflict.receivedTracking, tracking) ? conflict : null;
  const latestCaptions = currentConflict?.latest ?? captions;
  const latestTracking = currentConflict?.tracking ?? tracking;
  const trackingDirty = !sameTracking(draft.tracking, draft.baseTracking);
  const trackingStale = !sameTracking(draft.baseTracking, latestTracking);
  const stale = JSON.stringify(draft.base) !== JSON.stringify(latestCaptions) || trackingStale;
  const validVariant = variant === "new" || (index >= 0 && index < draft.base.length);
  const dirty = draft.text !== (variant === "new" ? "" : draft.base[index] ?? "") || trackingDirty;
  const locked = !ready || !writable || pending;
  const nextCaptions = editedCaptions(draft.base, variant, draft.text);
  const tooLarge = new TextEncoder().encode(JSON.stringify(nextCaptions)).byteLength > 60 * 1024;

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(key);
      if (raw) {
        const restored = parseCaptionDraft(raw);
        // A confirmed save may already be visible after interrupted navigation.
        if (JSON.stringify(editedCaptions(restored.base, variant, restored.text)) !== JSON.stringify(initialCaptions.current) || !sameTracking(restored.tracking ?? tracking, tracking)) {
          setDraft({ ...restored, baseTracking: restored.baseTracking ?? tracking, tracking: restored.tracking ?? tracking });
          setFromEarlierVisit(true);
        }
        else sessionStorage.removeItem(key);
      }
    } catch {
      setStorageNotice("The saved draft could not be restored. Edits will be kept in this editor while it is open.");
    }
    setReady(true);
    // Restore once per mounted campaign/variant, never during polling.
  }, [key, variant]);

  useEffect(() => {
    if (!ready || finished.current) return;
    try {
      if (dirty || stale) sessionStorage.setItem(key, JSON.stringify(draft));
      else sessionStorage.removeItem(key);
    } catch { setStorageNotice("Browser storage is unavailable. Your draft is kept only while this editor is open."); }
  }, [draft, dirty, stale, ready, key]);

  function updateText(text: string) {
    setDraft((previous) => ({ ...previous, text }));
    setError(null);
  }

  function reset() {
    setDraft({ version: 1, base: latestCaptions, text: variant === "new" ? "" : latestCaptions[index] ?? "", baseTracking: latestTracking, tracking: latestTracking });
    setFromEarlierVisit(false);
    setError(null);
    setResetCount((previous) => previous + 1);
  }

  function clearAndLeave() {
    try { sessionStorage.removeItem(key); } catch { /* In-memory draft is discarded on navigation. */ }
    finished.current = true;
    router.push(back);
    router.refresh();
  }

  function save() {
    if (locked || submitting.current || !dirty || !draft.text.trim() || stale || tooLarge || !validVariant || saveUnavailableReason || (trackingDirty && trackingUnavailableReason)) return;
    submitting.current = true;
    startTransition(async () => {
      try {
        const outcome = await saveCaptionsAction(slug, nextCaptions, draft.base, ...(trackingDirty ? [{ tracking: draft.tracking ?? {}, expectedTracking: draft.baseTracking ?? {} }] : []));
        if (!outcome.ok) {
          if (outcome.latestCaptions) setConflict({ received: captions, receivedTracking: tracking, latest: outcome.latestCaptions, tracking: outcome.latestTracking });
          setError(outcome.detail);
          return;
        }
        clearAndLeave();
      } catch {
        setError("Could not confirm the save. Your edits are still here; check the connection and try again.");
      } finally { submitting.current = false; }
    });
  }

  if (!ready) return <section className="card card-pad" role="status">Loading caption draft…</section>;
  if (!validVariant) return <section className="card card-pad"><h1 className="card-title">Caption variant unavailable</h1>
    <p>This variant does not exist in the loaded campaign. Return to the campaign to choose another.</p>
    <Link prefetch={false} className="link" href={back}>Back to campaign</Link></section>;

  return <div className="caption-editor-page page-stack" aria-busy={pending}>
    <PageHead back={{ href: back, label: "Back to campaign" }}
      title={variant === "new" ? "Create a caption" : `Edit caption · Variant ${variant}`}
      meta={name} subtitle="Saved changes apply to future posts."
      actions={<>
        <span className="page-action-note" role="status">{pending ? "Saving caption…" : dirty ? "Unsaved changes" : ""}</span>
        <button type="button" className="btn" disabled={pending} onClick={() => dirty ? setCancelOpen(true) : clearAndLeave()}>Cancel</button>
        <IconButton type="button" label="Save caption" tooltip={pending ? "Saving…" : "Save caption"} icon={Save} variant="primary" className=" caption-save" pending={pending} onClick={save} disabled={locked || !dirty || !draft.text.trim() || stale || tooLarge || Boolean(saveUnavailableReason) || (trackingDirty && Boolean(trackingUnavailableReason))} /></>} />
    <>
      {saveUnavailableReason ? <PageNotice heading="Caption controls limited" priority={90}>{saveUnavailableReason}</PageNotice> : null}
      {error || stale ? <PageNotice heading="Caption needs attention" tone="error">{error ?? (trackingStale ? "Campaign tracking changed since this draft was started. Your draft is kept. Reset to latest before saving." : "Captions changed since this draft was started. Your draft is kept. Reset to latest before saving.")}</PageNotice> : null}
      {storageNotice ? <PageNotice heading="Draft storage notice">{storageNotice}</PageNotice> : null}
      {fromEarlierVisit ? <PageNotice heading="Unsaved caption draft restored" tone="neutral" actions={<button type="button" className="caption-reset link" disabled={locked} onClick={reset}>Load the saved caption</button>}>
        This is an unsaved draft kept from an earlier visit, not the caption that is saved now. The assistant works from what is shown here.{" "}
      </PageNotice> : null}
      {tooLarge ? <PageNotice heading="Captions are too large" tone="error">The captions are too large to save. Shorten them and try again.</PageNotice> : null}
    </>
    <CaptionWorkspace key={resetCount} name={name} variantLabel={variant === "new" ? String(draft.base.length + 1) : variant}
      footer={dirty || stale ? <IconButton type="button" label="Reset to latest" tooltip="Reset to latest" icon={RotateCcw} className="caption-reset link" disabled={locked} onClick={reset} /> : null}
      slug={slug} tracking={draft.tracking} trackingUnavailableReason={trackingUnavailableReason}
      onTracking={(next) => setDraft((previous) => ({ ...previous, tracking: next }))}
      text={draft.text} disabled={locked} autoFocus={variant === "new"} aiUnavailableReason={aiUnavailableReason} images={images} onText={updateText} />
    {cancelOpen ? <ConfirmDialog title="Discard this caption draft?" confirmLabel="Discard draft" danger
      onClose={() => setCancelOpen(false)} onConfirm={clearAndLeave}>
      <p>Your unsaved caption edits will be removed. The saved campaign caption will stay as it is.</p>
    </ConfirmDialog> : null}
  </div>;
}
