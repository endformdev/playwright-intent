# Design

`playwright-intent` turns natural-language steps into TypeScript. The first run generates the code with an agent. Later runs replay it as normal Playwright code, which you can review in the repository and Playwright traces.

```ts
import { test } from "playwright-intent";

test("checkout", async ({ page, intent }) => {
	await page.goto("/shop");
	await intent.do("add the cheapest shirt to the cart");
	await intent.do("check out as {email}", { email });
	await intent.verify("the confirmation is visible");
});
```

## Step files

A step's path is a literal translation of where it's called from, with no hashes or lockfile:

```text
.intent/tests/checkout/cart.spec.ts/cart--guest-checkout/do-fill-out-the-checkout.ts
```

Every name is lowercased and keeps only letters, digits, `.`, `_` and `-`, so paths work unquoted in shells, globs, `.gitignore` and URLs on macOS, Linux and Windows. Spaces and other characters become `-`, apostrophes are dropped, and `{email}` becomes `email`. Describe and test titles are joined with `--`. Names are cut to 64 characters, and Windows reserved names like `con` get a leading `_`.

`.intent` sits beside the Playwright config. Each filename starts with `do-` or `verify-`. The header holds the kind, exact intent and test.

- A changed intent is a cache miss.
- A different test is a loud error, because two titles collided.
- Two intents that map to the same file name in one test are also a loud error.

Actions receive `{ page, context, request, expect, vars }`. They can use assertions to establish readiness or confirm progress.

## Verification

A verification receives `{ page, expect, vars }`. A proxy guards Playwright calls during exploration, execution and diagnosis. It wraps chained locators and frames and rejects interactions such as clicks, navigation and arbitrary evaluation. It protects against accidental actions. Generated TypeScript still runs in the test worker with the worker's privileges. Review it before running it in CI.

The agent prefers deterministic checks. For example, a generated cart check might contain just this line.

```ts
await expect(page.getByTestId("cart-count")).toHaveText("1");
```

A subjective check can instead return evidence.

```ts
return await page.getByTestId("confirmation").innerText();
```

The runner executes the final verification function on generation, after a repair that can continue, and on replay. A thrown error fails the check. A successful return of `undefined` completes it. Every other return value, including `false` and `null`, is evidence. Use JSON data or screenshot buffers. Setting `screenshots: false` rejects image evidence.

The judge receives the criterion and evidence in a single request to the configured model without browser tools. The criterion keeps placeholder names. Values can reach the model in evidence, so keep it narrow. The judge returns a boolean verdict and a reason, attached to the Playwright result. Each call extends the test timeout by the configured model budget. A negative judgment or provider error fails the test without repair. The cache stores code only. Each retry collects and judges fresh evidence.

