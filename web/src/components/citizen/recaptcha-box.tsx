'use client';

import { useEffect, useRef, useState } from 'react';

type Grecaptcha = {
  ready: (callback: () => void) => void;
  render: (
    element: HTMLElement,
    options: {
      sitekey: string;
      size: 'normal' | 'compact';
      callback: (token: string) => void;
      'expired-callback': () => void;
      'error-callback': () => void;
    },
  ) => number;
  reset: (widget: number) => void;
};

declare global {
  interface Window {
    grecaptcha?: Grecaptcha;
  }
}

const SRC = 'https://www.google.com/recaptcha/api.js?render=explicit';
/** The normal box is 304px wide; anything narrower gets Google's compact one. */
const NORMAL_WIDTH = 304;

/** Loads Google's script once, however many times the form mounts. */
function load(): Promise<Grecaptcha> {
  return new Promise((resolve, reject) => {
    const whenReady = (): void => {
      const api = window.grecaptcha;

      if (api) {
        api.ready(() => resolve(api));
      } else {
        reject(new Error('missing'));
      }
    };

    if (window.grecaptcha) {
      whenReady();
      return;
    }

    let script = document.querySelector<HTMLScriptElement>(`script[src="${SRC}"]`);

    if (!script) {
      script = document.createElement('script');
      script.src = SRC;
      script.async = true;
      document.head.append(script);
    }

    const element = script;
    element.addEventListener('load', whenReady);
    element.addEventListener('error', () => {
      element.remove(); // so the next mount tries again
      reject(new Error('blocked'));
    });
  });
}

/**
 * Google's "I'm not a robot" box. `onToken` gets the proof when it is ticked and
 * '' when that proof runs out (after two minutes). A proof works once, so a new
 * `attempt` number clears the tick.
 */
export function RecaptchaBox({
  siteKey,
  attempt,
  onToken,
}: {
  siteKey: string | null;
  attempt: number;
  onToken: (token: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<number | null>(null);
  const [problem, setProblem] = useState<string | null>(
    siteKey === null ? 'Online filing is not available right now. Please file at the City Hall counter.' : null,
  );

  useEffect(() => {
    const host = box.current;

    if (siteKey === null || !host) {
      return;
    }

    let gone = false;
    // Google refuses to draw twice in one element, so each mount gets its own.
    const slot = document.createElement('div');
    host.append(slot);

    load()
      .then((api) => {
        if (gone) {
          return;
        }

        widget.current = api.render(slot, {
          sitekey: siteKey,
          size: host.clientWidth < NORMAL_WIDTH ? 'compact' : 'normal',
          callback: (token) => {
            setProblem(null);
            onToken(token);
          },
          'expired-callback': () => onToken(''),
          'error-callback': () => {
            onToken('');
            setProblem('The security check lost its connection. Please check your internet and try again.');
          },
        });
      })
      .catch(() => {
        if (!gone) {
          setProblem('The security check could not load. Please turn off any blocker and refresh the page.');
        }
      });

    return () => {
      gone = true;
      widget.current = null;
      slot.remove();
    };
  }, [siteKey, onToken]);

  useEffect(() => {
    if (attempt > 0 && widget.current !== null) {
      window.grecaptcha?.reset(widget.current);
    }
  }, [attempt]);

  return (
    <>
      <div ref={box} />
      {problem ? (
        <p className="text-sm font-semibold text-red-700" role="alert">
          {problem}
        </p>
      ) : null}
    </>
  );
}
