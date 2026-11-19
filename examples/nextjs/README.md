# @upstash/react-dropzone with Next.js

Drag and drop uploads to [Upstash Blob](https://upstash.com) in a Next.js App Router app.

- `/`: a multi-file dropzone, up to 10 files, with a toggle that makes the whole page the drop target.
- `/avatar`: a second route of the same handler, one image up to 1 MB.
- `/form`: `autoUpload: false`. Files wait until the form is submitted, upload, and their paths go
  to a server action.

## Run it

This app uses the package built from this repo. From the repo root:

```bash
pnpm install && pnpm build
cd examples/nextjs
upstash blob create --name react-dropzone-example --visibility public --write-env .env.local
pnpm install && pnpm dev
```

The [Upstash CLI](https://github.com/upstash/cli) writes the bucket's token to `.env.local` as
`UPSTASH_BLOB_TOKEN`. Any bucket works; see `.env.example`.

After changing the package, run `pnpm build` in the repo root and `pnpm install --force` here to
pick up the new build.

## Where things are

| File | |
| --- | --- |
| [`lib/uploads.ts`](./lib/uploads.ts) | The upload handler: paths, limits per route, and what the browser gets back. |
| [`app/api/upload/route.ts`](./app/api/upload/route.ts) | Mounts the handler's `GET` and `POST`. |
| [`lib/dropzone.ts`](./lib/dropzone.ts) | `useDropzone`, typed by the handler. |
| [`components/dropzone.tsx`](./components/dropzone.tsx) | The styled dropzone and upload list. Copy it into your app. |

## Use it outside this repo

Copy the folder and change one line in `package.json`:

```diff
- "@upstash/react-dropzone": "file:../..",
+ "@upstash/react-dropzone": "latest",
```
