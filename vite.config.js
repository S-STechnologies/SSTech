import react from '@vitejs/plugin-react'
import process from 'node:process'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const apiHost =
    env.HOST && env.HOST !== '0.0.0.0' ? env.HOST : '127.0.0.1'

  return {
    devtools: {
      apply: 'serve',
    },
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      strictPort: true,
      proxy: {
        '/api': `http://${apiHost}:${env.PORT || '3001'}`,
      },
    },
  }
})
