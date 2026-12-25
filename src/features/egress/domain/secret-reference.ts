import { EgressError } from './errors.ts';

/** Pattern for secret names accepted inside `{{secret:...}}` references. */
export const SECRET_NAME_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

const SECRET_MARKER = '{{secret:';
const SECRET_CLOSE = '}}';

type TemplatePart =
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'secret'; readonly name: string };

function invalidReferenceError(): EgressError {
  return new EgressError(
    'SECRET_REF_INVALID',
    'Header value contains a malformed secret reference.',
  );
}

function parseTemplate(template: string): readonly TemplatePart[] {
  if (template.includes('\r') || template.includes('\n')) {
    throw new EgressError(
      'INVALID_HEADER_VALUE',
      'Header value must not contain CR or LF characters.',
    );
  }

  const parts: TemplatePart[] = [];
  let cursor = 0;
  while (cursor < template.length) {
    const start = template.indexOf(SECRET_MARKER, cursor);
    if (start === -1) {
      parts.push({ kind: 'text', value: template.slice(cursor) });
      break;
    }
    if (start > cursor) {
      parts.push({ kind: 'text', value: template.slice(cursor, start) });
    }

    const nameStart = start + SECRET_MARKER.length;
    const close = template.indexOf(SECRET_CLOSE, nameStart);
    if (close === -1) {
      throw invalidReferenceError();
    }

    const name = template.slice(nameStart, close);
    if (!SECRET_NAME_PATTERN.test(name)) {
      throw invalidReferenceError();
    }

    parts.push({ kind: 'secret', name });
    cursor = close + SECRET_CLOSE.length;
  }
  return parts;
}

/** Extracts unique secret names in first-seen order from a header template. */
export function extractSecretReferenceNames(value: string): readonly string[] {
  const parts = parseTemplate(value);
  const names: string[] = [];
  const seen = new Set<string>();

  for (const part of parts) {
    if (part.kind === 'secret' && !seen.has(part.name)) {
      seen.add(part.name);
      names.push(part.name);
    }
  }
  return names;
}

/** Renders a header template with a single pass of secret substitution. */
export function renderHeaderValue(
  value: string,
  secrets: ReadonlyMap<string, string>,
): string {
  const parts = parseTemplate(value);
  let rendered = '';

  for (const part of parts) {
    if (part.kind === 'text') {
      rendered += part.value;
      continue;
    }

    const secret = secrets.get(part.name);
    if (secret === undefined) {
      throw new EgressError(
        'SECRET_UNAVAILABLE',
        'Referenced header secret is unavailable.',
      );
    }
    if (secret.includes('\r') || secret.includes('\n')) {
      throw new EgressError(
        'INVALID_HEADER_VALUE',
        'Resolved header secret must not contain CR or LF characters.',
      );
    }
    rendered += secret;
  }

  if (rendered.includes('{{')) {
    throw new EgressError(
      'SECRET_REF_RESIDUE',
      'Header value contains an unresolved secret marker.',
    );
  }
  return rendered;
}

/** Refuses secret references anywhere outside header templates. */
export function assertNoSecretReferenceOutsideHeaders(value: string): void {
  if (value.toLowerCase().includes(SECRET_MARKER)) {
    throw new EgressError(
      'SECRET_REF_OUTSIDE_HEADERS',
      'Secret references are only allowed in headers.',
    );
  }
}
