import { readNotebookElementAttribute } from './notebook-element-attributes';
import { Mention } from '@tiptap/extension-mention';
import { mergeAttributes, type Attribute } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { notebookReferenceClipboardPlugin } from './notebook-reference-clipboard';

function optionalTextAttribute(key: string, htmlName: string): Attribute {
  return {
    default: null,
    parseHTML: (element) => readNotebookElementAttribute(element, htmlName),
    renderHTML: (attributes) => (attributes[key] ? { [htmlName]: attributes[key] } : {}),
  };
}

export const NotebookMentionNode = Mention.extend({
  addProseMirrorPlugins() {
    return [...(this.parent?.() ?? []), notebookReferenceClipboardPlugin()];
  },
  addAttributes() {
    return {
      occurrenceId: optionalTextAttribute('occurrenceId', 'data-occurrence-id'),
      representationId: optionalTextAttribute('representationId', 'data-representation-id'),
      versionId: optionalTextAttribute('versionId', 'data-version-id'),
      resourceReference: {
        default: null,
        parseHTML: (element) => {
          const value = readNotebookElementAttribute(element, 'data-resource-reference');
          if (!value) return null;
          try {
            return JSON.parse(value);
          } catch {
            return null;
          }
        },
        renderHTML: (attributes) =>
          attributes.resourceReference
            ? { 'data-resource-reference': JSON.stringify(attributes.resourceReference) }
            : {},
      },
      referenceUri: optionalTextAttribute('referenceUri', 'data-reference-uri'),
      id: optionalTextAttribute('id', 'data-id'),
      label: optionalTextAttribute('label', 'data-label'),
      entityType: {
        default: 'page',
        parseHTML: (element) => readNotebookElementAttribute(element, 'data-entity-type'),
        renderHTML: (attributes) => {
          return { 'data-entity-type': attributes.entityType };
        },
      },
      entityId: optionalTextAttribute('entityId', 'data-entity-id'),
      path: optionalTextAttribute('path', 'data-path'),
      contentHash: optionalTextAttribute('contentHash', 'data-content-hash'),
      objectUuid: optionalTextAttribute('objectUuid', 'data-object-uuid'),
      registryKind: optionalTextAttribute('registryKind', 'data-registry-kind'),
      projectId: optionalTextAttribute('projectId', 'data-project-id'),
    };
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      'span',
      mergeAttributes({ 'data-type': this.name }, this.options.HTMLAttributes, HTMLAttributes),
      node.attrs.label ?? '',
    ];
  },
  renderText({ node }: { node: ProseMirrorNode }) {
    return node.attrs.label ?? '';
  },
});
