# Contributing to Spacefolding

First off, thank you for considering contributing to Spacefolding. It's people like you that make this tool better for everyone.

## Code of Conduct

This project and everyone participating in it is governed by basic decency and respect. Be kind, be constructive, and remember there's a human on the other side of every issue and PR.

## How to Contribute

Use the [roadmap](docs/ROADMAP.md) for project priorities, implementation order,
and evidence gates. Architecture and interface contracts live in the
[documentation index](docs/index.md).

### Reporting Bugs

Open a [GitHub Issue](https://github.com/BColsey/spacefolding/issues) with:

- Clear description of the problem
- Steps to reproduce
- Expected vs actual behavior
- Your environment (OS, Node version, Docker version)

### Suggesting Features

Open a GitHub Issue with the `enhancement` label. Describe:

- The use case
- Why existing functionality doesn't cover it
- Any implementation ideas you have

### Pull Requests

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/my-feature`)
3. Make your changes
4. Add tests for any new functionality
5. Ensure all existing tests pass (`npm test`)
6. Ensure the build succeeds (`npm run build`)
7. Commit with a descriptive message
8. Open a pull request

### Development Setup

The product supports Node 20.19+, but the full suite includes a frozen benchmark
judge that requires **Node 22.17.0**. Use `.nvmrc` (`nvm install && nvm use`) or the
equivalent in your version manager. `npm test` checks this before running; do not
relax the judge pin without versioning and requalifying its policy. Targeted
product tests can run directly with `npx vitest run tests/orchestrator.test.ts`.

CI also runs `npm run smoke:package` on Node 20.19.0 and 26.x. This builds
and installs a fresh tarball, checks the bundled inspector assets, and opens
the same SQLite index from the installed CLI and MCP server. Node 20 may
require [native build tools](docs/tutorials/quick-start.md#option-b-local-nodejs).

```bash
# Clone your fork
git clone https://github.com/YOUR_USERNAME/spacefolding.git
cd spacefolding

# Select the benchmark-compatible runtime and install locked dependencies
nvm use
npm ci

# Build
npm run build

# Run tests
npm test

# Run in dev mode
npm run dev
```

### Code Style

- TypeScript strict mode — no `any` unless absolutely necessary
- Clean, readable code with minimal indirection
- One function, one job
- Public methods get docstrings
- No mocks in tests — test real behavior

### Project Structure

```
src/
├── core/        # Business logic (scoring, routing, classification)
├── providers/   # Pluggable providers (embedding, compression, etc.)
├── storage/     # SQLite persistence
├── pipeline/    # Pipeline orchestration
├── mcp/         # MCP server
├── web/         # Web UI
├── cli/         # CLI interface
└── types/       # TypeScript types
tests/           # Test files
```

## License

By contributing, you agree that your contributions will be licensed under the
Functional Source License 1.1, ALv2 ([FSL-1.1-ALv2](LICENSE)); see
[LICENSING.md](LICENSING.md). A Contributor License Agreement may be introduced
when commercial licensing begins.
