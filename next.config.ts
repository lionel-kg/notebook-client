import type { NextConfig } from "next";

const API_URL = process.env.API_URL ?? "https://api-notebook.lionelkg.com";

const nextConfig: NextConfig = {
  // Serveur Node autonome et minimal pour l'image Docker
  output: "standalone",
  // Toutes les requêtes /api/* sont relayées vers l'API Express :
  // le navigateur reste sur la même origine, le cookie de session httpOnly suit naturellement.
  // Service worker (mode hors ligne) : toujours la dernière version, jamais une copie en cache
  async headers() {
    return [
      {
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
        ],
      },
    ];
  },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API_URL}/api/:path*` }];
  },
};

export default nextConfig;
