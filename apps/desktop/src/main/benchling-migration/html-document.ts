import { Buffer } from 'node:buffer';
import { decodeHTML } from 'entities';
import { DOMParser } from 'linkedom';

export type HtmlText = { kind: 'text'; value: string };
export type HtmlElement = {
  kind: 'element';
  tag: string;
  attrs: Record<string, string>;
  children: HtmlNode[];
  svgSource?: string;
};
export type HtmlNode = HtmlText | HtmlElement;

export type HtmlParseLimits = Readonly<{
  maximumHtmlBytes: number;
  maximumNodes: number;
  maximumDepth: number;
  maximumAttributesPerElement: number;
  maximumTotalAttributes: number;
  maximumAttributeValueBytes: number;
  maximumTotalAttributeBytes: number;
  maximumProviderStringBytes: number;
}>;

export type LinkedomAttribute = Readonly<{
  name: string;
  value: string;
}>;

export type LinkedomNode = Readonly<{
  nodeType: number;
  nodeName: string;
  nodeValue?: string | null;
  textContent?: string | null;
  childNodes?: ArrayLike<LinkedomNode>;
}>;

export type LinkedomElement = LinkedomNode &
  Readonly<{
    localName?: string;
    tagName?: string;
    innerHTML: string;
    outerHTML: string;
    attributes: Iterable<LinkedomAttribute>;
    getAttribute(name: string): string | null;
    querySelector(selector: string): LinkedomElement | null;
    querySelectorAll(selector: string): Iterable<LinkedomElement> & ArrayLike<LinkedomElement>;
  }>;

export type LinkedomDocument = Readonly<{
  childNodes: ArrayLike<LinkedomNode>;
  querySelector(selector: string): LinkedomElement | null;
  querySelectorAll(selector: string): Iterable<LinkedomElement> & ArrayLike<LinkedomElement>;
}>;

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'noembed', 'noframes']);

export const DEFAULT_HTML_PARSE_LIMITS: HtmlParseLimits = Object.freeze({
  maximumHtmlBytes: 16 * 1024 * 1024,
  maximumNodes: 256 * 1024,
  maximumDepth: 64,
  maximumAttributesPerElement: 64,
  maximumTotalAttributes: 256 * 1024,
  maximumAttributeValueBytes: 256 * 1024,
  maximumTotalAttributeBytes: 8 * 1024 * 1024,
  maximumProviderStringBytes: 1024 * 1024,
});

export function decodeHtmlEntities(value: string): string {
  return decodeHTML(value);
}

function parseDocument(source: string): LinkedomDocument {
  return new DOMParser().parseFromString(source, 'text/html') as unknown as LinkedomDocument;
}

export function parseLinkedomHtmlDocument(
  source: string,
  maximumHtmlBytes: number = DEFAULT_HTML_PARSE_LIMITS.maximumHtmlBytes
): LinkedomDocument {
  const htmlBytes = Buffer.byteLength(source, 'utf8');
  if (htmlBytes > maximumHtmlBytes) {
    throw new Error('HTML document exceeds the bounded input limit.');
  }
  return parseDocument(source);
}

