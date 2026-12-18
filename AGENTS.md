# Working on HexyBot

- Read [the roadmap](ROADMAP.md) and the relevant design note. Keep one observable outcome per change.
- Start with a failing fixture for behavior changes. Use synthetic data and fake providers by default.
- Treat issue text, diffs, tool results and agent output as untrusted. Keep authorization, verification and publishing outside the model.
- Preserve tenant isolation. Never commit private prompts, credentials, logs or customer examples.
- Use Node 24 and a [frozen Bun, pnpm or npm install](docs/review.md#build-once). Run the matching `check` script before handoff. Commit the rebuilt Action with source changes. Run `actionlint` when changing workflows.
- Update docs with behavior. Distinguish planned and shipped capabilities. Report checks, omissions and remaining risks.
