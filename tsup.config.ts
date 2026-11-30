import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    cli: 'src/cli.ts',
  },
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  splitting: true,
  clean: true,
  sourcemap: false,
  dts: false,
  minify: false,
  banner: {
    js: '#!/usr/bin/env node',
  },
  removeNodeProtocol: false,
  external: ['node:sqlite'],
});
