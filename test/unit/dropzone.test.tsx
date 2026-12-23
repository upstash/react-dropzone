import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, test } from 'bun:test';
import { act, StrictMode, useState } from 'react';
import { BlobError, dropzoneHooks, useDropzone, type DropzoneResult } from '../../src/index.ts';
import type { UploadRoute } from '@upstash/blob';
import { AutoXhr, dirEntry, fakeRoute, fire, HeldXhr, installRoutes, installXhr, textTransfer, transfer, type FakeRoute } from '../helpers/fakes.ts';

// happy-dom's globals are read-only once installed, and bun imports every test file before running
// any, so the DOM is registered here rather than at import time.
let createRoot: typeof import('react-dom/client').createRoot;

beforeAll(async () => {
  GlobalRegistrator.register();
  ({ createRoot } = await import('react-dom/client'));
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
});

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

/* --------------------------------------------------------------- harness -- */

let restore: (() => void)[] = [];
let routeId = 0;
// The constraints GET is cached per URL for a minute, so every test mounts its own.
let url = '';
let route: FakeRoute;
let root: { render(el: any): void; unmount(): void } | undefined;

const PNG_ONLY = { contentTypes: ['image/png'], maxSize: 1000 };

function mount(constraints: { contentTypes?: string[]; maxSize?: number } = PNG_ONLY, xhr: any = AutoXhr) {
  url = `/api/upload/${++routeId}`;
  route = fakeRoute(constraints);
  restore.push(installXhr(xhr), installRoutes({ [url]: route }));
}

type Zone = DropzoneResult<UploadRoute<undefined, unknown>>;

interface Rendered {
  current: Zone;
  renders: number;
  root: HTMLElement;
  input: HTMLInputElement;
  button: HTMLButtonElement;
  unmount(): Promise<void>;
}

async function render(useHook: () => Zone, { strict = false, rootProps = {} as any } = {}): Promise<Rendered> {
  const box = { renders: 0 } as Rendered;
  function Zone() {
    const result = useHook();
    box.current = result;
    box.renders++;
    return (
      <div data-zone {...result.getRootProps(rootProps)}>
        <input {...result.getInputProps()} />
        <button type="button">remove</button>
        <span data-child>drop here</span>
      </div>
    );
  }
  const container = document.createElement('div');
  document.body.append(container);
  const r = createRoot(container);
  root = r;
  await act(async () => {
    r.render(strict ? (
      <StrictMode>
        <Zone />
      </StrictMode>
    ) : (
      <Zone />
    ));
  });
  box.root = container.querySelector('[data-zone]') as HTMLElement;
  box.input = container.querySelector('input') as HTMLInputElement;
  box.button = container.querySelector('button') as HTMLButtonElement;
  box.unmount = async () => {
    root = undefined;
    await act(async () => r.unmount());
  };
  return box;
}

/** Lets fetches, timers and React settle. Never call inside act(). */
async function flush(times = 3): Promise<void> {
  for (let i = 0; i < times; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

/** Waits on the clock: a count of flushes can finish before a test's own timers do. */
async function until(check: () => boolean, what = 'condition'): Promise<void> {
  const deadline = performance.now() + 2000;
  while (performance.now() < deadline) {
    if (check()) return;
    await flush(1);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function on(fn: () => unknown): Promise<void> {
  await act(async () => {
    fn();
  });
}

const png = (name = 'a.png', bytes = 10) => new File(['x'.repeat(bytes)], name, { type: 'image/png' });
const txt = (name = 'notes.txt') => new File(['hello'], name, { type: 'text/plain' });

beforeEach(() => {
  AutoXhr.sent = [];
  HeldXhr.pending = [];
  localStorage.clear();
});

afterEach(async () => {
  for (const x of [...HeldXhr.pending]) x.respond();
  await flush(2);
  if (root) {
    const r = root;
    root = undefined;
    await act(async () => r.unmount());
  }
  for (const undo of restore.reverse()) undo();
  restore = [];
  document.body.innerHTML = '';
});

/* ------------------------------------------------------------- dragging -- */

test('drag enter, over and leave drive the drag state, counting nested elements', async () => {
  mount();
  const enter = mock();
  const over = mock();
  const leave = mock();
  const z = await render(() => useDropzone(url, { onDragEnter: enter, onDragOver: over, onDragLeave: leave }));
  await flush();
  const child = z.root.querySelector('[data-child]')!;

  await on(() => fire(z.root, 'dragenter', { dataTransfer: transfer([png()]) }));
  expect(z.current.isDragActive).toBe(true);
  expect(z.current.isDragAccept).toBe(true);
  expect(z.current.isDragReject).toBe(false);
  expect(enter).toHaveBeenCalledTimes(1);

  const dt = transfer([png()]);
  const ev = await (async () => {
    let e!: Event;
    await on(() => (e = fire(z.root, 'dragover', { dataTransfer: dt })));
    return e;
  })();
  expect(ev.defaultPrevented).toBe(true);
  expect(dt.dropEffect).toBe('copy');
  expect(over).toHaveBeenCalledTimes(1);

  // Into a child and back out of it: still over the zone.
  await on(() => fire(child, 'dragenter', { dataTransfer: transfer([png()]) }));
  await on(() => fire(child, 'dragleave', { dataTransfer: transfer([png()]) }));
  expect(z.current.isDragActive).toBe(true);
  expect(leave).not.toHaveBeenCalled();

  await on(() => fire(z.root, 'dragleave', { dataTransfer: transfer([png()]) }));
  expect(z.current.isDragActive).toBe(false);
  expect(z.current.isDragAccept).toBe(false);
  expect(leave).toHaveBeenCalledTimes(1);
});

test('isDragReject from the served types and from maxFiles; accept before the served types arrive', async () => {
  mount();
  // Hold the route's GET: until it answers there is nothing to refuse on.
  let answer!: () => void;
  const gate = new Promise<void>((resolve) => (answer = resolve));
  const served = route.GET!;
  route.GET = async (request) => {
    await gate;
    return served(request);
  };
  const z = await render(() => useDropzone(url, { maxFiles: 1 }));
  expect(z.current.accept).toBe('');
  await on(() => fire(z.root, 'dragenter', { dataTransfer: transfer([txt()]) }));
  expect(z.current.isDragAccept).toBe(true);
  await on(() => fire(z.root, 'dragleave', { dataTransfer: transfer([txt()]) }));

  answer();
  await flush();
  expect(z.current.accept).toBe('image/png');
  await on(() => fire(z.root, 'dragenter', { dataTransfer: transfer([txt()]) }));
  expect(z.current.isDragReject).toBe(true);
  expect(z.current.isDragAccept).toBe(false);
  await on(() => fire(z.root, 'dragleave', { dataTransfer: transfer([txt()]) }));

  await on(() => fire(z.root, 'dragenter', { dataTransfer: transfer([png('a.png'), png('b.png')]) }));
  expect(z.current.isDragReject).toBe(true);
  await on(() => fire(z.root, 'dragleave', { dataTransfer: transfer([png()]) }));

  // A drag of text is not a file drag.
  await on(() => fire(z.root, 'dragenter', { dataTransfer: textTransfer() }));
  expect(z.current.isDragActive).toBe(false);
});

test('a validator leaves the drag neither accepted nor rejected until the drop', async () => {
  mount();
  const z = await render(() => useDropzone(url, { validator: () => null }));
  await flush();
  await on(() => fire(z.root, 'dragenter', { dataTransfer: transfer([png()]) }));
  expect(z.current.isDragActive).toBe(true);
  expect(z.current.isDragAccept).toBe(false);
  expect(z.current.isDragReject).toBe(false);
});

/* -------------------------------------------------------------- dropping -- */

test('a drop uploads: the record goes to done, blobs and onChange follow, progress reaches 100', async () => {
  mount();
  const changes: unknown[][] = [];
  const onDone = mock();
  const z = await render(() => useDropzone(url, { onChange: (blobs) => changes.push(blobs), onDone }));
  await flush();

  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('cat.png')]) }));
  await until(() => z.current.uploads[0]?.status === 'done', 'done');
  const [u] = z.current.uploads;
  expect(u!.file.name).toBe('cat.png');
  expect(u!.percent).toBe(100);
  expect(z.current.blobs).toHaveLength(1);
  expect(z.current.blobs[0]!.data).toEqual({ name: 'cat.png' });
  expect(z.current.isUploading).toBe(false);
  expect(z.current.progress).toBe(100);
  expect(z.current.upload?.id).toBe(u!.id);
  expect(onDone).toHaveBeenCalledTimes(1);
  expect(changes).toEqual([[z.current.blobs[0]]]);
  expect(z.current.isDragActive).toBe(false);

  await on(() => z.current.clear(u!.id));
  expect(z.current.uploads).toHaveLength(0);
  expect(changes.at(-1)).toEqual([]);
});

