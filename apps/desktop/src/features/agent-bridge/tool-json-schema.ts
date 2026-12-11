import { asSchema, zodSchema } from 'ai';
import type { z } from 'zod';
import { normalizeToolSchema, portableToolSchemaObject } from '../../shared/tool-json-schema';
export { portableToolSchemaObject } from '../../shared/tool-json-schema';
import type { RendererToolDefinition } from './renderer-tools';
import { rendererToolSdkInputSchema } from './catalog/types';

export function rendererInputSchema(definition: RendererToolDefinition): Record<string, unknown> {
  const schema = portableToolSchemaObject(
    asSchema(rendererToolSdkInputSchema(definition)).jsonSchema as Record<string, unknown>
  );
  const requirement = definition.transportInputRequirement;
  if (!requirement) return schema;
  return {
    ...schema,
    [requirement.kind === 'exactly-one' ? 'oneOf' : 'anyOf']: requirement.fields.map((field) => ({
      required: [field],
    })),
  };
}

export function portableToolSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  return portableToolSchemaObject(
    zodSchema(schema, { useReferences: true }).jsonSchema as Record<string, unknown>
  );
}

export function wrapRendererOutputSchema(schema: Record<string, unknown>): Record<string, unknown> {
  return {
    type: 'object',
    properties: { ok: { const: true }, result: normalizeToolSchema(schema, '#/properties/result') },
    required: ['ok', 'result'],
    additionalProperties: true,
  };
}
