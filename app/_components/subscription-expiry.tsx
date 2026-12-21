"use client";
import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";

/** Stop an already-open console page at the deadline too; server checks remain authoritative. */
export function SubscriptionExpiry({ endsAt }: { endsAt: string }) {
  const router = useRouter();
  const pathname = usePathname();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      const remaining = Date.parse(endsAt) - Date.now();
      if (remaining > 0) timer = setTimeout(check, Math.min(remaining, 2_147_000_000));
      else if (pathname === "/account" || pathname === "/subscription") router.refresh();
      else router.replace("/subscription");
    };
    check();
    return () => clearTimeout(timer);
  }, [endsAt, pathname, router]);
  return null;
}
