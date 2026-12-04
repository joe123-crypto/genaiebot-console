import type { HTMLAttributes } from "react";
import { Check, Clock3, CircleHelp, LockKeyhole, Pause, ShieldAlert, WifiOff } from "lucide-react";

/** A delivery state belongs to its item, without a separate badge surface. */
export function StatusLabel({ children, className = "", tone, ...props }: HTMLAttributes<HTMLSpanElement> & { tone?: string }) {
  const state = `${tone ?? className} ${typeof children === "string" ? children.toLowerCase() : ""}`;
  const Icon = /off|unlinked|disconnected|not-a-member/.test(state) ? WifiOff
    : /danger|admin/.test(state) ? ShieldAlert
    : /warning|paused|hold/.test(state) ? Pause
    : /success|live|posting|active/.test(state) ? Check
    : /fixed/.test(state) ? LockKeyhole
    : /pending|draft/.test(state) ? Clock3 : CircleHelp;
  return <span {...props} className={`status-label ${className} ${tone ?? ""}`}><Icon size={14} aria-hidden="true" />{children}</span>;
}
