'use client';
import { dropzoneHooks } from '@upstash/react-dropzone';
import type { uploads } from './uploads';

export const { useDropzone } = dropzoneHooks<typeof uploads>();