export function parseBoundedHtml(
  source: string,
  limits: HtmlParseLimits,
  options: Readonly<{
    nonRenderedTags?: ReadonlySet<string>;
    normalizeText?: (value: string) => string;
    normalizeAttribute?: (value: string) => string;
    captureSvgSources?: boolean;
  }> = {}
): HtmlElement {
  const htmlBytes = Buffer.byteLength(source, 'utf8');
  if (htmlBytes === 0 || htmlBytes > limits.maximumHtmlBytes) {
    throw new Error('Notebook HTML exceeds the bounded input limit.');
  }

  const document = parseDocument(source);
  const svgSources =
    options.captureSvgSources && /<svg(?=[\s/>]|$)/iu.test(source)
      ? extractTopLevelSvgSources(source)
      : [];
  let svgSourceIndex = 0;

  const root: HtmlElement = { kind: 'element', tag: 'root', attrs: {}, children: [] };
  const budget = { nodes: 1, attributes: 0, attributeBytes: 0 };
  const nonRenderedTags = options.nonRenderedTags;
  const normalizeText = options.normalizeText ?? ((value: string) => value);
  const normalizeAttribute = options.normalizeAttribute ?? ((value: string) => value);

  type Frame = {
    sourceNodes: ArrayLike<LinkedomNode>;
    index: number;
    target: HtmlElement;
    depth: number;
    insideSvg: boolean;
    pendingText: string;
  };

  const flushPendingText = (frame: Frame): void => {
    if (!frame.pendingText) return;
    const value = normalizeText(frame.pendingText);
    frame.pendingText = '';
    if (!value) return;
    if (Buffer.byteLength(value, 'utf8') > limits.maximumProviderStringBytes) {
      throw new Error('Notebook text node exceeds the bounded string limit.');
    }
    budget.nodes += 1;
    if (budget.nodes > limits.maximumNodes) {
      throw new Error('Notebook HTML exceeds the bounded node-count limit.');
    }
    frame.target.children.push({ kind: 'text', value });
  };

  const stack: Frame[] = [
    {
      sourceNodes: document.childNodes,
      index: 0,
      target: root,
      depth: 0,
      insideSvg: false,
      pendingText: '',
    },
  ];

  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    if (frame.index >= frame.sourceNodes.length) {
      flushPendingText(frame);
      stack.pop();
      continue;
    }

    const domNode = frame.sourceNodes[frame.index++];
    if (domNode.nodeType === TEXT_NODE) {
      if (domNode.nodeValue) frame.pendingText += domNode.nodeValue;
      continue;
    }
    if (domNode.nodeType !== ELEMENT_NODE) continue;

    flushPendingText(frame);
    const domElement = domNode as LinkedomElement;
    const tag = (domElement.localName ?? domElement.tagName ?? domElement.nodeName).toLowerCase();
    if (nonRenderedTags?.has(tag)) continue;

    budget.nodes += 1;
    if (budget.nodes > limits.maximumNodes) {
      throw new Error('Notebook HTML exceeds the bounded node-count limit.');
    }

    const attrs: Record<string, string> = Object.create(null);
    let elementAttributeCount = 0;
    for (const attribute of domElement.attributes) {
      elementAttributeCount += 1;
      budget.attributes += 1;
      if (
        elementAttributeCount > limits.maximumAttributesPerElement ||
        budget.attributes > limits.maximumTotalAttributes
      ) {
        throw new Error('Notebook HTML exceeds the bounded attribute-count limit.');
      }
      const value = normalizeAttribute(attribute.value);
      const valueBytes = Buffer.byteLength(value, 'utf8');
      budget.attributeBytes += valueBytes;
      if (
        valueBytes > limits.maximumAttributeValueBytes ||
        budget.attributeBytes > limits.maximumTotalAttributeBytes
      ) {
        throw new Error('Notebook HTML exceeds the bounded attribute-size limit.');
      }
      attrs[attribute.name.toLowerCase()] = value;
    }

    const nextDepth = frame.depth + 1;
    const childNodes = domElement.childNodes;
    if (childNodes && childNodes.length > 0 && nextDepth > limits.maximumDepth) {
      throw new Error('Notebook HTML exceeds the bounded nesting-depth limit.');
    }

    const element: HtmlElement = {
      kind: 'element',
      tag,
      attrs,
      children: [],
    };
    if (tag === 'svg' && !frame.insideSvg) {
      const captured = svgSources[svgSourceIndex++];
      if (captured !== undefined) element.svgSource = captured;
    }
    frame.target.children.push(element);

    if (childNodes && childNodes.length > 0) {
      stack.push({
        sourceNodes: childNodes,
        index: 0,
        target: element,
        depth: nextDepth,
        insideSvg: frame.insideSvg || tag === 'svg',
        pendingText: '',
      });
    }
  }

  return root;
}

export function extractTopLevelSvgSources(source: string): Array<string | undefined> {
  const results: Array<string | undefined> = [];
  const lower = source.toLowerCase();
  let cursor = 0;
  let svgDepth = 0;
  let svgStart = -1;

  while (cursor < source.length) {
    const open = source.indexOf('<', cursor);
    if (open < 0) break;
    if (source.startsWith('<!--', open)) {
      const commentEnd = source.indexOf('-->', open + 4);
      cursor = commentEnd < 0 ? source.length : commentEnd + 3;
      continue;
    }
    const close = findOpeningOrClosingTagEnd(source, open + 1);
    if (close < 0) break;
    const rawToken = source.slice(open + 1, close).trim();
    cursor = close + 1;
    if (!rawToken || rawToken.startsWith('!') || rawToken.startsWith('?')) continue;

    const isClosing = rawToken.startsWith('/');
    const body = isClosing ? rawToken.slice(1).trim() : rawToken;
    const selfClosing = !isClosing && body.endsWith('/');
    const tagMatch = /^([A-Za-z][A-Za-z0-9:-]*)/u.exec(body);
    if (!tagMatch) continue;
    const tag = tagMatch[1].toLowerCase();

    if (!isClosing && !selfClosing && svgDepth === 0 && RAW_TEXT_TAGS.has(tag)) {
      const rawEnd = findSpecRawTextEnd(lower, tag, cursor);
      cursor = rawEnd < 0 ? source.length : rawEnd;
      continue;
    }

    if (tag !== 'svg') continue;

    if (isClosing) {
      if (svgDepth > 0) {
        svgDepth -= 1;
        if (svgDepth === 0 && svgStart >= 0) {
          results.push(source.slice(svgStart, cursor));
          svgStart = -1;
        }
      }
      continue;
    }

    if (selfClosing) {
      if (svgDepth === 0) results.push(source.slice(open, cursor));
      continue;
    }

    if (svgDepth === 0) svgStart = open;
    svgDepth += 1;
  }

  if (svgDepth > 0) results.push(undefined);
  return results;
}

function findOpeningOrClosingTagEnd(source: string, start: number): number {
  let quote: '"' | "'" | null = null;
  for (let index = start; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'") quote = character;
    else if (character === '>') return index;
  }
  return -1;
}

function findSpecRawTextEnd(lowerSource: string, tag: string, start: number): number {
  const marker = `</${tag}`;
  let cursor = start;
  while (cursor < lowerSource.length) {
    const index = lowerSource.indexOf(marker, cursor);
    if (index < 0) return -1;
    const afterName = index + marker.length;
    const boundary = lowerSource[afterName];
    if (boundary === '>' || boundary === '/' || (boundary !== undefined && /\s/u.test(boundary))) {
      const end = lowerSource.indexOf('>', afterName);
      return end < 0 ? -1 : end + 1;
    }
    cursor = afterName;
  }
  return -1;
}
