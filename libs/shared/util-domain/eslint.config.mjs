import baseConfig from '../../../eslint.config.mjs';

export default [
  ...baseConfig,
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['react', 'react-*', 'node:*'],
              message: 'shared-domain must stay pure TypeScript without React or Node imports.',
            },
          ],
        },
      ],
    },
  },
];
