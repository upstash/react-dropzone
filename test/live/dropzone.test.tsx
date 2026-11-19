import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { Bucket, uploadHandler } from '@upstash/blob';
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { act } from 'react';
import { useDropzone, type DropzoneResult } from '../../src/index.ts';
import { fire, FetchXhr, installRoutes, installXhr, transfer } from '../helpers/fakes.ts';

// A real uploadHandler mounted in-process, a real component in happy-dom, a real drop, and bytes
// that really land in the bucket. Only XMLHttpRequest is a stand-in: it sends through fetch.

// happy-dom brings its own fetch, Blob and friends, which neither reach the network nor read each
// other's bodies. The page keeps its DOM; everything that moves bytes stays the runtime's.
const RUNTIME = ['fetch', 'Request', 'Response', 'Headers', 'FormData', 'Blob', 'File', 'URL', 'URLSearchParams', 'AbortController', 'AbortSignal', 'ReadableStream', 'TextEncoder', 'TextDecoder', 'crypto'];
const saved = new Map(RUNTIME.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));

const token = process.env.UPSTASH_BLOB_TOKEN;
if (!token) throw new Error('UPSTASH_BLOB_TOKEN is not set: the live suite writes to a real bucket');
const bucket = new Bucket({ token });

// Everything this suite writes lives under test/react-dropzone/<runId>/.
const SWEEP = 'test/react-dropzone/';
const runId = `${Date.now().toString(16)}-${Math.random().toString(36).slice(2, 8)}`;
const root = `${SWEEP}${runId}/`;

const completed = new Map<string, { multipartUploadId: string | undefined; size: number }>();
const uploads = uploadHandler({
  bucket,
  constraints: { contentTypes: ['image/png', 'application/octet-stream'], maxSize: '20mb' },
  // Lowered from 16 MB so a 6 MB file goes up in parts.
  multipart: '1mb',
  onBeforeUpload: ({ file }) => ({ path: `${root}${file.name}` }),
  onUploadComplete: ({ path, size, multipartUploadId }) => {
    completed.set(path, { multipartUploadId, size });
    return { path };
  },
});

let createRoot: typeof import('react-dom/client').createRoot;
const restore: (() => void)[] = [];

beforeAll(async () => {
  GlobalRegistrator.register();
  for (const [k, d] of saved) if (d) Object.defineProperty(globalThis, k, d);
  ({ createRoot } = await import('react-dom/client'));
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  restore.push(installXhr(FetchXhr), installRoutes({ '/api/upload': uploads }));
  await sweep();
});

afterAll(async () => {
  for (const undo of restore.reverse()) undo();
  await bucket.del({ prefix: root });
  expect((await bucket.list({ prefix: root })).blobs).toHaveLength(0);
  await GlobalRegistrator.unregister();
});

/** A crashed run leaves its prefix and maybe a multipart upload behind; clear anything over an hour old. */
async function sweep(): Promise<void> {
  await bucket.abortStaleMultipartUploads({ olderThan: '1h', prefix: SWEEP });
  const cutoff = Date.now() - 3600_000;
  const stale = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: SWEEP, limit: 1000, cursor });
    for (const b of page.blobs) {
      const id = b.path.slice(SWEEP.length).split('/')[0] ?? '';
      const ts = parseInt(id.split('-')[0] ?? '', 16);
      if (Number.isFinite(ts) && ts < cutoff) stale.add(`${SWEEP}${id}/`);
    }
    cursor = page.cursor;
  } while (cursor);
  for (const prefix of stale) await bucket.del({ prefix });
}

function bytes(n: number, seed: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(n));
  let x = seed >>> 0 || 1;
  for (let i = 0; i < n; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    out[i] = x & 0xff;
  }
  return out;
}

const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52];

