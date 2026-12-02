import { describe, expect, it } from 'vitest';
import { providerErrorMessage } from '../src/media-workflow.js';
import { ProviderError } from '../src/provider-error.js';

const err = (status: number, code?: string, retryAt?: number, provider = 'opensubtitles-api') => Object.assign(new ProviderError(status, code, retryAt), { provider });

describe('subtitle site refusals on the website', () => {
  it('names the site and the reason instead of "Request failed"', () => {
    const reset = Date.parse('2099-01-01T00:00:00Z');
    expect(providerErrorMessage(err(429, 'download_quota', reset))).toBe('OpenSubtitles: your daily download limit is used up until 00:00 UTC. Pick a result from another source, or try again later.');
    expect(providerErrorMessage(err(401))).toContain('OpenSubtitles rejected your API key or login');
    expect(providerErrorMessage(err(403, undefined, undefined, 'subdl'))).toContain('SubDL rejected');
    expect(providerErrorMessage(err(410))).toContain('no longer has this subtitle');
    expect(providerErrorMessage(err(406))).toContain('may be your daily limit');
    expect(providerErrorMessage(err(429))).toContain('too many requests');
    expect(providerErrorMessage(err(503, undefined, undefined, 'wyzie-subdl'))).toBe('Wyzie could not send this subtitle right now (HTTP 503). Try again, or pick a result from another source.');
    expect(providerErrorMessage(err(418, undefined, undefined, ''))).toContain('The subtitle site refused this download (HTTP 418)');
  });
  it('never shows a reset time that has passed', () => {
    expect(providerErrorMessage(err(429, 'download_quota', Date.now() - 1000))).not.toContain('until');
  });
});
