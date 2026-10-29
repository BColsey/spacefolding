const required = '22.17.0';
if (process.versions.node !== required) {
  console.error(`The full suite includes the frozen task-success judge and requires Node ${required}; found ${process.versions.node}. Run nvm use (see .nvmrc), then npm test. Product runtime support remains Node >=20.19.0; run targeted product tests with npx vitest run <test-file>.`);
  process.exitCode = 2;
}
