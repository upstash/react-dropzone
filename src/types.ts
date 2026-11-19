import type { AnyUploadRoute, DoneRecordOf, FailedUpload, RecordOf, RouteInput, UploadRecordBase, UseUploadOptions, UseUploadResult } from '@upstash/blob/react';
import type { ClipboardEvent as ReactClipboardEvent, DragEvent as ReactDragEvent, HTMLAttributes, InputHTMLAttributes, RefObject, SyntheticEvent } from 'react';

/** A file dropped while `autoUpload` is false: listed, sent by `startIdle()`, removed by `cancel()`. */
export type IdleUpload = UploadRecordBase & { status: 'idle'; blob?: undefined; error?: undefined };

/** One entry of `uploads`: an upload record, a refused file (`status: 'error'`), or a held file. */
export type DropzoneUpload<R> = (RecordOf<R> | IdleUpload) & {
  /** An object URL of the file, for non-empty image files only. Revoked when the record is cleared or the hook unmounts. */
  preview?: string;
};

/** A stored blob: `blob.data` is what the route's onUploadComplete returned. */
export type DroppedBlob<R> = DoneRecordOf<R>['blob'];

/**
 * `null`, `undefined`, `true` or `[]` accepts the file. `false`, a message, or `{ code, message }` (or a
 * list of them) refuses it with `invalid_input`; the list is then the error's `cause`, so
 * `error.cause[0].code` is the validator's own code.
 */
export type ValidatorResult = null | undefined | boolean | string | { message: string; code?: string } | readonly { message: string; code?: string }[];
export type Validator = (file: File) => ValidatorResult | Promise<ValidatorResult>;

export type DragEventLike = ReactDragEvent<HTMLElement> | DragEvent;
export type DropEvent = DragEventLike | ReactClipboardEvent<HTMLElement> | ClipboardEvent | SyntheticEvent | Event;

/** The route's input, or a function of the file returning it. Required exactly when the route's schema is. */
export type InputOption<R> = [RouteInput<R>] extends [undefined]
  ? { input?: undefined }
  : { input: RouteInput<R> | ((file: File) => RouteInput<R>) };

export interface DropzoneBehavior<R> {
  /** Upload as soon as a file is dropped. When false, files wait as `status: 'idle'` until `startIdle()`. Default true. */
  autoUpload?: boolean;
  /** The whole window is the drop target; the root element stays the click and keyboard target. */
  fullPage?: boolean;
  /** The stored blobs, in order, whenever the set of finished uploads changes. */
  onChange?: (blobs: DroppedBlob<R>[]) => void;
  disabled?: boolean;
  /** Accept more than one file per drop or pick. Default true. */
  multiple?: boolean;
  /** Most files the list holds at once, failed and canceled ones not counted. 0 is no limit. */
  maxFiles?: number;
  noClick?: boolean;
  noKeyboard?: boolean;
  noDrag?: boolean;
  noDragEventsBubbling?: boolean;
  /** Stop a file dropped outside the dropzone from opening in the tab. Default true. */
  preventDropOnDocument?: boolean;
  autoFocus?: boolean;
  noPaste?: boolean;
  /** Runs per file before anything is sent. May be async. */
  validator?: Validator;
  onDragEnter?: (event: DragEventLike) => void;
  onDragOver?: (event: DragEventLike) => void;
  onDragLeave?: (event: DragEventLike) => void;
  /** Every drop, pick or paste: the files that will upload and the ones refused, already in `uploads`. */
  onDrop?: (accepted: File[], refused: FailedUpload[], event: DropEvent) => void;
}

export type DropzoneOptions<R> = UseUploadOptions<R> & DropzoneBehavior<R> & InputOption<R>;

/** The options argument: required exactly when the route requires an input. */
export type OptionsArgs<R> = [RouteInput<R>] extends [undefined] ? [options?: DropzoneOptions<R>] : [options: DropzoneOptions<R>];

export interface RootProps extends HTMLAttributes<HTMLElement> {
  refKey?: string;
  [key: string]: any;
}

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  refKey?: string;
}

export interface DropzoneState {
  isDragActive: boolean;
  isDragAccept: boolean;
  isDragReject: boolean;
  isFocused: boolean;
  isFileDialogActive: boolean;
}

export interface DropzoneResult<R> extends Omit<UseUploadResult<R>, 'uploads' | 'upload'>, DropzoneState {
  /** Every dropped file in drop order, refused and held ones included. */
  uploads: DropzoneUpload<R>[];
  /** The newest entry of `uploads`. */
  upload: DropzoneUpload<R> | null;
  /** The stored blobs of the finished uploads, in order. */
  blobs: DroppedBlob<R>[];
  /** Some upload is queued, uploading, finishing or paused. */
  isUploading: boolean;
  /** 0 to 100 across the uploads started since the list was last idle. */
  progress: number;
  /** Sends the held (`idle`) upload with this id, or every held one. */
  startIdle(id?: string): void;
  getRootProps<T extends RootProps>(props?: T): T & Record<string, any>;
  getInputProps<T extends InputProps>(props?: T): T & Record<string, any>;
  /** Opens the file picker. */
  open(): void;
  rootRef: RefObject<HTMLElement | null>;
  inputRef: RefObject<HTMLInputElement | null>;
}

export type { AnyUploadRoute };
