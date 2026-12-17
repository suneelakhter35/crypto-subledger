import type { NextConfig } from "next";

// The browser only talks to this app; /api/* is proxied to the FastAPI backend,
// so no CORS setup is needed and the API address stays server-side.
const apiUrl = (process.env.API_URL || "http://localhost:8000").replace(/\/$/, "");

const nextConfig: NextConfig = {
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${apiUrl}/:path*` }];
  },
};

export default nextConfig;
