import { defineConfig } from "vite";
import basicSsl from "@vitejs/plugin-basic-ssl";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import wgslVitePlugin from "@vgpu/wgsl/loader-vite";

const useSsl = process.env.VITE_NO_SSL !== "1";

export default defineConfig({
  plugins: [...(useSsl ? [basicSsl()] : []), react(), tailwindcss(), wgslVitePlugin()],
  build: {
    target: "es2022",
    sourcemap: true,
  },
  server: {
    host: true,
    port: 5173,
    strictPort: false,
  },
});
