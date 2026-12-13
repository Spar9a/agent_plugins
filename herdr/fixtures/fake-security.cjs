#!/usr/bin/env node
// Stands in for macOS `security`: find-generic-password / add-generic-password / delete-generic-password
// by service (-s). Items live in FAKE_SECURITY_STATE (JSON {service: secret}); without it, one fixed item.
const fs = require("fs");
const args = process.argv.slice(2);
const [cmd] = args;
const opt = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };
const file = process.env.FAKE_SECURITY_STATE;
const load = () => (file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { "herdr/claude-qwen": "fake-secret" });
const save = (s) => file && fs.writeFileSync(file, JSON.stringify(s));
const service = opt("-s");
const items = load();
if (cmd === "find-generic-password") {
  if (service && items[service] != null) { process.stdout.write(args.includes("-w") ? items[service] + "\n" : `keychain: "login.keychain-db"\n    0x00000007 <blob>="${service}"\n`); process.exit(0); }
  process.stderr.write("security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\n"); process.exit(44);
}
if (cmd === "add-generic-password") {
  if (items[service] != null && !args.includes("-U")) { process.stderr.write("security: SecKeychainItemCreateFromContent (<default>): The specified item already exists in the keychain.\n"); process.exit(45); }
  items[service] = opt("-w"); save(items); process.exit(0);
}
if (cmd === "delete-generic-password") {
  if (items[service] == null) { process.stderr.write("security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\n"); process.exit(44); }
  delete items[service]; save(items); process.stdout.write(`password has been deleted.\n`); process.exit(0);
}
process.stderr.write(`fake security: unknown ${cmd}\n`); process.exit(2);
