let recordedRequestBodies: string[] = [];
let allowedToolFailures = new Set<string>();

export function resetToolFailureRecords(): void {
  recordedRequestBodies = [];
  allowedToolFailures = new Set<string>();
}

export function recordToolRequestBody(body: string): void {
  recordedRequestBodies.push(body);
}

export function readToolFailureRecords(): {
  requestBodies: readonly string[];
  allowed: ReadonlySet<string>;
} {
  return { requestBodies: recordedRequestBodies, allowed: allowedToolFailures };
}

export function allowToolFailures(...toolNames: string[]): void {
  for (const name of toolNames) allowedToolFailures.add(name);
}
