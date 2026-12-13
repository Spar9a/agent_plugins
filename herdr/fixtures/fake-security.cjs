#!/usr/bin/env node
// Stands in for macOS `security find-generic-password -s <item> -w`: knows one item.
const args = process.argv.slice(2);
const i = args.indexOf("-s");
if (args[0] === "find-generic-password" && i >= 0 && args[i + 1] === "herdr/claude-qwen" && args.includes("-w")) { process.stdout.write("fake-secret\n"); process.exit(0); }
process.stderr.write("security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\n");
process.exit(44);
