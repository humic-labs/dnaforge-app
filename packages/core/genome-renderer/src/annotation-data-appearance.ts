export const ANNOTATION_DATA_APPEARANCE_V1 = 'annotation-data-appearance.v1' as const;

export interface SourceAnnotationAliasesV1 {
  readonly featureIndex: number;
  readonly aliases: readonly string[];
}

export interface AnnotationDataAppearanceV1 {
  readonly contract: typeof ANNOTATION_DATA_APPEARANCE_V1;
  readonly colors: readonly (readonly [string, number])[];
  readonly missingColor?: number;
  readonly themeMode: 'light' | 'dark';
  readonly fingerprint: string;
}

export interface AnnotationDataColorsV1 {
  readonly colors: ReadonlyMap<string, number>;
  readonly missingColor?: number;
  readonly sourceBindings?: readonly SourceAnnotationAliasBindingV1[];
}

export interface SourceAnnotationAliasBindingV1 {
  readonly payloadSha256: string;
  readonly contractSha256: string;
  readonly aliases: readonly SourceAnnotationAliasesV1[];
}

export function annotationAliasesForSceneV1(
  scene: {
    readonly sourceAnnotationAliases?: readonly SourceAnnotationAliasesV1[];
    readonly sourceAnnotationIdentity?: {
      readonly payloadSha256: string;
      readonly contractSha256: string;
    };
  },
  appearance?: AnnotationDataColorsV1
): readonly SourceAnnotationAliasesV1[] | undefined {
  if (scene.sourceAnnotationAliases) return scene.sourceAnnotationAliases;
  const identity = scene.sourceAnnotationIdentity;
  return (
    identity &&
    appearance?.sourceBindings?.find(
      (binding) =>
        binding.payloadSha256 === identity.payloadSha256 &&
        binding.contractSha256 === identity.contractSha256
    )?.aliases
  );
}

function isInvalidAliasString(alias: unknown): boolean {
  if (typeof alias !== 'string' || alias.length === 0) return true;
  for (let i = 0; i < alias.length; i += 1) {
    const code = alias.charCodeAt(i);
    if (code === 0 || code === 10 || code === 13) return true;
  }
  return false;
}

function aliasesHaveDuplicates(aliases: readonly string[], scratch: Set<string>): boolean {
  const len = aliases.length;
  if (len <= 1) return false;
  if (len <= 8) {
    for (let i = 0; i < len - 1; i += 1) {
      const target = aliases[i];
      for (let j = i + 1; j < len; j += 1) {
        if (aliases[j] === target) return true;
      }
    }
    return false;
  }
  scratch.clear();
  for (let i = 0; i < len; i += 1) {
    const value = aliases[i]!;
    if (scratch.has(value)) return true;
    scratch.add(value);
  }
  return false;
}

function validateAliasEntry(
  entry: SourceAnnotationAliasesV1 | undefined,
  featureCount: number,
  denseSeen: Uint8Array | null,
  sparseSeen: Set<number> | null,
  scratch: Set<string>
): void {
  if (!entry) throw new Error('Source annotation aliases do not fit the compiled scene.');
  const featureIndex = entry.featureIndex;
  if (!Number.isSafeInteger(featureIndex) || featureIndex < 0 || featureIndex >= featureCount) {
    throw new Error('Source annotation aliases do not fit the compiled scene.');
  }
  if (denseSeen) {
    if (denseSeen[featureIndex] !== 0) {
      throw new Error('Source annotation aliases do not fit the compiled scene.');
    }
    denseSeen[featureIndex] = 1;
  } else {
    if (sparseSeen!.has(featureIndex)) {
      throw new Error('Source annotation aliases do not fit the compiled scene.');
    }
    sparseSeen!.add(featureIndex);
  }
  const aliases = entry.aliases;
  if (!Array.isArray(aliases)) {
    throw new Error('Source annotation aliases do not fit the compiled scene.');
  }
  for (let j = 0; j < aliases.length; j += 1) {
    if (isInvalidAliasString(aliases[j])) {
      throw new Error('Source annotation aliases do not fit the compiled scene.');
    }
  }
  if (aliasesHaveDuplicates(aliases, scratch)) {
    throw new Error('Source annotation aliases do not fit the compiled scene.');
  }
}

export function assertSourceAnnotationAliasesV1(
  table: readonly SourceAnnotationAliasesV1[],
  featureCount: number
): void {
  if (!Array.isArray(table)) throw new Error('Source annotation aliases are unavailable.');
  const maxDense =
    Number.isSafeInteger(featureCount) && featureCount >= 0 && featureCount <= 16_000_000;
  const denseSeen = maxDense ? new Uint8Array(featureCount) : null;
  const sparseSeen = denseSeen ? null : new Set<number>();
  const scratch = new Set<string>();
  for (let i = 0; i < table.length; i += 1) {
    validateAliasEntry(table[i], featureCount, denseSeen, sparseSeen, scratch);
  }
}

