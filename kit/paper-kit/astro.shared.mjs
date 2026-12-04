import { defineConfig } from 'astro/config'
import tailwind from '@tailwindcss/vite'

export function paperKitConfig({ outDir, base = '/', assetDir }) {
  return defineConfig({
    output: 'static',
    outDir,
    base,
    trailingSlash: 'always',
    build: { format: 'directory', inlineStylesheets: 'always' },
    vite: {
      plugins: [tailwind()],
      define: { __PAPER_KIT_PUBLIC_DIR__: JSON.stringify(assetDir) },
      build: { assetsInlineLimit: 0, emptyOutDir: false },
    },
  })
}
