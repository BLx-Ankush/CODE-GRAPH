import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const src = fileURLToPath(new URL('./src', import.meta.url));
const repoRoot = fileURLToPath(new URL('..', import.meta.url));

export default defineConfig({
  // Tailwind only generates utilities for the shadcn/ui primitives (see src/styles/tailwind.css);
  // app.css, React Flow and OpenUI keep their own styles and there is no global reset.
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': src } },
  server: {
    port: 5173,
    strictPort: true,
    // The example data source reads the backend's recorded responses in place,
    // so examples and live responses never drift apart.
    fs: { allow: [repoRoot] },
  },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
