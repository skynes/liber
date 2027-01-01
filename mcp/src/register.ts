#!/usr/bin/env node
import { LiberError } from '@skynes/liber';
import { agentLogin } from './identity.js';

try {
  const mode = process.argv[2];
  if (!['--generate-and-register', '--register-existing'].includes(mode)) {
    throw new LiberError('Choose --generate-and-register or --register-existing');
  }
  const agent = await agentLogin(true, mode === '--generate-and-register');
  try {
    console.log(JSON.stringify(await agent.me()));
  } finally {
    await agent.logout();
  }
} catch (error) {
  console.error(error instanceof LiberError ? error.message : 'Registration failed. Check the key file and passphrase. Existing files are never overwritten.');
  process.exitCode = 1;
}
