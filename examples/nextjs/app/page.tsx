'use client';
import { useState } from 'react';
import { Dropzone } from '@/components/dropzone';
import { useDropzone } from '@/lib/dropzone';

export default function FilesPage() {
  const [fullPage, setFullPage] = useState(false);
  const zone = useDropzone('files', { maxFiles: 10, fullPage });

  return (
    <section className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-4">
        <h2 className="font-medium">Files</h2>
        <label className="flex cursor-pointer items-center gap-2 text-sm text-zinc-600 dark:text-zinc-400">
          <input type="checkbox" checked={fullPage} onChange={(e) => setFullPage(e.target.checked)} className="accent-emerald-600" />
          Drop anywhere on the page
        </label>
      </div>

      <Dropzone zone={zone} />

      {fullPage && zone.isDragActive && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-emerald-500/15 backdrop-blur-sm">
          <p className="rounded-xl bg-white px-6 py-4 text-lg font-medium shadow-lg dark:bg-zinc-900">Drop to upload</p>
        </div>
      )}
    </section>
  );
}
