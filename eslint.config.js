import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const WORKER_ONLY = {
  group: ['@sfdh/sf-client', '@sfdh/git-client', 'jsforce', '@aws-sdk/*', '@octokit/*'],
  message: 'Only apps/worker may call Salesforce, Git or S3. Enqueue a job instead.',
};

const REVEAL_ONLY = {
  group: ['@sfdh/token-vault/reveal'],
  message:
    'Only apps/worker and the API auth module may decrypt tokens. Store them with TokenVault and let a worker job read them.',
};

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/generated/**',
      '**/coverage/**',
      '**/.turbo/**',
      '**/.vitepress/cache/**',
      '**/.vitepress/dist/**',
      '**/node_modules/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    languageOptions: {
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    // Nest modules are classes decorated with @Module and are meant to be empty.
    files: ['apps/api/**/*.ts'],
    rules: {
      '@typescript-eslint/no-extraneous-class': 'off',
      // Nest resolves constructor injection from emitted type metadata, so injected types must be value imports.
      '@typescript-eslint/consistent-type-imports': 'off',
    },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.browser },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
  {
    // Only the worker may talk to Salesforce, Git and S3; only the worker and the API's auth
    // module may decrypt stored tokens.
    files: ['apps/api/**', 'apps/web/**', 'apps/cli/**', 'packages/checks-engine/**'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [WORKER_ONLY, REVEAL_ONLY] }],
    },
  },
  {
    // The auth module (OAuth callbacks, token refresh) may decrypt; it still never calls Salesforce
    // metadata APIs, Git or S3 directly.
    files: ['apps/api/src/auth/**'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [WORKER_ONLY] }],
    },
  },
  prettier,
);
