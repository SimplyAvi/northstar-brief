#!/usr/bin/env node
// Stand-in for macOS `security`: keeps generic passwords in the JSON file named by FAKE_KEYCHAIN_FILE and mimics its exit codes
// (44 for item not found) and its `-i` mode that reads commands from stdin. It touches no real keychain.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'

const file = process.env.FAKE_KEYCHAIN_FILE
if (!file) { console.error('FAKE_KEYCHAIN_FILE not set'); process.exit(1) }
if (process.env.FAKE_KEYCHAIN_FAIL) { console.error('security: SecKeychainItemCreateFromContent: User interaction is not allowed.'); process.exit(36) }
const argvLog = process.env.FAKE_KEYCHAIN_ARGV_FILE
if (argvLog) appendFileSync(argvLog, `${JSON.stringify(process.argv.slice(2))}\n`)
const load = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {})
const flag = (args, name) => args[args.indexOf(name) + 1]

function command(args) {
  const store = load()
  const key = `${flag(args, '-s')}/${flag(args, '-a')}`
  switch (args[0]) {
    case 'add-generic-password': store[key] = flag(args, '-w'); writeFileSync(file, JSON.stringify(store)); return 0
    case 'find-generic-password':
      if (!(key in store)) { console.error('security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.'); return 44 }
      console.log(store[key]); return 0
    case 'delete-generic-password':
      if (!(key in store)) return 44
      delete store[key]; writeFileSync(file, JSON.stringify(store)); return 0
    default: console.error(`unknown command ${args[0]}`); return 1
  }
}

const args = process.argv.slice(2)
// The real tool would show a password given with -w in the process list; the app must use `-i` and stdin for it.
if (args[0] === 'add-generic-password') { console.error('stand-in: add-generic-password must be sent through -i'); process.exit(2) }
if (args[0] === '-i') {
  const lines = readFileSync(0, 'utf8').split('\n').filter(Boolean)
  let code = 0
  for (const line of lines) code = command(line.split(/\s+/)) || code
  process.exit(code)
}
process.exit(command(args))
