import baseConfig from '../../eslint.config.mjs';

export default [
  ...baseConfig,
  {
    // The bundle leaves npm packages external, so everything it imports must be listed for users to install.
    files: ['package.json'],
    rules: {
      '@nx/dependency-checks': [
        'error',
        {
          includeTransitiveDependencies: true,
          ignoredDependencies: [
            // Bundled
            '@app-speed/audit/core/domain',
            '@app-speed/audit/core/runner',
            '@app-speed/audit/user-flow/domain',
            '@app-speed/audit/user-flow/runner',
            // Only used by the hosted runner's queue, which the bundle drops
            '@aws-sdk/client-ec2',
          ],
          ignoredFiles: ['{projectRoot}/*.config.{mjs,mts,ts}', '{projectRoot}/src/**/*.spec.ts'],
        },
      ],
    },
  },
];
