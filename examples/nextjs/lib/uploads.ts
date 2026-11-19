import 'server-only';
import { uniquePath, uploadHandler } from '@upstash/blob';

export const uploads = uploadHandler({
  // Runs before anything is signed. This example has no users; a real app looks the user up here
  // and refuses with `throw new BlobError('unauthorized')` when there is none.
  onBeforeUpload: ({ route, file }) => ({ path: uniquePath(`example/${route}/${file.name}`) }),

  // A real app records the file here, keyed by uploadId. What it returns is `blob.data` in the browser.
  onUploadComplete: ({ uploadId, contentType }) => ({ uploadId, contentType }),

  // The limits live here. The dropzone reads them, so the page never repeats them.
  routes: {
    files: { constraints: { maxSize: '100mb', contentTypes: ['image/*', 'video/*', 'application/pdf'] } },
    avatar: { constraints: { maxSize: '1mb', contentTypes: ['image/png', 'image/jpeg', 'image/webp'] } },
  },
});