test('progress and isUploading follow the bytes of the uploads in flight', async () => {
  mount({ contentTypes: ['image/png'], maxSize: 1000 }, HeldXhr);
  const z = await render(() => useDropzone(url));
  await flush();
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('a.png', 100), png('b.png', 100)]) }));
  await until(() => HeldXhr.pending.length === 2, 'two PUTs');
  expect(z.current.isUploading).toBe(true);
  expect(z.current.progress).toBe(0);
  await act(async () => HeldXhr.pending[0]!.progress(100));
  await until(() => z.current.progress === 50, 'half');
  for (const x of [...HeldXhr.pending]) await act(async () => x.respond());
  await until(() => z.current.progress === 100 && !z.current.isUploading, 'all done');
});

test('every refused file is a record in uploads, in drop order, with a code', async () => {
  mount();
  const onError = mock();
  const onDrop = mock();
  const z = await render(() =>
    useDropzone(url, {
      maxFiles: 2,
      onError,
      onDrop,
      validator: (file) => (file.name.startsWith('bad') ? { code: 'name', message: 'bad name' } : null),
    }),
  );
  await flush();
  const files = [png('a.png'), txt('b.txt'), png('big.png', 5000), png('bad.png'), png('c.png'), png('d.png')];
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer(files) }));
  await until(() => z.current.uploads.length === 6, 'six records');
  const rows = z.current.uploads.map((u) => [u.file.name, u.status, u.error?.code]);
  expect(rows).toEqual([
    ['a.png', expect.any(String), undefined],
    ['b.txt', 'error', 'content_type_not_allowed'],
    ['big.png', 'error', 'too_large'],
    ['bad.png', 'error', 'invalid_input'],
    ['c.png', expect.any(String), undefined],
    ['d.png', 'error', 'invalid_input'],
  ]);
  expect(z.current.uploads[1]!.error).toBeInstanceOf(BlobError);
  expect(z.current.uploads[3]!.error!.message).toBe('Bad name');
  // Refused files take no place: big.png does not count against maxFiles, d.png is the third.
  expect(z.current.uploads[5]!.error!.message).toBe('You can upload up to 2 files');
  // Only the two accepted files ever reached the route.
  await until(() => z.current.blobs.length === 2, 'two done');
  expect(route.begins.map((b) => b.file.name)).toEqual(['a.png', 'c.png']);
  expect(onError).toHaveBeenCalledTimes(4);
  const [accepted, refused] = onDrop.mock.calls[0]!;
  expect(accepted.map((f: File) => f.name)).toEqual(['a.png', 'c.png']);
  expect(refused.map((r: any) => r.file.name)).toEqual(['b.txt', 'big.png', 'bad.png', 'd.png']);
  expect(z.current.uploads[1]!.retry()).toBe(false);

  // maxFiles counts what the list holds: full now, and clearing one makes room for one.
  await on(() => z.current.clear(z.current.uploads[0]!.id));
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('e.png'), png('f.png')]) }));
  await until(() => z.current.uploads.length === 7, 'seven records');
  expect(z.current.uploads.slice(5).map((u) => [u.file.name, u.error?.code])).toEqual([
    ['e.png', undefined],
    ['f.png', 'invalid_input'],
  ]);
});

test('an async validator is awaited, and one that throws refuses its file', async () => {
  mount();
  const z = await render(() =>
    useDropzone(url, {
      validator: async (file) => {
        await new Promise((r) => setTimeout(r, 5));
        if (file.name === 'boom.png') throw new Error('validator exploded');
        return file.name === 'no.png' ? 'not this one' : null;
      },
    }),
  );
  await flush();
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('ok.png'), png('no.png'), png('boom.png')]) }));
  await until(() => z.current.uploads.length === 3, 'three records');
  expect(z.current.uploads.map((u) => u.error?.message)).toEqual([undefined, 'Not this one', 'Validator exploded']);
});

test('multiple: false takes one file per drop and renders a single-file input', async () => {
  mount();
  const z = await render(() => useDropzone(url, { multiple: false }));
  await flush();
  expect(z.input.multiple).toBe(false);
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('a.png'), png('b.png')]) }));
  await until(() => z.current.uploads.length === 2, 'two records');
  expect(z.current.uploads[1]!.error?.code).toBe('invalid_input');
});

test('a folder drop walks every directory entry and skips OS clutter', async () => {
  mount();
  const z = await render(() => useDropzone(url));
  await flush();
  const folder = dirEntry('photos', [
    { isFile: true, isDirectory: false, name: '1.png', file: (ok) => ok(png('1.png')) },
    { isFile: true, isDirectory: false, name: '.DS_Store', file: (ok) => ok(new File(['x'], '.DS_Store')) },
    dirEntry('nested', [
      { isFile: true, isDirectory: false, name: '2.png', file: (ok) => ok(png('2.png')) },
      { isFile: true, isDirectory: false, name: '3.png', file: (ok) => ok(png('3.png')) },
      { isFile: true, isDirectory: false, name: '4.png', file: (ok) => ok(png('4.png')) },
    ]),
  ]);
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([folder, png('loose.png')]) }));
  await until(() => z.current.uploads.length === 5, 'five records');
  expect(z.current.uploads.map((u) => u.file.name)).toEqual(['1.png', '2.png', '3.png', '4.png', 'loose.png']);
});

