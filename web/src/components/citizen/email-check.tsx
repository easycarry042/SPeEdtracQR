'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { confirmEmailCode, requestEmailCode } from '@/app/actions/verify-email';
import { isEmail } from '@/lib/domain/email-address';

type Turnstile = {
  render: (
    element: HTMLElement,
    options: {
      sitekey: string;
      appearance: 'interaction-only';
      callback: (token: string) => void;
      'expired-callback': () => void;
      'error-callback': () => void;
    },
  ) => string;
  reset: (widget: string) => void;
  remove: (widget: string) => void;
};

declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

const TURNSTILE_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const RESEND_SECONDS = 60;

/** Loads Cloudflare's script once, however many times the form mounts. */
function loadTurnstile(): Promise<Turnstile> {
  return new Promise((resolve, reject) => {
    if (window.turnstile) {
      resolve(window.turnstile);
      return;
    }

    let script = document.querySelector<HTMLScriptElement>(`script[src="${TURNSTILE_SRC}"]`);

    if (!script) {
      script = document.createElement('script');
      script.src = TURNSTILE_SRC;
      script.async = true;
      document.head.append(script);
    }

    script.addEventListener('load', () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('missing'))));
    script.addEventListener('error', () => reject(new Error('blocked')));
  });
}

/**
 * Proves the citizen can read mail sent to the address they typed: send a
 * 6-digit code, then enter it. Sits under the form's email field; its buttons
 * never submit the form. With a Turnstile key, sending also needs its check.
 */
export function EmailCheck({
  email,
  verified,
  siteKey,
  onVerified,
}: {
  email: string;
  verified: boolean;
  siteKey: string | null;
  onVerified: (email: string) => void;
}) {
  const [sentTo, setSentTo] = useState<{ email: string; challengeId: string } | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);

  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const token = useRef('');

  useEffect(() => {
    if (!siteKey || verified) {
      return;
    }

    let gone = false;
    let api: Turnstile | null = null;

    loadTurnstile()
      .then((loaded) => {
        if (gone || !box.current) {
          return;
        }

        api = loaded;
        widget.current = loaded.render(box.current, {
          sitekey: siteKey,
          appearance: 'interaction-only',
          callback: (value) => {
            token.current = value;
          },
          'expired-callback': () => {
            token.current = '';
          },
          'error-callback': () => {
            token.current = '';
          },
        });
      })
      .catch(() => setError('The security check could not load. Please turn off any blocker and refresh the page.'));

    return () => {
      gone = true;
      token.current = '';

      if (api && widget.current) {
        api.remove(widget.current);
      }

      widget.current = null;
    };
  }, [siteKey, verified]);

  useEffect(() => {
    if (wait <= 0) {
      return;
    }

    const timer = setTimeout(() => setWait(wait - 1), 1000);

    return () => clearTimeout(timer);
  }, [wait]);

  const send = useCallback(async () => {
    const address = email.trim();

    if (!isEmail(address)) {
      setError('Please enter a valid email address first.');
      return;
    }

    if (siteKey && token.current === '') {
      setError('The security check is still running. Please try again in a moment.');
      return;
    }

    setBusy(true);
    setError(null);

    try {
      const result = await requestEmailCode(address, token.current);

      if (!result.ok) {
        setError(result.message);
      } else if (result.verified) {
        onVerified(address);
      } else {
        setSentTo({ email: address, challengeId: result.challengeId });
        setCode('');
        setWait(RESEND_SECONDS);
      }
    } catch {
      setError('The code could not be sent. Please check your connection and try again.');
    } finally {
      setBusy(false);

      // A token works once.
      if (siteKey && widget.current) {
        token.current = '';
        window.turnstile?.reset(widget.current);
      }
    }
  }, [email, siteKey, onVerified]);

  const verify = useCallback(async () => {
    if (!sentTo || busy) {
      return;
    }

    setBusy(true);
    setError(null);

    try {
      const result = await confirmEmailCode(sentTo.challengeId, code);

      if (result.ok) {
        onVerified(sentTo.email);
        setSentTo(null);
        setCode('');
      } else {
        setError(result.message);
      }
    } catch {
      setError('The code could not be checked. Please check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }, [sentTo, busy, code, onVerified]);

  if (verified) {
    return (
      <p className="mt-2 text-[14px] font-bold text-[#01721a]" role="status">
        ✓ Email verified
      </p>
    );
  }

  // Typing a different address makes the code already sent irrelevant.
  const waiting = sentTo !== null && sentTo.email === email.trim();

  return (
    <div className="mt-3">
      {waiting ? (
        <div className="req-note p-4">
          <label htmlFor="email_code" className="req-label">
            Enter the 6-digit code
          </label>
          <p className="req-note-body mt-1 text-[14px]" role="status">
            We sent it to {sentTo.email}. It works for 10 minutes. Check your spam folder too.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {/* No `name`: the code is checked here and is not part of the request. */}
            <input
              id="email_code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? 'email_code_error' : undefined}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void verify();
                }
              }}
              className="req-field min-w-0 flex-1"
            />
            <button
              type="button"
              className="cz-btn cz-btn-primary"
              disabled={busy || code.length !== 6}
              onClick={() => void verify()}
            >
              {busy ? 'Checking…' : 'Verify'}
            </button>
          </div>
        </div>
      ) : null}

      <button
        type="button"
        className={waiting ? 'mt-2 text-[14px] font-bold text-[#01721a] underline disabled:no-underline disabled:opacity-60' : 'req-chip'}
        disabled={busy || (waiting && wait > 0)}
        onClick={() => void send()}
      >
        {waiting ? (wait > 0 ? `Send a new code in ${wait}s` : 'Send a new code') : busy ? 'Sending…' : 'Send code'}
      </button>

      {siteKey ? <div ref={box} className="mt-2" /> : null}

      {error ? (
        <p id="email_code_error" className="mt-2 text-[14px] font-semibold text-red-700" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
