// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
const mocks = vi.hoisted(() => ({ preview: vi.fn(), theme: vi.fn(async () => "light") }));
vi.mock("@/src/lib/auth", () => ({ getOperator: async () => null }));
vi.mock("@/src/lib/display-theme", () => ({ displayTheme: mocks.theme }));
vi.mock("@/src/lib/workspace-members", () => ({
  previewInvite: mocks.preview,
  validToken: (token: unknown) => typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token),
}));
vi.mock("@/app/login/sign-in", () => ({ LoginForm: () => null }));
import LoginPage from "@/app/login/page";

const token = "a".repeat(43);
const page = async (returnTo?: string) => renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({ returnTo }) }));
const invite = (state: string) => ({ state, workspaceName: "Harare Deals", inviterName: "Joseph", role: "member", access: {} });
afterEach(() => { vi.clearAllMocks(); mocks.theme.mockResolvedValue("light"); });

describe("the combined landing and sign-in page", () => {
  it("presents the marketing headline with sign-in as a secondary heading", async () => {
    const html = await page();
    const document = new DOMParser().parseFromString(html, "text/html");
    expect(document.querySelectorAll("h1")).toHaveLength(1);
    expect(document.querySelector("h1")?.textContent).toBe("Built for commission marketers.");
    expect(document.querySelector("h2")?.textContent).toBe("Sign in to your console");
    expect(document.querySelector(".login-landing-message p")?.textContent).toBe("Manage your WhatsApp groups, campaigns, and schedules in one place.");
  });

  it.each(["light", "dark"])("renders only the artwork for the saved %s theme", async (theme) => {
    mocks.theme.mockResolvedValue(theme);
    const html = await page();
    expect(html).toContain(`social-stack-${theme}.png`);
    expect(html).not.toContain(`social-stack-${theme === "light" ? "dark" : "light"}.png`);
  });
});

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