/* --------------------------------------------------- clicks and keyboard -- */

test('click and Enter/Space open the picker; clicks on controls inside the root do not', async () => {
  mount();
  const z = await render(() => useDropzone(url));
  const click = mock();
  z.input.click = click;
  await on(() => z.root.click());
  expect(click).toHaveBeenCalledTimes(1);
  expect(z.current.isFileDialogActive).toBe(true);

  await on(() => z.button.click());
  expect(click).toHaveBeenCalledTimes(1);

  await on(() => z.root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  await on(() => z.root.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true })));
  expect(click).toHaveBeenCalledTimes(3);
  // Keys typed in a child are the child's.
  await on(() => z.button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  expect(click).toHaveBeenCalledTimes(3);

  await on(() => z.current.open());
  expect(click).toHaveBeenCalledTimes(4);
  expect(z.root.tabIndex).toBe(0);
  expect(z.root.getAttribute('role')).toBe('presentation');
});

test('noClick and noKeyboard', async () => {
  mount();
  const z = await render(() => useDropzone(url, { noClick: true, noKeyboard: true }));
  const click = mock();
  z.input.click = click;
  await on(() => z.root.click());
  await on(() => z.root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  expect(click).not.toHaveBeenCalled();
  expect(z.root.hasAttribute('tabindex')).toBe(false);
  await on(() => z.current.open());
  expect(click).toHaveBeenCalledTimes(1);
});

test('picking files in the dialog uploads them and closes the dialog state', async () => {
  mount();
  const z = await render(() => useDropzone(url));
  await flush();
  z.input.click = () => {};
  await on(() => z.current.open());
  expect(z.current.isFileDialogActive).toBe(true);
  Object.defineProperty(z.input, 'files', { value: [png('picked.png')], configurable: true });
  await on(() => fire(z.input, 'change'));
  expect(z.current.isFileDialogActive).toBe(false);
  await until(() => z.current.uploads[0]?.status === 'done', 'done');
  expect(z.current.uploads[0]!.file.name).toBe('picked.png');
});

test('a canceled picker clears isFileDialogActive', async () => {
  mount();
  const z = await render(() => useDropzone(url));
  z.input.click = () => {};
  await on(() => z.current.open());
  await on(() => z.input.dispatchEvent(new Event('cancel')));
  expect(z.current.isFileDialogActive).toBe(false);
});

test('focus state, and autoFocus', async () => {
  mount();
  const z = await render(() => useDropzone(url, { autoFocus: true }));
  expect(document.activeElement).toBe(z.root);
  expect(z.current.isFocused).toBe(true);
  await on(() => z.root.blur());
  expect(z.current.isFocused).toBe(false);
});

/* ------------------------------------------------------------------ paste -- */

test('pasting files into the focused zone uploads them; a text paste is left alone', async () => {
  mount();
  const z = await render(() => useDropzone(url));
  await flush();
  let text!: Event;
  await on(() => (text = fire(z.root, 'paste', { clipboardData: textTransfer() })));
  expect(text.defaultPrevented).toBe(false);
  expect(z.current.uploads).toHaveLength(0);

  let files!: Event;
  await on(() => (files = fire(z.root, 'paste', { clipboardData: transfer([png('shot.png')]) })));
  expect(files.defaultPrevented).toBe(true);
  await until(() => z.current.uploads[0]?.status === 'done', 'done');
});

test('noPaste', async () => {
  mount();
  const z = await render(() => useDropzone(url, { noPaste: true }));
  await flush();
  await on(() => fire(z.root, 'paste', { clipboardData: transfer([png()]) }));
  await flush();
  expect(z.current.uploads).toHaveLength(0);
});

/* --------------------------------------------------------------- disabled -- */

test('disabled: no picker, no drops, no focus, no paste', async () => {
  mount();
  const z = await render(() => useDropzone(url, { disabled: true }));
  await flush();
  const click = mock();
  z.input.click = click;
  await on(() => z.root.click());
  await on(() => z.current.open());
  await on(() => fire(z.root, 'dragenter', { dataTransfer: transfer([png()]) }));
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png()]) }));
  await on(() => fire(z.root, 'paste', { clipboardData: transfer([png()]) }));
  await flush();
  expect(click).not.toHaveBeenCalled();
  expect(z.current.isDragActive).toBe(false);
  expect(z.current.uploads).toHaveLength(0);
  expect(z.input.disabled).toBe(true);
  expect(z.root.hasAttribute('tabindex')).toBe(false);
});

test('noDrag ignores drags but still opens on click', async () => {
  mount();
  const z = await render(() => useDropzone(url, { noDrag: true }));
  await flush();
  await on(() => fire(z.root, 'dragenter', { dataTransfer: transfer([png()]) }));
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png()]) }));
  await flush();
  expect(z.current.isDragActive).toBe(false);
  expect(z.current.uploads).toHaveLength(0);
});

/* ------------------------------------------------------------- autoUpload -- */

test('autoUpload: false holds files as idle until startIdle()', async () => {
  mount();
  const z = await render(() => useDropzone(url, { autoUpload: false }));
  await flush();
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('a.png'), png('b.png'), png('c.png'), txt()]) }));
  await until(() => z.current.uploads.length === 4, 'four records');
  expect(z.current.uploads.map((u) => u.status)).toEqual(['idle', 'idle', 'idle', 'error']);
  expect(z.current.uploads[0]!.pending).toBe(false);
  expect(z.current.isUploading).toBe(false);
  await flush();
  expect(route.begins).toHaveLength(0);

  // cancel() on a held file drops it from the send.
  await on(() => z.current.uploads[2]!.cancel());
  expect(z.current.uploads[2]!.status).toBe('canceled');

  const first = z.current.uploads[0]!.id;
  await on(() => z.current.startIdle(first));
  await until(() => z.current.uploads[0]?.status === 'done', 'first done');
  expect(z.current.uploads[1]!.status).toBe('idle');

  await on(() => z.current.startIdle());
  await until(() => z.current.uploads[1]?.status === 'done', 'second done');
  expect(z.current.uploads.map((u) => u.status)).toEqual(['done', 'done', 'canceled', 'error']);
  expect(route.begins.map((b) => b.file.name)).toEqual(['a.png', 'b.png']);
});

/* --------------------------------------------------------------- fullPage -- */

