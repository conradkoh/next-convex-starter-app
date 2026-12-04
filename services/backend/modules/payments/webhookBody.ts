/** Bounded webhook body and Web Crypto helpers shared by payment providers. */

export type WebhookRead<T> =
  | { kind: 'reject'; status: 400 | 401 | 413 }
  | { kind: 'ignore'; reason?: string }
  | { kind: 'recognized'; notice: T };

export type RawBodyResult = Uint8Array | 400 | 413;

/** Read one stream without retaining more than its configured byte limit. */
// fallow-ignore-next-line complexity
export async function readBoundedStream(
  stream: ReadableStream<Uint8Array> | null,
  limit: number
): Promise<RawBodyResult> {
  const reader = stream?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        return 413;
      }
      chunks.push(value);
    }
  } catch {
    return 400;
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/** Read a request stream with a hard byte cap. */
export function readBoundedBody(request: Request, limit: number): Promise<RawBodyResult> {
  return readBoundedStream(request.body, limit);
}

export async function verifyHmacSha256(
  keyBytes: Uint8Array<ArrayBuffer>,
  signed: Uint8Array<ArrayBuffer>,
  signature: Uint8Array<ArrayBuffer>
): Promise<boolean> {
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify']
  );
  return crypto.subtle.verify('HMAC', key, signature, signed);
}

export function concatBytes(prefix: Uint8Array, body: Uint8Array): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(prefix.byteLength + body.byteLength);
  result.set(prefix);
  result.set(body, prefix.byteLength);
  return result;
}

export function hexToBytes(hex: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[a-fA-F0-9]{64}$/.test(hex)) return null;
  const result = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) result[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return result;
}
