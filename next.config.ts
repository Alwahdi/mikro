import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  eslint: {
    ignoreDuringBuilds: true,
  },
  serverExternalPackages: ["pdfkit"],
  // PDFKit 0.21 loads standard font metrics from disk at runtime. Vercel's
  // file tracer does not infer those dynamic reads, so include them explicitly
  // for every server route that may share the React-PDF server chunk.
  outputFileTracingIncludes: {
    "/*": ["./node_modules/pdfkit/js/standard-fonts/**/*"],
  },
};

export default nextConfig;
