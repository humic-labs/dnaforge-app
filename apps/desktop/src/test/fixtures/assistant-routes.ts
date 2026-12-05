export function cliRouteFixture<Transport extends 'codex-sdk' | 'claude-agent-sdk'>(
  transport: Transport
) {
  return { kind: 'cli' as const, transport, permissionMode: 'native-cli' as const };
}

export function providerRouteFixture<Provider extends string, Model extends string>(
  provider: Provider,
  model: Model
) {
  return { kind: 'provider' as const, provider, model };
}
