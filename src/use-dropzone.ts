import type { UploadRoute } from '@upstash/blob';
import { BlobError, formatBytes, useUpload, type AnyUploadRoute, type FailedUpload, type RoutePath, type UploadRecord, type UploadStart, type UseUploadOptions } from '@upstash/blob/react';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type CSSProperties } from 'react';
import { carriesFiles, draggedTypes, readTransfer, typeAllowed, UNREADABLE, withoutJunk } from './files.ts';
import type { DropzoneBehavior, DropzoneResult, DropzoneUpload, IdleUpload, InputProps, OptionsArgs, RootProps, Validator } from './types.ts';

type AnyRecord = UploadRecord<unknown> | IdleUpload;
type Options = UseUploadOptions<any> & DropzoneBehavior<any> & { input?: unknown };
type LocalRecord = FailedUpload | IdleUpload | (Omit<IdleUpload, 'status'> & { status: 'canceled' });
/**
 * One row of `uploads`, in drop order: a record held here, or the id of one in useUpload's list.
 * `waiting` keeps the place of a drop whose files are still being read or validated.
 */
type Slot = { id: string; local?: LocalRecord; waiting?: boolean };
type Drag = { active: boolean; accept: boolean; reject: boolean };

const NO_DRAG: Drag = { active: false, accept: false, reject: false };
const SETTLED = new Set(['error', 'canceled']);

// Focusable, so a `required` input still takes part in form validation, but invisible and out of
// the layout (react-dropzone's style): no flex gap around it. display:none would make it unfocusable.
const HIDDEN: CSSProperties = { border: 0, clip: 'rect(0, 0, 0, 0)', clipPath: 'inset(50%)', height: '1px', margin: '0 -1px -1px 0', overflow: 'hidden', padding: 0, position: 'absolute', width: '1px', whiteSpace: 'nowrap' };

// A click on a control inside the root (a cancel button in the upload list) is that control's.
const CONTROLS = 'button,a[href],input,select,textarea,label,[role="button"]';

let counter = 0;
const no = () => false;
/** Records this hook made itself, rather than ones living in useUpload's list. */
const LOCAL = new WeakSet<object>();
const slotOf = (record: UploadRecord<unknown> | LocalRecord): Slot => (LOCAL.has(record) ? { id: record.id, local: record as LocalRecord } : { id: record.id });

function localRecord(file: File, status: LocalRecord['status'], error?: BlobError, cancel: () => boolean = no, id = `d${++counter}`): LocalRecord {
  const base = { id, file, pause: no, resume: no, retry: no, cancel, loaded: 0, total: file.size, percent: 0, canPause: false, pending: false, stalled: false };
  const record = (status === 'error' ? { ...base, status, error } : { ...base, status }) as LocalRecord;
  LOCAL.add(record);
  if (error) warnDev(error);
  return record;
}

/** Logs a refusal's hint in development, as @upstash/blob does for its own, since the page shows only the message. */
function warnDev(e: BlobError): void {
  if (!e.hint || !isDevelopment()) return;
  console.warn(`[@upstash/react-dropzone] ${e.message}: ${e.hint}`);
}

function isDevelopment(): boolean {
  // The literal process.env.NODE_ENV, so a bundler inlines it; with no bundler and no process, nothing is logged.
  try {
    return process.env.NODE_ENV === 'development';
  } catch {
    return false;
  }
}

// Input types a user types text into.
const TEXT_INPUTS = new Set(['text', 'search', 'url', 'tel', 'email', 'password', 'number']);

/**
 * A paste or drag of text with files, aimed at a text field rather than the root: a copy from a
 * spreadsheet or word processor brings an image of itself. The text is the field's, so the event is too.
 */
