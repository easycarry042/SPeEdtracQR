import { describe, expect, it } from 'vitest';
import { CONTENT_SECURITY_POLICY, securityHeaders } from '@/lib/security-headers';

function header(name: string): string | undefined {
  return securityHeaders.find((entry) => entry.key === name)?.value;
}

describe('security headers', () => {
  it('declares a Content-Security-Policy that stays on this origin for scripts, styles, and fonts', () => {
    expect(header('Content-Security-Policy')).toBe(CONTENT_SECURITY_POLICY);
    expect(CONTENT_SECURITY_POLICY).toContain("default-src 'self'");
    expect(CONTENT_SECURITY_POLICY).toContain("object-src 'none'");
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/cdn\.jsdelivr|fonts\.googleapis|fonts\.gstatic/);
    expect(CONTENT_SECURITY_POLICY.split(/;\s*/)).not.toContain('*');
  });

  it('does not advertise a cross-origin resource policy that other sites can use', () => {
    expect(header('Access-Control-Allow-Origin')).toBeUndefined();
    expect(header('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(header('Cross-Origin-Opener-Policy')).toBe('same-origin');
  });
});
