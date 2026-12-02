/**
 * Who may do what in a workspace.
 *
 * A workspace has one owner (`workspaces/{id}.ownerUid`, the person who signed
 * up and made it) and up to `MAX_MEMBERS - 1` other people, kept in the
 * registry's `members` map keyed by uid. The owner is never in that map: a
 * workspace registered before teammates existed has no map at all, and reads
 * exactly as it always has -- its owner, alone, with full access.
 *
 * Every member has a level for each area of the console. `read` lets them see
 * it; `write` lets them change it. Nobody in a workspace has less than `read`:
 * the home page, the live stream and a campaign's own page show groups,
 * campaigns, lines and the timeline together, and a member who could see some
 * of that and not the rest would see broken pages rather than a closed door.
 *
 * Admins and the owner can write everywhere and manage the people. Only the
 * owner can make or unmake an admin, hand the workspace over, or delete it.
 *
 * Pure and free of server imports, so pages, client components and the server
 * guards all read the same rules.
 */

export const MAX_MEMBERS = 5;

export const AREAS = ["campaigns", "schedule", "groups", "lines", "customerBot", "settings"] as const;
export type Area = (typeof AREAS)[number];
export type Level = "read" | "write";
export type Access = Record<Area, Level>;
/** `owner` is never stored: it is whoever `ownerUid` names. */
export type Role = "owner" | "admin" | "member";
export type StoredRole = Exclude<Role, "owner">;

export const AREA_LABELS: Record<Area, string> = {
  campaigns: "Campaigns",
  schedule: "Schedule",
  groups: "Groups",
  lines: "WhatsApp lines",
  customerBot: "Customer bot",
  settings: "Settings",
};

/** What each area's write lets someone do, in words for the members screen. */
export const AREA_HINTS: Record<Area, string> = {
  campaigns: "Create, edit and delete campaigns, captions and pictures",
  schedule: "Reschedule, pause and resume campaigns on the timeline",
  groups: "Add, edit and remove groups and their campaigns",
  lines: "Link, pause and unlink WhatsApp numbers",
  customerBot: "Change the customer bot's replies",
  settings: "Change the workspace's posting limits",
};

const all = (level: Level): Access =>
  Object.fromEntries(AREAS.map((area) => [area, level])) as Access;

export const FULL_ACCESS: Access = all("write");
export const READ_ACCESS: Access = all("read");

export const PRESETS = {
  viewer: { label: "Viewer", access: READ_ACCESS },
  editor: {
    label: "Editor",
    access: { ...FULL_ACCESS, customerBot: "read", settings: "read" } as Access,
  },
  full: { label: "Full access", access: FULL_ACCESS },
} as const;
export type PresetName = keyof typeof PRESETS;

/** The preset an access map matches exactly, if any. */
export function presetOf(access: Access): PresetName | null {
  for (const name of Object.keys(PRESETS) as PresetName[]) {
    if (AREAS.every((area) => PRESETS[name].access[area] === access[area])) return name;
  }
  return null;
}

export type Member = {
  uid: string;
  email: string;
  name: string;
  role: Role;
  /** For the owner and admins this is always full access, whatever is stored. */
  access: Access;
  joinedAt: string | null;
};

/** Just enough of a workspace to answer who is in it. */
export type MemberSource = { ownerUid: string; members?: readonly Member[] };

/** Anything unreadable is the lesser level: a typo never grants write. */
export function parseAccess(value: unknown): Access {
  const source = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return Object.fromEntries(
    AREAS.map((area) => [area, source[area] === "write" ? "write" : "read"]),
  ) as Access;
}

const UID = /^[\x21-\x7e]{1,128}$/;
const text = (value: unknown, max = 200) =>
  typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]/g, "").slice(0, max) : "";

/**
 * The stored `members` map as a list. An entry that cannot be read is left
 * out rather than guessed at, and so is one naming the owner: the owner's
 * place comes from `ownerUid` alone, so nothing in the map can demote them or
 * stand in for them.
 */
export function parseMembers(
  value: unknown,
  ownerUid: string,
  date: (value: unknown) => string | null = () => null,
): Member[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const members: Member[] = [];
  for (const [uid, raw] of Object.entries(value as Record<string, unknown>)) {
    if (uid === ownerUid || !UID.test(uid) || !raw || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    const role: StoredRole = entry.role === "admin" ? "admin" : "member";
    const email = text(entry.email);
    members.push({
      uid, email, name: text(entry.name) || email || "Member", role,
      access: role === "admin" ? FULL_ACCESS : parseAccess(entry.access),
      joinedAt: date(entry.joinedAt),
    });
  }
  return members.sort((a, b) => (a.joinedAt ?? "").localeCompare(b.joinedAt ?? "") || a.uid.localeCompare(b.uid));
}

/** A member's resolved place, or null when `uid` is not in the workspace. */
export function memberOf(workspace: MemberSource, uid: string): Pick<Member, "role" | "access"> | null {
  if (workspace.ownerUid === uid) return { role: "owner", access: FULL_ACCESS };
  const member = workspace.members?.find((entry) => entry.uid === uid);
  if (!member) return null;
  return member.role === "admin" ? { role: "admin", access: FULL_ACCESS } : { role: "member", access: member.access };
}

export function can(member: Pick<Member, "role" | "access"> | null, area: Area, level: Level = "write"): boolean {
  if (!member) return false;
  if (member.role === "owner" || member.role === "admin") return true;
  return level === "read" || member.access[area] === "write";
}

/** Invites, access levels, removing members. */
export function canManageMembers(member: Pick<Member, "role"> | null): boolean {
  return member?.role === "owner" || member?.role === "admin";
}

/** Whether `actor` may change or remove `target`: admins manage members, and
 *  only the owner manages admins. Nobody manages the owner, or themselves. */
export function canManage(actor: Pick<Member, "role"> | null, target: Pick<Member, "role">): boolean {
  if (!actor || target.role === "owner") return false;
  if (actor.role === "owner") return true;
  return actor.role === "admin" && target.role === "member";
}

/** People in the workspace, the owner included. */
export function headcount(workspace: MemberSource): number {
  return 1 + (workspace.members?.length ?? 0);
}

export function roleLabel(role: Role): string {
  return role === "owner" ? "Owner" : role === "admin" ? "Admin" : "Member";
}

/** The sentence a refused write shows, and a disabled control explains itself with. */
export function noWriteReason(area: Area): string {
  return `Your access in this workspace lets you view ${AREA_LABELS[area].toLowerCase()} but not change them. Ask a workspace admin for write access.`;
}

export const MANAGE_ONLY_REASON = "Only the workspace's owner or an admin can do this.";
export const OWNER_ONLY_REASON = "Only the workspace's owner can do this.";