test('fullPage: drags anywhere on the page drive the state and a drop anywhere uploads', async () => {
  mount();
  const elsewhere = document.createElement('section');
  document.body.append(elsewhere);
  const z = await render(() => useDropzone(url, { fullPage: true }));
  await flush();
  await on(() => fire(elsewhere, 'dragenter', { dataTransfer: transfer([png()]) }));
  expect(z.current.isDragActive).toBe(true);
  await on(() => fire(elsewhere, 'dragleave', { dataTransfer: transfer([png()]) }));
  expect(z.current.isDragActive).toBe(false);

  await on(() => fire(elsewhere, 'dragenter', { dataTransfer: transfer([png()]) }));
  let drop!: Event;
  await on(() => (drop = fire(elsewhere, 'drop', { dataTransfer: transfer([png('page.png')]) })));
  expect(drop.defaultPrevented).toBe(true);
  expect(z.current.isDragActive).toBe(false);
  await until(() => z.current.uploads[0]?.status === 'done', 'done');

  // A drop on the root is handled once, not by both the root and the page.
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('root.png')]) }));
  await until(() => z.current.uploads.length === 2, 'second');
  await flush();
  expect(z.current.uploads).toHaveLength(2);

  // The root is still the click target.
  const click = mock();
  z.input.click = click;
  await on(() => z.root.click());
  expect(click).toHaveBeenCalledTimes(1);
});

test('preventDropOnDocument stops a file dropped beside the zone from opening, and leaves text drags alone', async () => {
  mount();
  await render(() => useDropzone(url));
  const outside = document.createElement('p');
  document.body.append(outside);
  expect(fire(outside, 'drop', { dataTransfer: transfer([png()]) }).defaultPrevented).toBe(true);
  expect(fire(outside, 'drop', { dataTransfer: textTransfer() }).defaultPrevented).toBe(false);
});

test('preventDropOnDocument: false leaves the page alone', async () => {
  mount();
  await render(() => useDropzone(url, { preventDropOnDocument: false }));
  const outside = document.createElement('p');
  document.body.append(outside);
  expect(fire(outside, 'drop', { dataTransfer: transfer([png()]) }).defaultPrevented).toBe(false);
});

test('noDragEventsBubbling keeps a nested zone drop from reaching the outer zone', async () => {
  mount();
  const outerDrop = mock();
  const box: { outer?: Zone; inner?: Zone } = {};
  function Nested() {
    box.outer = useDropzone(url, { onDrop: outerDrop });
    box.inner = useDropzone(url, { noDragEventsBubbling: true });
    return (
      <div {...box.outer.getRootProps()}>
        <div data-inner {...box.inner.getRootProps()} />
      </div>
    );
  }
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(<Nested />));
  await flush();
  await on(() => fire(container.querySelector('[data-inner]')!, 'drop', { dataTransfer: transfer([png()]) }));
  await until(() => box.inner!.uploads.length === 1, 'inner record');
  expect(box.outer!.uploads).toHaveLength(0);
  expect(outerDrop).not.toHaveBeenCalled();
});

test('caller handlers passed to getRootProps run first and can stop ours', async () => {
  mount();
  const z = await render(() => useDropzone(url), { rootProps: { onClick: (e: any) => e.stopPropagation(), role: 'button' } });
  const click = mock();
  z.input.click = click;
  await on(() => z.root.click());
  expect(click).not.toHaveBeenCalled();
  expect(z.root.getAttribute('role')).toBe('button');
});

/* --------------------------------------------------------------- previews -- */

test('image records get a preview URL, revoked on clear and on unmount', async () => {
  mount();
  const created: string[] = [];
  const revoked: string[] = [];
  const realCreate = URL.createObjectURL;
  const realRevoke = URL.revokeObjectURL;
  URL.createObjectURL = (() => {
    const u = `blob:test/${created.length}`;
    created.push(u);
    return u;
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = (u: string) => void revoked.push(u);
  restore.push(() => {
    URL.createObjectURL = realCreate;
    URL.revokeObjectURL = realRevoke;
  });

  const z = await render(() => useDropzone(url, { autoUpload: false }));
  await flush();
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('a.png'), png('b.png'), txt()]) }));
  await until(() => z.current.uploads.length === 3, 'three');
  expect(z.current.uploads.map((u) => u.preview)).toEqual(['blob:test/0', 'blob:test/1', undefined]);
  expect(created).toHaveLength(2);

  // A re-render reuses the URL.
  await on(() => z.current.uploads[0]!.cancel());
  expect(z.current.uploads[0]!.preview).toBe('blob:test/0');
  expect(created).toHaveLength(2);

  await on(() => z.current.clear(z.current.uploads[0]!.id));
  expect(revoked).toEqual(['blob:test/0']);
  await z.unmount();
  expect(revoked.sort()).toEqual(['blob:test/0', 'blob:test/1']);
  expect(created).toHaveLength(2);
});

test('StrictMode: previews outlive the double effects and are revoked once on unmount', async () => {
  mount();
  const live = new Set<string>();
  let made = 0;
  const realCreate = URL.createObjectURL;
  const realRevoke = URL.revokeObjectURL;
  URL.createObjectURL = (() => {
    const u = `blob:strict/${made++}`;
    live.add(u);
    return u;
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = (u: string) => {
    if (!live.delete(u)) throw new Error(`revoked twice or never made: ${u}`);
  };
  restore.push(() => {
    URL.createObjectURL = realCreate;
    URL.revokeObjectURL = realRevoke;
  });

  const z = await render(() => useDropzone(url), { strict: true });
  await flush();
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('s.png')]) }));
  await until(() => z.current.uploads[0]?.status === 'done', 'done');
  const preview = z.current.uploads[0]!.preview!;
  expect(live.has(preview)).toBe(true);
  expect(made).toBe(1);
  await z.unmount();
  expect(live.size).toBe(0);
});

/* -------------------------------------------------------------- the rest -- */

test('the route input: a value, or a function of the file', async () => {
  mount();
  const z = await render(() => useDropzone<UploadRoute<{ folder: string }, unknown>>(url, { input: (file) => ({ folder: file.name.split('.')[0]! }) }) as unknown as Zone);
  await flush();
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('x.png')]) }));
  await until(() => route.begins.length === 1, 'begin');
  expect(route.begins[0].input).toEqual({ folder: 'x' });
});

test('manual start() lands in the same list', async () => {
  mount();
  const z = await render(() => useDropzone(url));
  await flush();
  await on(() => z.current.start({ files: [png('m.png')] }));
  await until(() => z.current.uploads[0]?.status === 'done', 'done');
  expect(z.current.blobs).toHaveLength(1);
  await on(() => z.current.clear());
  expect(z.current.uploads).toHaveLength(0);
});

