/** Outbound-request safety for caller-supplied URLs, so the server is not an open proxy into private networks. */

/** Only public http(s) URLs may be fetched on a caller's behalf. */
export function isFetchableUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;

  if (u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  if (host.endsWith('.local') || (!host.includes('.') && !host.includes(':'))) return false;
  if (/^\[(fc|fd|fe[89ab]|ff|::)/i.test(host)) return false;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) return false;
  if (host === '169.254.169.254') return false; // cloud instance metadata

  // Literal private, loopback and link-local addresses.
  if (/^(127|10)\./.test(host)) return false;
  if (/^192\.168\./.test(host)) return false;
  if (/^169\.254\./.test(host)) return false;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false;
  if (host === '0.0.0.0' || host === '::1' || host.startsWith('[::1')) return false;

  return true;
}
