import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
const mocks = vi.hoisted(() => ({ preview: vi.fn() }));
vi.mock("@/src/lib/auth", () => ({ getOperator: async () => null }));
vi.mock("@/src/lib/workspace-members", () => ({
  previewInvite: mocks.preview,
  validToken: (token: unknown) => typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token),
}));
vi.mock("@/app/login/sign-in", () => ({ LoginForm: () => null }));
import LoginPage from "@/app/login/page";

const token = "a".repeat(43);
const page = async (returnTo?: string) => renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({ returnTo }) }));
const invite = (state: string) => ({ state, workspaceName: "Harare Deals", inviterName: "Joseph", role: "member", access: {} });
afterEach(() => { vi.clearAllMocks(); });

describe("sign-in reached from an invite link", () => {
  it("says which workspace the person is joining and who invited them", async () => {
    mocks.preview.mockResolvedValue(invite("valid"));
    const html = await page(`/join/${token}`);
    expect(mocks.preview).toHaveBeenCalledWith(token);
    expect(html).toContain("Sign in to join Harare Deals");
    expect(html).toContain("Joseph invited you.");
  });
  it.each(["used", "expired", "revoked", "missing", "full"])("keeps the plain card for a %s invite", async (state) => {
    mocks.preview.mockResolvedValue(invite(state));
    expect(await page(`/join/${token}`)).toContain("Sign in to your console");
  });
  it("keeps the plain card when the invite cannot be read", async () => {
    mocks.preview.mockRejectedValue(new Error("firestore down"));
    expect(await page(`/join/${token}`)).toContain("Sign in to your console");
  });
  it("reads no invite for other pages or malformed tokens", async () => {
    expect(await page("/campaigns")).toContain("Sign in to your console");
    expect(await page("/join/short")).toContain("Sign in to your console");
    expect(await page(`/join/${token}/extra`)).toContain("Sign in to your console");
    expect(mocks.preview).not.toHaveBeenCalled();
  });
});