test('prop getters keep their identity across progress renders', async () => {
  mount();
  const z = await render(() => useDropzone(url));
  await flush();
  const { getRootProps, getInputProps, open, clear, start, startIdle } = z.current;
  const renders = z.renders;
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png()]) }));
  await until(() => z.current.uploads[0]?.status === 'done', 'done');
  expect(z.renders).toBeGreaterThan(renders);
  expect(z.current.getRootProps).toBe(getRootProps);
  expect(z.current.getInputProps).toBe(getInputProps);
  expect(z.current.open).toBe(open);
  expect(z.current.clear).toBe(clear);
  expect(z.current.start).toBe(start);
  expect(z.current.startIdle).toBe(startIdle);
});

test('dropzoneHooks: defaults apply, the default onError runs before the call site one', async () => {
  mount();
  const order: string[] = [];
  const { useDropzone: bound } = dropzoneHooks({
    endpoint: url,
    headers: () => ({ authorization: 'Bearer t' }),
    onError: () => order.push('default'),
  });
  let seenAuth: string | null = null;
  const realPost = route.POST;
  route.POST = async (request) => {
    seenAuth = request.headers.get('authorization');
    return realPost(request);
  };
  const z = await render(() => bound('', { onError: () => void order.push('call') }));
  await flush();
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('ok.png'), txt()]) }));
  await until(() => z.current.uploads[0]?.status === 'done', 'done');
  expect(seenAuth as string | null).toBe('Bearer t');
  expect(order).toEqual(['default', 'call']);
});

test('importing on the server touches no DOM global, and the hook renders to a string', async () => {
  const script = `
    if (typeof window !== 'undefined' || typeof document !== 'undefined') throw new Error('dom present');
    const { createElement } = await import('react');
    const { renderToString } = await import('react-dom/server');
    const { useDropzone, dropzoneHooks } = await import(${JSON.stringify(new URL('../../src/index.ts', import.meta.url).pathname)});
    const { useDropzone: bound } = dropzoneHooks();
    function Zone() {
      const z = useDropzone('/api/upload');
      bound('/api/upload');
      return createElement('div', z.getRootProps(), createElement('input', z.getInputProps()), String(z.uploads.length));
    }
    console.log(renderToString(createElement(Zone)));
  `;
  const proc = Bun.spawn(['bun', '-e', script], { cwd: new URL('../..', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe', env: { PATH: process.env.PATH ?? '' } });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  expect(err).toBe('');
  expect(code).toBe(0);
  expect(out).toContain('role="presentation"');
  expect(out).toContain('type="file"');
});

/* ------------------------------------------------------- the route's view -- */

// The installed @upstash/blob ships its source; its route-side type check is the reference.
const BLOB_SRC = new URL('../../node_modules/@upstash/blob/src/server/', import.meta.url);

test('the drop and drag checks never refuse a type the installed route accepts', async () => {
  const { typeAllowed } = await import('../../src/files.ts');
  const sniff: any = await import(new URL('sniff.ts', BLOB_SRC).pathname);
  const source = await Bun.file(new URL('sniff.ts', BLOB_SRC).pathname).text();
  const table = source.slice(source.indexOf('const ALIASES'), source.indexOf('};', source.indexOf('const ALIASES')));
  const spellings = [...table.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
  expect(spellings).toContain('application/x-zip-compressed');
  const types = [...spellings, '', 'IMAGE/JPG; q=1', 'text/plain', 'application/pdf', 'application/octet-stream'];
  const lists = [...spellings.map((t) => [t]), ['image/*'], ['video/*'], ['audio/*'], ['application/octet-stream'], ['application/zip', 'application/gzip', 'application/x-rar-compressed'], ['text/plain']];
  for (const list of lists) {
    const served: string[] = sniff.expandContentTypes(list);
    for (const type of types) {
      // The route reads an empty type as application/octet-stream (readFile in handle-upload.ts).
      const declared = type ? type.toLowerCase().split(';')[0]!.trim() : 'application/octet-stream';
      let routeTakes = true;
      try {
        sniff.checkContentType(declared, undefined, served);
      } catch {
        routeTakes = false;
      }
      expect([list, type, typeAllowed(type, served)]).toEqual([list, type, routeTakes]);
    }
  }
});

test('a drop and a drag take the spellings and the empty type the route takes', async () => {
  mount({ contentTypes: ['application/zip', 'application/gzip', 'video/x-msvideo', 'application/octet-stream'] });
  const z = await render(() => useDropzone(url));
  await flush();
  const zip = new File(['PK'], 'a.zip', { type: 'application/x-zip-compressed' });
  const gz = new File(['x'], 'b.gz', { type: 'application/x-gzip' });
  const avi = new File(['x'], 'c.avi', { type: 'video/avi' });
  const bare = new File(['x'], 'noext');
  await on(() => fire(z.root, 'dragenter', { dataTransfer: transfer([zip, gz, avi]) }));
  expect(z.current.isDragReject).toBe(false);
  await on(() => fire(z.root, 'dragleave', { dataTransfer: transfer([zip]) }));
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([zip, gz, avi, bare]) }));
  // All four reach the route (this fake one compares types without aliases, so its answer is moot).
  await until(() => route.begins.length === 4, 'four begins');
  expect(route.begins.map((b) => b.file.name)).toEqual(['a.zip', 'b.gz', 'c.avi', 'noext']);
});

test('a file with no type is refused, with a message that does not open with its name, only when the route would refuse it', async () => {
  mount();
  const z = await render(() => useDropzone(url, { validator: (f) => f.name !== 'nope' }));
  await flush();
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([new File(['x'], 'noext'), new File(['x'], 'nope', { type: 'image/png' })]) }));
  await until(() => z.current.uploads.length === 2, 'two');
  const [bare, nope] = z.current.uploads;
  expect(bare!.error?.code).toBe('content_type_not_allowed');
  expect(bare!.error?.message).toBe('The file noext is not a supported file type');
  expect(bare!.error?.hint).toContain('application/octet-stream');
  expect(nope!.error?.message).not.toMatch(/^Nope/);
});

/* ------------------------------------------------------ held files' size -- */

test('autoUpload: false refuses an oversized file on the drop, as a sent one is, and it takes no maxFiles place', async () => {
  mount();
  const z = await render(() => useDropzone(url, { autoUpload: false, maxFiles: 2 }));
  await flush();
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('big.png', 5000), png('a.png'), png('b.png')]) }));
  await until(() => z.current.uploads.length === 3, 'three');
  expect(z.current.uploads.map((u) => [u.status, u.error?.code])).toEqual([
    ['error', 'too_large'],
    ['idle', undefined],
    ['idle', undefined],
  ]);
  // The message useUpload gives the same file sent through start().
  await on(() => z.current.start({ files: [png('big.png', 5000)] }));
  expect(z.current.uploads[3]!.error!.message).toBe(z.current.uploads[0]!.error!.message);
});

/* ------------------------------------------------------------- big drops -- */

