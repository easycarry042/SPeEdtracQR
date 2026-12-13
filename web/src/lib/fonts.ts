import { Geist, Geist_Mono, Nunito, Zain } from 'next/font/google';

/**
 * Faces used to live on fonts.googleapis.com (and jsDelivr for Sienna). Next
 * downloads them at build time and serves them from `/_next/static`, so the
 * pages never open a cross-origin stylesheet or font file.
 */
const nunito = Nunito({
  subsets: ['latin'],
  variable: '--font-nunito',
  display: 'swap',
});

const zain = Zain({
  subsets: ['latin'],
  weight: ['300', '400', '700', '800', '900'],
  variable: '--font-zain',
  display: 'swap',
});

const geist = Geist({
  subsets: ['latin'],
  variable: '--font-geist',
  display: 'swap',
});

const geistMono = Geist_Mono({
  subsets: ['latin'],
  variable: '--font-geist-mono',
  display: 'swap',
});

/** Put on `<html>` so `var(--font-*)` in CSS/Tailwind resolve to these files. */
export const fontVariables = [nunito.variable, zain.variable, geist.variable, geistMono.variable].join(' ');

/** Body copy: Nunito as the element's own family, not only a CSS variable. */
export const bodyFontClass = nunito.className;
