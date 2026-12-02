"use client";
import { useEffect, useState } from "react";
import { authMutation } from "@/src/lib/auth-browser";
const POPUP_LOST = "The Google window closed before sign-in finished. Choose Continue with Google and pick your account in the window that opens.";
const errors: Record<string, string> = {
  "auth/popup-blocked": "Your browser blocked the sign-in window. Allow popups for this site and try again.",
  "auth/popup-closed-by-user": POPUP_LOST,
  "auth/cancelled-popup-request": POPUP_LOST,
  "auth/unauthorized-domain": "This domain is not authorized for Google sign-in. Contact the console administrator.",
  "auth/operation-not-allowed": "Google sign-in has not been enabled. Contact the console administrator.",
  "auth/network-request-failed": "Could not reach Google sign-in. Check your connection and try again.",
  "auth/user-disabled": "This account has been disabled. Contact the console administrator.",
};
/** Popup failures that a sign-in on the page itself gets round. */
const POPUP_FAILURES = new Set(["auth/popup-blocked", "auth/popup-closed-by-user", "auth/cancelled-popup-request"]);
/** Set just before leaving for Google, so only a page we sent away asks for a redirect result. */
const REDIRECT_KEY = "genaie:sign-in-redirect";
/**
 * A sign-in on the page only comes back when Google's helper is served from this
 * site (authDomain is this host, proxied in next.config.ts). Against
 * <project>.firebaseapp.com, browsers that partition third-party storage drop the
 * result, so the fallback is not offered there.
 */
function redirectSupported() {
  return typeof window !== "undefined" && process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN === window.location.host;
}
function storage(action: (store: Storage) => string | null | void) {
  try { return action(window.sessionStorage) ?? null; } catch { return null; }
}
function errorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error ? String(error.code) : "";
}
function message(error: unknown) {
  const code = errorCode(error);
  return errors[code] || (code ? "Google sign-in could not be completed. Please try again." : error instanceof Error ? error.message : "Sign-in failed. Please try again.");
}
async function loadGoogleSignIn() {
  const [{ firebaseBrowserAuth }, sdk] = await Promise.all([import("@/src/lib/firebase-browser"), import("firebase/auth")]);
  return { auth: await firebaseBrowserAuth(), sdk };
}
let prepared: ReturnType<typeof loadGoogleSignIn> | undefined;
function googleSignIn() {
  prepared ??= loadGoogleSignIn().catch(error => { prepared = undefined; throw error; });
  return prepared;
}
function GoogleMark() {
  return <svg className="login-google-mark" aria-hidden="true" width="18" height="18" viewBox="0 0 48 48">
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65Z" />
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48Z" />
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19A23.9 23.9 0 0 0 0 24c0 3.88.92 7.54 2.55 10.78l7.98-6.19Z" />
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.55 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5Z" />
  </svg>;
}
export function LoginForm({ returnTo, unavailable }: { returnTo: string; unavailable: boolean }) {
  const [ready, setReady] = useState(false);
  const [setupFailed, setSetupFailed] = useState(false);
  const [pending, setPending] = useState(false);
  const [offerRedirect, setOfferRedirect] = useState(false);
  const [error, setError] = useState(unavailable ? "Sign-in is temporarily unavailable. Please try again later." : "");
  // Prepare on the login page so opening Google's popup stays close to the
  // user's click. The server-rendered button stays disabled until hydrated and
  // ready, so fast clicks after a session-expiry redirect cannot be lost.
  // A page coming back from a sign-in on the page finishes that sign-in first.
  useEffect(() => {
    let active = true;
    const returning = storage(store => { const value = store.getItem(REDIRECT_KEY); store.removeItem(REDIRECT_KEY); return value; }) !== null;
    if (returning) setPending(true);
    googleSignIn().then(async ({ auth, sdk }) => {
      if (returning) {
        const result = await sdk.getRedirectResult(auth).catch(error => { if (active) setError(message(error)); return null; });
        if (result) { await finish(auth, sdk, result.user); return; }
        if (active) setPending(false);
      }
      if (active) setReady(true);
    }).catch(error => {
      if (active) { setSetupFailed(true); setPending(false); setError(error instanceof Error ? error.message : "Could not prepare sign-in. Please try again."); }
    });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  type Prepared = Awaited<ReturnType<typeof loadGoogleSignIn>>;
  function provider(sdk: Prepared["sdk"]) {
    const google = new sdk.GoogleAuthProvider();
    google.setCustomParameters({ prompt: "select_account" });
    return google;
  }
  /** Turn a Google user into a console session, then drop the browser's copy of it. */
  async function finish(auth: Prepared["auth"], sdk: Prepared["sdk"], user: { getIdToken(): Promise<string> }) {
    try {
      try { await authMutation("POST", { idToken: await user.getIdToken() }); }
      finally { await sdk.signOut(auth); }
      window.location.replace(returnTo);
    } catch (error) { setError(message(error)); setPending(false); setReady(true); }
  }
  async function signIn() {
    setPending(true); setError(""); setOfferRedirect(false);
    let prepared: Prepared;
    let user;
    try {
      prepared = await googleSignIn();
      ({ user } = await prepared.sdk.signInWithPopup(prepared.auth, provider(prepared.sdk)));
    } catch (error) {
      setError(message(error));
      setOfferRedirect(POPUP_FAILURES.has(errorCode(error)) && redirectSupported());
      setPending(false);
      return;
    }
    await finish(prepared.auth, prepared.sdk, user);
  }
  async function signInOnPage() {
    setPending(true); setError("");
    try {
      const { auth, sdk } = await googleSignIn();
      storage(store => store.setItem(REDIRECT_KEY, "1"));
      await sdk.signInWithRedirect(auth, provider(sdk));
    } catch (error) {
      storage(store => store.removeItem(REDIRECT_KEY));
      setError(message(error)); setPending(false);
    }
  }
  return <><button className="btn login-google" type="button" disabled={pending || !ready} onClick={signIn}>
    {pending ? <span className="login-spinner" aria-hidden="true" /> : <GoogleMark />}
    <span>{pending ? "Signing in…" : ready ? "Continue with Google" : setupFailed ? "Sign-in unavailable" : "Preparing sign-in…"}</span></button>
    {offerRedirect && !pending ? <button className="btn login-redirect" type="button" onClick={signInOnPage}>Sign in on this page instead</button>
      : <p className="login-hint">A Google window will open. Pick your account there.</p>}
    <p role="alert" className="login-error">{error}</p></>;
}