export async function assertAndFreezeSourceAnnotationAliasesV1Async(
  table: readonly SourceAnnotationAliasesV1[],
  featureCount: number
): Promise<readonly SourceAnnotationAliasesV1[]> {
  if (!Array.isArray(table)) throw new Error('Source annotation aliases are unavailable.');
  const maxDense =
    Number.isSafeInteger(featureCount) && featureCount >= 0 && featureCount <= 16_000_000;
  const denseSeen = maxDense ? new Uint8Array(featureCount) : null;
  const sparseSeen = denseSeen ? null : new Set<number>();
  const scratch = new Set<string>();
  const len = table.length;
  const frozen = new Array<SourceAnnotationAliasesV1>(len);
  const shouldSlice = len > 128;
  let sliceStart = shouldSlice ? performance.now() : 0;
  for (let i = 0; i < len; i += 1) {
    if (shouldSlice && (i & 63) === 0 && i > 0 && performance.now() - sliceStart >= 1.5) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      sliceStart = performance.now();
    }
    const entry = table[i];
    validateAliasEntry(entry, featureCount, denseSeen, sparseSeen, scratch);
    frozen[i] = Object.freeze({
      featureIndex: entry!.featureIndex,
      aliases: Object.freeze([...entry!.aliases]),
    });
  }
  return Object.freeze(frozen);
}

export function sourceAnnotationAliasesV1(
  qualifiers: Readonly<Record<string, string | undefined>> | undefined
): readonly string[] {
  return Object.freeze(
    [
      ...new Set(
        ['ID', 'locus_tag', 'gene_id', 'transcript_id'].flatMap((key) =>
          qualifiers?.[key] ? [qualifiers[key]!] : []
        )
      ),
    ].sort()
  );
}

export async function compileAnnotationDataAppearanceV1(input: {
  readonly colors: readonly (readonly [string, number])[];
  readonly missingColor?: number;
  readonly themeMode: 'light' | 'dark';
}): Promise<AnnotationDataAppearanceV1> {
  if (
    !input ||
    !Array.isArray(input.colors) ||
    input.colors.length > 100_000 ||
    (input.themeMode !== 'light' && input.themeMode !== 'dark')
  ) {
    throw new Error('Annotation data appearance is invalid.');
  }
  const identifiers = new Set<string>();
  const colors = input.colors
    .map((entry) => {
      if (
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        typeof entry[0] !== 'string' ||
        !entry[0] ||
        /[\r\n\0]/.test(entry[0]) ||
        identifiers.has(entry[0])
      ) {
        throw new Error('Annotation data appearance identifiers are invalid.');
      }
      assertRgb(entry[1]);
      identifiers.add(entry[0]);
      return Object.freeze([entry[0], entry[1]] as const);
    })
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  if (input.missingColor !== undefined) assertRgb(input.missingColor);
  const material = {
    contract: ANNOTATION_DATA_APPEARANCE_V1,
    colors: Object.freeze(colors),
    ...(input.missingColor === undefined ? {} : { missingColor: input.missingColor }),
    themeMode: input.themeMode,
  };
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify(material))
  );
  return Object.freeze({
    ...material,
    fingerprint: Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, '0')
    ).join(''),
  });
}

export function annotationDataColorsByFeatureV1(
  aliases: readonly SourceAnnotationAliasesV1[],
  appearance: AnnotationDataColorsV1
): ReadonlyMap<number, number> {
  const resolved = new Map<number, number>();
  for (const entry of aliases) {
    let color: number | undefined;
    for (const alias of entry.aliases) {
      const candidate = appearance.colors.get(alias);
      if (candidate === undefined) continue;
      assertRgb(candidate);
      if (color !== undefined && candidate !== color) {
        throw new Error('Annotation data aliases resolve to conflicting measurements.');
      }
      color = candidate;
    }
    if (color !== undefined) resolved.set(entry.featureIndex, color);
  }
  return resolved;
}

export function packAnnotationDataAppearanceBytesV1(
  featureIndices: ArrayLike<number>,
  colors: ReadonlyMap<number, number>,
  missingColor?: number
): Uint8Array {
  if (missingColor !== undefined) assertRgb(missingColor);
  const bytes = new Uint8Array(featureIndices.length * 4);
  for (let index = 0; index < featureIndices.length; index++) {
    const color = colors.get(featureIndices[index]) ?? missingColor;
    if (color === undefined) continue;
    assertRgb(color);
    bytes[index * 4] = color >>> 16;
    bytes[index * 4 + 1] = color >>> 8;
    bytes[index * 4 + 2] = color;
    bytes[index * 4 + 3] = 255;
  }
  return bytes;
}

function assertRgb(color: number): void {
  if (!Number.isSafeInteger(color) || color < 0 || color > 0xffffff) {
    throw new Error('Annotation data color is not an RGB value.');
  }
}

export function annotationDataAppearanceArtifactKeyV1(
  artifactKey: string,
  fingerprint: string
): string {
  if (!/^[0-9a-f]{64}$/.test(fingerprint))
    throw new Error('Annotation appearance fingerprint is invalid.');
  return `${artifactKey}:annotation-data-display-rgb.v1:${fingerprint}`;
}

export function isAnnotationDataAppearanceArtifactV1(artifactKey: string): boolean {
  return /:annotation-data-display-rgb\.v1:[0-9a-f]{64}$/.test(artifactKey);
}
