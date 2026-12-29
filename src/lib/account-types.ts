/** Public, credential-free contract with genaebot's account control API. */
export const RECOVERY_STATES = ['healthy', 'retrying', 'cooldown', 'auth_required', 'conflict', 'compatibility_error', 'restricted', 'unavailable'] as const;
export type AccountRecovery = {
  state: typeof RECOVERY_STATES[number];
  reasonCode: string | null;
  attemptCount: number;
  nextRetryAt: string | null;
  lastConnectedAt: string | null;
  lastTransportAt: string | null;
  operatorAction: 'link' | 'resolve_conflict' | 'review_compatibility' | 'review_restriction' | 'review_storage' | 'start' | null;
};
export type WhatsAppAccount = {
  id: string;
  number: string | null;
  enabled: boolean;
  linked: boolean | null;
  running: boolean | null;
  connected: boolean | null;
  repliesEnabled: boolean;
  /** Whether the gateway's configuration actually has an account for this line,
   *  as opposed to the implicit `default` it reports when none is configured.
   *  Absent from an older bot, which is read as "cannot tell" -- never as
   *  "not configured", so no line disappears from a console reading one. */
  configured?: boolean;
  /** A durable bot deletion is waiting for cleanup; only Delete may resume it. */
  deletionPending?: boolean;
  startBlockedReason: string | null;
  hasError: boolean;
  pairingSessionId: string | null;
  /** Absent on older bots. Connection health and account enforcement are separate. */
  recovery?: AccountRecovery;
  /** Added by the console, not the gateway: who in the workspace linked this
   *  line, when the console recorded it. */
  linkedBy?: string | null;
  /** Set when someone else in the workspace has a pairing attempt open on this
   *  line. Their session id is withheld, so their QR code cannot be fetched. */
  pairingBy?: string | null;
};
export type LineDeletionResult = { id: string; deleted: true; removedGroups: number; contactCleared: boolean };
export type AccountsPayload = { observedAt: string; accounts: WhatsAppAccount[] };
export type LinkSession = {
  id: string;
  accountId: string;
  state: 'waiting' | 'connected' | 'expired' | 'failed';
  qrDataUrl: string | null;
  /** QR deadline; becomes the fixed activation deadline once pairing is accepted. */
  expiresAt: string;
};
/** Opaque validator for private pairing snapshots; never includes QR contents. */
export const PAIRING_ETAG = /^"pairing-[a-f0-9]{64}"$/;
export type PairingStatusRead = { session: LinkSession | null; etag: string | null };
export const ACCOUNT_ID = /^(?!__proto__$|constructor$|prototype$)[a-z0-9][a-z0-9_-]{0,63}$/;
