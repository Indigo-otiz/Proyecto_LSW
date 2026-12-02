import { createHash, createHmac } from 'node:crypto';

// Firma oficial de peticiones Webull OpenAPI (HMAC-SHA1, versión 1.0)
export const SIGNATURE_ALGORITHM = 'HMAC-SHA1';
export const SIGNATURE_VERSION = '1.0';
export const API_VERSION = 'v3';

export interface SignInput {
  appKey: string;
  appSecret: string;
  host: string;
  path: string;
  query: Readonly<Record<string, string>>;
  timestamp: string;
  nonce: string;
  body?: unknown;
}

export interface SignedRequest {
  headers: Readonly<Record<string, string>>;
  signature: string;
}

function percentEncode(text: string): string {
  return encodeURIComponent(text).replace(/[!'()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase());
}

const compactJson = (body: unknown): string => JSON.stringify(body);

export function signWebullRequest(input: SignInput): SignedRequest {
  const params: Record<string, string> = {
    'x-app-key': input.appKey,
    'x-timestamp': input.timestamp,
    'x-signature-version': SIGNATURE_VERSION,
    'x-signature-algorithm': SIGNATURE_ALGORITHM,
    'x-signature-nonce': input.nonce,
    'host': input.host,
  };

  for (const [key, value] of Object.entries(input.query)) {
    params[key] = Object.hasOwn(params, key) ? params[key] + '&' + value : value;
  }

  const pairs = Object.keys(params).sort().map((key) => key + '=' + params[key]);
  let toSign = input.path + '&' + pairs.join('&');
  if (input.body !== undefined && input.body !== null) {
    toSign += '&' + createHash('md5').update(compactJson(input.body), 'utf8').digest('hex').toUpperCase();
  }

  const signature = createHmac('sha1', Buffer.from(input.appSecret + '&', 'utf8'))
    .update(percentEncode(toSign), 'utf8')
    .digest('base64');

  return Object.freeze({
    signature,
    headers: Object.freeze({
      'x-app-key': input.appKey,
      'x-timestamp': input.timestamp,
      'x-signature-version': SIGNATURE_VERSION,
      'x-signature-algorithm': SIGNATURE_ALGORITHM,
      'x-signature-nonce': input.nonce,
      'x-signature': signature,
      'x-version': API_VERSION,
      'Accept': 'application/json',
      'Content-Type': 'application/json',
    }),
  });
}
