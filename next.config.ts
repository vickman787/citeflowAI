import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The Concordium anchoring module imports the web-sdk's Node gRPC client
  // (@concordium/web-sdk/nodejs + @grpc/grpc-js). Turbopack cannot bundle
  // those for the server ("module factory is not available" at build time),
  // so they are loaded from node_modules at runtime instead. The x402 rail
  // deliberately avoids this by using plain fetch to the facilitator.
  serverExternalPackages: ["@concordium/web-sdk", "@grpc/grpc-js"],
};

export default nextConfig;
