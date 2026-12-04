import type { ComponentPropsWithRef } from "react";
import { Loader2, type LucideIcon } from "lucide-react";

type IconButtonProps = Omit<ComponentPropsWithRef<"button">, "children" | "aria-label" | "type" | "title"> & {
  type: "button" | "submit" | "reset";
  label: string;
  tooltip: string;
  icon: LucideIcon;
  pending?: boolean;
  variant?: "neutral" | "primary" | "danger";
};

/** The label remains the action's name while its icon shows progress. */
export function IconButton({ type, label, tooltip, icon: Icon, pending = false, variant = "neutral", className = "", disabled, ...props }: IconButtonProps) {
  return <span className="icon-control" data-tooltip={tooltip}>
    <button {...props} type={type} className={`action-icon action-icon-${variant} ${className}`}
      aria-label={label} title={tooltip} aria-busy={pending || undefined} disabled={disabled || pending}>
      {pending ? <Loader2 size={17} aria-hidden="true" className="action-spinner" /> : <Icon size={17} aria-hidden="true" />}
    </button>
  </span>;
}
