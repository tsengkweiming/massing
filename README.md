# massing

Browser-based urban site analysis for Japan and Taiwan: code-compliant massing envelopes, GPU lattice Boltzmann wind simulation, and shadow analysis, exported straight to Rhino.

Status: phase A (see `todo.md`). The D2Q9 reference solver is validated against Poiseuille flow and cylinder vortex shedding; everything else is scaffolding.

```
pnpm install
pnpm dev     # Vite dev server, shows the D2Q9 cylinder demo
pnpm test    # Vitest (numerical regression tests)
pnpm lint    # eslint + tsc --noEmit
pnpm build
```

Project conventions live in `CLAUDE.md`; progress and open questions in `todo.md`; benchmarks and validation in `docs/`.
