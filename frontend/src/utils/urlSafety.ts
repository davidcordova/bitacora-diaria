const SAFE_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);
const SAFE_TI_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'rdp:', 'ssh:']);
const SAFE_RESOURCE_PROTOCOLS = new Set(['http:', 'https:', 'blob:']);
const DANGEROUS_SCHEME_RE = /^(?:javascript|data|vbscript|file):/i;

export function escapeHtml(raw?: string | null): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function isSafeResourceUrl(raw?: string | null): boolean {
  const val = (raw ?? '').trim();
  if (!val || DANGEROUS_SCHEME_RE.test(val)) return false;
  if (val.startsWith('/') && !val.startsWith('//')) return true;
  try {
    const parsed = new URL(val);
    return SAFE_RESOURCE_PROTOCOLS.has(parsed.protocol.toLowerCase());
  } catch {
    return false;
  }
}

export function toSafeExternalUrl(
  raw?: string | null,
  opts?: { allowTiProtocols?: boolean },
): string | null {
  const val = (raw ?? '').trim();
  if (!val || DANGEROUS_SCHEME_RE.test(val)) return null;
  if (val.startsWith('/') && !val.startsWith('//')) return val;

  const allowed = opts?.allowTiProtocols ? SAFE_TI_PROTOCOLS : SAFE_EXTERNAL_PROTOCOLS;
  const hasScheme = /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(val);
  const candidate = hasScheme ? val : (val.includes('.') || val.startsWith('localhost') ? `https://${val}` : '');
  if (!candidate) return null;

  try {
    const parsed = new URL(candidate);
    if (!allowed.has(parsed.protocol.toLowerCase())) return null;
    return parsed.href;
  } catch {
    return null;
  }
}
