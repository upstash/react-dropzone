import type { UploadRoute } from '@upstash/blob';
import { BlobError, useUpload, type AnyUploadRoute, type FailedUpload, type RoutePath, type UploadRecord, type UploadStart, type UseUploadOptions } from '@upstash/blob/react';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type CSSProperties } from 'react';
import { carriesFiles, draggedTypes, readTransfer, typeAllowed, withoutJunk } from './files.ts';
import type { DropzoneBehavior, DropzoneResult, DropzoneUpload, IdleUpload, InputProps, OptionsArgs, RootProps, Validator } from './types.ts';

type AnyRecord = UploadRecord<unknown> | IdleUpload;
type Options = UseUploadOptions<any> & DropzoneBehavior<any> & { input?: unknown };
type LocalRecord = FailedUpload | IdleUpload | (Omit<IdleUpload, 'status'> & { status: 'canceled' });
/** One row of `uploads`, in drop order: a record held here, or the id of one in useUpload's list. */
type Slot = { id: string; local?: LocalRecord };
type Drag = { active: boolean; accept: boolean; reject: boolean };

const NO_DRAG: Drag = { active: false, accept: false, reject: false };
const SETTLED = new Set(['error', 'canceled']);

// In flow and focusable, so a `required` input still takes part in form validation, but invisible
// and zero-sized. display:none would make it unfocusable.
const HIDDEN: CSSProperties = { border: 0, display: 'block', height: 0, margin: 0, maxWidth: 0, opacity: 0, overflow: 'hidden', padding: 0, width: 0 };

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
  return record;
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

async function validate(validator: Validator | undefined, file: File): Promise<BlobError | undefined> {
  if (!validator) return undefined;
  let result: Awaited<ReturnType<Validator>>;
  try {
    result = await validator(file);
  } catch (e) {
    return BlobError.is(e) ? e : new BlobError('invalid_input', { message: e instanceof Error ? e.message : String(e), cause: e });
  }
  if (result === null || result === undefined || result === true) return undefined;
  if (BlobError.is(result)) return result;
  if (result === false) return new BlobError('invalid_input', { message: `${file.name} was not accepted` });
  if (typeof result === 'string') return new BlobError('invalid_input', { message: result });
  const list = Array.isArray(result) ? result : [result];
  if (list.length === 0) return undefined;
  return new BlobError('invalid_input', { message: list.map((e) => e.message).join('; '), cause: result });
}

