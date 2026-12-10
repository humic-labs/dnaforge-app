export function parseReferenceCliOptions(
  argv: readonly string[],
  command: string,
  optionNames: readonly string[],
  usage: string
) {
  const values = new Map<string, string>();
  for (const argument of argv) {
    const match = /^--([^=]+)=(.+)$/u.exec(argument);
    if (!match || !optionNames.includes(match[1])) {
      throw new Error(`Unknown ${command} argument: ${argument}`);
    }
    if (values.has(match[1])) {
      throw new Error(`Duplicate ${command} argument: --${match[1]}`);
    }
    values.set(match[1], match[2]);
  }
  function required(name: string): string {
    const value = values.get(name);
    if (!value) throw new Error(usage);
    return value;
  }
  return { values, required };
}

export function optionalReferenceTaxId(
  raw: string | undefined,
  source: string
): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${source} source admission tax ID must be a positive safe integer.`);
  }
  return value;
}
