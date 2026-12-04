import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The data layer (mirror node readers, decoders, the in-browser replay of the lender agents' checks) lives in ../dashboard as
// plain ES modules, where the node test suite runs it. This app imports it from there instead of keeping a copy.
// base "./" lets the same build be served from the box at /dashboard/ and from Vercel at /.
export default defineConfig({
  base: "./",
  plugins: [react()],
  server: { fs: { allow: [".."] } },
  build: { target: "es2022" },
});
