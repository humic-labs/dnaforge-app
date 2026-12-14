const actual = require('../../apps/desktop/src/main/benchling-migration/telemetry');
if (typeof actual.parseBenchlingMigrationTelemetryAcceptance !== 'function')
  throw new Error('The current Benchling corpus requires the actual telemetry acceptance parser.');
module.exports = {
  parseBenchlingMigrationTelemetryAcceptance: actual.parseBenchlingMigrationTelemetryAcceptance,
};
