import { requireOperator } from "@/src/lib/auth";
import { mayWrite } from "@/src/lib/workspace-view";
import { requireBot } from "@/src/lib/workspace";
import { notFound } from "next/navigation";
import { Shell } from "@/app/_components/shell-wrapper";
import { CaptionEditorScreen } from "@/app/campaigns/_components/caption-editor";
import { loadCaptionEditorDetail } from "@/src/domains/campaign-detail";
import { captionSaveUnavailableReason } from "@/src/lib/bot-client";
import { isCaptionVariant } from "@/src/lib/caption-editor";
import { WRITES_ENABLED } from "@/src/config";
import { captionAIUnavailableReason } from "@/src/lib/caption-ai";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function CaptionEditorPage({ params }: { params: Promise<{ slug: string; variant: string }> }) {
  await requireOperator();
  const workspace = await requireBot();
  const { slug, variant } = await params;
  if (!isCaptionVariant(variant)) notFound();
  const detail = await loadCaptionEditorDetail(slug);
  if (detail.campaign.ok && detail.campaign.data === null) notFound();
  return <Shell live><CaptionEditorScreen key={`${slug}:${variant}`} slug={slug} variant={variant} detail={detail}
    writable={WRITES_ENABLED && await mayWrite("campaigns", workspace)} images={detail.pictures}
    aiUnavailableReason={captionAIUnavailableReason()}
    saveUnavailableReason={captionSaveUnavailableReason(detail.writes.ok ? detail.writes.data ?? undefined : undefined)} />
  </Shell>;
}
