import type { AnyUploadRoute, FailedAnyUpload, RouteAt, RouteKey, SoleRoute, UploadDefaults } from '@upstash/blob/react';
import type { DropzoneResult, OptionsArgs } from './types.ts';
import { useDropzone } from './use-dropzone.ts';

/** `useDropzone` bound to the route names and data of an upload handler type. */
export interface BoundUseDropzone<T> {
  (...args: [SoleRoute<T>] extends [never] ? [route: never] : OptionsArgs<SoleRoute<T>>): DropzoneResult<SoleRoute<T>>;
  <K extends RouteKey<T>>(route: K, ...options: OptionsArgs<RouteAt<T, K>>): DropzoneResult<RouteAt<T, K>>;
  <R extends AnyUploadRoute = never>(route: [R] extends [never] ? never : string, ...options: OptionsArgs<NoInfer<R>>): DropzoneResult<R>;
}

export interface DropzoneHooks<T> {
  useDropzone: BoundUseDropzone<T>;
}

export interface UnboundDropzoneHooks {
  useDropzone: typeof useDropzone;
}

/**
 * Defaults for every dropzone and, given `typeof uploads`, a `useDropzone` typed by the handler:
 * no argument for a handler without `routes`, a route name for one with them.
 */
export function dropzoneHooks<T = never>(defaults?: UploadDefaults): [T] extends [never] ? UnboundDropzoneHooks : DropzoneHooks<T>;
export function dropzoneHooks(defaults: UploadDefaults = {}): any {
  // The same merge as uploadHooks: call-site options win, and the default onError runs first.
  const merge = (options: any) => ({
    ...options,
    endpoint: options?.endpoint ?? defaults.endpoint,
    headers: options?.headers ?? defaults.headers,
    concurrency: options?.concurrency ?? defaults.concurrency,
    onError: defaults.onError
      ? (upload: FailedAnyUpload) => {
          try {
            defaults.onError!(upload);
          } catch (e) {
            console.error('[upstash-dropzone] dropzoneHooks onError threw', e);
          }
          options?.onError?.(upload);
        }
      : options?.onError,
  });

  const bound = (routeOrOptions?: any, maybeOptions?: any): any =>
    typeof routeOrOptions === 'string' ? (useDropzone as any)(routeOrOptions, merge(maybeOptions)) : (useDropzone as any)('', merge(routeOrOptions));

  return { useDropzone: bound };
}
