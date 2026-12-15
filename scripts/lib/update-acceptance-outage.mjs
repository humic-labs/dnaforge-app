export function updateAcceptanceOutage(previousVersion, primaryBase) {
  if (!/^\d+\.\d+\.\d+$/.test(previousVersion)) throw new Error('Invalid predecessor version');
  const hostname = new URL(primaryBase).hostname;
  if (!/^[a-z0-9.-]+$/i.test(hostname)) throw new Error('Invalid primary hostname');
  const legacy = previousVersion === '0.8.3';
  return {
    name: legacy ? 'dns-not-found' : 'connection-refused',
    expectedError: legacy ? 'net::ERR_NAME_NOT_RESOLVED' : 'net::ERR_CONNECTION_REFUSED',
    resolverRules: legacy ? `MAP ${hostname} ~NOTFOUND` : '',
    knownSourceSha: legacy ? 'e902f3c21807547c1872e4a2022355ca41cb9ad3' : null,
  };
}
