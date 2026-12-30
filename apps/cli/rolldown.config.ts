import { defineConfig } from 'rolldown';
import packageJson from './package.json' with { type: 'json' };

// Installed by the user's package manager instead of bundled. Internal libraries are bundled.
const dependencies = Object.keys(packageJson.dependencies);

export default defineConfig([
  {
    input: 'src/bin.ts',
    platform: 'node',
    tsconfig: 'tsconfig.app.json',
    external: (id) => dependencies.some((dependency) => id === dependency || id.startsWith(`${dependency}/`)),
    // Internal libraries only export values, so the runner's queue and its AWS client can be dropped.
    treeshake: { moduleSideEffects: false },
    output: {
      dir: 'dist',
      cleanDir: true,
      format: 'esm',
    },
  },
]);
