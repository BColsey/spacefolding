import type { IncomingHttpHeaders } from 'node:http';
import { timingSafeEqual } from 'node:crypto';

export interface HttpPolicyOptions {
  token?: string;
  allowedHosts?: string[];
}

export function isLoopbackHost(host: string): boolean {
  return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host);
}

export function httpPolicyOptions(options: HttpPolicyOptions = {}): HttpPolicyOptions {
  return {
    token: options.token ?? process.env.SF_HTTP_TOKEN,
    allowedHosts: options.allowedHosts ?? (process.env.SF_HTTP_ALLOWED_HOSTS ?? '').split(',').map(s => s.trim()).filter(Boolean),
  };
}

export function assertHttpBinding(host: string, options: HttpPolicyOptions): void {
  if (!isLoopbackHost(host) && !options.token) {
    throw new Error('Non-loopback HTTP binding requires SF_HTTP_TOKEN. Use a trusted TLS/authentication proxy for browser access.');
  }
}

/** Reject DNS rebinding and cross-origin requests before touching context/session state. */
export function validateHttpRequest(headers: IncomingHttpHeaders, options: HttpPolicyOptions): { status: number; error: string } | undefined {
  const host = headers.host;
  const fetchSite = headers['sec-fetch-site'];
  if (fetchSite !== undefined && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return { status: 403, error: 'Cross-origin browser requests are forbidden' };
  }
  try {
    if (!host || /[\s,/@\\?#]/.test(host)) throw new Error('Invalid Host');
    const url = new URL(`http://${host}`);
    if (!isLoopbackHost(url.hostname) && !options.allowedHosts?.includes(url.hostname)) throw new Error('Invalid Host');
    if (headers.origin !== undefined) {
      if (typeof headers.origin !== 'string') throw new Error('Invalid Origin');
      const origin = new URL(headers.origin);
      if (!['http:', 'https:'].includes(origin.protocol) || origin.host !== url.host || origin.origin !== headers.origin) {
        throw new Error('Invalid Origin');
      }
    }
  } catch { return { status: 403, error: 'Invalid Host or Origin' }; }
  if (options.token) {
    const actual = Buffer.from(headers.authorization ?? '');
    const matches = (value: string) => {
      const expected = Buffer.from(value);
      return actual.length === expected.length && timingSafeEqual(actual, expected);
    };
    const basic = Buffer.from(`spacefolding:${options.token}`).toString('base64');
    if (!matches(`Bearer ${options.token}`) && !matches(`Basic ${basic}`)) {
      return { status: 401, error: 'Bearer authentication required' };
    }
  }
  return undefined;
}
