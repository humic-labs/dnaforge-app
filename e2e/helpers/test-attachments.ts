export function jsonAttachment(value: unknown, space?: number) {
  return { body: JSON.stringify(value, null, space), contentType: 'application/json' };
}

export function pngAttachment(body: Buffer | string) {
  return { body, contentType: 'image/png' };
}
