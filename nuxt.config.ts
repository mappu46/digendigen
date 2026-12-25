import { defineNuxtConfig } from 'nuxt/config'
import tailwindcss from '@tailwindcss/vite'
import pkg from './package.json'

export default defineNuxtConfig({
  compatibilityDate: '2026-01-01',
  ssr: false,
  runtimeConfig: {
    appVersion: pkg.version,
  },
  devtools: { enabled: false },
  css: ['~/assets/css/main.css'],
  vite: {
    plugins: [tailwindcss()],
    server: { hmr: false },
  },
  app: {
    head: {
      title: 'Digen Render',
      meta: [
        { name: 'description', content: 'Batch image rendering studio for the Digen AI API' },
      ],
    },
  },
  nitro: {
    routeRules: {
      '/api/**': { cors: false },
    },
  },
})