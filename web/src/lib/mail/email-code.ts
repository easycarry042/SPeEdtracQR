import { e, layout, type Mailable } from '@/lib/mail/send';

/** The 6-digit code that unlocks the public request form. */
export function emailCodeMail(args: { to: string; code: string; minutes: number }): Mailable {
  return {
    to: args.to,
    subject: `${args.code} is your SPeED TraQR code`,
    html: layout({
      heading: 'Confirm your email address',
      body: `    <p>Enter this code on the request form to continue:</p>
    <div class="stage">${e(args.code)}</div>
    <p>It works for ${args.minutes} minutes. If you did not ask for it, you can ignore this email; nothing will be filed.</p>`,
    }),
  };
}