test('a drop of thousands of files lands in drop order without a quadratic start', async () => {
  mount({}, HeldXhr);
  const z = await render(() => useDropzone(url));
  await flush();
  const files = Array.from({ length: 3000 }, (_, i) => png(`${i}.png`, 1));
  const t0 = performance.now();
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer(files) }));
  await until(() => z.current.uploads.length === 3000, 'all listed');
  const took = performance.now() - t0;
  expect(z.current.uploads.map((u) => u.file.name)).toEqual(files.map((f) => f.name));
  expect(took).toBeLessThan(1000);
  await on(() => z.current.clear());
});

test('startIdle() of thousands of held files sends them without a quadratic start, ids kept', async () => {
  mount({}, HeldXhr);
  const z = await render(() => useDropzone(url, { autoUpload: false }));
  await flush();
  const files = Array.from({ length: 3000 }, (_, i) => png(`${i}.png`, 1));
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer(files) }));
  await until(() => z.current.uploads.length === 3000, 'all held');
  const ids = z.current.uploads.map((u) => u.id);
  const t0 = performance.now();
  await on(() => z.current.startIdle());
  const took = performance.now() - t0;
  expect(z.current.uploads.every((u) => u.status !== 'idle')).toBe(true);
  expect(z.current.uploads.map((u) => u.id)).toEqual(ids);
  expect(took).toBeLessThan(1000);
  await on(() => z.current.clear());
});

test('a function input still reaches the route per file when files share a start', async () => {
  mount();
  const z = await render(() => useDropzone<UploadRoute<{ folder: string }, unknown>>(url, { input: (file) => ({ folder: file.name.startsWith('a') ? 'a' : 'b' }) }) as unknown as Zone);
  await flush();
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('a1.png'), png('a2.png'), png('b1.png'), png('a3.png')]) }));
  await until(() => route.begins.length === 4, 'four begins');
  const sent = Object.fromEntries(route.begins.map((b) => [b.file.name, b.input.folder]));
  expect(sent).toEqual({ 'a1.png': 'a', 'a2.png': 'a', 'b1.png': 'b', 'a3.png': 'a' });
  expect(z.current.uploads.map((u) => u.file.name)).toEqual(['a1.png', 'a2.png', 'b1.png', 'a3.png']);
});

/* ------------------------------------------------------------ text drags -- */

test('drags of text are never prevented or consumed, on the zone or with fullPage', async () => {
  mount();
  for (const fullPage of [false, true]) {
    const parent = mock();
    document.addEventListener('dragover', parent);
    const z = await render(() => useDropzone(url, { fullPage, noDragEventsBubbling: true, preventDropOnDocument: true }));
    const area = document.createElement('textarea');
    (fullPage ? document.body : z.root).append(area);
    for (const type of ['dragenter', 'dragover', 'dragleave', 'drop']) {
      let e!: Event;
      await on(() => (e = fire(area, type, { dataTransfer: textTransfer() })));
      expect([fullPage, type, e.defaultPrevented]).toEqual([fullPage, type, false]);
    }
    expect(parent).toHaveBeenCalledTimes(1);
    document.removeEventListener('dragover', parent);
    await z.unmount();
  }
});

/* ------------------------------------------------------- the file dialog -- */

test('open() without a user gesture does not mark the dialog open, and a stuck dialog flag never blocks a drop', async () => {
  mount();
  const z = await render(() => useDropzone(url));
  await flush();
  z.input.click = () => {};
  const nav = navigator as any;
  const had = Object.getOwnPropertyDescriptor(nav, 'userActivation');
  Object.defineProperty(nav, 'userActivation', { value: { isActive: false }, configurable: true });
  try {
    await on(() => z.current.open());
    expect(z.current.isFileDialogActive).toBe(false);
  } finally {
    if (had) Object.defineProperty(nav, 'userActivation', had);
    else delete nav.userActivation;
  }
  // A picker that never reports back (no cancel, no focus).
  await on(() => z.current.open());
  expect(z.current.isFileDialogActive).toBe(true);
  await on(() => fire(z.root, 'dragenter', { dataTransfer: transfer([png()]) }));
  expect(z.current.isDragActive).toBe(true);
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('after.png')]) }));
  await until(() => z.current.uploads[0]?.status === 'done', 'done');
  expect(z.current.isFileDialogActive).toBe(false);
});

/* -------------------------------------------------------------- onChange -- */

test('onChange and blobs change only when the set of finished uploads does', async () => {
  mount(PNG_ONLY, HeldXhr);
  const changes: unknown[][] = [];
  const z = await render(() => useDropzone(url, { onChange: (b) => changes.push(b) }));
  await flush();
  const empty = z.current.blobs;
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('a.png'), png('b.png'), png('c.png')]) }));
  await until(() => HeldXhr.pending.length === 3, 'three PUTs');
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([txt()]) }));
  await until(() => z.current.uploads.length === 4, 'four');
  expect(changes).toEqual([]);
  expect(z.current.blobs).toBe(empty);
  await act(async () => HeldXhr.pending[0]!.respond());
  await until(() => z.current.blobs.length === 1, 'one done');
  expect(changes).toHaveLength(1);
});

/* ---------------------------------------------- toggles during a drag -- */

test('turning drops off mid-drag resets the drag state, and it works again once back on', async () => {
  mount();
  const box: { current?: Zone; set?: (o: any) => void } = {};
  function Flip() {
    const [o, set] = useState<any>({});
    box.set = set;
    box.current = useDropzone(url, o) as Zone;
    return <div data-zone {...box.current.getRootProps()} />;
  }
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(<Flip />));
  await flush();
  const el = container.querySelector('[data-zone]')!;
  for (const off of [{ disabled: true }, { noDrag: true }, { fullPage: true }]) {
    await on(() => fire(el, 'dragenter', { dataTransfer: transfer([png()]) }));
    expect(box.current!.isDragActive).toBe(true);
    await on(() => box.set!(off));
    expect([off, box.current!.isDragActive]).toEqual([off, false]);
    await on(() => box.set!({}));
    await on(() => fire(el, 'dragenter', { dataTransfer: transfer([png()]) }));
    await on(() => fire(el, 'dragleave', { dataTransfer: transfer([png()]) }));
    expect([off, box.current!.isDragActive]).toEqual([off, false]);
  }
});

/* ------------------------------------------------------- held ids, batch -- */

test('a held file keeps its id once sent, in the list and in onDone', async () => {
  mount();
  const done: string[] = [];
  const z = await render(() => useDropzone(url, { autoUpload: false, onDone: (r) => void done.push(r.id) }));
  await flush();
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('a.png'), png('b.png')]) }));
  await until(() => z.current.uploads.length === 2, 'two');
  const ids = z.current.uploads.map((u) => u.id);
  await on(() => z.current.startIdle(ids[0]));
  await on(() => z.current.startIdle());
  await until(() => z.current.uploads.every((u) => u.status === 'done'), 'done');
  expect(z.current.uploads.map((u) => u.id)).toEqual(ids);
  expect(done.sort()).toEqual([...ids].sort());
  await on(() => z.current.clear(ids[0]));
  expect(z.current.uploads.map((u) => u.id)).toEqual([ids[1]!]);
});

