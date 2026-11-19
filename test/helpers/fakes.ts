// Stand-ins for what a browser upload talks to: XMLHttpRequest for the PUTs and fetch for the
// route. `AutoXhr` answers every PUT on its own, `HeldXhr` waits for the test; `FetchXhr` really
// sends the PUT through fetch, so bytes land in the bucket.

type Handler = ((e: any) => void) | null;

abstract class BaseXhr {
  upload = { onprogress: null as Handler, onload: null as Handler };
  onload: Handler = null;
  onerror: Handler = null;
  ontimeout: Handler = null;
  onabort: Handler = null;
  status = 0;
  statusText = '';
  responseText = '';
  method = '';
  url = '';
  headers: Record<string, string> = {};
  body: unknown = null;
  protected responseHeaders = new Map<string, string>();

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(k: string, v: string): void {
    this.headers[k.toLowerCase()] = v;
  }
  getResponseHeader(name: string): string | null {
    return this.responseHeaders.get(name.toLowerCase()) ?? null;
  }
  getAllResponseHeaders(): string {
    return [...this.responseHeaders].map(([k, v]) => `${k}: ${v}`).join('\r\n');
  }
  abstract send(body: unknown): void;
  abort(): void {
    this.onabort?.({});
  }

  protected size(): number {
    return this.body instanceof Blob ? this.body.size : 0;
  }

  progress(loaded: number): void {
    this.upload.onprogress?.({ loaded, total: this.size(), lengthComputable: true });
  }

  respond(status = 200, headers: Record<string, string> = { etag: '"e"' }): void {
    this.progress(this.size());
    this.upload.onload?.({});
    this.status = status;
    this.statusText = status === 200 ? 'OK' : '';
    for (const [k, v] of Object.entries(headers)) this.responseHeaders.set(k, v);
    this.onload?.({});
  }
}

export class AutoXhr extends BaseXhr {
  static sent: AutoXhr[] = [];
  send(body: unknown): void {
    this.body = body;
    AutoXhr.sent.push(this);
    setTimeout(() => this.respond(), 0);
  }
}

export class HeldXhr extends BaseXhr {
  static pending: HeldXhr[] = [];
  send(body: unknown): void {
    this.body = body;
    HeldXhr.pending.push(this);
  }
  override respond(status?: number, headers?: Record<string, string>): void {
    HeldXhr.pending.splice(HeldXhr.pending.indexOf(this), 1);
    super.respond(status, headers);
  }
  override abort(): void {
    const i = HeldXhr.pending.indexOf(this);
    if (i >= 0) HeldXhr.pending.splice(i, 1);
    super.abort();
  }
}

export class FetchXhr extends BaseXhr {
  send(body: unknown): void {
    this.body = body;
    const controller = new AbortController();
    this.abort = () => {
      controller.abort();
      this.onabort?.({});
    };
    (async () => {
      try {
        this.progress(Math.floor(this.size() / 2));
        const res = await fetch(this.url, { method: this.method, headers: this.headers, body: body as BodyInit, signal: controller.signal });
        this.status = res.status;
        this.statusText = res.statusText;
        res.headers.forEach((v, k) => this.responseHeaders.set(k.toLowerCase(), v));
        this.responseText = await res.text();
        this.progress(this.size());
        this.upload.onload?.({});
        this.onload?.({});
      } catch (e) {
        if (!controller.signal.aborted) this.onerror?.(e);
      }
    })();
  }
}

export function installXhr(cls: new () => BaseXhr): () => void {
  const prev = (globalThis as any).XMLHttpRequest;
  (globalThis as any).XMLHttpRequest = cls;
  return () => {
    (globalThis as any).XMLHttpRequest = prev;
  };
}

type Route = { GET?: (r: Request) => Promise<Response> | Response; POST: (r: Request) => Promise<Response> | Response };

