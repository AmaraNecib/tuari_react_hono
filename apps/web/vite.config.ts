import path from "node:path";
import react from "@vitejs/plugin-react-swc";
import tailwindcss from "@tailwindcss/vite";
import type { Plugin, IndexHtmlTransformContext } from "vite";
import { defineConfig } from "vite";
import { DEFAULT_WEB_PORT, normalizePort } from "./src/lib/ports";

/**
 * Web dev/preview port, env-configurable so parallel worktrees/lanes can run
 * on distinct ports (default 3000). Kept loopback-only (127.0.0.1) — never
 * exposed to the network. Normalized/validated via the shared ports helper so
 * the listener and URLs stay consistent (non-canonical/invalid values fall
 * back to 3000).
 */
const WEB_PORT = Number(normalizePort(process.env.WEB_PORT, DEFAULT_WEB_PORT));

/**
 * Preload the primary Arabic body font woff2 into the BUILT index.html.
 *
 * Issue #281: preloading must be discoverable by the HTML preload scanner,
 * which only sees the raw HTML before any JS runs. Injecting the `<link>` at
 * runtime (main.tsx) defeats that — the font fetch would start only after the
 * entry bundle downloads and evaluates. This hook emits the same hashed asset
 * the CSS `@font-face` uses (same file -> same content hash -> same URL), so
 * the preloaded resource is exactly the one the browser fetches for rendering.
 */
function preloadArabicFont(): Plugin {
  return {
    name: "html-preload-arabic-font",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(_html: string, ctx: IndexHtmlTransformContext) {
        const bundle = ctx.bundle;
        if (!bundle) {
          return undefined;
        }
        const font = Object.values(bundle).find(
          (chunk): chunk is Extract<typeof chunk, { type: "asset" }> =>
            chunk.type === "asset" &&
            /ibm-plex-sans-arabic-arabic-400-normal.*\.woff2$/.test(chunk.fileName),
        );
        if (!font) {
          return undefined;
        }
        return [
          {
            tag: "link",
            attrs: {
              rel: "preload",
              as: "font",
              type: "font/woff2",
              crossorigin: "anonymous",
              href: `/${font.fileName}`,
            },
            injectTo: "head-prepend",
          },
        ];
      },
    },
  };
}

const nodeModulesPackage = (packageRoots: string[]) => (id: string) => {
  const normalized = id.split("\\").join("/");
  const marker = "/node_modules/";
  const markerIndex = normalized.lastIndexOf(marker);
  if (markerIndex === -1) {
    return false;
  }
  const packageRoot = normalized.slice(markerIndex + marker.length).split("/")[0];
  return packageRoot !== undefined && packageRoots.includes(packageRoot);
};

export default defineConfig({
  plugins: [react(), tailwindcss(), preloadArabicFont()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    host: "127.0.0.1",
    port: WEB_PORT,
    strictPort: true,
  },
  preview: {
    host: "127.0.0.1",
    port: WEB_PORT,
    strictPort: true,
  },
  build: {
    // Preserve Vite 7's emitted-syntax floor instead of raising it implicitly.
    target: ["chrome107", "edge107", "firefox104", "safari16"],
    // Home-view chunk is now split per-section (issue #286); keep the
    // warning ceiling above the remaining shared app chunks.
    chunkSizeWarningLimit: 400,
    rolldownOptions: {
      output: {
        // Stable vendor chunks for long-term caching (issue #286). Match
        // package roots precisely; broad matches can swallow sibling packages
        // such as react-i18next or @base-ui/react into the React group.
        codeSplitting: {
          groups: [
            {
              name: "vendor-react",
              test: nodeModulesPackage(["react", "react-dom", "scheduler"]),
            },
            {
              name: "vendor-tanstack",
              test: nodeModulesPackage(["@tanstack"]),
            },
            {
              name: "vendor-i18next",
              test: nodeModulesPackage(["i18next", "react-i18next"]),
            },
            {
              name: "vendor-zod",
              test: nodeModulesPackage(["zod"]),
            },
            {
              name: "vendor-fuse",
              test: nodeModulesPackage(["fuse.js"]),
            },
            {
              name: "vendor-orpc",
              test: nodeModulesPackage(["@orpc"]),
            },
            {
              name: "vendor-auth",
              test: nodeModulesPackage(["better-auth"]),
            },
            {
              name: "vendor-ui",
              test: nodeModulesPackage(["@base-ui", "@floating-ui", "@radix-ui", "lucide-react", "sonner", "react-day-picker", "date-fns", "input-otp"]),
            },
          ],
        },
      },
    },
  },
});
