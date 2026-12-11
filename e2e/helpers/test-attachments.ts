import type { TestInfo } from '@playwright/test';

export function jsonAttachment(value: unknown, space?: number) {
  return { body: JSON.stringify(value, null, space), contentType: 'application/json' };
}

export function pngAttachment(body: Buffer | string) {
  return { body, contentType: 'image/png' };
}

export function attachJson(info: Pick<TestInfo, 'attach'>, name: string, value: unknown, space?: number) {
  const attachment = jsonAttachment(value, space);
  return info.attach(name, { ...attachment, body: Buffer.from(attachment.body) });
}
