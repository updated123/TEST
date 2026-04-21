import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'
import { nitro } from 'nitro/vite'
import { devtools } from '@tanstack/devtools-vite'
import { paraglideVitePlugin } from '@inlang/paraglide-js'
import tsconfigPaths from 'vite-tsconfig-paths'

import { tanstackStart } from '@tanstack/react-start/plugin/vite'

import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const config = defineConfig(({ command }) => {
  const isDevServer = command === 'serve'

  return {
    /**
     * Expose non-secret feature-flag env vars to the client so browser code
     * and server code resolve the same runtime flag values.
     */
    envPrefix: ['VITE_', 'ENABLE_'],
    resolve: {
      alias: [
        // Mermaid imports `dayjs` as an ESM default. The package's main entry is
        // a UMD file, which Vite may serve directly in dev and then reject as
        // missing a default export when Streamdown loads Mermaid lazily. Match
        // only the bare package so dayjs/plugin/* subpaths keep working.
        {
          find: /^dayjs$/,
          replacement: fileURLToPath(
            new URL('../../node_modules/dayjs/esm/index.js', import.meta.url),
          ),
        },
        // Mermaid imports a named export from @braintree/sanitize-url, but the
        // package only publishes CommonJS. Keep dev lazy chunks on ESM.
        {
          find: '@braintree/sanitize-url',
          replacement: fileURLToPath(
            new URL(
              './src/lib/frontend/streamdown/sanitize-url-esm.ts',
              import.meta.url,
            ),
          ),
        },
      ],
      dedupe: [
        '@rocicorp/zero',
        '@rocicorp/zero/react',
        '@rocicorp/zero-virtual',
      ],
    },
    server: {
      allowedHosts: ['omarchy-1.echo-tailor.ts.net'],
    },
    optimizeDeps: {
      exclude: [
        'streamdown',
        '@streamdown/code',
        '@streamdown/math',
        '@streamdown/mermaid',
        '@rocicorp/zero',
        '@rocicorp/zero/react',
        '@rocicorp/zero-virtual',
        // Prebundling this package with esbuild skips TanStack’s resolve pipeline for `#tanstack-*` and manifest virtual modules.
        '@tanstack/start-server-core',
      ],
    },
    ssr: {
      noExternal: [
        'streamdown',
        '@streamdown/code',
        '@streamdown/math',
        '@streamdown/mermaid',
        '@rocicorp/zero-virtual',
      ],
      optimizeDeps: {
        exclude: ['@tanstack/start-server-core'],
      },
    },
    plugins: [
      ...(isDevServer
        ? [
            paraglideVitePlugin({
              project: './project.inlang',
              outdir: './src/paraglide',
              outputStructure: 'message-modules',
              cookieName: 'PARAGLIDE_LOCALE',
              strategy: ['cookie', 'preferredLanguage', 'baseLocale'],
            }),
          ]
        : []),
      devtools(),
      tsconfigPaths({ projects: ['./tsconfig.json'] }),
      tailwindcss(),
      tanstackStart(),
      nitro({
        preset: 'bun',
        compressPublicAssets: {
          gzip: true,
          brotli: true,
        },
      }),
      viteReact({
        babel: {
          plugins: ['babel-plugin-react-compiler'],
        },
      }),
    ],
  }
})

export default config
