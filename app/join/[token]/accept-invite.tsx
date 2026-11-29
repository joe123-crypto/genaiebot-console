"use client";

import { useState, useTransition } from "react";
import { acceptInviteAction } from "@/app/join/actions";

export function AcceptInvite({ token, workspaceName }: { token: string; workspaceName: string }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return <div className="join-actions">
    <button type="button" className="btn btn-primary" disabled={pending} onClick={() => start(async () => {
      setError(null);
      const outcome = await acceptInviteAction(token);
      // A full load, not a client navigation: every cached view was of the old workspace.
      if (outcome.ok) window.location.assign("/");
      else setError(outcome.detail);
    })}>{pending ? "Joining…" : `Join ${workspaceName}`}</button>
    <a className="btn" href="/">Not now</a>
    {error ? <p className="banner" role="alert">{error}</p> : null}
  </div>;
}
