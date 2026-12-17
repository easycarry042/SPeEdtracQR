import { absoluteUrl, e, layout, type Mailable } from '@/lib/mail/send';
import { routes } from '@/lib/routes';

/** Tells the citizen a request held for checking was not taken in. Names no staff. */
export function requestNotAcceptedMail(args: {
  to: string;
  trackingNumber: string;
  citizenName: string | null;
  documentType: string | null;
}): Mailable {
  return {
    to: args.to,
    subject: `Your request was not accepted — ${args.trackingNumber}`,
    html: layout({
      heading: 'Your request was not accepted',
      tone: 'warn',
      body: `    <p>Hello ${e(args.citizenName ?? 'there')},</p>
    <p>The office checked your request${args.documentType ? ` for <strong>${e(args.documentType)}</strong>` : ''} (${e(args.trackingNumber)}) and did not take it in, because it appeared to repeat a request you already filed.</p>
    <p>Your earlier request is not affected. If this one was different, please file it again and say what is different in the description, or visit the office.</p>`,
      cta: { label: 'File a request', url: absoluteUrl(routes.publicRequestCreate()) },
    }),
  };
}