/** fetch(url) for a mounted url goes to the in-process handler; anything else to the real fetch. */
export function installRoutes(routes: Record<string, Route>, real: typeof fetch = globalThis.fetch): () => void {
  const prev = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const route = routes[url];
    if (!route) return real(input, init);
    const request = new Request(`https://app.test${url}`, init);
    const handler = request.method === 'GET' ? route.GET : route.POST;
    if (!handler) return new Response('not found', { status: 404 });
    return handler(request);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = prev;
  };
}

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

export interface FakeRoute extends Route {
  begins: any[];
}

/**
 * The upload protocol as a route speaks it, without a bucket: one presigned PUT per file, then a
 * stored blob whose `data` names the file.
 */
export function fakeRoute(constraints: { contentTypes?: string[]; maxSize?: number } = {}): FakeRoute {
  const begins: any[] = [];
  const sizes = new Map<string, number>();
  return {
    begins,
    GET: () => json({ constraints }),
    POST: async (request) => {
      const body = (await request.json()) as any;
      if (body.phase === 'begin') {
        begins.push(body);
        if (constraints.contentTypes && !constraints.contentTypes.includes(body.file.type)) {
          return json({ code: 'content_type_not_allowed', message: `${body.file.type} is not allowed`, status: 400 }, 400);
        }
        const token = `t-${begins.length}-${body.file.name}`;
        sizes.set(token, body.file.size);
        return json({ completionToken: token, path: body.file.name, upload: { partSize: Math.max(1, body.file.size), multipart: false, parts: [{ n: 1, url: 'https://storage.test/put' }] } });
      }
      if (body.phase === 'parts') {
        const size = sizes.get(body.completionToken) ?? 0;
        return json({ size, partSize: Math.max(1, size), multipart: false, parts: [{ n: 1, url: 'https://storage.test/put' }], landed: [] });
      }
      if (body.phase === 'end') {
        const name = String(body.completionToken).split('-').slice(2).join('-');
        const size = sizes.get(body.completionToken) ?? 0;
        return json({
          blob: { path: name, url: `https://h.test/${name}`, versionedUrl: `https://h.test/${name}?v=1`, size, contentType: 'image/png', etag: '"e"', uploadedAt: new Date().toISOString() },
          data: { name },
        });
      }
      return json({ ok: true });
    },
  };
}

/* ------------------------------------------------------------ transfers -- */

export interface FakeEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (ok: (f: File) => void, fail: (e: unknown) => void) => void;
  createReader?: () => { readEntries: (ok: (entries: FakeEntry[]) => void, fail: (e: unknown) => void) => void };
}

export function fileEntry(file: File): FakeEntry {
  return { isFile: true, isDirectory: false, name: file.name, file: (ok) => ok(file) };
}

/** A folder whose reader answers in batches of two, then an empty batch, as browsers do. */
export function dirEntry(name: string, children: FakeEntry[]): FakeEntry {
  return {
    isFile: false,
    isDirectory: true,
    name,
    createReader: () => {
      let at = 0;
      return {
        readEntries: (ok) => {
          const batch = children.slice(at, at + 2);
          at += batch.length;
          setTimeout(() => ok(batch), 0);
        },
      };
    },
  };
}

/** A DataTransfer as a drag or drop event carries it. A string stands in for a dragged item's MIME type. */
export function transfer(contents: (File | FakeEntry)[], { types = ['Files'] }: { types?: string[] } = {}): any {
  const items = contents.map((c) => {
    if (c instanceof File) return { kind: 'file', type: c.type, getAsFile: () => c, webkitGetAsEntry: () => fileEntry(c) };
    return { kind: 'file', type: '', getAsFile: () => null, webkitGetAsEntry: () => c };
  });
  return { types, items, files: contents.filter((c): c is File => c instanceof File), dropEffect: 'none' };
}

export function textTransfer(): any {
  return { types: ['text/plain'], items: [{ kind: 'string', type: 'text/plain' }], files: [] };
}

/** Dispatches a native event carrying `dataTransfer` or `clipboardData`, as React reads them. */
export function fire(target: EventTarget, type: string, extra: Record<string, unknown> = {}): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  for (const [k, v] of Object.entries(extra)) Object.defineProperty(event, k, { value: v });
  target.dispatchEvent(event);
  return event;
}
