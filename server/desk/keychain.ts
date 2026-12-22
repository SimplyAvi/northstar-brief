import { execFile } from 'node:child_process'

/** Where the Buffer key lives. Only this interface is used by the app, so tests swap in a stand-in `security` program. */
export interface SecretStore {
  get(name: string): Promise<string | null>
  set(name: string, value: string): Promise<void>
  remove(name: string): Promise<void>
}

export interface KeychainOptions {
  /** Path to the `security` program; tests point it at a stand-in so the captain's real keychain is never touched. */
  securityPath?: string
  service?: string
}

// `security add-generic-password -w <value>` would put the key in the process list, so the value goes in over stdin through
// `security -i`. That reader parses quotes and escapes, and refusing them keeps the one line we write unambiguous.
const SAFE_SECRET = /^[A-Za-z0-9._~+/=:-]{8,512}$/

function run(program: string, args: string[], input?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(program, args, (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: String(stdout), stderr: String(stderr) }))
    if (input !== undefined) child.stdin?.end(input)
  })
}

export function macKeychain({ securityPath = '/usr/bin/security', service = 'northstar-brief' }: KeychainOptions = {}): SecretStore {
  const account = (name: string) => { if (!/^[a-z0-9-]+$/.test(name)) throw new Error('Invalid secret name'); return name }
  return {
    async get(name) {
      const result = await run(securityPath, ['find-generic-password', '-s', service, '-a', account(name), '-w'])
      if (result.code === 0) return result.stdout.replace(/\n$/, '') || null
      // 44 is the code `security` uses for "item not found"; any other failure is a real error, never a silent "no key".
      if (result.code === 44) return null
      throw new Error(`Keychain read failed: ${result.stderr.trim() || `exit ${result.code}`}`)
    },
    async set(name, value) {
      if (!SAFE_SECRET.test(value)) throw new Error('That key has characters or a length an API key never has. Paste the key alone.')
      const result = await run(securityPath, ['-i'], `add-generic-password -U -s ${service} -a ${account(name)} -w ${value}\n`)
      if (result.code !== 0) throw new Error(`Keychain write failed: ${result.stderr.trim() || `exit ${result.code}`}`)
    },
    async remove(name) {
      const result = await run(securityPath, ['delete-generic-password', '-s', service, '-a', account(name)])
      if (result.code !== 0 && result.code !== 44) throw new Error(`Keychain delete failed: ${result.stderr.trim() || `exit ${result.code}`}`)
    },
  }
}
