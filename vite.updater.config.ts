import { isBuiltin } from "node:module";
import { fileURLToPath } from "node:url";

import { defineConfig } from "vite";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
    root,
    ssr: {
        noExternal: true
    },
    build: {
        ssr: fileURLToPath(new URL("src/updater/main.ts", import.meta.url)),
        target: "node26",
        minify: false,
        sourcemap: false,
        rollupOptions: {
            external: isBuiltin,
            output: {
                format: "es",
                entryFileNames: "updater.mjs"
            }
        }
    }
});
