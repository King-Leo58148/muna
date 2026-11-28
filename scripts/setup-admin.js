import { randomBytes } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import process from 'node:process'

function quoteEnv(value) {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
}

const contents = [
  `SESSION_SECRET=${randomBytes(48).toString('base64url')}`,
  `SETUP_CODE=${quoteEnv(randomBytes(32).toString('base64url'))}`,
  'DATABASE_PATH=./data/muna.sqlite',
  'PORT=3001',
  'HOST=127.0.0.1',
  '',
].join('\n')
try {
  await writeFile(new URL('../.env', import.meta.url), contents, { flag: 'wx', mode: 0o600 })
} catch (error) {
  if (error.code === 'EEXIST') {
    console.error('A .env file already exists. Delete it and re-run `npm run setup` to generate new values.')
    process.exit(1)
  }
  throw error
}
console.log('Created .env with a session secret and one-time admin setup code. Read SETUP_CODE from .env to create the account.')
