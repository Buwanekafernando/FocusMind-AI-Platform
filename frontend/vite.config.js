import { copyFile, cp, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'focusmind-mediapipe-assets',
      apply: 'build',
      async writeBundle({ dir }) {
        const target = resolve(dir, 'mediapipe')
        await mkdir(target, { recursive: true })
        await cp('node_modules/@mediapipe/tasks-vision/wasm', resolve(target, 'wasm'), { recursive: true })
        try {
          await copyFile('devtools/face_landmarker.task', resolve(target, 'face_landmarker.task'))
        } catch (error) {
          if (error.code !== 'ENOENT') throw error
          this.warn('MediaPipe model is missing. Follow README.md to enable eye monitoring in this build.')
        }
      },
    },
  ],
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.js',
    clearMocks: true,
  },
})
