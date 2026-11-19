import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/index.ts' },
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
  external: ['react', '@upstash/blob'],
  // No `treeshake`: it runs the output through rollup, which strips the directive below. One entry
  // with no shared chunks has nothing for it to shake anyway.
  // Marks the hooks client-only, so a Server Component file can import this package and hand it to
  // the client graph.
  banner: { js: "'use client';" },
});
