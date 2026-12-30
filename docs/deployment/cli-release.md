# CLI release

`apps/cli` is published to npm as [`app-speed`](https://www.npmjs.com/package/app-speed) with `nx release`. Merging to
`main` does not publish anything.

## Release a version

1. Set the new version in a pull request. Use the exact version, because Nx turns a `minor` bump into a patch below 1.0:

   ```bash
   pnpm exec nx release version 0.2.0 --group=cli
   ```

2. After it is merged, run the **Release CLI** workflow on `main`. It does a dry run unless you clear **Dry run**.

The workflow builds `apps/cli` with Rolldown, publishes the version in `apps/cli/package.json`, then tags it as
`release/app-speed/<version>` and creates the GitHub release. A version that is already on npm is skipped, so the
workflow can be run again if only the GitHub release failed.

## npm access

npm trusts `release-cli.yml` in this repository as a publisher, so there is no npm token to store or rotate. npm also
adds a provenance statement that links each version to the commit and workflow run it came from.

Renaming the workflow file or moving the repository breaks that trust. To set it up again, as an owner of the package:

```bash
npm login
npm trust github app-speed --file release-cli.yml --repo ChristopherPHolder/app-speed --allow-publish
```

A new trusted publisher must publish within two days, so run a release right after.

## Dependencies

Internal libraries are bundled. npm packages are not, so they must be listed in `apps/cli/package.json` with the
versions the workspace uses. `pnpm exec nx lint cli` reports any that are missing or outdated.
