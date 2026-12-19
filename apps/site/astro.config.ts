import react from "@astrojs/react";
import { defineConfig } from "astro/config";

// React renders the app's shared components to plain HTML at build time. The page ships no React.
export default defineConfig({
  integrations: [react()],
  // The toolbar sits over the bottom of the page, where the phone layout is checked.
  devToolbar: { enabled: false },
});
