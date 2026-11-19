// Getting File objects out of a drop, a paste or a file input, and checking them against what the
// route serves. Nothing here touches window or document at module scope.

/** OS clutter a folder drop picks up, never something the user meant to upload. */
const JUNK = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

/**
 * Names the route treats as one type, as @upstash/blob 0.0.14 has them. The route compares the
 * declared type after this mapping, so the drop check does too: refusing an `image/jpg` the route
 * would take is worse than no check. A unit test holds this against the installed package.
 */
const ALIASES: Record<string, string> = {
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'image/vnd.microsoft.icon': 'image/x-icon',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/vnd.wave': 'audio/wav',
  'audio/mp3': 'audio/mpeg',
  'audio/x-flac': 'audio/flac',
  'audio/x-aac': 'audio/aac',
  'video/avi': 'video/x-msvideo',
  'video/msvideo': 'video/x-msvideo',
  'application/x-gzip': 'application/gzip',
  'application/x-zip-compressed': 'application/zip',
  'application/vnd.rar': 'application/x-rar-compressed',
};

/** The route reads a file with no type as `application/octet-stream`. */
function canonical(type: string): string {
  const bare = (type.split(';', 1)[0] ?? '').trim().toLowerCase() || 'application/octet-stream';
  return ALIASES[bare] ?? bare;
}

/**
 * Whether the route takes this type. `undefined` when it cannot be known yet: the route's GET has
 * not answered, or (during a drag) the browser did not say what the file is.
 */
export function typeAllowed(type: string, contentTypes: readonly string[] | undefined): boolean | undefined {
  if (contentTypes === undefined) return undefined;
  if (contentTypes.length === 0) return true;
  return contentTypes.map(canonical).includes(canonical(type));
}

/** A drag or paste that carries files, as opposed to text or a link. */
export function carriesFiles(data: DataTransfer | null | undefined): boolean {
  if (!data) return false;
  if (Array.prototype.some.call(data.types ?? [], (t: string) => t === 'Files' || t === 'application/x-moz-file')) return true;
  return Array.prototype.some.call(data.items ?? [], (item: DataTransferItem) => item?.kind === 'file');
}

/** What a drag tells about its files before the drop: a count and MIME types, no names or sizes. */
export function draggedTypes(data: DataTransfer | null | undefined): string[] {
  const items = Array.prototype.filter.call(data?.items ?? [], (item: DataTransferItem) => item?.kind === 'file') as DataTransferItem[];
  if (items.length) return items.map((item) => item.type ?? '');
  return Array.from(data?.files ?? [], (file) => file.type);
}

/** Stand-ins for entries of a drop that could not be read, by the error that stopped them. */
export const UNREADABLE = new WeakMap<File, unknown>();

function unreadable(name: string, error: unknown): File {
  const file = new File([], name);
  UNREADABLE.set(file, error);
  return file;
}

/**
 * The files of a drop or paste, folders walked. Entries are taken synchronously, because a
 * DataTransfer is emptied once its event returns; the walk itself can finish later. An entry that
 * cannot be read is an empty stand-in in UNREADABLE, so the rest of the drop still lands.
 */
export function readTransfer(data: DataTransfer | null | undefined): Promise<File[]> {
  if (!data) return Promise.resolve([]);
  const items = Array.prototype.filter.call(data.items ?? [], (item: DataTransferItem) => item?.kind === 'file') as DataTransferItem[];
  const jobs: Promise<File[]>[] = [];
  for (const item of items) {
    const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
    if (entry?.isDirectory) {
      jobs.push(walk(entry as FileSystemDirectoryEntry));
      continue;
    }
    const file = item.getAsFile();
    if (file) jobs.push(Promise.resolve([file]));
  }
  // A DataTransfer with no usable items (an older browser, a synthetic event) still lists files.
  if (jobs.length === 0) jobs.push(Promise.resolve(Array.from(data.files ?? [])));
  return Promise.all(jobs).then((lists) => withoutJunk(lists.flat()));
}

export function withoutJunk(files: File[]): File[] {
  return files.filter((file) => !JUNK.has(file.name));
}

async function walk(dir: FileSystemDirectoryEntry): Promise<File[]> {
  const out: File[] = [];
  try {
    const reader = dir.createReader();
    // readEntries answers in batches (100 in Chrome) and an empty batch means the end.
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (batch.length === 0) return out;
      for (const entry of batch) {
        if (entry.isDirectory) out.push(...(await walk(entry as FileSystemDirectoryEntry)));
        else if (entry.isFile) out.push(await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject)).catch((e) => unreadable(entry.name, e)));
      }
    }
  } catch (e) {
    // The folder stopped answering: what it gave so far, and the folder itself as unreadable.
    return [...out, unreadable(dir.name, e)];
  }
}
