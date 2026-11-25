'use client';
import { useActionState, useEffect, useRef, useState } from 'react';
import { Dropzone, formatBytes, refusal } from '@/components/dropzone';
import { useDropzone } from '@/lib/dropzone';
import { savePost } from './actions';

export default function FormPage() {
  // Nothing is sent on the drop: files wait as 'idle' until the form is submitted.
  const zone = useDropzone('files', { autoUpload: false, maxFiles: 5 });
  const [saved, save, saving] = useActionState(savePost, null);
  const [submitWhenDone, setSubmitWhenDone] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  const held = zone.uploads.filter((u) => u.status === 'idle').length;
  // Refused files clear themselves; only failed uploads hold the form.
  const failed = zone.uploads.some((u) => u.status === 'error' && !refusal(u));

  // Submit once the uploads the button started have all landed.
  useEffect(() => {
    if (!submitWhenDone || zone.isUploading) return;
    setSubmitWhenDone(false);
    if (!failed) form.current?.requestSubmit();
  }, [submitWhenDone, zone.isUploading, failed]);

  return (
    <section className="flex flex-col gap-4">
      <h2 className="font-medium">Upload on submit</h2>
      <form
        ref={form}
        action={save}
        onSubmit={(e) => {
          if (held === 0) return;
          e.preventDefault();
          zone.startIdle();
          setSubmitWhenDone(true);
        }}
        className="flex flex-col gap-4"
      >
        <input
          name="title"
          required
          placeholder="Post title"
          className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-900"
        />
        <Dropzone zone={zone} label="Add up to 5 attachments" />
        {zone.blobs.map((blob) => (
          <input key={blob.path} type="hidden" name="path" value={blob.path} />
        ))}
        <button
          disabled={zone.isUploading || submitWhenDone || saving || failed}
          className="self-start rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
        >
          {zone.isUploading ? `Uploading ${zone.progress}%` : held > 0 ? `Upload ${held} ${held === 1 ? 'file' : 'files'} and save` : 'Save'}
        </button>
        {failed && <p className="text-sm text-red-600 dark:text-red-400">Remove or retry the failed files to save.</p>}
      </form>

      {saved && (
        <div className="rounded-xl border border-zinc-200 bg-white p-4 text-sm dark:border-zinc-800 dark:bg-zinc-900">
          <p className="font-medium">Saved &ldquo;{saved.title}&rdquo; with {saved.files.length} attachments</p>
          <ul className="mt-2 flex flex-col gap-1 text-zinc-500">
            {saved.files.map((file) => (
              <li key={file.path} className="flex justify-between gap-3">
                <a href={file.url} target="_blank" rel="noreferrer" className="truncate hover:underline">
                  {file.path.split('/').at(-1)}
                </a>
                <span className="shrink-0 tabular-nums">{formatBytes(file.size)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