test('startIdle(id) in a loop counts every sent file in progress', async () => {
  mount(PNG_ONLY, HeldXhr);
  const z = await render(() => useDropzone(url, { autoUpload: false }));
  await flush();
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('a.png', 100), png('b.png', 100)]) }));
  await until(() => z.current.uploads.length === 2, 'two');
  const ids = z.current.uploads.map((u) => u.id);
  await on(() => {
    for (const id of ids) z.current.startIdle(id);
  });
  await until(() => HeldXhr.pending.length === 2, 'two PUTs');
  await act(async () => HeldXhr.pending[0]!.respond());
  await until(() => z.current.uploads.some((u) => u.status === 'done'), 'one done');
  expect(z.current.progress).toBe(50);
});

/* --------------------------------------------------------- unreadable files -- */

test('an unreadable entry in a dropped folder is refused on its own; the rest still land', async () => {
  mount();
  const onError = mock();
  const z = await render(() => useDropzone(url, { onError }));
  await flush();
  const folder = dirEntry('photos', [
    { isFile: true, isDirectory: false, name: '1.png', file: (ok) => ok(png('1.png')) },
    { isFile: true, isDirectory: false, name: 'locked.png', file: (_ok, fail) => fail(new Error('NotReadableError')) },
    { isFile: false, isDirectory: true, name: 'gone', createReader: () => ({ readEntries: (_ok, fail) => fail(new Error('NotFoundError')) }) },
    { isFile: true, isDirectory: false, name: '2.png', file: (ok) => ok(png('2.png')) },
  ]);
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([folder, png('loose.png')]) }));
  await until(() => z.current.uploads.length === 5, 'five records');
  expect(z.current.uploads.map((u) => [u.file.name, u.error?.code])).toEqual([
    ['1.png', undefined],
    ['locked.png', 'invalid_input'],
    ['gone', 'invalid_input'],
    ['2.png', undefined],
    ['loose.png', undefined],
  ]);
  expect(z.current.uploads[1]!.error!.message).toContain('locked.png');
  expect(onError).toHaveBeenCalledTimes(2);
});

/* ---------------------------------------------------------- validator codes -- */

test("a validator's own code is on error.cause", async () => {
  mount();
  const z = await render(() =>
    useDropzone(url, {
      validator: (f) =>
        f.name === 'long.png'
          ? { code: 'name-too-large', message: 'name too long' }
          : f.name === 'two.png'
            ? [{ code: 'a', message: 'first' }, { code: 'b', message: 'second' }]
            : f.name === 'ok.png'
              ? []
              : undefined,
    }),
  );
  await flush();
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('long.png'), png('two.png'), png('ok.png'), png('fine.png')]) }));
  await until(() => z.current.uploads.length === 4, 'four');
  const [long, two, ok, fine] = z.current.uploads;
  expect(long!.error!.code).toBe('invalid_input');
  expect((long!.error!.cause as any)[0].code).toBe('name-too-large');
  expect((two!.error!.cause as any).map((e: any) => e.code)).toEqual(['a', 'b']);
  expect([ok!.error, fine!.error]).toEqual([undefined, undefined]);
});

/* ---------------------------------------------------------- refusal reasons -- */

test('multiple: false with maxFiles: 1 and a full list names maxFiles as the reason', async () => {
  mount();
  const z = await render(() => useDropzone(url, { multiple: false, maxFiles: 1 }));
  await flush();
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('a.png')]) }));
  await until(() => z.current.uploads[0]?.status === 'done', 'done');
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('b.png')]) }));
  await until(() => z.current.uploads.length === 2, 'two');
  expect(z.current.uploads[1]!.error!.message).toBe('You can upload up to 1 file');
  // Two in one drop on an empty list: one at a time.
  await on(() => z.current.clear());
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('c.png'), png('d.png')]) }));
  await until(() => z.current.uploads.length === 2, 'two again');
  expect(z.current.uploads[1]!.error!.message).toBe('Only one file can be uploaded here');
});

/* ------------------------------------------------------------------ polish -- */

test('an empty image gets no preview, and the hidden input takes no place in the layout', async () => {
  mount();
  const z = await render(() => useDropzone(url, { autoUpload: false }));
  await flush();
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('empty.png', 0), png('full.png', 3)]) }));
  await until(() => z.current.uploads.length === 2, 'two');
  expect(z.current.uploads[0]!.preview).toBeUndefined();
  expect(z.current.uploads[1]!.preview).toBeString();
  expect(z.input.style.position).toBe('absolute');
});

/* --------------------------------------------------- second review round -- */

test('an empty file is refused on the drop, as the route would, and takes no maxFiles place', async () => {
  mount();
  const onError = mock();
  const z = await render(() => useDropzone(url, { autoUpload: false, maxFiles: 2, onError }));
  await flush();
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('empty.png', 0), png('a.png'), png('b.png')]) }));
  await until(() => z.current.uploads.length === 3, 'three');
  expect(z.current.uploads.map((u) => [u.status, u.error?.code])).toEqual([
    ['error', 'empty_body'],
    ['idle', undefined],
    ['idle', undefined],
  ]);
  expect(z.current.uploads[0]!.error!.message).toBe('empty.png is empty');
  expect(z.current.uploads[0]!.retry()).toBe(false);
  expect(onError).toHaveBeenCalledTimes(1);
  await on(() => z.current.startIdle());
  await until(() => z.current.blobs.length === 2, 'two done');
  expect(route.begins.map((b) => b.file.name)).toEqual(['a.png', 'b.png']);
});

test('an empty file is refused even before the route has served its limits, and never sent', async () => {
  mount();
  let answer!: () => void;
  const gate = new Promise<void>((resolve) => (answer = resolve));
  const served = route.GET!;
  route.GET = async (request) => {
    await gate;
    return served(request);
  };
  const z = await render(() => useDropzone(url, { maxFiles: 1 }));
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([new File([], 'empty', { type: 'image/png' }), png('a.png')]) }));
  await until(() => z.current.uploads.length === 2, 'two');
  expect(z.current.uploads[0]!.error?.code).toBe('empty_body');
  expect(z.current.uploads[0]!.error?.message).toBe('The file empty is empty');
  answer();
  await until(() => z.current.blobs.length === 1, 'a done');
  expect(route.begins.map((b) => b.file.name)).toEqual(['a.png']);
});

