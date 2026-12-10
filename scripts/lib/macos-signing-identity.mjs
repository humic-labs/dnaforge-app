export const MACOS_SIGNERS = Object.freeze({
  humic: Object.freeze({
    authority: 'Developer ID Application: Humic Labs Inc. (Q2CH437K54)',
    teamId: 'Q2CH437K54',
  }),
});

export function expectedMacosSigner(mode) {
  const signer = MACOS_SIGNERS[mode];
  if (!signer)
    throw new Error(
      `expected macOS signer mode must be humic; received ${JSON.stringify(mode)}`
    );
  return signer;
}

export function developerIdRequirement(mode) {
  const { teamId } = expectedMacosSigner(mode);
  if (!/^[A-Z0-9]{10}$/u.test(teamId)) throw new Error('Invalid canonical Apple Team ID');
  return `anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = ${teamId}`;
}

export function verifyNotaryTeam(mode, teamId) {
  const expected = expectedMacosSigner(mode);
  if (teamId !== expected.teamId) {
    throw new Error(
      `Apple notarization team mismatch: expected ${expected.teamId}; found ${teamId || 'missing'}`
    );
  }
  return expected;
}

export function verifyManagedDeveloperIdentity(output, mode) {
  const expected = expectedMacosSigner(mode);
  const identities = String(output)
    .split(/\r?\n/u)
    .map((line) =>
      line.match(/^\s*\d+\)\s+([0-9A-Fa-f]{40})\s+"(Developer ID Application:[^"]+)"/u)
    )
    .filter(Boolean)
    .map((match) => ({ hash: match[1], name: match[2] }));
  if (identities.length !== 1) {
    throw new Error(
      `managed keychain must contain exactly one Developer ID Application identity; found ${identities.length}`
    );
  }
  const identity = identities[0];
  if (identity.name !== expected.authority) {
    throw new Error(
      `managed keychain signer mismatch: expected ${expected.authority}; found ${identity.name}`
    );
  }
  return { ...identity, teamId: expected.teamId };
}

export function verifyCodesignMetadata(output, mode) {
  const expected = expectedMacosSigner(mode);
  const lines = String(output)
    .split(/\r?\n/u)
    .map((line) => line.trim());
  const authorities = lines
    .filter((line) => line.startsWith('Authority='))
    .map((line) => line.slice('Authority='.length));
  const teams = lines
    .filter((line) => line.startsWith('TeamIdentifier='))
    .map((line) => line.slice('TeamIdentifier='.length));
  if (authorities[0] !== expected.authority) {
    throw new Error(
      `codesign authority mismatch: expected ${expected.authority}; found ${authorities[0] ?? 'missing'}`
    );
  }
  if (teams.length !== 1 || teams[0] !== expected.teamId) {
    throw new Error(
      `codesign TeamIdentifier mismatch: expected ${expected.teamId}; found ${teams.join(',') || 'missing'}`
    );
  }
  return { authority: authorities[0], teamId: teams[0] };
}

export function verifyNotarizedGatekeeper(output) {
  const lines = String(output)
    .split(/\r?\n/u)
    .map((line) => line.trim());
  if (!lines.includes('source=Notarized Developer ID')) {
    throw new Error('Gatekeeper did not report source=Notarized Developer ID');
  }
}
