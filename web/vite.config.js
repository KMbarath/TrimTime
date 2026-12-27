import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rootEnv = loadEnv("development", projectRoot, "");
const port = Number(process.env.TRIMTIME_API_PORT || process.env.PORT || rootEnv.PORT || loadEnv("development", path.join(projectRoot, "api"), "PORT").PORT || 3917);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid TRIMTIME_API_PORT");

// Keep the browser Origin and Host intact for the API's CSRF and test-mode checks.
const proxy = {
  "^/api(?:/|$)": {
    target: 'http://127.0.0.1:' + port,
    changeOrigin: false,
    followRedirects: false,
    configure(server) {
      server.on("proxyReq", (outgoing, req) => {
        const ip = req.socket.remoteAddress;
        if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(ip)) {
          outgoing.setHeader("X-Forwarded-For", ip);
        }
      });
    }
  }
};

// Let Express handle API preflights. Static files stay same-origin.
const cors = { origin: [], preflightContinue: true };

export default defineConfig({
  server: { proxy, cors },
  preview: { proxy, cors },
  optimizeDeps: {
    entries: ["index.html"]
  }
});
