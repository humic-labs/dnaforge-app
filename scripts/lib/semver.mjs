export function parseStableVersion(value) {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^v?(\d+)\.(\d+)\.(\d+)$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    version: `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}`,
  };
}

export function compareStableVersions(a, b) {
  const parsedA = parseStableVersion(a);
  const parsedB = parseStableVersion(b);
  if (!parsedA || !parsedB) {
    throw new Error(`Cannot compare non-stable semver values: ${a}, ${b}`);
  }
  return (
    parsedA.major - parsedB.major || parsedA.minor - parsedB.minor || parsedA.patch - parsedB.patch
  );
}

export function isStableVersion(value) {
  return parseStableVersion(value) !== null;
}
