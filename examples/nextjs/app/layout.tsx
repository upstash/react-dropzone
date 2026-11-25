import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import { Nav } from '@/components/nav';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });

export const metadata: Metadata = {
  title: '@upstash/react-dropzone example',
  description: 'Drag and drop uploads to Upstash Blob',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <body className="min-h-dvh bg-zinc-100 font-sans text-zinc-900 antialiased dark:bg-zinc-950 dark:text-zinc-100">
        <div className="mx-auto flex max-w-2xl flex-col gap-8 px-5 py-10">
          <header className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h1 className="text-lg font-semibold tracking-tight">@upstash/react-dropzone</h1>
              <p className="text-sm text-zinc-500">Files go straight from the browser to Upstash Blob.</p>
            </div>
            <Nav />
          </header>
          <main>{children}</main>
        </div>
      </body>
    </html>
  );
}
