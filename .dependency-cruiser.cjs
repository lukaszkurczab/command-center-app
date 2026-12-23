// Enforces ADR-021: desktop -> contracts; runtime -> infra -> core -> contracts.
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    { name: "no-circular", severity: "error", from: {}, to: { circular: true } },
    { name: "no-unresolvable", severity: "error", from: {}, to: { couldNotResolve: true } },
    {
      name: "contracts-is-a-leaf",
      severity: "error",
      from: { path: "^packages/contracts/" },
      to: { path: "^(packages/(core|infra)|apps)/" },
    },
    {
      name: "core-depends-only-on-contracts",
      severity: "error",
      from: { path: "^packages/core/" },
      to: { path: "^(packages/infra|apps)/" },
    },
    {
      name: "core-is-pure",
      comment: "No I/O in the domain: no Node built-ins in packages/core/src.",
      severity: "error",
      from: { path: "^packages/core/src/" },
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "infra-does-not-know-apps",
      severity: "error",
      from: { path: "^packages/infra/" },
      to: { path: "^apps/" },
    },
    {
      name: "desktop-depends-only-on-contracts",
      severity: "error",
      from: { path: "^apps/desktop/" },
      to: { path: "^(packages/(core|infra)|apps/runtime)/" },
    },
    {
      name: "runtime-does-not-know-desktop",
      severity: "error",
      from: { path: "^apps/runtime/" },
      to: { path: "^apps/desktop/" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "default"] },
  },
};
