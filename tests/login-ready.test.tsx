// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
const mocks = vi.hoisted(() => ({
  auth: vi.fn(), release: undefined as undefined | ((value: object) => void),
  popup: vi.fn(), redirect: vi.fn(), redirectResult: vi.fn(), signOut: vi.fn(), mutation: vi.fn(),
}));
vi.mock("@/src/lib/firebase-browser", () => ({ firebaseBrowserAuth: mocks.auth }));
vi.mock("@/src/lib/auth-browser", () => ({ authMutation: mocks.mutation }));
vi.mock("firebase/auth", () => ({
  GoogleAuthProvider: class { setCustomParameters() {} },
  signInWithPopup: mocks.popup, signInWithRedirect: mocks.redirect, getRedirectResult: mocks.redirectResult, signOut: mocks.signOut,
}));
import { LoginForm } from "@/app/login/sign-in";
const replace = vi.fn();
beforeEach(() => {
  sessionStorage.clear();
  vi.stubEnv("NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN", window.location.host);
  vi.stubGlobal("location", { ...window.location, host: window.location.host, replace });
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.clearAllMocks(); });
const user = { getIdToken: async () => "id-token" };

it("enables Google sign-in only after the client and SDK are ready", async () => {
  mocks.auth.mockImplementation(() => new Promise(resolve => { mocks.release = resolve; }));
  render(<LoginForm returnTo="/settings" unavailable={false} />);
  expect((screen.getByRole("button", { name: "Preparing sign-in…" }) as HTMLButtonElement).disabled).toBe(true);
  await waitFor(() => expect(mocks.auth).toHaveBeenCalledOnce());
  await act(async () => { mocks.release!({}); });
  expect((await screen.findByRole("button", { name: "Continue with Google" }) as HTMLButtonElement).disabled).toBe(false);
  expect(screen.queryByRole("button", { name: "Sign up" })).toBeNull();
  expect(screen.queryByText("A Google window will open. Pick your account there.")).toBeNull();
  expect(mocks.redirectResult).not.toHaveBeenCalled();
});

it("keeps sign-in disabled while pending and preserves the return destination", async () => {
  let complete!: (result: { user: typeof user }) => void;
  mocks.popup.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
  mocks.mutation.mockResolvedValue({});
  mocks.signOut.mockResolvedValue(undefined);
  render(<LoginForm returnTo="/join/abc" unavailable={false} />);
  await screen.findByRole("button", { name: "Continue with Google" });
  fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
  expect((screen.getByRole("button", { name: "Signing in…" }) as HTMLButtonElement).disabled).toBe(true);
  await waitFor(() => expect(mocks.popup).toHaveBeenCalledOnce());
  await act(async () => { complete({ user }); });
  expect(mocks.mutation).toHaveBeenCalledWith("POST", { idToken: "id-token" });
  expect(mocks.signOut).toHaveBeenCalledOnce();
  expect(replace).toHaveBeenCalledWith("/join/abc");
});

it("offers a sign-in on the page when the Google window closes without a result", async () => {
  mocks.auth.mockResolvedValue({});
  mocks.popup.mockRejectedValue(Object.assign(new Error("closed"), { code: "auth/popup-closed-by-user" }));
  render(<LoginForm returnTo="/join/abc" unavailable={false} />);
  fireEvent.click(await screen.findByRole("button", { name: "Continue with Google" }));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("The Google window closed before sign-in finished"));
  expect((screen.getByRole("button", { name: "Continue with Google" }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Sign in on this page instead" }));
  await waitFor(() => expect(mocks.redirect).toHaveBeenCalledOnce());
  expect(sessionStorage.getItem("genaie:sign-in-redirect")).toBe("1");
});

it("does not offer the on-page sign-in while Google's helper is on another domain", async () => {
  vi.stubEnv("NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN", "example.firebaseapp.com");
  mocks.auth.mockResolvedValue({});
  mocks.popup.mockRejectedValue(Object.assign(new Error("closed"), { code: "auth/popup-closed-by-user" }));
  render(<LoginForm returnTo="/" unavailable={false} />);
  fireEvent.click(await screen.findByRole("button", { name: "Continue with Google" }));
  await screen.findByText(/The Google window closed/);
  expect(screen.queryByRole("button", { name: "Sign in on this page instead" })).toBeNull();
});

it("finishes a sign-in that comes back from Google and returns to the invite", async () => {
  sessionStorage.setItem("genaie:sign-in-redirect", "1");
  mocks.auth.mockResolvedValue({});
  mocks.redirectResult.mockResolvedValue({ user });
  render(<LoginForm returnTo="/join/abc" unavailable={false} />);
  await waitFor(() => expect(replace).toHaveBeenCalledWith("/join/abc"));
  expect(mocks.mutation).toHaveBeenCalledWith("POST", { idToken: "id-token" });
  expect(mocks.signOut).toHaveBeenCalledOnce();
  expect(sessionStorage.getItem("genaie:sign-in-redirect")).toBeNull();
});

it("goes back to the button when the returning sign-in has no result", async () => {
  sessionStorage.setItem("genaie:sign-in-redirect", "1");
  mocks.auth.mockResolvedValue({});
  mocks.redirectResult.mockResolvedValue(null);
  render(<LoginForm returnTo="/" unavailable={false} />);
  expect((await screen.findByRole("button", { name: "Continue with Google" }) as HTMLButtonElement).disabled).toBe(false);
  expect(replace).not.toHaveBeenCalled();
});

it("keeps sign-in disabled and the error visible when setup fails", async () => {
  vi.resetModules();
  mocks.auth.mockRejectedValue(new Error("Sign-in is not configured. Contact the console administrator."));
  const { LoginForm: UnconfiguredLoginForm } = await import("@/app/login/sign-in");
  render(<UnconfiguredLoginForm returnTo="/" unavailable={false} />);
  const unavailableButton = await screen.findByRole("button", { name: "Sign-in unavailable" });
  expect((unavailableButton as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByRole("alert").textContent).toBe("Sign-in is not configured. Contact the console administrator.");
});
