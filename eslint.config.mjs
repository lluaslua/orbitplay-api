import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist', 'node_modules', 'storage', 'samples', 'docs', 'scripts'] },
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      // Colunas JSON e payloads de terceiros chegam sem tipo; só avisa.
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
);
