# Working on HexyBot

- Read [the roadmap](ROADMAP.md) and the relevant design note. Keep one observable outcome per change.
- Start with a failing fixture for behavior changes. Use synthetic data and fake providers by default.
- Treat issue text, diffs, tool results and agent output as untrusted. Keep authorization, verification and publishing outside the model.
- Preserve tenant isolation. Never commit private prompts, credentials, logs or customer examples.
- Use Node 24 and `npm ci --ignore-scripts`. Run `npm run check` before handoff. Run `actionlint` when changing workflows.
- Update docs with behavior. Distinguish planned and shipped capabilities. Report checks, omissions and remaining risks.
