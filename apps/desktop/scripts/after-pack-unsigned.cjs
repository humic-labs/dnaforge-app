const afterPack = require('./after-pack.cjs').default;
const { inspectPublisher } = require('./lib/app-owned-signing-handoff.cjs');

exports.default = (context) =>
  afterPack(context, {
    inspectSigningPublisher: (file) => inspectPublisher(file, { MACOS_SIGNERS: {} }),
  });
