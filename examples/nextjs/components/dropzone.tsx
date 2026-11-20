'use client';
// A styled dropzone on top of the headless useDropzone: the drop area and the upload list.
// Copy this file and restyle it; everything it shows comes from the hook's result.
import type { DropzoneResult, DropzoneUpload } from '@upstash/react-dropzone';
import { useState, type ReactNode } from 'react';

type Props<R> = {
  /** What `useDropzone()` returned. */
  zone: DropzoneResult<R>;
  /** The line in the middle of the drop area. */
  label?: ReactNode;
  /** Render the area as a small inline target, for a single file. */
  compact?: boolean;
};

export function Dropzone<R>({ zone, label = 'Drop files here, or click to choose', compact = false }: Props<R>) {
  const { getRootProps, getInputProps, isDragActive, isDragReject, isFocused, uploads } = zone;

  const tone = isDragReject
    ? 'border-red-400 bg-red-50 text-red-700 dark:border-red-500/70 dark:bg-red-500/10 dark:text-red-300'
    : isDragActive
      ? 'border-emerald-500 bg-emerald-50 text-emerald-800 dark:border-emerald-400 dark:bg-emerald-400/10 dark:text-emerald-200'
      : 'border-zinc-300 bg-white text-zinc-600 hover:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:border-zinc-500';

  return (
    <div className="flex flex-col gap-3">
      <div
        {...getRootProps({
          className: `group flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed text-center outline-none transition-colors ${
            compact ? 'px-4 py-6' : 'px-6 py-12'
          } ${tone} ${isFocused ? 'ring-2 ring-emerald-500/60 ring-offset-2 ring-offset-white dark:ring-offset-zinc-950' : ''}`,
        })}
      >
        <input {...getInputProps()} />
        <UploadIcon />
        <p className="text-sm font-medium">{isDragReject ? 'These files are not accepted here' : isDragActive ? 'Drop to upload' : label}</p>
        <p className="text-xs text-zinc-500 dark:text-zinc-500">{describe(zone.constraints)}</p>
      </div>

      {uploads.length > 0 && (
        <ul className="flex flex-col divide-y divide-zinc-200 overflow-hidden rounded-xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
          {uploads.map((upload) => (
            <UploadRow key={upload.id} upload={upload} onRemove={() => zone.clear(upload.id)} />
          ))}
        </ul>
      )}
    </div>
  );
}

// Refusals: sending the same file again cannot help.
const REFUSED = new Set(['content_type_not_allowed', 'too_large', 'empty_body', 'invalid_input', 'unauthorized', 'forbidden']);

export function UploadRow<R>({ upload: u, onRemove }: { upload: DropzoneUpload<R>; onRemove: () => void }) {
  const failed = u.status === 'error';
  const settled = u.status === 'done' || u.status === 'error' || u.status === 'canceled';
  // An image type the browser cannot draw (HEIC, TIFF) shows the file icon, not a broken image.
  const [undrawable, setUndrawable] = useState(false);
  // All bytes are sent while the route confirms; percent holds at 99 until done, so show it full.
  const percent = u.status === 'finishing' ? 100 : u.percent;

  return (
    <li className="flex items-center gap-3 px-3 py-2.5">
      <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md bg-zinc-100 text-zinc-400 dark:bg-zinc-800 dark:text-zinc-500">
        {u.preview && !undrawable ? <img src={u.preview} alt="" className="size-full object-cover" onError={() => setUndrawable(true)} /> : <FileIcon />}
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-3">
          <p className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">{u.file.name}</p>
          <p className="shrink-0 text-xs tabular-nums text-zinc-500">{formatBytes(u.file.size)}</p>
        </div>
        {u.pending || u.status === 'idle' ? (
          <div className="mt-1.5 flex items-center gap-2">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
              <div
                className={`h-full rounded-full transition-[width] duration-200 ${u.status === 'paused' ? 'bg-amber-500' : 'bg-emerald-500'}`}
                style={{ width: `${percent}%` }}
              />
            </div>
            <span className="w-16 text-right text-xs tabular-nums text-zinc-500">{u.stalled ? 'Retrying' : u.status === 'uploading' || u.status === 'finishing' ? `${percent}%` : STATUS[u.status]}</span>
          </div>
        ) : (
          <p className={`mt-0.5 truncate text-xs ${failed ? 'text-red-600 dark:text-red-400' : 'text-zinc-500'}`} title={failed ? u.error.message : undefined}>
            {failed ? u.error.message : STATUS[u.status]}
          </p>
        )}
      </div>

      <div className="flex shrink-0 gap-1">
        {u.canPause && u.status !== 'paused' && <Action onClick={u.pause}>Pause</Action>}
        {u.status === 'paused' && <Action onClick={u.resume}>Resume</Action>}
        {failed && !REFUSED.has(u.error.code) && <Action onClick={u.retry}>Retry</Action>}
        {(u.pending || u.status === 'idle') && <Action onClick={u.cancel}>Cancel</Action>}
        {settled && <Action onClick={onRemove}>Remove</Action>}
      </div>
    </li>
  );
}

const STATUS: Record<DropzoneUpload<unknown>['status'], string> = {
  idle: 'Ready',
  queued: 'Queued',
  uploading: 'Uploading',
  paused: 'Paused',
  finishing: 'Finishing',
  done: 'Uploaded',
  canceled: 'Canceled',
  error: 'Failed',
};

function Action({ onClick, children }: { onClick: () => unknown; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={() => onClick()}
      className="rounded-md px-2 py-1 text-xs font-medium text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
    >
      {children}
    </button>
  );
}

/** "Images, videos or PDF, up to 100 MB", from the limits the route serves. */
function describe(constraints: { contentTypes?: readonly string[]; maxSize?: number } | undefined): string {
  if (!constraints) return ' ';
  const kinds = new Set(
    (constraints.contentTypes ?? []).map((type) => {
      const [group, sub = ''] = type.split('/');
      if (group === 'image') return 'images';
      if (group === 'video') return 'videos';
      if (group === 'audio') return 'audio';
      return sub.toUpperCase();
    }),
  );
  const list = [...kinds];
  const what = list.length === 0 ? 'Any file' : list.length === 1 ? list[0]! : `${list.slice(0, -1).join(', ')} or ${list.at(-1)}`;
  const text = what.charAt(0).toUpperCase() + what.slice(1);
  return constraints.maxSize ? `${text}, up to ${formatBytes(constraints.maxSize)}` : text;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1000;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${value >= 10 ? Math.round(value) : Number(value.toFixed(1))} ${units[unit]}`;
}

function UploadIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} className="size-8 opacity-70" aria-hidden>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 16V4m0 0-4 4m4-4 4 4M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
    </svg>
  );
}

function FileIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} className="size-5" aria-hidden>
      <path strokeLinecap="round" strokeLinejoin="round" d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Zm0 0v5h5" />
    </svg>
  );
}
