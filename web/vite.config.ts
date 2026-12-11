import { fileURLToPath, URL } from "node:url"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

const proxy = { "/api/admin/v1": "http://127.0.0.1:8081" }

export default defineConfig(({ command, isPreview }) => ({
  base: command === "build" || isPreview ? "/admin/" : "/",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: { host: "127.0.0.1", port: 8080, strictPort: true, proxy },
  preview: { host: "127.0.0.1", proxy },
}))
