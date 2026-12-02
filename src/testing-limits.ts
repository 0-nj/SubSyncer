import {runtimeOverrides} from './runtime-settings.js';
import { createHash } from 'node:crypto';
import type { Config } from './config.js';

/** Temporary operator-only exemption; private install tokens are never stored. */
export function bypassAppLimits(owner?: string): boolean {
  if(runtimeOverrides().testingBypassEnabled===false)return false;
  if (!owner || !/^[A-Za-z0-9_-]{32}$/.test(owner)) return false;
  const hash = createHash('sha256').update(owner).digest('hex');
  return (process.env.TEST_LIMIT_BYPASS_INSTALL_HASHES ?? '').split(',').map(entry => entry.trim().toLowerCase()).includes(hash);
}

export function testingConfig(owner: string, config: Config): Config {
  return bypassAppLimits(owner) ? { ...config, testingLimitBypass: true } : config;
}
