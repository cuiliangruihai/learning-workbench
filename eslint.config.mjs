import js from '@eslint/js';
import globals from 'globals';

export default [
  {
    ignores: [
      'node_modules/**',
      'work/**',
      'target/**',
      'src-tauri/gen/**',
      'web/dist/**',
      '.husky/**',
    ],
  },
  js.configs.recommended,
  {
    files: ['**/*.{js,mjs,cjs}'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'module' },
  },
  {
    files: ['server/**', 'scripts/**', '*.mjs'],
    languageOptions: { globals: globals.node },
  },
];
