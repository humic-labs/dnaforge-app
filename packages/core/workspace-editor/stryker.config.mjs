export default {
  testRunner: 'vitest',
  plugins: ['@stryker-mutator/vitest-runner'],
  mutate: ['src/circular-buffer-rows.ts', 'src/layout-utils.ts'],
  coverageAnalysis: 'perTest',
  inPlace: true,
  disableTypeChecks: false,
  concurrency: 4,
  tempDirName: '.stryker-tmp/work',
  cleanTempDir: 'always',
  reporters: ['clear-text', 'progress', 'html', 'json'],
  htmlReporter: { fileName: '.stryker-tmp/reports/mutation.html' },
  jsonReporter: { fileName: '.stryker-tmp/reports/mutation.json' },
};
