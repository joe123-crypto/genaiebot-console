"use client";
import { PageNotice } from "@/app/_components/console-status";
import { useState } from "react";
import { LogOut } from "lucide-react";
import { announceSignOut, authMutation } from "@/src/lib/auth-browser";
export function SignOut({ className = "console-sign-out" }: { className?: string } = {}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function signOut() {
    setPending(true); setError("");
    try { await authMutation("DELETE"); announceSignOut(); window.location.replace("/login"); }
    catch (error) { setError(error instanceof Error ? error.message : "Sign-out failed. Please try again."); setPending(false); }
  }
  const label = pending ? "Signing out…" : "Sign out";
  return <div className={className}><button type="button" className="btn" disabled={pending} onClick={signOut} data-sidebar-tooltip={label}>
    <LogOut className="console-sign-out-icon" size={18} aria-hidden />
    <span className="console-sign-out-label">{label}</span>
  </button>
    {error && <PageNotice heading="Sign-out failed" tone="error">{error}</PageNotice>}</div>;
}
