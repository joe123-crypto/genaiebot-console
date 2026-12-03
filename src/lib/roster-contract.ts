export const ROSTER_UPGRADE_REQUIRED = "The bot needs the discovery-based group roster update. Deploy the companion bot before using this console.";
export function requireRosterContract(payload: unknown) {
  const roster = (payload as { roster?: { version?: number; validUntil?: string } } | null)?.roster;
  if (!roster || roster.version !== 1 || !Number.isFinite(Date.parse(roster.validUntil ?? "")) || !payload || typeof payload !== "object" || (payload as { groupRoster?: unknown }).groupRoster !== 1) {
    throw new Error(ROSTER_UPGRADE_REQUIRED);
  }
}