The judge can run under `refuse()` and `replay`. Only `no-model` disables it. See [Replay mode](stores-and-updates.md#replay-mode).

## Running steps

Playwright's Babel transform shifts line numbers, and it can't map them back for files imported during a test. A `registerHooks` load hook takes over `.intent/*.ts`, and `stripTypeScriptTypes` removes types without moving any lines.

Code always runs from disk, because Playwright reads the file for snippets and trace sources. A remote store fills `.intent` before the first step runs.

## Storing steps

One intent options object goes to both `use.intentConfig` and the reporter's options. The fixture and the reporter read the same store, so they agree on whether a change is allowed and how it's kept. A reporter option keeps its functions under `merge-reports`, where `use` is stripped.

`store` is required, and it decides two things: whether the agent may change steps in this run, and what keeps a change once it's made. A generated step is only useful if something keeps it, and that depends on where the run happens, so nobody should get it by default. For the file store that's `updates`, and a file store can't be set up without it.

A store provider has `open(root)`, which the worker reads and writes steps through, `updates(env)`, which tells the fixture whether the agent may run and how a change is kept, and two optional reporter hooks: `prepare`, which the reporter starts as soon as it's created, and `deliver`, which it calls with the run's changes.

There are two stores, and they're different concepts. For the file store, `updates` decides how a change avoids being lost. A remote store always keeps changes, and its `updates` only decides where they go. See [Remote stores](#remote-stores).

`updates` is one policy, or `{ local, ci }` chosen by the `CI` environment variable. The worker and the reporter each resolve it from their own environment.

- `allow()` lets the agent generate missing steps and diagnose failures, and its changes stay on disk to review and commit.
- `refuse()` never runs the agent. A missing step throws `IntentChangeRejectedError`, and a failing step is an ordinary test failure.
- `commit()` and `propose()` allow the change and leave a record for the reporter. See [Delivering changes](#delivering-changes).

Policies are named values rather than functions, so the library knows which one is active and what keeps its changes.

A `{ local, ci }` pair keeps CI from being forgotten. A job that needs something else, like a nightly self-heal, can use plain JS in the config.

Playwright's types make every `use` key optional, so the fixture also throws `IntentConfigError` when `store` is missing.

`fileStore` and the built-in policies have their own entry point, `playwright-intent/file-store`, so they can be used without loading Playwright's test runner. `openFileStore(root)` is the plain store with no policy.

### Remote stores

`remoteStore` from `playwright-intent/remote-store` keeps steps in `@playwright-intent/cache-api`, an H3 library over S3-compatible storage, built like `@playwright-opentelemetry/trace-api`. The bucket's credentials stay on the API's server. The store's `token` only authenticates to the API, and it never goes into attachments.

Storage is one zip per scope, not one object per test. Steps average about 565 bytes compressed, so 6,000 steps is roughly 3 MB, and one request fetches all of them. `shared()` uses one scope, `main.zip`, for every branch.

**Downloading.** `.intent` on disk is what runs, for both stores. The reporter is the first thing Playwright creates, before output folders are cleared, before global setup and web servers, and before tests load, so it fills `.intent` from there:

1. The reporter calls `prepare`, without waiting for it. It does under `merge-reports` and `--list` too, which don't need the steps. Only workers read the result, so a failed download there changes nothing.
2. `prepare` points an environment variable at a status file in a temp folder. Workers are forked after the reporter's `onBegin` with the runner's environment, so they inherit it.
3. It downloads `main.zip` and unpacks it into `.intent`, skipping any test folder already on disk, so local work wins. In CI, `.intent` is empty.
4. It writes `done`, or the error, to the status file.

The worker's store is the file store, but its first read waits for that status. Without the variable, the reporter wasn't set up, so it throws `IntentConfigError`. A reporter given no options also throws in `onBegin` when a project's store has `prepare`.

A 404 means there are no steps yet. Any other failure is an `IntentStoreError` in every test, so an outage can't trigger regeneration. A step deleted for regeneration has no copy left on disk, so nothing brings it back during the run.

**Uploading.** A remote store's `updates(env)` never refuses, delivers when `CI` is set, and never awaits review, so local runs never upload. Forks and Dependabot have no secrets, so they don't deliver either. In `deliver`, the reporter:

1. Skips a shard, because `merge-reports` delivers the whole run.
2. Fetches the current zip, so it only changes what this run changed.
3. Applies the writes and deletes from passing tests, using the source in each record.
4. Uploads the zip.

There are no locks between workers and no `If-Match`. If two runs upload at once, the last write wins, and the lost steps are regenerated on a later run.

A run costs one GET, plus a GET and a PUT when it changed something. R2 charges $0.36 per million reads and $4.50 per million writes, and deletes and egress are free.

## Generating steps

The library owns the browser, cache and limits. An `IntentAgent` observes, runs code through its session, and returns one outcome. Exploration is never saved.

Users choose a model, not an agent. People should be able to bring their plan or provider, but not their own agent loop, so `use.intentConfig.agent` is only a hook for this library's tests.

The built-in agent takes any AI SDK model, so `use.intentConfig.model` can be a provider's model or a Vercel AI Gateway id like `"openai/gpt-6-luna"`. It explores with `run` and `look`, then ends with `finish` or `fail`. Each generation attaches a transcript to the test. Observations list the page's test ids, because the ARIA snapshot doesn't show them. `screenshots: false` drops `look`, for models that can't read images, since every `run` result already has the page's ARIA snapshot.

Every call acts on the same live page, so the agent should see what each did before deciding the next. OpenAI and Anthropic are asked for one call per turn. Other providers, like Google, can still batch calls, so a turn's calls run one at a time, in order, with `toolCallConcurrency: 1`. Each turn is its own `generateText` call with the conversation carried over, so a turn that breaks a rule never loses what earlier turns did on the page. Parallel `run` calls would interleave their actions, and one finishing would reset the timeout the other's actions use. Once a `run` fails, the turn's later `run` calls get a result saying they were skipped, because they were written for a page that isn't there. An end tool only counts when it's the turn's only call, so one that comes with others gets a result saying it was ignored, and the loop goes on. A reply with no tool call gets a reminder to call one. Newer Claude models reject a forced tool choice, so every Claude model gets `auto`, and so does any provider that answers without a tool despite `required`. All of these turns count toward `maxTurns`.

The generation and diagnosis prompts live in `src/agent/prompts.ts`. The two prompts, `generate` and `diagnose`, say what good work looks like. They're exported as `defaultPrompts`, and `use.intentConfig.prompts` can extend or replace them. The tools can't change, so how to use them correctly lives in the tool descriptions, where a custom prompt can't remove it. A prompt can't get around the limits the library enforces, but it can produce worse code.

Each task includes the test file as it is on disk, with the line of the current step, so the agent can see the hand-written code around a step. The file isn't filtered, so values written in the test reach the model. Secrets belong in environment variables.

| Outcome           | `intent.do`                            | `intent.verify`                                      |
| ----------------- | -------------------------------------- | ---------------------------------------------------- |
| `solved`, `ready` | Save and continue                      | Run the verification and save it only if it passes   |
| `solved`, `dirty` | Save and fail so a retry can replay it | Fail without saving so a retry can generate it again |
| `failed`          | Fail without saving                    | Fail without saving                                  |

Actions already took place during exploration. The first normal replay exercises the complete saved action.

For a new or repaired verification, the runner executes the final TypeScript in Playwright's output directory for this attempt. It uses the same loader, read-only page and judge as replay. Only a passing verification reaches the store or produces a change for review. If the check fails, the report includes the attempted code. A failed repair leaves the previous file intact.

## Regenerating steps

A missing step is generated and a failing one is diagnosed, unless the store's `updates` stop it. To regenerate steps, delete their files from `.intent`, and the next run generates them again.

Configuration lives only in `playwright.config.ts`, in the intent options passed to `use.intentConfig` and the reporter.

## Failures

Retries are the only rewind, because a fixture can't restart a test. Unless the store's `updates` stop it, the agent diagnoses each failure on the live page and returns one decision:

| Decision          | `intent.do`                                        | `intent.verify`                               |
| ----------------- | -------------------------------------------------- | --------------------------------------------- |
| `repair`, `ready` | Replace the step                                   | Replace the step only after the repair passes |
| `repair`, `dirty` | Replace the step and fail so a retry can replay it | Keep the original and fail                    |
| `regenerate`      | Delete named steps and fail                        | Delete named steps and fail                   |
| `fail`            | Keep the original and fail                         | Keep the original and fail                    |

A retry generates deleted steps again. A repair suggested during teardown cannot run a verification on the live page, so the runner keeps the existing verification.

`use.intentConfig.context` adds text to the diagnosis, like Endform's failure history.

The agent's reasons appear in the run output and as `intent` annotations, and each diagnosis attaches a transcript. If the diagnosis itself fails, the test keeps its own error.

Hitting the turn or time limit, or a model error, says nothing about the app, so the built-in agent ends with a `fail` that names the limit or error. While generating, the test fails with that reason and nothing goes on to diagnose it. During a diagnosis, the test keeps its own error. Either way, no steps change.

The library enforces these limits, whatever the agent asks for:

- `ready` only continues the attempt when nothing in the step could have changed the page before the failure. That's read from the failing line: only assertions may come before it. Otherwise it's treated as `dirty`. Comparing ARIA snapshots doesn't work, because pages keep loading while a step waits.
- `regenerate` can only touch steps that ran in the current test.
- Failures outside a step can't `repair`. They're diagnosed in the fixture's teardown, along with test timeouts inside a step, so these can only prepare the next attempt.

When failures can be diagnosed, a replayed step gets a 15 second action timeout if `use.actionTimeout` isn't set, so a stale locator doesn't use up the whole test timeout.

A repair that changes a step's assertions is listed in the run output, but isn't blocked.

## Delivering changes

With `allow()` or `refuse()` none of this happens: there are no records, and no test fails on purpose.

In CI, `refuse()` stays red until someone reruns locally, and `allow()` goes green on code nobody reviewed that's lost with the machine. `commit()` and `propose()` make CI produce a fix someone can review.

A change is delivered if its test ended up passing. The next CI run on the branch may be the first to replay a saved action in full. Every saved verification has already passed once.

| Policy      | Once the test passes                          | Run                    |
| ----------- | --------------------------------------------- | ---------------------- |
| `commit()`  | Nothing more. It's flaky if it needed a retry | Green                  |
| `propose()` | The fixture's teardown fails the attempt      | Red until it's applied |

The worker attaches an `intent-change` record for each write, delete and diagnosis. A write's record includes the step's source, so the report alone carries a run's changes. The delivery job doesn't need `.intent` restored, and a shard's out-of-date copy can't replace another shard's fix. The reporter works out the policy from its own options and environment, so a merge job resolves `{ local, ci }` with its own `CI` variable.

For `propose()`, a marker in the project's output folder records that the test saved a change, because a retry is a new process. That tells a passing retry from a normal flaky test. The first attempt clears it, so nothing carries over between runs. An attempt that passed and was failed on purpose attaches `intent-passed`, so the reporter knows it passed, and any retries left fail straight away.

An attempt only gets one diagnosis, so each broken step past the first needs a retry, as does anything `dirty`. A test that runs out of retries fails, and its changes are left out.

### The reporter

```ts
reporter: [["list"], ["playwright-intent/reporter", intentConfig]],
```

Gathering a run's fixes needs something that sees every test. A reporter is the only hook that works on plain Playwright, sharded CI and Endform: `globalTeardown` runs before results exist, and Endform removes it on lambdas. `playwright merge-reports` runs reporters too, so sharded CI gets one set of changes. Playwright's plugin hook, `config["@playwright/test"].plugins`, is private and wouldn't run under `merge-reports`.

It's an explicit line, and only `commit()` and `propose()` need it. The fixture doesn't check for it, because a sharded run's reporter is in the merge job. A reporter given no options looks at `use.intentConfig` in each project when the tests run, and throws `IntentConfigError` if the store delivers its changes. Under `merge-reports`, `use` is stripped, so there's nothing to check.

- A change counts as passed when an attempt saved it and that attempt or a later one of the same test passed.
- Browser projects share steps, so a file that a failed test also wrote is left out.
- Only keys inside `.intent` count. Records come from workers that run model-written code.
- Repository paths come from `config.configFile`, which `merge-reports` sets from `-c`.

The reporter prints the changes from passing and failing tests, and the diagnoses.

### Delivering through GitHub

On a `pull_request` run in GitHub Actions, the reporter delivers the changes from passing tests:

- `commit()` creates one commit on the pull request's head through the API. A `pull_request` run checks out a merge commit, so a plain `git push` would push the wrong thing. If the head has moved since the tests ran, nothing is committed.
- `propose()` keeps one comment up to date, describing each fix above a collapsed patch built as a `git diff` against the pull request's head. Inline suggestions won't work, because the broken step file usually isn't in the pull request's diff. Failures the agent left alone are listed there too, and when a later run has nothing to propose the comment says so.

| Policy      | `permissions:`         | Notes                                      |
| ----------- | ---------------------- | ------------------------------------------ |
| `propose()` | `pull-requests: write` | Nothing lands until a person applies it    |
| `commit()`  | `contents: write`      | The bot's commit needs its CI run approved |

A run delivers from the job that ran the tests, so a single job with the permissions above and `GITHUB_TOKEN` is enough. One shard only sees part of a run, so it never delivers. Sharded runs, and Endform's CI job, deliver from `playwright merge-reports`, with the reporter in the config passed to `-c`.

Pull requests from forks and Dependabot get a read-only token and no secrets, so both policies act as `refuse()` there.

## Setting up a project

`playwright-intent init` edits an existing Playwright project, so it works on top of `npm init playwright` and on suites that have grown their own fixtures. `create-playwright-intent` calls the same code, so that `npm init playwright-intent` works too.

- The config is edited, not regenerated. The exported object is found with the copy of Babel that Playwright parses tests with, from `playwright/lib/transform/babelBundle`, so the command bundles no parser. Only the missing parts are added as text, so formatting and comments survive. A part that isn't a literal, like a conditional `reporter`, is left for the user with the exact code to add.
- That Babel isn't documented. If it can't be loaded, the config and import changes are left for the user, and everything else still happens.
- Nothing is added to the user's project but `playwright-intent`. `.env` is loaded with Node's `process.loadEnvFile`, and prompts use `node:readline`.
- Fixtures keep working because of one rule: every import of `test` from `@playwright/test` becomes one from `playwright-intent`. A fixture or option already called `intent` or `intentConfig` stops it before anything is written.
- Every answer is gathered before anything is written, and the install runs last. Each part checks whether it's already done, so running it again only adds what's missing.
- It only prompts with a TTY. Otherwise it takes defaults, and stops with the command to run when it can't choose, so agents and scripts can run it. The key is read from the environment or `.env`, and never taken as an option.
- It asks which provider to use: the Gateway, OpenAI, Anthropic or Google. Without a terminal, it takes `--provider`, or the first provider whose key is set, or the Gateway. The provider's package is pinned to the major version that matches this library's `ai`.
- It checks the key by looking up the model, with the Gateway's credits and model list or the provider's models endpoint, which costs nothing. A network error skips the check.

## Defaults taken for the MVP

- `intent.do` returns nothing. Hand-written Playwright reads values from the page.
- Closing assertions are optional for actions.
- Agent limits are 30 turns and 3 minutes.
- Support is Node 24 and Playwright `>=1.60`.

## Later

See [open-questions.md](open-questions.md) for postponed questions, and [step-quality.md](step-quality.md) for what trials showed about the agent's code. Also postponed:

- Branch handling for remote stores: `isolated()`, which keeps a branch's changes in its own zip on top of main, and `merged()`, which promotes them after the merge. Also `prComment()`, to post what changed on the pull request.
- Pruning test folders from `main.zip` once their tests are renamed or deleted, so it can't grow forever.
- Sharing steps between tests, and separate caches per browser project.
- Pruning orphaned files, and letting steps import helpers.
- Setting up CI in `init`: passing the key to the workflow, and the permissions `commit()` and `propose()` need.
- A summary reporter, and type-checking step files.

### Using a ChatGPT plan

Users could generate steps on their ChatGPT plan instead of an API key, through OpenAI's [Sign in with ChatGPT for open-source apps](https://developers.openai.com/siwc/token-sharing-open-source). This is a preview, and it needs a test against a real account before we commit to it.

- **API:** add `chatgptPlan("gpt-6-luna")` as an optional `playwright-intent/chatgpt` entry point, plus `npx playwright-intent login`. It returns a normal AI SDK model, so nothing else in the library changes.
- **Not `backend-api`:** OpenAI says not to call it, so don't copy the Codex-client approach used by `e2e`. Call `https://api.openai.com/v1/responses`. `@earendil-works/pi-ai` is a good MIT reference for the login flow.
- **Requests:** `@ai-sdk/openai` may need a custom `fetch` to meet the preview's rules: `store: false`, `stream: true`, no `system` role, namespaced or `additional_tools` tools, and no `max_output_tokens` or `temperature`.
- **Tokens:** refresh tokens rotate, so refreshes need a lock across Playwright workers.
- **Scope:** it covers open-source, locally hosted use. Hosted Endform needs OpenAI's [interest form](https://openai.com/form/sign-in-with-chatgpt-interest/), and CI should keep using API keys.
