import { z } from 'zod';

const index = z.number().int().min(0);
export const tableWindow = {
  rowOffset: index.default(0),
  rowLimit: z.number().int().min(1).max(50).default(20),
  columnOffset: index.default(0),
  columnLimit: z.number().int().min(1).max(50).default(20),
};

export const fileDocumentInspectSchema = z
  .object({
    kind: z.literal('inspect'),
    offset: index.default(0),
    limit: z.number().int().min(1).max(20000).default(2000),
    ...tableWindow,
  })
  .strict();

export function defaultFileInspectOperation() {
  return fileDocumentInspectSchema.parse({ kind: 'inspect' });
}
