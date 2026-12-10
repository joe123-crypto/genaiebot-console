import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Browser tests run a separate server without overwriting a developer's build.
  distDir: process.env.GENAIE_AUTH_E2E === "1" ? ".next-auth-e2e" : ".next",
  outputFileTracingRoot: process.cwd(),
  // Page payloads stay fresh; the bot owns the bounded display-config cache.
  // The caption assistant may carry downscaled campaign pictures, which the
  // default 1 MB action body cannot hold; caption-ai caps them well below this.
  // Google sign-in's helper pages, served from this site so the popup names it
  // and a sign-in on the page survives browsers that partition third-party
  // storage. Firebase's "reverse proxy" option: it needs authDomain set to this
  // host and https://<host>/__/auth/handler on the OAuth client's redirect URIs.
  // Lines became Channels when Facebook accounts joined WhatsApp lines there.
  async redirects() {
    return [{ source: "/lines", destination: "/channels", permanent: true }];
  },
  async rewrites() {
    const project = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
    if (!project) return [];
    const helper = `https://${project}.firebaseapp.com`;
    return [
      { source: "/__/auth/:path*", destination: `${helper}/__/auth/:path*` },
      { source: "/__/firebase/init.json", destination: `${helper}/__/firebase/init.json` },
    ];
  },
  experimental: { staleTimes: { dynamic: 0, static: 0 }, serverActions: { bodySizeLimit: "4mb" } },
};

export default nextConfig;