function forField(event: any, data: DataTransfer | null | undefined, root: Element | null): boolean {
  const target = event?.target as HTMLElement | null;
  if (!target || target === root || !Array.prototype.includes.call(data?.types ?? [], 'text/plain')) return false;
  if (target.isContentEditable || target.tagName === 'TEXTAREA') return true;
  return target.tagName === 'INPUT' && TEXT_INPUTS.has((target as HTMLInputElement).type);
}

function stopped(event: any): boolean {
  return typeof event?.isPropagationStopped === 'function' ? event.isPropagationStopped() : !!event?.cancelBubble;
}

/** The caller's handler first; ours unless it stopped propagation. */
function compose(theirs: ((e: any) => void) | undefined, ours: ((e: any) => void) | undefined) {
  if (!theirs || !ours) return theirs ?? ours;
  return (event: any) => {
    theirs(event);
    if (!stopped(event)) ours(event);
  };
}

/**
 * A sentence about a file, opening with its name when BlobError's sentence case leaves the name as
 * it is ('cat.png is empty'), and after 'The file' when it would raise it ('notes' to 'Notes').
 * The same rule as @upstash/blob's own messages.
 */
function aboutFile(name: string, rest: string): string {
  if (!name) return `the file ${rest}`;
  const sentence = `${name} ${rest}`;
  return new BlobError('invalid_input', sentence).message.startsWith(name) ? sentence : `the file ${sentence}`;
}

const asBlobError = (e: unknown): BlobError => (BlobError.is(e) ? e : new BlobError('invalid_input', { message: e instanceof Error ? e.message : String(e), cause: e }));

async function validate(validator: Validator | undefined, file: File): Promise<BlobError | undefined> {
  if (!validator) return undefined;
  let result: Awaited<ReturnType<Validator>>;
  try {
    result = await validator(file);
  } catch (e) {
    return asBlobError(e);
  }
  if (result === null || result === undefined || result === true) return undefined;
  if (BlobError.is(result)) return result;
  if (result === false) return new BlobError('invalid_input', { message: aboutFile(file.name, 'was not accepted'), hint: 'the validator returned false' });
  if (typeof result === 'string') return new BlobError('invalid_input', { message: result });
  const list = Array.isArray(result) ? result : [result];
  if (list.length === 0) return undefined;
  // The validator's own codes stay readable as error.cause[i].code; BlobError's code is fixed.
  return new BlobError('invalid_input', { message: list.map((e) => e.message).join('; '), cause: list });
}

/** What the route would refuse, refused on the drop: an unreadable entry, an empty file, the type, the size. */
function refusal(file: File, constraints: { contentTypes?: readonly string[]; maxSize?: number } | undefined): BlobError | undefined {
  if (UNREADABLE.has(file)) return new BlobError('invalid_input', { message: aboutFile(file.name, 'could not be read'), cause: UNREADABLE.get(file) });
  // The route refuses an empty file whatever its limits, so this one needs no answer from its GET.
  if (file.size === 0) return new BlobError('empty_body', { message: aboutFile(file.name, 'is empty') });
  const contentTypes = constraints?.contentTypes;
  if (typeAllowed(file.type, contentTypes) === false) {
    return new BlobError('content_type_not_allowed', {
      // The person dropping it knows file types, not MIME types: those are on the hint for the developer.
      message: aboutFile(file.name, 'is not a supported file type'),
      hint: `${file.type || 'application/octet-stream'} is not in contentTypes: ${contentTypes!.join(', ')}`,
    });
  }
  const max = constraints?.maxSize;
  if (max === undefined || file.size <= max) return undefined;
  // useUpload's own wording for a file over the limit, so a held file reads as a sent one does.
  const [s, l] = [formatBytes(file.size), formatBytes(max)];
  const over = s.replace('.0 ', ' ') !== l.replace('.0 ', ' ') ? `${s}, over the ${l} limit` : `${file.size.toLocaleString('en-US')} bytes, over the ${max.toLocaleString('en-US')} byte limit`;
  return new BlobError('too_large', { message: aboutFile(file.name, `is ${over}`) });
}