function typeRefusal(file: File, contentTypes: readonly string[] | undefined): BlobError | undefined {
  if (typeAllowed(file.type, contentTypes) !== false) return undefined;
  return new BlobError('content_type_not_allowed', {
    message: file.type ? `${file.type} is not allowed` : `${file.name} has no content type`,
    hint: `allowed: ${contentTypes!.join(', ')}`,
  });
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

  const inner = useUpload(route, options);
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
    const add = (record: AnyRecord) => {
      seen.add(record.id);
      const file = record.file;
      if (!file.type.startsWith('image/') || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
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

  const doneKey = uploads.map((r) => (r.status === 'done' ? r.id : '')).join(',');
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
  const openBatch = () => {
    if (!latest.current.some((r) => r.pending)) batch.current = new Set();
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

  const send = (file: File): UploadRecord<unknown> | LocalRecord | null => {
    const input = opts.current.input;
    let value: unknown;
    try {
      value = typeof input === 'function' ? (input as (file: File) => unknown)(file) : input;
    } catch (e) {
      return localRecord(file, 'error', BlobError.is(e) ? e : new BlobError('invalid_input', { message: e instanceof Error ? e.message : String(e), cause: e }));
    }
    const record = innerRef.current.start({ file, input: value } as never) as UploadRecord<unknown> | null;
    if (record) batch.current.add(record.id);
    return record;
  };

  const cancelIdle = (id: string): boolean => {
    const i = slots.current.findIndex((s) => s.id === id && s.local?.status === 'idle');
    if (i < 0) return false;
    const next = [...slots.current];
    next[i] = { id, local: localRecord(slots.current[i]!.local!.file, 'canceled', undefined, no, id) };
    setSlots(next);
    return true;
  };

  const remaining = (o: Options): number => {
    const perDrop = o.multiple === false ? 1 : Infinity;
    if (!o.maxFiles || o.maxFiles < 1) return perDrop;
    const status = new Map(innerRef.current.uploads.map((r) => [r.id, r.status]));
    let live = 0;
    for (const slot of slots.current) {
      const s = slot.local?.status ?? status.get(slot.id);
      if (!s || !SETTLED.has(s)) live++;
    }
    return Math.max(0, Math.min(perDrop, o.maxFiles - live));
  };

  /** Every file of a drop, pick or paste lands in the list: refused, held, or uploading. */
  const take = async (files: File[], event: any): Promise<void> => {
    if (files.length === 0) return;
    const o = opts.current;
    const contentTypes = innerRef.current.constraints?.contentTypes;
    const checks = await Promise.all(files.map(async (file) => typeRefusal(file, contentTypes) ?? (await validate(o.validator, file))));
    if (!mounted.current) return;
    let room = remaining(o);
    openBatch();
    const added: Slot[] = [];
    const accepted: File[] = [];
    const refused: FailedUpload[] = [];
    files.forEach((file, i) => {
      let error = checks[i];
      if (!error && room <= 0) {
        error = new BlobError('invalid_input', { message: o.multiple === false ? 'one file at a time' : `too many files, at most ${o.maxFiles}` });
      }
      let record: UploadRecord<unknown> | LocalRecord | null;
      if (error) record = localRecord(file, 'error', error);
      else if (o.autoUpload === false) {
        const id = `d${++counter}`;
        record = localRecord(file, 'idle', undefined, () => cancelIdle(id), id);
      } else record = send(file);
      if (!record) return;
      if (record.status !== 'error') room--;
      // Local refusals are ours to report; useUpload reports the ones it makes (too_large) itself.
      added.push(slotOf(record));
      if (record.status === 'error') refused.push(record);
      else accepted.push(file);
    });
    setSlots([...slots.current, ...added]);
    o.onDrop?.(accepted, refused, event);
    for (const slot of added) if (slot.local?.status === 'error') o.onError?.(slot.local);
  };

  const startIdle = useCallback((id?: string) => {
    openBatch();
    let changed = false;
    const failed: FailedUpload[] = [];
    const next = slots.current.map((slot) => {
      if (slot.local?.status !== 'idle' || (id !== undefined && slot.id !== id)) return slot;
      const record = send(slot.local.file);
      if (!record) return slot;
      changed = true;
      if (LOCAL.has(record) && record.status === 'error') failed.push(record);
      return slotOf(record);
    });
    if (changed) setSlots(next);
    for (const record of failed) opts.current.onError?.(record);
  }, []);

  const start = useCallback(((args: any) => {
    openBatch();
    const out = innerRef.current.start(args);
    const records = (Array.isArray(out) ? out : out ? [out] : []) as UploadRecord<unknown>[];
    for (const r of records) batch.current.add(r.id);
    setSlots([...slots.current, ...records.map((r) => ({ id: r.id }))]);
    return out;
  }) as UploadStart<unknown, unknown>, []);

  const clear = useCallback((id?: string) => {
    if (id === undefined) {
      innerRef.current.clear();
      setSlots([]);
      return;
    }
    if (!slots.current.some((s) => s.id === id && s.local)) innerRef.current.clear(id);
    setSlots(slots.current.filter((s) => s.id !== id));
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
    if (wrongType || types.length > remaining(o)) return { active: true, accept: false, reject: true };
    // A validator can only refuse on drop, when the files have names and sizes.
    return { active: true, accept: !o.validator, reject: false };
  };

  const spill = (event: any) => {
    if (opts.current.noDragEventsBubbling) event.stopPropagation();
  };

  const h = useRef({
    dragEnter(event: any) {
      event.preventDefault();
      spill(event);
      // The page under an open file picker does not take drops.
      if (dialogRef.current) return;
      targets.current = [...targets.current, event.target];
      if (!carriesFiles(event.dataTransfer)) return;
      setDrag(verdict(event.dataTransfer));
      opts.current.onDragEnter?.(event);
    },
    dragOver(event: any) {
      event.preventDefault();
      spill(event);
      if (dialogRef.current || !carriesFiles(event.dataTransfer)) return;
      try {
        event.dataTransfer.dropEffect = 'copy';
      } catch {
        // Read-only in some browsers.
      }
      opts.current.onDragOver?.(event);
    },
    dragLeave(event: any) {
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
      if (carriesFiles(event.dataTransfer)) opts.current.onDragLeave?.(event);
    },
    drop(event: any) {
      event.preventDefault();
      spill(event);
      targets.current = [];
      setDrag(NO_DRAG);
      if (dialogRef.current || !carriesFiles(event.dataTransfer)) return;
      readTransfer(event.dataTransfer).then(
        (files) => take(files, event),
        (e) => console.error('[upstash-dropzone] could not read the dropped files', e),
      );
    },
    paste(event: any) {
      // Text pastes are left alone, so a child input keeps working.
      if (!carriesFiles(event.clipboardData)) return;
      event.preventDefault();
      spill(event);
      readTransfer(event.clipboardData).then(
        (files) => take(files, event),
        (e) => console.error('[upstash-dropzone] could not read the pasted files', e),
      );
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
    setDialog(true);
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

  const pageDrops = fullPage && !disabled && !noDrag;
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
    // A file dropped beside the zone would otherwise open in the tab. Drags of text are left alone.
    const block = (event: DragEvent) => {
      if (carriesFiles(event.dataTransfer)) event.preventDefault();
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
