// Copied to the isolated Astro root by build.mjs.
import { paperKitConfig } from './astro.shared.mjs';

const config = paperKitConfig({
  outDir: process.env.PAPER_KIT_OUT,
  base: '/',
  assetDir: process.env.PAPER_KIT_ASSET_DIR,
});

export default {
  ...config,
  cacheDir: './.astro-cache',
  vite: { ...config.vite, cacheDir: './.vite-cache' },
};
