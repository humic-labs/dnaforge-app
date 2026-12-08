module.exports = {
  root: true,
  extends: ['../../.eslintrc.js'],
  ignorePatterns: [
    'out/**/*',
    'dist/**/*',
    '**/*.test.ts',
    '**/*.test.tsx',

    'src/features/assembly-graph/__tests__/inference/generate-browser-data.generator.ts',
    'scripts/**/*',
    '**/*.d.ts',
  ],
  overrides: [
    {
      files: ['src/main/**/*.ts', 'src/preload/**/*.ts'],
      rules: {
        '@typescript-eslint/no-require-imports': 'error',
        'no-console': 'off',
      },
    },
  ],
};
