// Owner-switch config (stage 1, step 3).
//
// The switches live in capabilities.json, a plain file next to the
// runtime that the OWNER edits by hand. This module only READS it —
// there is deliberately no write path here and no MCP tool anywhere in
// the runtime that can flip a switch. get_capabilities reports the
// file's state verbatim, read fresh on every call.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CONFIG_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'capabilities.json',
);

/** @returns {Promise<{version: number, capabilities: Record<string, boolean>}>} */
export async function loadCapabilities() {
  const raw = await readFile(CONFIG_PATH, 'utf8');
  const parsed = JSON.parse(raw);
  const capabilities = {};
  for (const [name, value] of Object.entries(parsed.capabilities || {})) {
    capabilities[name] = value === true;
  }
  return { version: parsed.version ?? 1, capabilities };
}

/** True when a named capability is switched on in the owner's file. */
export async function capabilityEnabled(name) {
  const { capabilities } = await loadCapabilities();
  return capabilities[name] === true;
}
