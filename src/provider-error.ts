/** Safe provider diagnostics, without response bodies, account details or URLs. */
export class ProviderError extends Error {
  provider?: string;
  constructor(public status: number, public code = 'upstream_http', public retryAt?: number) {
    super(code === 'local_search_limit' ? `Daily search limit reached (HTTP ${status})` : code === 'download_quota' || code === 'local_daily_limit' ? `Daily download limit reached (HTTP ${status})` : `HTTP ${status}`);
  }
}

export async function providerError(response: Response): Promise<ProviderError> {
  let data: Record<string, unknown> = {};
  try { data = await response.clone().json() as Record<string, unknown>; } catch {}
  const quota = data?.error === 'api_download_limit_exceeded' || (response.status === 406 && data?.remaining === 0);
  if (!quota) return new ProviderError(response.status);
  let retryAt = typeof data.resetAt === 'string' ? Date.parse(data.resetAt) : NaN;
  if (!Number.isFinite(retryAt) && typeof data.retryAfterSeconds === 'number') retryAt = Date.now() + data.retryAfterSeconds * 1000;
  if (!Number.isFinite(retryAt) && typeof data.message === 'string') {
    const utc = /(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC/.exec(data.message);
    if (utc) retryAt = Date.parse(`${utc[1]}T${utc[2]}Z`);
  }
  if (!Number.isFinite(retryAt) || retryAt <= Date.now() || retryAt > Date.now() + 48 * 3600000) retryAt = Date.now() + 15 * 60000;
  return new ProviderError(response.status, 'download_quota', retryAt);
}
