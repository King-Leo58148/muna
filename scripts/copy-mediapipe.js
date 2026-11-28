// Copies the MediaPipe face-detection runtime into public/ so proctoring is self-hosted
// (no CDN, works under the strict Content-Security-Policy, and caches for flaky connections).
import process from 'node:process'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = path.join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm')
const target = path.join(root, 'public', 'mediapipe', 'wasm')

if (!existsSync(source)) {
  console.warn('MediaPipe runtime not found; run npm ci. Camera face detection will be unavailable.')
  process.exit(0)
}
mkdirSync(target, { recursive: true })
for (const file of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm']) {
  copyFileSync(path.join(source, file), path.join(target, file))
}
console.log('Copied MediaPipe face-detection runtime to public/mediapipe/wasm')
