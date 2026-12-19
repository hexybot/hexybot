# Bootstrap simulator and release pipelines

Open **Simulator and release pipelines** in the local setup wizard, or run
the trusted HexyBot CLI from the root of your app checkout.

```sh
node "$HEXYBOT" init --pipelines
node "$HEXYBOT" init --pipelines pipeline-plan.json
node "$HEXYBOT" init --pipelines pipeline-plan.json --write
```

The first command inventories committed iOS and Android paths, plus GitHub
workflows, job keys, runner labels and candidate or release inputs. Treat
these as hints. A workflow signature cannot establish device readiness,
check quality or deployment authorization. The second command previews
the plan. The last command creates new workflow files for a setup PR and
refuses existing destinations. The inventory is limited to 8 MiB and 10 seconds of Git output. Larger
repositories can connect known jobs directly through installation policy.
These commands neither execute project code
nor modify GitHub settings.

## Create or reuse mobile verification

Choose a committed shell script to prepare the simulator or emulator,
build and install the app, run assertions, and exit nonzero on failure.
Save synthetic PNGs, `report.md` and `result.json` in
`HEXYBOT_EVIDENCE_DIR` when available. The generated jobs run on disposable
GitHub-hosted runners and upload those files for seven days. The script
owns runtime setup and resets application state. Keep upload contents
appropriate for readers of the repository.

Use an object to adopt an existing workflow without generating another
copy. Its numeric ID and job names must match GitHub. An observed workflow
must handle `pull_request`. To opt into dispatch, set `dispatch` to true
and use a workflow with a required `candidate_sha` string input. Additional
required inputs need defaults. Each selected job needs the revision-marker step described in [workflow verification](sources.md#route-verification-to-different-machines).

```json
{
  "ios": "qa/ios.sh",
  "android": {
    "workflow": 456,
    "path": ".github/workflows/android.yml",
    "jobs": ["Android emulator"]
  }
}
```

Review the generated diff and open a draft setup PR. Set the approved
`HEXYBOT_REPOSITORIES` enrollment variable on GitHub once the owner approves
the setup. After new workflows are installed, look up their active numeric
IDs and copy the returned verification bindings into the installation
policy. For generated workflows, replace each informational `path` with
its numeric `workflow` ID. For adopted workflows, remove the informational
`path`. The default path match covers the whole repository, including shared
sources and build files. Set explicit `paths` on an adopted
suite, or use `{"script":"qa/ios.sh","paths":["apps/mobile/**","packages/ui/**"]}`
to narrow a generated suite while retaining shared dependencies. If both
platforms use one workflow, select its jobs and paths in one entry. Keep dispatch
credentials scoped and verify a synthetic run before making any check
required for merge.

## Connect a release workflow

Keep the deploy, sign, and publish jobs in the owner's pipeline. First
verify the release jobs and served revision independently. For optional
HexyBot dispatch, supply the exact existing workflow. It must accept a
required `sha` string. Additional required inputs need defaults. Use a
filename such as `publish.yml` that the governance runner accepts. The
workflow must independently enforce the protected branch,
revision and deployment approvals.

```json
{
  "release": {
    "repositoryId": 123,
    "operators": [101],
    "workflow": 456,
    "path": ".github/workflows/publish.yml",
    "checks": [{ "name": "Project checks", "app": 15368 }]
  }
}
```

This prepares the release job from the [governance workflow](governance.md)
and returns a `HEXYBOT_GOVERNANCE` value with release dispatch disabled.
Review the workflow and check that the numeric repository, workflow, check producer
and operator IDs match GitHub. Install the variable and protect the release
environment, then explicitly enable dispatch if desired. Leave dispatch
disabled when connecting a pipeline for evidence only. Use the existing
[read-only release verifier](governance.md#reconcile-a-release) to check a
trusted receipt and optionally verify a rollout health step.
