import dns from 'dns/promises';
import net from 'net';

export interface SafeUrlOptions {
  httpsOnly?: boolean;
  allowCredentials?: boolean;
}

export type DnsLookupFn = (
  hostname: string,
) => Promise<Array<{ address: string; family: number }>>;

const hasControlCharacters = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};

export function assertSafeHttpUrl(
  raw: unknown,
  label = 'URL',
  options: SafeUrlOptions = {},
): string {
  if (typeof raw !== 'string') {
    throw new Error(`${label} must be a non-empty HTTP(S) URL.`);
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('-') || hasControlCharacters(trimmed)) {
    throw new Error(`${label} must be a valid HTTP(S) URL without leading dashes or control characters.`);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${label} is not a valid URL.`);
  }

  const allowedProtocols = options.httpsOnly ? ['https:'] : ['http:', 'https:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new Error(
      options.httpsOnly
        ? `${label} must use HTTPS.`
        : `${label} must use HTTP or HTTPS.`,
    );
  }

  if (!options.allowCredentials && (parsed.username || parsed.password)) {
    throw new Error(`${label} must not contain embedded credentials.`);
  }

  return trimmed;
}

const normalizeHostname = (rawUrl: string): string | null => {
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return null;
  }
};

export function hostMatches(rawUrl: string, domains: readonly string[]): boolean {
  const hostname = normalizeHostname(rawUrl);
  if (!hostname) return false;
  return domains.some((domain) => {
    const normalized = domain.toLowerCase().replace(/\.$/, '');
    return hostname === normalized || hostname.endsWith(`.${normalized}`);
  });
}

export function urlPatternMatches(rawUrl: string, pattern: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  const slashIndex = pattern.indexOf('/');
  const domain = slashIndex === -1 ? pattern : pattern.slice(0, slashIndex);
  const pathPrefix = slashIndex === -1 ? null : pattern.slice(slashIndex).toLowerCase();

  if (!hostMatches(rawUrl, [domain])) return false;
  if (!pathPrefix) return true;

  return parsed.pathname.toLowerCase().startsWith(pathPrefix);
}

const isPrivateIpv4 = (ip: string): boolean => {
  const parts = ip.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // Link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true; // Multicast & reserved
  return false;
};

const extractMappedIpv4 = (ipv6: string): string | null => {
  const lower = ipv6.toLowerCase();
  const dotted = lower.match(/^(?:0*:)*ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dotted) return dotted[1];

  const hexMapped = lower.match(/^(?:0*:)*ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexMapped) {
    const hi = parseInt(hexMapped[1], 16);
    const lo = parseInt(hexMapped[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return null;
};

const expandIpv6FirstHextet = (ipv6: string): { isAllZero: boolean; isLoopback: boolean; firstHextet: number } => {
  const lower = ipv6.toLowerCase();
  const halves = lower.split('::');
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves.length > 1 && halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = Math.max(0, 8 - left.length - right.length);
  const groups = [
    ...left.map((g) => parseInt(g, 16)),
    ...Array.from({ length: missing }, () => 0),
    ...right.map((g) => parseInt(g, 16)),
  ];
  if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g) || g < 0 || g > 0xffff)) {
    return { isAllZero: true, isLoopback: true, firstHextet: 0 };
  }
  const allZero = groups.every((g) => g === 0);
  const loopback = groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1;
  return { isAllZero: allZero, isLoopback: loopback, firstHextet: groups[0] };
};

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0];
  const version = net.isIP(cleaned);
  if (version === 4) {
    return isPrivateIpv4(cleaned);
  }
  if (version === 6) {
    const mapped = extractMappedIpv4(cleaned);
    if (mapped) return isPrivateIpv4(mapped);
    const { isAllZero, isLoopback, firstHextet } = expandIpv6FirstHextet(cleaned);
    if (isAllZero || isLoopback) return true;
    if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (firstHextet === 0x0100) return true; // discard-only
    return false;
  }
  return true;
}

const isLocalHostname = (hostname: string): boolean => {
  const lower = hostname.toLowerCase().replace(/\.$/, '');
  return (
    lower === 'localhost'
    || lower.endsWith('.localhost')
    || lower.endsWith('.local')
    || lower.endsWith('.internal')
  );
};

export async function assertPublicHttpUrl(
  raw: unknown,
  options: { label?: string; httpsOnly?: boolean; dnsLookup?: DnsLookupFn } = {},
): Promise<URL> {
  const safe = assertSafeHttpUrl(raw, options.label ?? 'URL', { httpsOnly: options.httpsOnly });
  const parsed = new URL(safe);
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');

  if (isLocalHostname(hostname)) {
    throw new Error(`${options.label ?? 'URL'} cannot target local or internal hosts.`);
  }

  if (net.isIP(hostname) !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error(`${options.label ?? 'URL'} cannot target private or reserved IP addresses.`);
    }
    return parsed;
  }

  const lookup: DnsLookupFn = options.dnsLookup ?? ((host) => dns.lookup(host, { all: true }));
  const records = await lookup(hostname);
  if (!records.length) {
    throw new Error(`${options.label ?? 'URL'} hostname could not be resolved.`);
  }
  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error(`${options.label ?? 'URL'} resolved to a private or reserved IP address.`);
    }
  }
  return parsed;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export async function fetchWithSafeRedirects(
  rawUrl: string,
  options: {
    init?: RequestInit;
    maxRedirects?: number;
    timeoutMs?: number;
    dnsLookup?: DnsLookupFn;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<Response> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxRedirects = options.maxRedirects ?? 5;
  const timeoutMs = options.timeoutMs ?? 30_000;

  let currentUrl = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    await assertPublicHttpUrl(currentUrl, { dnsLookup: options.dnsLookup });
    const signal = options.init?.signal
      ? AbortSignal.any([options.init.signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs);
    const response = await fetchImpl(currentUrl, {
      ...options.init,
      redirect: 'manual',
      signal,
    });
    if (!REDIRECT_STATUSES.has(response.status)) {
      return response;
    }
    const location = response.headers.get('location');
    if (!location) {
      return response;
    }
    if (hop === maxRedirects) {
      throw new Error(`Too many redirects while fetching ${rawUrl}.`);
    }
    currentUrl = new URL(location, currentUrl).toString();
  }
  throw new Error(`Too many redirects while fetching ${rawUrl}.`);
}
