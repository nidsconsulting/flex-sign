import { defineConfig } from 'vitest/config';

// Sans cette configuration, vitest remonte jusqu'à celle de la racine, dont les
// motifs (packages/**/src/**) ne trouvent rien depuis ce paquet.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