/** An input as the route receives it, JSON, so files whose inputs read the same share one start. */
function wire(value: unknown): unknown {
  try {
    return JSON.stringify(value);
  } catch {
    return {};
  }
}

/**
 * A drop zone whose files upload themselves to Upstash Blob: react-dropzone's prop getters and
 * drag state on top of `useUpload`. `route` is the handler's URL (`'/api/upload'`) or a route name.
 * For typed `blob.data`, bind it: `const { useDropzone } = dropzoneHooks<typeof uploads>()`.
 */
export function useDropzone<R extends AnyUploadRoute = UploadRoute<undefined, unknown>>(route: RoutePath<R>, ...options: OptionsArgs<R>): DropzoneResult<R>;
export function useDropzone(route: string, maybeOptions?: Options): DropzoneResult<any> {
  const options: Options = maybeOptions ?? {};
  const { disabled = false, multiple = true, noClick = false, noKeyboard = false, noDrag = false, noPaste = false } = options;
  const { fullPage = false, preventDropOnDocument = true, autoFocus = false } = options;
  const opts = useRef(options);
  opts.current = options;

  // useUpload's id of a held file that was sent, to the id its row had while held: a row keeps one id.
  const held = useRef(new Map<string, string>());
  const named = <T extends { id: string }>(record: T): T => {
    const id = held.current.get(record.id);
    return id ? { ...record, id } : record;
  };
  // Failed uploads retried since the last render: they hold a maxFiles place before it shows them.
  const revived = useRef(new Set<string>());
  const inner = useUpload(route, {
    ...options,
    onDone: (record: any) => {
      revived.current.delete(record.id);
      opts.current.onDone?.(named(record));
    },
    onError: (record: any) => {
      revived.current.delete(record.id);
      opts.current.onError?.(named(record));
    },
  });
  const innerRef = useRef(inner);
  innerRef.current = inner;

  const rootRef = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const mounted = useRef(false);

  // The order of `uploads`. A ref, so two drops in one tick both see the first one's files.
  const slots = useRef<Slot[]>([]);
  const [slotsVersion, bump] = useReducer((n: number) => n + 1, 0);
  const setSlots = useCallback((next: Slot[]) => {
    slots.current = next;
    bump();
  }, []);

  /* ------------------------------------------------------------ the list -- */

  const previews = useRef(new Map<File, string>());
  const [previewEpoch, renewPreviews] = useReducer((n: number) => n + 1, 0);

  const uploads = useMemo(() => {
    const byId = new Map(inner.uploads.map((r) => [r.id, r as AnyRecord]));
    const out: DropzoneUpload<any>[] = [];
    const seen = new Set<string>();
    const add = (found: AnyRecord) => {
      seen.add(found.id);
      let record = named(found);
      // A retry takes a place under maxFiles again, so it waits for one.
      if (record.status === 'error' && !LOCAL.has(found)) {
        const retry = found.retry;
        record = {
          ...record,
          retry: () => {
            if (room(opts.current) <= 0 || !retry()) return false;
            revived.current.add(found.id);
            return true;
          },
        };
      }
      const file = record.file;
      // An empty file is no image: its URL would render as a broken one.
      if (!file.type.startsWith('image/') || file.size === 0 || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
        out.push(record);
        return;
      }
      // Keyed by the File, so a render React throws away and the next one share a URL.
      let preview = previews.current.get(file);
      if (!preview) {
        preview = URL.createObjectURL(file);
        previews.current.set(file, preview);
      }
      out.push({ ...record, preview });
    };
    for (const slot of slots.current) {
      const record = slot.local ?? byId.get(slot.id);
      if (record) add(record);
    }
    // Started outside this hook's own calls, or in the render between start and the slot landing.
    for (const record of inner.uploads) if (!seen.has(record.id)) add(record);
    return out;
  }, [inner.uploads, slotsVersion, previewEpoch]);
  const latest = useRef(uploads);
  latest.current = uploads;

  // A URL is revoked once no record holds its file.
  useEffect(() => {
    const live = new Set(uploads.map((r) => r.file));
    for (const [file, url] of previews.current) {
      if (live.has(file)) continue;
      URL.revokeObjectURL(url);
      previews.current.delete(file);
    }
  }, [uploads]);

  useEffect(() => {
    mounted.current = true;
    // StrictMode, and <Activity> hiding and showing, run this cleanup on a hook that lives on: the
    // records still name the revoked URLs, so render again and mint new ones.
    if (previews.current.size === 0 && latest.current.some((r) => r.preview)) renewPreviews();
    return () => {
      mounted.current = false;
      for (const url of previews.current.values()) URL.revokeObjectURL(url);
      previews.current.clear();
    };
  }, []);

  const doneKey = uploads.flatMap((r) => (r.status === 'done' ? [r.id] : [])).join(',');
  // A new array only when the set of finished uploads changes, not on every progress tick.
  const blobs = useMemo(() => uploads.flatMap((r) => (r.status === 'done' ? [r.blob] : [])), [doneKey]);
  const reported = useRef(blobs);
  useEffect(() => {
    if (reported.current === blobs) return;
    reported.current = blobs;
    opts.current.onChange?.(blobs);
  }, [blobs]);

  // The uploads started since the list last had nothing in flight: what `progress` measures.
  const batch = useRef(new Set<string>());
  // The list as it was when something was last sent: until a render shows that send, it is in flight.
  const sentAt = useRef<unknown>(null);
  const openBatch = () => {
    if (sentAt.current !== latest.current && !latest.current.some((r) => r.pending)) batch.current = new Set();
  };
  const track = (id: string) => {
    batch.current.add(id);
    sentAt.current = latest.current;
  };

  let loaded = 0;
  let total = 0;
  let counted = 0;
  let done = 0;
  for (const r of uploads) {
    if (!batch.current.has(r.id) || SETTLED.has(r.status)) continue;
    counted++;
    if (r.status === 'done') done++;
    loaded += r.status === 'done' ? r.total : r.loaded;
    total += r.total;
  }
  const progress = counted > 0 && done === counted ? 100 : total > 0 ? Math.min(99, Math.floor((loaded / total) * 100)) : 0;

  /* ---------------------------------------------------------- sending -- */

  /**
   * Starts files in as few useUpload calls as their inputs allow, one per run of files whose input
   * reads the same: each call costs the whole list. One record per file, in order; `ids` names the
   * local record of a file whose input function threw.
   */
  const sendAll = (files: File[], ids: (string | undefined)[] = []): (UploadRecord<unknown> | LocalRecord)[] => {
    const input = opts.current.input;
    const out: (UploadRecord<unknown> | LocalRecord)[] = [];
    let run: { at: number[]; files: File[]; value: unknown; key: unknown } | undefined;
    const go = () => {
      if (!run) return;
      const { at, files: some, value } = run;
      const records = innerRef.current.start({ files: some, input: value } as never) as unknown as UploadRecord<unknown>[];
      records.forEach((record, j) => (out[at[j]!] = record));
      run = undefined;
    };
    files.forEach((file, i) => {
      let value: unknown;
      try {
        value = typeof input === 'function' ? (input as (file: File) => unknown)(file) : input;
      } catch (e) {
        out[i] = localRecord(file, 'error', asBlobError(e), no, ids[i]);
        return;
      }
      const key = typeof input === 'function' ? wire(value) : input;
      if (run && run.key !== key) go();
      run ??= { at: [], files: [], value, key };
      run.at.push(i);
      run.files.push(file);
    });
    go();
    return out;
  };

  const cancelIdle = (id: string): boolean => {
    const i = slots.current.findIndex((s) => s.id === id && s.local?.status === 'idle');
    if (i < 0) return false;
    const next = [...slots.current];
    next[i] = { id, local: localRecord(slots.current[i]!.local!.file, 'canceled', undefined, no, id) };
    setSlots(next);
    return true;
  };

  /** Room left under maxFiles, failed and canceled rows not counted; Infinity without a limit. */
  const room = (o: Options): number => {
    if (!o.maxFiles || o.maxFiles < 1) return Infinity;
    const status = new Map(innerRef.current.uploads.map((r) => [r.id, r.status]));
    let live = 0;
    for (const slot of slots.current) {
      if (slot.waiting) continue;
      const s = slot.local?.status ?? status.get(slot.id);
      if (!s || !SETTLED.has(s) || (s === 'error' && revived.current.has(slot.id))) live++;
    }
    return Math.max(0, o.maxFiles - live);
  };

  /**
   * Every file of a drop, pick or paste lands in the list: refused, held, or uploading. Its place is
   * taken now, so a drop that takes longer to read or validate still lands above a later one.
   */
  const take = async (found: File[] | Promise<File[]>, event: any): Promise<void> => {
    const place: Slot = { id: `w${++counter}`, waiting: true };
    slots.current = [...slots.current, place];
    const files = await found;
    const o = opts.current;
    const constraints = innerRef.current.constraints;
    const checks = await Promise.all(files.map(async (file) => refusal(file, constraints) ?? (await validate(o.validator, file))));
    if (files.length === 0 || !mounted.current) {
      slots.current = slots.current.filter((s) => s !== place);
      return;
    }
    let left = room(o);
    const full = left <= 0;
    let one = o.multiple === false ? 1 : Infinity;
    openBatch();
    const records: (UploadRecord<unknown> | LocalRecord)[] = [];
    const sending: number[] = [];
    files.forEach((file, i) => {
      let error = checks[i];
      if (!error && (left <= 0 || one <= 0)) {
        // The limit that refused it: a list already full is maxFiles, a second file of this drop is `multiple`.
        error =
          one <= 0 && !full
            ? new BlobError('invalid_input', { message: 'Only one file can be uploaded here', hint: 'multiple is false' })
            : new BlobError('invalid_input', { message: `You can upload up to ${o.maxFiles} ${o.maxFiles === 1 ? 'file' : 'files'}`, hint: `maxFiles is ${o.maxFiles}` });
      }
      if (error) records[i] = localRecord(file, 'error', error);
      else if (o.autoUpload === false) {
        const id = `d${++counter}`;
        records[i] = localRecord(file, 'idle', undefined, () => cancelIdle(id), id);
      } else sending.push(i);
      if (!error) {
        left--;
        one--;
      }
    });
    const sent = sendAll(sending.map((i) => files[i]!));
    sending.forEach((i, j) => {
      const record = sent[j]!;
      records[i] = record;
      if (!LOCAL.has(record)) track(record.id);
    });
    const at = slots.current.indexOf(place);
    const rows = records.map(slotOf);
    // clear() since the drop took its place with it: the rows go last.
    setSlots(at < 0 ? [...slots.current, ...rows] : [...slots.current.slice(0, at), ...rows, ...slots.current.slice(at + 1)]);
    o.onDrop?.(
      files.filter((_, i) => records[i]!.status !== 'error'),
      records.filter((r): r is FailedUpload => r.status === 'error'),
      event,
    );
    // Local refusals are ours to report; useUpload reports the ones it makes itself.
    for (const record of records) if (LOCAL.has(record) && record.status === 'error') o.onError?.(record as FailedUpload);
  };

  const startIdle = useCallback((id?: string) => {
    const at: number[] = [];
    slots.current.forEach((slot, i) => {
      if (slot.local?.status === 'idle' && (id === undefined || slot.id === id)) at.push(i);
    });
    if (at.length === 0) return;
    openBatch();
    const next = [...slots.current];
    // Checked again now that the limits may have arrived, so a refusal keeps the row's id.
    const refused = at.map((i) => refusal(next[i]!.local!.file, innerRef.current.constraints));
    const going = at.filter((_, j) => !refused[j]);
    const sent = sendAll(
      going.map((i) => next[i]!.local!.file),
      going.map((i) => next[i]!.id),
    );
    let k = 0;
    const records = at.map((i, j) => (refused[j] ? localRecord(next[i]!.local!.file, 'error', refused[j], no, next[i]!.id) : sent[k++]!));
    const failed: FailedUpload[] = [];
    at.forEach((i, j) => {
      const record = records[j]!;
      if (LOCAL.has(record)) failed.push(record as FailedUpload);
      else {
        held.current.set(record.id, next[i]!.id);
        track(next[i]!.id);
      }
      next[i] = slotOf(record);
    });
    setSlots(next);
    for (const record of failed) opts.current.onError?.(record);
  }, []);

  const start = useCallback(((args: any) => {
    openBatch();
    const out = innerRef.current.start(args);
    const records = (Array.isArray(out) ? out : out ? [out] : []) as UploadRecord<unknown>[];
    for (const r of records) track(r.id);
    setSlots([...slots.current, ...records.map((r) => ({ id: r.id }))]);
    return out;
  }) as UploadStart<unknown, unknown>, []);

  const clear = useCallback((id?: string) => {
    if (id === undefined) {
      innerRef.current.clear();
      held.current.clear();
      setSlots([]);
      return;
    }
    // A sent held file is listed under useUpload's id.
    let key = id;
    for (const [sent, was] of held.current) if (was === id) key = sent;
    held.current.delete(key);
    if (!slots.current.some((s) => s.id === key && s.local)) innerRef.current.clear(key);
    setSlots(slots.current.filter((s) => s.id !== key));
  }, [setSlots]);

  /* ------------------------------------------------------- drag state -- */

  const [drag, setDragState] = useState<Drag>(NO_DRAG);
  const setDrag = useCallback((next: Drag) => setDragState((prev) => (prev.active === next.active && prev.accept === next.accept && prev.reject === next.reject ? prev : next)), []);
  const [focused, setFocused] = useState(false);
  const [dialog, setDialogState] = useState(false);
  const dialogRef = useRef(false);
  const setDialog = useCallback((open: boolean) => {
    dialogRef.current = open;
    setDialogState(open);
  }, []);
  const targets = useRef<EventTarget[]>([]);

  const verdict = (data: DataTransfer | null | undefined): Drag => {
    const o = opts.current;
    const types = draggedTypes(data);
    const contentTypes = innerRef.current.constraints?.contentTypes;
    // A type the browser did not report is not a refusal; the drop will say.
    const wrongType = types.some((t) => t !== '' && typeAllowed(t, contentTypes) === false);
    if (wrongType || types.length > Math.min(room(o), o.multiple === false ? 1 : Infinity)) return { active: true, accept: false, reject: true };
    // A validator can only refuse on drop, when the files have names and sizes.
    return { active: true, accept: !o.validator, reject: false };
  };

  const spill = (event: any) => {
    if (opts.current.noDragEventsBubbling) event.stopPropagation();
  };

  // Only drags that carry files are ours: a text drag into an input or textarea is left alone, and so
  // is one of text with files into a text field inside the root (forField). A
  // file drag also proves no picker is open, whatever the dialog flag says (a picker the browser
  // refused never reports back), so it clears the flag rather than being ignored.
  const h = useRef({
    dragEnter(event: any) {
      if (!carriesFiles(event.dataTransfer) || forField(event, event.dataTransfer, rootRef.current)) return;
      event.preventDefault();
      spill(event);
      if (dialogRef.current) setDialog(false);
      targets.current = [...targets.current, event.target];
      setDrag(verdict(event.dataTransfer));
      opts.current.onDragEnter?.(event);
    },
    dragOver(event: any) {
      if (!carriesFiles(event.dataTransfer) || forField(event, event.dataTransfer, rootRef.current)) return;
      event.preventDefault();
      spill(event);
      try {
        event.dataTransfer.dropEffect = 'copy';
      } catch {
        // Read-only in some browsers.
      }
      opts.current.onDragOver?.(event);
    },
    dragLeave(event: any) {
      if (!carriesFiles(event.dataTransfer) || forField(event, event.dataTransfer, rootRef.current)) return;
      event.preventDefault();
      spill(event);
      const root = rootRef.current;
      const left = targets.current.filter((t) => (opts.current.fullPage ? (t as Node).isConnected !== false : !!root?.contains(t as Node)));
      // Firefox can enter one element twice; leave removes one entry.
      const i = left.indexOf(event.target);
      if (i >= 0) left.splice(i, 1);
      targets.current = left;
      if (left.length > 0) return;
      setDrag(NO_DRAG);
      opts.current.onDragLeave?.(event);
    },
    drop(event: any) {
      if (!carriesFiles(event.dataTransfer) || forField(event, event.dataTransfer, rootRef.current)) return;
      event.preventDefault();
      spill(event);
      targets.current = [];
      setDrag(NO_DRAG);
      if (dialogRef.current) setDialog(false);
      const files = readTransfer(event.dataTransfer).catch((e) => {
        console.error('[upstash-dropzone] could not read the dropped files', e);
        return [];
      });
      void take(files, event);
    },
    paste(event: any) {
      // Text pastes, and pastes of text with files into a text field, are left alone, so a child input keeps working.
      if (!carriesFiles(event.clipboardData) || forField(event, event.clipboardData, rootRef.current)) return;
      event.preventDefault();
      spill(event);
      const files = readTransfer(event.clipboardData).catch((e) => {
        console.error('[upstash-dropzone] could not read the pasted files', e);
        return [];
      });
      void take(files, event);
    },
    change(event: any) {
      setDialog(false);
      void take(withoutJunk(Array.from((event.target as HTMLInputElement).files ?? [])), event);
    },
    keyDown(event: any) {
      if (event.target !== rootRef.current) return;
      if (event.key === ' ' || event.key === 'Enter') {
        event.preventDefault();
        open();
      }
    },
    click(event: any) {
      if (opts.current.noClick) return;
      const control = (event.target as Element | null)?.closest?.(CONTROLS);
      if (control && control !== rootRef.current && rootRef.current?.contains(control)) return;
      open();
    },
    inputClick(event: any) {
      // input.click() bubbles to the root, which would open the picker again.
      event.stopPropagation();
    },
    focus: () => setFocused(true),
    blur: () => setFocused(false),
  }).current;

  const open = useCallback(() => {
    const input = inputRef.current;
    if (opts.current.disabled || !input) return;
    // Without a user gesture the browser shows no picker, and would never report it closed.
    const activation = typeof navigator === 'undefined' ? undefined : (navigator as { userActivation?: { isActive: boolean } }).userActivation;
    setDialog(activation?.isActive !== false);
    input.value = '';
    input.click();
  }, [setDialog]);

  // The picker closing with nothing chosen: `cancel` where the browser has it, focus coming back otherwise.
  useEffect(() => {
    if (!dialog) return;
    const input = inputRef.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const close = () => setDialog(false);
    const onFocus = () => {
      timer = setTimeout(() => {
        if (!inputRef.current?.files?.length) close();
      }, 300);
    };
    input?.addEventListener('cancel', close);
    window.addEventListener('focus', onFocus);
    return () => {
      clearTimeout(timer);
      input?.removeEventListener('cancel', close);
      window.removeEventListener('focus', onFocus);
    };
  }, [dialog, setDialog]);

  // Turning drops off or moving them to the page mid-drag takes the handlers that would end the drag.
  const drops = !disabled && !noDrag;
  useEffect(() => {
    targets.current = [];
    setDrag(NO_DRAG);
  }, [drops, fullPage, setDrag]);

  const pageDrops = fullPage && drops;
  useEffect(() => {
    if (pageDrops) {
      const pairs = [
        ['dragenter', h.dragEnter],
        ['dragover', h.dragOver],
        ['dragleave', h.dragLeave],
        ['drop', h.drop],
      ] as const;
      for (const [type, fn] of pairs) document.addEventListener(type, fn);
      return () => {
        for (const [type, fn] of pairs) document.removeEventListener(type, fn);
      };
    }
    if (!preventDropOnDocument) return;
    // A file dropped beside the zone would otherwise open in the tab. Drags of text are left alone,
    // and so is text with files dropped on a text field, which takes the text.
    const block = (event: DragEvent) => {
      if (carriesFiles(event.dataTransfer) && !forField(event, event.dataTransfer, rootRef.current)) event.preventDefault();
    };
    document.addEventListener('dragover', block);
    document.addEventListener('drop', block);
    return () => {
      document.removeEventListener('dragover', block);
      document.removeEventListener('drop', block);
    };
  }, [pageDrops, preventDropOnDocument, h]);

  useEffect(() => {
    if (autoFocus && !disabled) rootRef.current?.focus();
  }, [autoFocus, disabled]);

  /* ------------------------------------------------------ prop getters -- */

  const getRootProps = useCallback(
    (props: RootProps = {}) => {
      const { refKey = 'ref', role, onKeyDown, onFocus, onBlur, onClick, onDragEnter, onDragOver, onDragLeave, onDrop, onPaste, ...rest } = props;
      const on = !disabled;
      const keys = on && !noKeyboard;
      const drags = on && !noDrag && !fullPage;
      const resolvedRole = typeof role === 'string' && role !== '' ? role : 'presentation';
      return {
        onKeyDown: compose(onKeyDown, keys ? h.keyDown : undefined),
        onFocus: compose(onFocus, keys ? h.focus : undefined),
        onBlur: compose(onBlur, keys ? h.blur : undefined),
        onClick: compose(onClick, on && !noClick ? h.click : undefined),
        onDragEnter: compose(onDragEnter, drags ? h.dragEnter : undefined),
        onDragOver: compose(onDragOver, drags ? h.dragOver : undefined),
        onDragLeave: compose(onDragLeave, drags ? h.dragLeave : undefined),
        onDrop: compose(onDrop, drags ? h.drop : undefined),
        onPaste: compose(onPaste, on && !noPaste ? h.paste : undefined),
        role: resolvedRole,
        [refKey]: rootRef,
        ...(keys ? { tabIndex: 0 } : {}),
        ...(disabled && resolvedRole !== 'presentation' && resolvedRole !== 'none' ? { 'aria-disabled': true } : {}),
        ...rest,
      } as any;
    },
    [disabled, noKeyboard, noDrag, noClick, noPaste, fullPage, h],
  );

  const accept = inner.accept;
  const getInputProps = useCallback(
    (props: InputProps = {}) => {
      const { refKey = 'ref', onChange, onClick, ...rest } = props;
      return {
        accept,
        multiple,
        type: 'file',
        disabled,
        style: HIDDEN,
        tabIndex: -1,
        onChange: compose(onChange, disabled ? undefined : h.change),
        onClick: compose(onClick, h.inputClick),
        [refKey]: inputRef,
        ...rest,
      } as any;
    },
    [accept, multiple, disabled, h],
  );

  return {
    start,
    uploads,
    upload: uploads.at(-1) ?? null,
    clear,
    accept,
    constraints: inner.constraints,
    blobs,
    isUploading: uploads.some((r) => r.pending),
    progress,
    startIdle,
    getRootProps,
    getInputProps,
    open,
    isDragActive: drag.active,
    isDragAccept: drag.accept,
    isDragReject: drag.reject,
    isFocused: focused && !disabled,
    isFileDialogActive: dialog,
    rootRef,
    inputRef,
  } as DropzoneResult<any>;
}
