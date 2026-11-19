import { uploadHandler, uploadRoute, type Bucket, type UploadRoute } from '@upstash/blob';
import { expect, test } from 'bun:test';
import * as z from 'zod';
import { dropzoneHooks, useDropzone } from '../../src/index.ts';

// Compile-only. Nothing below runs: the @ts-expect-error lines are assertions, and a signature that
// stops being wrong fails typecheck.
declare const file: File;

function _single(bucket: Bucket) {
  return uploadHandler({
    bucket,
    onBeforeUpload: ({ file: picked }) => ({ path: picked.name }),
    onUploadComplete: ({ path }) => ({ rowId: path }),
  });
}

function _singleWithInput(bucket: Bucket) {
  return uploadHandler({
    bucket,
    input: z.object({ threadId: z.string() }),
    onBeforeUpload: ({ input }) => ({ path: input.threadId }),
    onUploadComplete: ({ path }) => ({ path }),
  });
}

function _routes(bucket: Bucket) {
  return uploadHandler({
    bucket,
    onBeforeUpload: ({ route, file: picked }) => ({ path: `${route}/${picked.name}` }),
    routes: {
      avatar: { onUploadComplete: ({ path }) => ({ avatarPath: path }) },
      attachment: uploadRoute()({
        input: z.object({ threadId: z.string() }),
        onBeforeUpload: ({ input }) => ({ path: input.threadId }),
        onUploadComplete: ({ path }) => ({ attachmentPath: path }),
      }),
    },
  });
}

type Single = ReturnType<typeof _single>;
type SingleWithInput = ReturnType<typeof _singleWithInput>;
type Routes = ReturnType<typeof _routes>;

function _boundSingle() {
  const { useDropzone: use } = dropzoneHooks<Single>();
  const zone = use();
  use({ maxFiles: 3, onChange: (blobs) => void blobs.map((b) => b.data.rowId satisfies string) });
  const first = zone.uploads[0];
  if (first?.status === 'done') void (first.blob.data.rowId satisfies string);
  if (first?.status === 'error') void (first.error.code satisfies string);
  if (first?.status === 'idle') void (first.preview satisfies string | undefined);
  void (zone.blobs[0]?.data.rowId satisfies string | undefined);
  void (zone.upload?.blob?.data.rowId satisfies string | undefined);
  // @ts-expect-error a handler without routes takes no route name
  use('avatar');
  // @ts-expect-error this route has no input schema
  use({ input: { threadId: 'x' } });
  // @ts-expect-error never a `blob` option
  use({ blob: file });
}

function _boundSingleWithInput() {
  const { useDropzone: use } = dropzoneHooks<SingleWithInput>();
  use({ input: { threadId: 't' } });
  use({ input: (picked) => ({ threadId: picked.name }) });
  // @ts-expect-error the route's schema requires an input
  use();
  // @ts-expect-error the route's schema requires an input
  use({ maxFiles: 1 });
  // @ts-expect-error input must match the schema
  use({ input: { threadId: 1 } });
}

function _boundRoutes() {
  const { useDropzone: use } = dropzoneHooks<Routes>({ endpoint: '/api/upload', onError: ({ error }) => void error.code });
  const avatar = use('avatar', { multiple: false });
  if (avatar.upload?.status === 'done') void (avatar.upload.blob.data.avatarPath satisfies string);
  const attachment = use('attachment', { input: { threadId: 't' } });
  void (attachment.blobs[0]?.data.attachmentPath satisfies string | undefined);
  // @ts-expect-error a handler with routes needs a route name
  use();
  // @ts-expect-error typo in the route name
  use('avatr');
  // @ts-expect-error this route requires an input
  use('attachment');
  // @ts-expect-error avatar has no attachmentPath
  void avatar.blobs[0]?.data.attachmentPath;
}

function _unbound() {
  const zone = useDropzone('/api/upload');
  void (zone.blobs[0]?.data satisfies unknown);
  zone.startIdle();
  zone.open();
  const props = zone.getRootProps({ className: 'zone', onClick: () => {} });
  void (props.className satisfies string);
  zone.getInputProps({ capture: 'environment' });

  const typed = useDropzone<UploadRoute<{ threadId: string }, { rowId: string }>>('/api/upload', { input: { threadId: 'x' } });
  void (typed.blobs[0]?.data.rowId satisfies string | undefined);
  // @ts-expect-error input required by the route type
  useDropzone<UploadRoute<{ threadId: string }, { rowId: string }>>('/api/upload');

  const { useDropzone: plain } = dropzoneHooks({ headers: () => ({ authorization: 'Bearer x' }) });
  plain('/api/upload', { validator: (f) => (f.size > 10 ? 'too big' : null) });
}

test('the dropzone types compile', () => {
  expect(typeof useDropzone).toBe('function');
  void [_boundSingle, _boundSingleWithInput, _boundRoutes, _unbound];
});