async function renderZone(): Promise<{ current: DropzoneResult<any>; root: HTMLElement; unmount(): Promise<void> }> {
  const box = {} as { current: DropzoneResult<any>; root: HTMLElement; unmount(): Promise<void> };
  function Zone() {
    const zone = useDropzone('/api/upload');
    box.current = zone as DropzoneResult<any>;
    return (
      <div data-zone {...zone.getRootProps()}>
        <input {...zone.getInputProps()} />
      </div>
    );
  }
  const container = document.createElement('div');
  document.body.append(container);
  const r = createRoot(container);
  await act(async () => r.render(<Zone />));
  box.root = container.querySelector('[data-zone]') as HTMLElement;
  box.unmount = () => act(async () => r.unmount());
  return box;
}

async function until(check: () => boolean, ms: number, what: string): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
  }
}

async function stored(path: string): Promise<Uint8Array> {
  const got = await bucket.get(path);
  return new Uint8Array(await new Response(got.body).arrayBuffer());
}

test('a dropped file lands in the bucket: a single PUT and one in parts', async () => {
  const zone = await renderZone();
  // The handler's GET serves its constraints to the dropzone.
  await until(() => zone.current.accept !== '', 5_000, 'served accept');
  expect(zone.current.accept).toBe('image/png,application/octet-stream');

  const small = new Uint8Array([...PNG_HEAD, ...bytes(2_000, 7)]);
  const large = bytes(6_000_000, 11);
  const files = [new File([small], 'small.png', { type: 'image/png' }), new File([large], 'large.bin', { type: 'application/octet-stream' })];

  await act(async () => {
    fire(zone.root, 'drop', { dataTransfer: transfer(files) });
  });
  await until(() => zone.current.uploads.length === 2 && !zone.current.isUploading, 180_000, 'both uploads to settle');

  const [a, b] = zone.current.uploads;
  expect(a!.error).toBeUndefined();
  expect(b!.error).toBeUndefined();
  expect([a!.status, b!.status]).toEqual(['done', 'done']);
  expect(zone.current.progress).toBe(100);
  expect(zone.current.blobs.map((blob) => blob.path)).toEqual([`${root}small.png`, `${root}large.bin`]);
  expect(zone.current.blobs.map((blob) => (blob.data as { path: string }).path)).toEqual([`${root}small.png`, `${root}large.bin`]);

  // Under the handler's multipart line the file was one PUT; over it, parts.
  expect(completed.get(`${root}small.png`)?.multipartUploadId).toBeUndefined();
  expect(completed.get(`${root}large.bin`)?.multipartUploadId).toBeString();

  expect(await stored(`${root}small.png`)).toEqual(small);
  const back = await stored(`${root}large.bin`);
  expect(back.length).toBe(large.length);
  expect(Buffer.compare(Buffer.from(back), Buffer.from(large))).toBe(0);

  await zone.unmount();
}, 240_000);

test('a file the route would refuse is refused on the drop, before anything is sent', async () => {
  const zone = await renderZone();
  await until(() => zone.current.accept !== '', 5_000, 'served accept');
  await act(async () => {
    fire(zone.root, 'drop', { dataTransfer: transfer([new File(['hello'], 'notes.txt', { type: 'text/plain' })]) });
  });
  await until(() => zone.current.uploads.length === 1, 5_000, 'the refusal');
  expect(zone.current.uploads[0]!.status).toBe('error');
  expect(zone.current.uploads[0]!.error?.code).toBe('content_type_not_allowed');
  expect(await bucket.exists(`${root}notes.txt`)).toBe(false);
  await zone.unmount();
});

test('a file with no type uploads to a route that lists application/octet-stream', async () => {
  const zone = await renderZone();
  await until(() => zone.current.accept !== '', 5_000, 'served accept');
  const body = bytes(500, 3);
  await act(async () => {
    fire(zone.root, 'drop', { dataTransfer: transfer([new File([body], 'noext')]) });
  });
  await until(() => zone.current.uploads.length === 1 && !zone.current.isUploading, 60_000, 'the upload');
  expect(zone.current.uploads[0]!.error).toBeUndefined();
  expect(zone.current.uploads[0]!.status).toBe('done');
  expect(await stored(`${root}noext`)).toEqual(body);
  await zone.unmount();
}, 90_000);
