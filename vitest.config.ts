import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    env: {
      DIGEN_API_BASE: 'http://localhost:8787',
      CATBOX_API_URL: 'http://localhost:8787/catbox/user/api.php',
    },
  },
})