import react from "@astrojs/react";
import { defineConfig } from "astro/config";

// React renders the app's shared components to plain HTML at build time. The page ships no React.
export default defineConfig({
  integrations: [react()],
});
