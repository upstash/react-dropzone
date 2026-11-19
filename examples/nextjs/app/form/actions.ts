'use server';
import { Bucket } from '@upstash/blob';

export type Saved = { title: string; files: { path: string; url?: string; size: number }[] } | null;

export async function savePost(_prev: Saved, form: FormData): Promise<Saved> {
  const title = String(form.get('title') ?? '');
  // The form carries paths. A real app reads the rows onUploadComplete wrote for this user instead
  // of trusting them; here the server only checks they are this route's and that they exist.
  const paths = form.getAll('path').map(String).filter((path) => path.startsWith('example/files/'));
  const bucket = Bucket.fromEnv();
  const files = await Promise.all(paths.map((path) => bucket.info(path)));
  return { title, files: files.map(({ path, url, size }) => ({ path, url, size })) };
}
