'use client';
import { Dropzone } from '@/components/dropzone';
import { useDropzone } from '@/lib/dropzone';

export default function AvatarPage() {
  // Another route of the same handler: one small image. The name is checked against the handler's types.
  const zone = useDropzone('avatar', { multiple: false });
  const avatar = zone.blobs.at(-1);

  return (
    <section className="flex flex-col gap-4">
      <h2 className="font-medium">Avatar</h2>
      <div className="flex items-start gap-5">
        <div className="size-24 shrink-0 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
          {avatar && <img src={avatar.url} alt="Your avatar" className="size-full object-cover" />}
        </div>
        <div className="flex-1">
          <Dropzone zone={zone} label="Drop an image, or click to choose" compact />
        </div>
      </div>
    </section>
  );
}
