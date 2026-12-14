import { closeSync, openSync, readFileSync, writeSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const UPDATE_FEED_CONTEXT_WINDOW = 128;
const UPDATE_AUTHORITY_STAMP_PREFIX = 'DNAFORGE_UPDATE_AUTHORITIES=';
const UPDATE_AUTHORITY_STAMP_SUFFIX = '::UPDATE_AUTHORITY_V2::END';
const UNSEALED_AUTHORITY_EXIT_CODE = 3;

function findOffsets(bytes, value) {
  const needle = Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8');
  const offsets = [];
  let cursor = 0;
  while (cursor <= bytes.length - needle.length) {
    const offset = bytes.indexOf(needle, cursor);
    if (offset === -1) break;
    offsets.push(offset);
    cursor = offset + needle.length;
  }
  return offsets;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findCompatibilityBaseOffsets(bytes, sourceBase) {
  const source = Buffer.from(sourceBase, 'utf8');
  const sourceOffsets = findOffsets(bytes, source);
  const directAssignmentOffsets = sourceOffsets.filter((offset) => {
    const prefix = bytes
      .subarray(Math.max(0, offset - UPDATE_FEED_CONTEXT_WINDOW), offset)
      .toString('utf8');
    return /UPDATE_FEED_BASE\s*=\s*["']$/.test(prefix);
  });
  if (directAssignmentOffsets.length > 0) return directAssignmentOffsets;

  const expression = new RegExp(
    `UPDATE_FEED_BASE\\s*=\\s*typeof\\s*(["'])${escapeRegExp(sourceBase)}\\1\\s*!==\\s*(["'])undefined\\2\\s*\\?\\s*(["'])${escapeRegExp(sourceBase)}\\3\\s*:\\s*(["'])\\4`
  );
  const compatibilityOffsets = new Set();
  for (const offset of sourceOffsets) {
    const windowStart = Math.max(0, offset - 256);
    const windowEnd = Math.min(bytes.length, offset + source.length + 256);
    const window = bytes.subarray(windowStart, windowEnd).toString('utf8');
    const match = expression.exec(window);
    if (!match) continue;
    const matchOffset = windowStart + Buffer.byteLength(window.slice(0, match.index), 'utf8');
    for (const relativeOffset of findOffsets(Buffer.from(match[0], 'utf8'), source)) {
      compatibilityOffsets.add(matchOffset + relativeOffset);
    }
  }
  return [...compatibilityOffsets].sort((left, right) => left - right);
}

function writeReplacements(asarPath, replacements) {
  const ordered = [...replacements].sort((left, right) => left.offset - right.offset);
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1];
    if (previous.offset + previous.source.length > ordered[index].offset) {
      throw new Error(`Updater feed replacements overlap in ${asarPath}`);
    }
  }

  const descriptor = openSync(asarPath, 'r+');
  try {
    for (const replacement of ordered) {
      writeSync(descriptor, replacement.target, 0, replacement.target.length, replacement.offset);
    }
  } finally {
    closeSync(descriptor);
  }

  const verified = readFileSync(asarPath);
  for (const replacement of ordered) {
    if (
      !verified
        .subarray(replacement.offset, replacement.offset + replacement.target.length)
        .equals(replacement.target)
    ) {
      throw new Error(`Updater feed bytes were not replaced in ${asarPath}`);
    }
  }
}

function loopbackAuthorityForLength(targetBase, sourceBase, index) {
  if (index === 0) return targetBase;
  const origin = new URL(targetBase).origin;
  const prefix = `${origin}/${index.toString(36)}`;
  const paddingLength = Buffer.byteLength(sourceBase, 'utf8') - Buffer.byteLength(prefix, 'utf8');
  if (paddingLength < 0) {
    throw new Error(
      `Loopback origin cannot fit sealed update authority ${index + 1} (${Buffer.byteLength(prefix)} > ${Buffer.byteLength(sourceBase)})`
    );
  }
  return `${prefix}${'x'.repeat(paddingLength)}`;
}

function decodeSealedAuthorities(encoded) {
  try {
    return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

function readSealedUpdateAuthorities(bytes, label) {
  const prefix = Buffer.from(UPDATE_AUTHORITY_STAMP_PREFIX, 'utf8');
  const suffix = Buffer.from(UPDATE_AUTHORITY_STAMP_SUFFIX, 'utf8');
  const candidates = [];
  for (const prefixOffset of findOffsets(bytes, prefix)) {
    const encodedStart = prefixOffset + prefix.length;
    const suffixOffset = bytes.indexOf(suffix, encodedStart);
    if (suffixOffset === -1 || suffixOffset - encodedStart > 4096) continue;
    const encoded = bytes.subarray(encodedStart, suffixOffset).toString('utf8');
    if (!/^[A-Za-z0-9_-]+$/.test(encoded)) continue;
    const authorities = decodeSealedAuthorities(encoded);
    if (
      Array.isArray(authorities) &&
      authorities.length >= 2 &&
      authorities.every((authority) => typeof authority === 'string' && authority !== '') &&
      new Set(authorities).size === authorities.length
    ) {
      candidates.push({ authorities, encoded });
    }
  }
  if (candidates.length === 0) return null;
  if (new Set(candidates.map((candidate) => candidate.encoded)).size !== 1) {
    throw new Error(`Compiled update-authority stamps disagree in ${label}`);
  }
  return candidates[0];
}

export function compiledUpdateAuthority({ asarPath, position, primaryFeedBase = '' }) {
  const sealed = readSealedUpdateAuthorities(readFileSync(asarPath), asarPath);
  if (!sealed) return null;
  const authority = Number.isInteger(position) ? sealed.authorities[position - 1] : undefined;
  if (authority === undefined) {
    throw new Error(`Compiled update authorities in ${asarPath} have no authority ${position}`);
  }
  if (!primaryFeedBase) return authority;
  const declaredPrimary = primaryFeedBase.replace(/\/+$/u, '');
  const compiledPrimary = sealed.authorities[0].replace(/\/+$/u, '');
  if (declaredPrimary !== compiledPrimary && !declaredPrimary.startsWith(`${compiledPrimary}/`)) {
    throw new Error(
      `Declared primary feed ${declaredPrimary} is not under compiled authority 1 (${compiledPrimary}) in ${asarPath}`
    );
  }
  return `${authority.replace(/\/+$/u, '')}${declaredPrimary.slice(compiledPrimary.length)}`;
}

function patchSealedUpdateAuthorities({ asarPath, bytes, sourceBase, targetBase }) {
  const sealed = readSealedUpdateAuthorities(bytes, asarPath);
  if (!sealed) return null;
  const sourceAuthorities = sealed.authorities;
  const encoded = sealed.encoded;
  if (!sourceAuthorities.includes(sourceBase)) {
    throw new Error(`Compiled update authorities do not contain expected source ${sourceBase}`);
  }

  const sourceStamp = Buffer.from(
    `${UPDATE_AUTHORITY_STAMP_PREFIX}${encoded}${UPDATE_AUTHORITY_STAMP_SUFFIX}`,
    'utf8'
  );
  const stampOffsets = findOffsets(bytes, sourceStamp);

  const targetAuthorities = sourceAuthorities.map((authority, index) =>
    loopbackAuthorityForLength(targetBase, authority, index)
  );
  if (new Set(targetAuthorities).size !== targetAuthorities.length) {
    throw new Error(`Generated loopback update authorities are not unique for ${asarPath}`);
  }
  for (const [index, authority] of sourceAuthorities.entries()) {
    if (Buffer.byteLength(targetAuthorities[index]) !== Buffer.byteLength(authority)) {
      throw new Error(`Generated loopback update authority ${index + 1} changed byte length`);
    }
  }

  const targetEncoded = Buffer.from(JSON.stringify(targetAuthorities), 'utf8').toString(
    'base64url'
  );
  const targetStamp = Buffer.from(
    `${UPDATE_AUTHORITY_STAMP_PREFIX}${targetEncoded}${UPDATE_AUTHORITY_STAMP_SUFFIX}`,
    'utf8'
  );
  if (targetStamp.length !== sourceStamp.length) {
    throw new Error(
      `Sealed update-authority stamp changed byte length (${sourceStamp.length} != ${targetStamp.length})`
    );
  }

  const replacements = stampOffsets.map((offset) => ({
    offset,
    source: sourceStamp,
    target: targetStamp,
  }));
  const primarySource = Buffer.from(sourceAuthorities[0], 'utf8');
  const primaryTarget = Buffer.from(targetAuthorities[0], 'utf8');
  const compatibilityOffsets = findCompatibilityBaseOffsets(bytes, sourceAuthorities[0]);
  if (compatibilityOffsets.length === 0) {
    throw new Error(`Compiled primary update authority is absent from ${asarPath}`);
  }
  replacements.push(
    ...compatibilityOffsets.map((offset) => ({
      offset,
      source: primarySource,
      target: primaryTarget,
    }))
  );

  writeReplacements(asarPath, replacements);
  return {
    replacements: replacements.length,
    authorities: sourceAuthorities.length,
    format: 'sealed-authorities',
  };
}

export function patchUpdateBaseInPlace({ asarPath, sourceBase, targetBase }) {
  if (typeof sourceBase !== 'string' || sourceBase === '') {
    throw new Error('sourceBase must be a non-empty string');
  }
  if (typeof targetBase !== 'string' || targetBase === '') {
    throw new Error('targetBase must be a non-empty string');
  }
  const source = Buffer.from(sourceBase, 'utf8');
  const target = Buffer.from(targetBase, 'utf8');
  if (source.length !== target.length) {
    throw new Error(
      `The source and target update-feed bases must have equal byte length (${source.length} != ${target.length})`
    );
  }

  const bytes = readFileSync(asarPath);
  const sealedPatch = patchSealedUpdateAuthorities({ asarPath, bytes, sourceBase, targetBase });
  if (sealedPatch) return sealedPatch;

  const offsets = findOffsets(bytes, source);

  const updaterOffsets = offsets.filter((offset) => {
    const prefix = bytes
      .subarray(Math.max(0, offset - UPDATE_FEED_CONTEXT_WINDOW), offset)
      .toString('utf8');
    return /UPDATE_FEED_BASE\s*=\s*["']$/.test(prefix);
  });
  if (updaterOffsets.length !== 1) {
    throw new Error(
      `Expected exactly one updater update-feed base ${sourceBase} in ${asarPath}; ` +
        `found ${updaterOffsets.length} contextual match(es) across ${offsets.length} total`
    );
  }

  writeReplacements(asarPath, [{ offset: updaterOffsets[0], source, target }]);
  return { replacements: 1 };
}

function main(argv) {
  const [command, asarPath, rawPosition, primaryFeedBase] = argv;
  if (command !== 'sealed-authority' || !asarPath || !/^[1-9]\d*$/u.test(rawPosition ?? '')) {
    throw new Error(
      'Usage: patch-update-feed-base.mjs sealed-authority <app.asar> <position> [<primary-feed-base>]'
    );
  }
  const authority = compiledUpdateAuthority({
    asarPath,
    position: Number(rawPosition),
    primaryFeedBase,
  });
  if (authority === null) {
    console.error(`No sealed update authorities in ${asarPath}`);
    return UNSEALED_AUTHORITY_EXIT_CODE;
  }
  process.stdout.write(`${authority}\n`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`patch-update-feed-base: ${error.message}`);
    process.exitCode = 1;
  }
}
