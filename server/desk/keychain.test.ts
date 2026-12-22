import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { macKeychain } from './keychain.ts'

const standIn = fileURLToPath(new URL('./fixtures/fake-security.mjs', import.meta.url))
const KEY = 'standin-buffer-key-not-real'
let dir = ''

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'keychain-')); process.env.FAKE_KEYCHAIN_FILE = join(dir, 'store.json'); delete process.env.FAKE_KEYCHAIN_FAIL })
afterEach(() => { delete process.env.FAKE_KEYCHAIN_FILE; delete process.env.FAKE_KEYCHAIN_FAIL })

// Source: the goal - the Buffer key is saved in the macOS Keychain and tested against a stand-in keychain, never the captain's.
describe('macOS keychain through a stand-in security program', () => {
  const keychain = () => macKeychain({ securityPath: standIn })

  it('stores a key through stdin, reads it back and removes it', async () => {
    expect(await keychain().get('buffer-api-key')).toBeNull()
    await keychain().set('buffer-api-key', KEY)
    expect(JSON.parse(readFileSync(join(dir, 'store.json'), 'utf8'))).toEqual({ 'northstar-brief/buffer-api-key': KEY })
    expect(await keychain().get('buffer-api-key')).toBe(KEY)
    await keychain().remove('buffer-api-key')
    expect(await keychain().get('buffer-api-key')).toBeNull()
  })

  it('refuses a value with quotes or spaces rather than writing a malformed command', async () => {
    await expect(keychain().set('buffer-api-key', 'abc" -s evil def')).rejects.toThrow(/Paste the key alone/)
  })

  it('reports a keychain failure instead of pretending the key was saved', async () => {
    process.env.FAKE_KEYCHAIN_FAIL = '1'
    await expect(keychain().set('buffer-api-key', KEY)).rejects.toThrow(/Keychain write failed/)
    await expect(keychain().get('buffer-api-key')).rejects.toThrow(/Keychain read failed/)
  })
})
