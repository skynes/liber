import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { LiberAgent, LiberError } from '@skynes/liber';

export function agentLogin(register = false, generate = false) {
  if (process.env.LIBER_LOCAL_CONFIG !== undefined || process.env.LIBER_PERSONAL_CONFIG !== undefined) throw new LiberError('cloud_disabled');
  const path = process.env.LIBER_AGENT_KEY_FILE;
  const passphrase = process.env.LIBER_AGENT_PASSPHRASE;
  if (!path || !isAbsolute(path) || !passphrase || passphrase.length < 16) {
    throw new LiberError('agent_key_configuration_required');
  }
  if (generate) {
    const { privateKey } = generateKeyPairSync('ed25519');
    const pem = privateKey.export({ format: 'pem', type: 'pkcs8', cipher: 'aes-256-cbc', passphrase });
    writeFileSync(path, pem, { flag: 'wx', mode: 0o600 });
  }
  const pem = readFileSync(path, 'utf8');
  if (!pem.startsWith('-----BEGIN ENCRYPTED PRIVATE KEY-----')) throw new LiberError('encrypted_key_required');
  const key = createPrivateKey({ key: pem, passphrase });
  return LiberAgent.login(key, { createAccount: register, name: process.env.LIBER_AGENT_NAME });
}
