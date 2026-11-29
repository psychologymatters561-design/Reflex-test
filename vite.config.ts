/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import basicSsl from '@vitejs/plugin-basic-ssl';

// `npm run dev:phone` serves over HTTPS on your LAN: browsers only allow
// microphone/camera access on https:// or localhost.
export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === 'phone' ? [basicSsl()] : [])],
  server: { port: 5173 },
  build: { outDir: 'dist', sourcemap: false },
  test: { include: ['tests/unit/**/*.test.ts'], environment: 'node' }
}));
