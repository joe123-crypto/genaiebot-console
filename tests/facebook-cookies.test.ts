import { describe, expect, it } from "vitest";
import { MAX_PASTE_BYTES, parseFacebookCookies } from "@/src/domains/facebook-cookies";

const XS = "12%3AabcDEF%3A2%3A1733700000%3A-1%3A1234";

describe("pasted Facebook cookies", () => {
  it("builds a storage state from the two values", () => {
    const parsed = parseFacebookCookies({ kind: "pair", cUser: " 61591825314084 ", xs: XS });
    expect(parsed).toMatchObject({ ok: true, userId: "61591825314084" });
    if (!parsed.ok) return;
    expect(parsed.state.origins).toEqual([]);
    expect(parsed.state.cookies.map((c) => [c.name, c.domain, c.path, c.secure, c.sameSite])).toEqual([
      ["c_user", ".facebook.com", "/", true, "None"], ["xs", ".facebook.com", "/", true, "None"],
    ]);
    expect(parsed.state.cookies.find((c) => c.name === "xs")?.httpOnly).toBe(true);
  });

  it("reads a Cookie header, keeping Facebook's other cookies", () => {
    const parsed = parseFacebookCookies({ kind: "paste", text: `Cookie: datr=abc123; c_user=4242; xs=${XS}; fr=0xyz.1` });
    expect(parsed.ok && parsed.state.cookies.map((c) => c.name)).toEqual(["datr", "c_user", "xs", "fr"]);
  });

  it("reads a cookie-extension export and drops other sites", () => {
    const exported = JSON.stringify([
      { name: "c_user", value: "4242", domain: ".facebook.com", path: "/", expirationDate: 1797000000.5, httpOnly: false, secure: true, sameSite: "no_restriction" },
      { name: "xs", value: XS, domain: ".facebook.com", path: "/", expirationDate: 1797000000, httpOnly: true, sameSite: "lax" },
      { name: "SID", value: "google", domain: ".google.com", path: "/" },
    ]);
    const parsed = parseFacebookCookies({ kind: "paste", text: exported });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.state.cookies.map((c) => c.name)).toEqual(["c_user", "xs"]);
    expect(parsed.state.cookies[0]).toMatchObject({ expires: 1797000000, httpOnly: false, sameSite: "None" });
    expect(parsed.state.cookies[1].sameSite).toBe("Lax");
  });

  it.each([
    [{ kind: "pair", cUser: "", xs: XS }, /c_user cookie is missing/],
    [{ kind: "pair", cUser: "4242", xs: "" }, /xs cookie is missing/],
    [{ kind: "pair", cUser: "joe", xs: XS }, /should be a number/],
    [{ kind: "pair", cUser: "4242", xs: "has space" }, /characters a cookie can't have/],
    [{ kind: "paste", text: "" }, /Paste your Facebook cookies/],
    [{ kind: "paste", text: "[not json" }, /isn't valid JSON/],
    [{ kind: "paste", text: "just some words" }, /doesn't look like cookies/],
    [{ kind: "paste", text: JSON.stringify([{ name: "c_user", value: "4242", domain: ".example.com" }]) }, /c_user cookie is missing/],
    [{ kind: "paste", text: "c_user=" + "1".repeat(MAX_PASTE_BYTES) }, /far more than a Facebook sign-in/],
  ] as const)("refuses %j", (input, error) => {
    const parsed = parseFacebookCookies(input);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toMatch(error);
  });
});