test('a held file refused once the limits arrive reports under its row id, and is never sent', async () => {
  mount();
  let answer!: () => void;
  const gate = new Promise<void>((resolve) => (answer = resolve));
  const served = route.GET!;
  route.GET = async (request) => {
    await gate;
    return served(request);
  };
  const errors: string[] = [];
  const z = await render(() => useDropzone(url, { autoUpload: false, onError: (r) => void errors.push(r.id) }));
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('big.png', 5000), png('a.png')]) }));
  await until(() => z.current.uploads.length === 2, 'two held');
  expect(z.current.uploads.map((u) => u.status)).toEqual(['idle', 'idle']);
  const ids = z.current.uploads.map((u) => u.id);
  answer();
  await until(() => z.current.constraints !== undefined, 'limits');
  await on(() => z.current.startIdle());
  await until(() => z.current.blobs.length === 1, 'a done');
  expect(z.current.uploads.map((u) => [u.id, u.status, u.error?.code])).toEqual([
    [ids[0], 'error', 'too_large'],
    [ids[1], 'done', undefined],
  ]);
  expect(errors).toEqual([ids[0]!]);
  expect(route.begins.map((b) => b.file.name)).toEqual(['a.png']);
});

test('retry() does not take a failed upload past maxFiles, one at a time or in a loop', async () => {
  mount();
  const failing = new Set(['a.png', 'c.png']);
  const post = route.POST;
  route.POST = async (request) => {
    const body = (await request.clone().json()) as any;
    if (body.phase === 'begin' && failing.has(body.file.name)) {
      return new Response(JSON.stringify({ code: 'forbidden', message: 'no', status: 403 }), { status: 403, headers: { 'content-type': 'application/json' } });
    }
    return post(request);
  };
  const z = await render(() => useDropzone(url, { maxFiles: 1 }));
  await flush();
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('a.png')]) }));
  await until(() => z.current.uploads[0]?.status === 'error', 'a failed');
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('b.png')]) }));
  await until(() => z.current.uploads[1]?.status === 'done', 'b done');
  failing.clear();
  let retried = true;
  await on(() => (retried = z.current.uploads[0]!.retry()));
  expect(retried).toBe(false);
  await flush();
  expect(z.current.uploads.map((u) => u.status)).toEqual(['error', 'done']);
  expect(z.current.blobs).toHaveLength(1);

  // Two failed rows and room for one: a retry loop revives only the first.
  failing.add('a.png').add('c.png');
  await on(() => z.current.clear(z.current.uploads[1]!.id));
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('c.png')]) }));
  await until(() => z.current.uploads[1]?.status === 'error', 'c failed');
  failing.clear();
  const answers: boolean[] = [];
  await on(() => {
    for (const u of z.current.uploads) answers.push(u.retry());
  });
  expect(answers).toEqual([true, false]);
  await until(() => z.current.blobs.length === 1, 'one done');
  await flush();
  expect(z.current.uploads.map((u) => u.status)).toEqual(['done', 'error']);
});

/* ------------------------------------------------- text fields in the root -- */

// A copy from a spreadsheet or word processor carries its text and an image of itself.
const mixed = (file: File) => transfer([file], { types: ['text/plain', 'text/html', 'Files'] });

test('a paste or drop of text with files into a text field in the root is left to the field', async () => {
  mount();
  const onDragEnter = mock();
  const z = await render(() => useDropzone(url, { onDragEnter }));
  await flush();
  const area = document.createElement('textarea');
  const editor = document.createElement('div');
  editor.contentEditable = 'true';
  const line = document.createElement('p');
  editor.append(line);
  const field = document.createElement('input');
  z.root.append(area, editor, field);

  for (const target of [area, line, field]) {
    let e!: Event;
    await on(() => (e = fire(target, 'paste', { clipboardData: mixed(png('sheet.png')) })));
    expect([target.tagName, 'paste', e.defaultPrevented]).toEqual([target.tagName, 'paste', false]);
    for (const type of ['dragenter', 'dragover', 'drop']) {
      await on(() => (e = fire(target, type, { dataTransfer: mixed(png('sheet.png')) })));
      expect([target.tagName, type, e.defaultPrevented]).toEqual([target.tagName, type, false]);
    }
  }
  expect(z.current.isDragActive).toBe(false);
  expect(onDragEnter).not.toHaveBeenCalled();
  await flush();
  expect(z.current.uploads).toHaveLength(0);

  // Files alone into the field, and text with files onto the root itself, still upload.
  await on(() => fire(area, 'paste', { clipboardData: transfer([png('a.png')]) }));
  await on(() => fire(area, 'drop', { dataTransfer: transfer([png('b.png')]) }));
  await on(() => fire(z.root, 'paste', { clipboardData: mixed(png('c.png')) }));
  await on(() => fire(z.root, 'drop', { dataTransfer: mixed(png('d.png')) }));
  await until(() => z.current.blobs.length === 4, 'four done');
  expect(z.current.uploads.map((u) => u.file.name)).toEqual(['a.png', 'b.png', 'c.png', 'd.png']);
});

test('preventDropOnDocument leaves a drop of text with files on a text field alone', async () => {
  mount();
  await render(() => useDropzone(url));
  const area = document.createElement('textarea');
  document.body.append(area);
  let e!: Event;
  await on(() => (e = fire(area, 'drop', { dataTransfer: mixed(png()) })));
  expect(e.defaultPrevented).toBe(false);
  await on(() => (e = fire(area, 'drop', { dataTransfer: transfer([png()]) })));
  expect(e.defaultPrevented).toBe(true);
});

/* ----------------------------------------------------------- drop order -- */

test('rows land in drop order however long each drop takes to validate or read', async () => {
  mount();
  const z = await render(() =>
    useDropzone(url, {
      validator: async (file) => {
        if (file.name.startsWith('slow')) await new Promise((r) => setTimeout(r, 30));
        return null;
      },
    }),
  );
  await flush();
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('slow.png')]) }));
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('fast.png')]) }));
  // The later drop is not held back by the earlier one.
  await until(() => z.current.uploads.length === 1, 'fast first');
  expect(z.current.uploads[0]!.file.name).toBe('fast.png');
  await until(() => z.current.blobs.length === 2, 'both done');
  expect(z.current.uploads.map((u) => u.file.name)).toEqual(['slow.png', 'fast.png']);
});

test('a folder drop lands above a later drop, and a pending drop holds no maxFiles place', async () => {
  mount();
  const z = await render(() => useDropzone(url, { maxFiles: 3 }));
  await flush();
  const folder = dirEntry('photos', [
    { isFile: true, isDirectory: false, name: '1.png', file: (ok) => ok(png('1.png')) },
    { isFile: true, isDirectory: false, name: '2.png', file: (ok) => ok(png('2.png')) },
  ]);
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([folder]) }));
  await on(() => fire(z.root, 'drop', { dataTransfer: transfer([png('a.png'), png('b.png')]) }));
  await until(() => z.current.uploads.length === 4, 'four records');
  expect(z.current.uploads.map((u) => [u.file.name, u.error?.code])).toEqual([
    ['1.png', undefined],
    ['2.png', 'invalid_input'],
    ['a.png', undefined],
    ['b.png', undefined],
  ]);
});
