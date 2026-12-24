import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Urdu fonts come from next/font/google (display=swap, never render-blocking).
  // SAAS DEPLOY: keep PGlite out of the server bundle so its WASM loads
  // from node_modules at runtime.
  serverExternalPackages: ["@electric-sql/pglite"],
  experimental: {
    optimizePackageImports: ["drizzle-orm"],
  },
};

export default nextConfig;
