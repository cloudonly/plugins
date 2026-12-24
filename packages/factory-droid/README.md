# Factory Droid CLI

Use your local Factory Droid installation as a model provider in Magpie or OpenCode. The plugin starts `droid exec --output-format acp` and exchanges Agent Client Protocol (ACP) messages over standard input and output. The [`factory` provider](../factory) connects directly to Factory's API using a device login or API key. Both providers draw on the same quota when they use the same Factory account.

## Installation and sign-in

1. Install Droid on the machine that runs Magpie or OpenCode. Check that `droid exec --help` lists `acp` as an output format and supports `--only-tools` with `MCP:<server>` selectors. The plugin checks `PATH` and then `~/.local/bin`. Set `FACTORY_DROID_BIN` to use a specific executable.
2. To install from this repository, run `magpie plugin add ./packages/factory-droid` at the repository root.
3. In **Providers**, select **Factory Droid (local CLI)**. Choose **Use local Droid login** if you have already signed in to Droid as the same operating-system user. To use a key, choose **Factory API key** and enter it. You can also set `FACTORY_API_KEY` in the host environment and choose **Use local Droid login**.
4. Select `factory-droid/default` for Droid's default model, or `factory-droid/<model-id>` for a specific model. Droid supplies the model list for the signed-in account. For models with adjustable reasoning effort, the plugin lists the available levels and applies your selection to the ACP session.

## Where the sign-in is kept

- **Use local Droid login**: the sign-in is Droid's own for the operating-system user. The plugin does not read or copy it. It starts `droid`, which uses it, and to tell when the login changed it checks only the metadata of the credential files under `~/.factory`. In place of a secret, the plugin saves a fixed marker, so the host lists the account as signed in.
- **Factory API key**: the key is kept wherever the host keeps provider sign-ins. OpenCode keeps it in `~/.local/share/opencode/auth.json`, and magpie in `plugin-auth.json`. The plugin passes the key to each Droid process in the `FACTORY_API_KEY` environment variable, and sends it to Factory to read the quota windows.

The model catalog of API key accounts, isolated API-key homes and the session checkpoints described below are stored under `$XDG_CACHE_HOME/magpie/factory-droid`, which is `~/.cache/magpie/factory-droid` by default. Neither catalogs nor checkpoints hold the sign-in or the message text. Unless `FACTORY_HOME_OVERRIDE` is already set or `FACTORY_DROID_ISOLATE_HOME=0` is configured, each API-key account runs Droid with its own clean `HOME` and `FACTORY_HOME_OVERRIDE` so personal skills, hooks and MCP servers are not injected into gateway requests. Each live session also has a working directory under the system's temporary directory, with its tool definitions and transient tool requests and results. The plugin removes that directory when the Droid process closes normally, sweeps stale temp directories left by dead hosts, and prunes expired bridge-created session folders under `.factory/sessions` without touching interactive Droid sessions.

## Using Factory models from Codex

After setup, select `factory-droid/deepseek-v4.1-flash-1017` in Codex if your Factory account has access to that model. You can use the same API key you use with the direct provider.

The `factory` provider builds HTTP requests for Factory's model endpoints from the client's messages, tool definitions and history. An adapter update can fix a known incompatibility. Factory evaluates each request, so a later turn or a change upstream can still cause a refusal on the same plugin version. With `factory-droid`, the installed Droid CLI builds the upstream model request. Factory's account permissions and usage policies apply to both providers. See [the report about version 0.1.58 of the direct provider](https://github.com/magpie-community/plugins/issues/1603).

## Model discovery

`magpie plugin list` shows how many models the plugin discovered. The gateway's `/v1/models` endpoint lists the models selected in Magpie for clients to use.

The plugin uses the context and output limits reported by Droid when available. For known models without those fields it uses the limits from the Factory provider. Unknown models keep the host defaults.

With an API key, the plugin caches model names, limits, image support and reasoning levels by account and Droid executable. A new process can reuse a catalog less than a minute old. After that, a lookup starts a background refresh. If the refresh fails temporarily, the plugin can serve a catalog up to 24 hours old. If Droid rejects the credentials, the plugin clears that account's cache. The first lookup returns the chat models as soon as Droid lists them. If Droid takes more than six seconds to list any models, it returns a provisional default entry. While image support is still being checked, the plugin marks the chat list as provisional so Magpie can keep its previous model selections. Only the complete catalog is saved to disk. A refresh keeps serving the previous complete catalog until the new one is ready.

With only a local Droid login, the catalog stays in memory. The plugin refreshes it when the local credential files change. If those files do not identify the login, each lookup checks the current account independently. After a provisional lookup finishes in the background, the next lookup waits for its own chat and image checks so it can return a complete list for the current login. Tool calls use history replay when the login cannot be identified.

OpenCode 2 can show chat models at startup while Droid checks image support. After a sign-in or account switch, OpenCode 2 reads the catalog only once. The plugin waits for that account's image check on this read so the image model appears without restarting OpenCode.

## Messages and tools

The plugin accepts Anthropic Messages requests and returns JSON or server-sent events (SSE). It reads the top-level system instructions and the `system`, `developer`, `user` and `assistant` messages in order. It accepts inline base64 images, text documents, search results and tool references. It passes document URLs to the model as links. Setting `thinking.type` to `disabled` hides thinking blocks in the response. A final assistant message containing only text acts as a prefill for the model to continue.

The request's `tools` array defines the tools available to Droid. The plugin exposes them through a temporary stdio MCP server and returns a `tool_use` block for each call. Tool names must be unique. If a name would exceed the 64-character limit after MCP qualification or contains unsupported characters, the relay gives it a short alias. The client receives the original name. Parallel calls can appear in one assistant response. Append that response to the conversation, execute the tools in the client and return a `tool_result` for every call ID in the batch. The results can span several user messages in the same request, arrive in any order and include accompanying instructions. Missing, duplicate or unknown IDs return HTTP 400. Correct the batch and retry.

When the history and configuration match, the plugin delivers each result to the waiting call. Moving cache markers, changing `max_tokens`, filling declared schema defaults on echoed `tool_use` inputs (such as `Edit`'s `replace_all: false`) or stripping a redundant leading `cd <workDir> &&` in `Bash` when `x-magpie-work-dir` matches preserves the call and its conflict guard. Strict client tool schemas (`additionalProperties: false` or `required` fields) are validated before relaying so Droid can self-correct unexpected arguments in the same turn, returning HTTP 502 if retries are exhausted. Droid can then use the result, request another tool or answer. If Droid accepts prompts while a turn is running, the plugin also delivers accompanying user instructions and subsequent system messages to that turn.

Droid controls sampling, the output token limit and stop sequences. The `/v1/messages/count_tokens` endpoint estimates input locally from the UTF-8 text size, tool definitions and image count.

## Session reuse and recovery

A stable `x-magpie-session` lets a follow-up send only new messages. The plugin checks the account, session, working directory, subagent, request configuration and conversation history. Reordering tools, changing cache markers or switching to another explicitly selected model can reuse a conversation. For reasoning effort, `x-magpie-effort` takes precedence over `output_config.effort`, followed by `reasoning_effort` and `thinking.budget_tokens` (disabled when `thinking.type` is `"disabled"`). Models without a `thought_level` setting ignore global effort overrides; Droid may keep or adjust the current effort when the selected model does not offer the requested level. If Droid reports a different level for a setting it lists as supported, the plugin returns HTTP 502. Switching back to the default model, clearing an explicit effort, changing tool definitions or editing the history causes the plugin to rebuild the context.

Each plugin process keeps up to 16 sessions (`FACTORY_DROID_MAX_SESSIONS` overrides this limit). An idle session stays available for two minutes. While waiting for client tools, the plugin pauses the ACP prompt timer. It allows ten minutes or the longest integer `timeout` in the batch's tool arguments (milliseconds), whichever is greater, capped at 30 minutes. It adds one minute for the client to return a result or a background job ID. A tool requesting 15 minutes therefore gets a 16-minute window. The client controls its own execution deadline.

The relay sets Droid's [MCP tool timeout](https://docs.factory.com/harness/mcp) to 32 minutes so the plugin can close the waiting process first. If Droid cancels an outstanding MCP call earlier, the plugin stops that prompt to avoid further model calls while the client is still working. This does not stop the client's job. Return the results with the original call IDs to resume the session or replay the history. Continuing the same conversation without returning the results also releases the waiting process.

If the client disconnects after delivering a tool result, the plugin waits up to two minutes for the answer. Retrying the same request can retrieve that answer with its original message and call IDs. An identical request still running on its original connection, or conflicting results for the same call, returns HTTP 409. The conflict check also applies to late results handled by session resume or history replay. A failure before delivery leaves the result available for a corrected retry. The retry cache holds up to 32 responses, each limited to 512,000 bytes. For larger replies the plugin keeps computing the history digest as text arrives and drops its retry copy. The conversation can continue in the live session or from a checkpoint. An immediate retry of the original request returns HTTP 409.

When Droid advertises `session/resume`, the plugin saves a checkpoint for completed turns with a stable session ID and for steps waiting on tool results. A checkpoint matches the account, request configuration and history digest. It records the usage already reported and omits the message text. The plugin keeps up to 128 checkpoints, valid for 24 hours.

After a restart or eviction, the plugin tries to resume the Droid session in its original temporary directory and sends the new input. If the previous process exited while waiting for a tool, the new process sends the relevant call and its client-supplied result to the resumed session. If the directory is busy or Droid declines to resume, the plugin replays the client's history. Older exchanges have a default replay budget of 4 MiB, configurable with `FACTORY_DROID_REPLAY_BYTES`. When one task exceeds that budget, the plugin drops the oldest complete tool batches and marks each gap. If a user starts a new task without answering a tool call, replay keeps the new task as its goal. It always keeps the task description, system and developer instructions and the latest batch with its results, even if those alone exceed the budget.

The plugin closes the child process and removes its temporary directory when the session ends, is cancelled or expires. Droid retains its own session records according to the Factory configuration.

## Tool permissions

The plugin uses `--only-tools` to select tool discovery and the temporary MCP relay for chat. Some models in Droid 1.40.0 use `Script` even for tool discovery. When the client supplies tools, the plugin allows this wrapper. Droid runs the [`PreToolUse` hook](https://docs.factory.com/harness/hooks) on each nested call too. The hook blocks Droid's own file and shell tools, `WaitFor` and unrelated MCP servers. Only client tools declared for that session can receive one-time ACP approval. Without client tools the hook blocks all chat tool calls, including `Script`.

When the gateway runs on another machine, the client still performs file operations. If Droid reports a blocked local tool, check that the client supplied a suitable tool and retry through the client's MCP server. Keep the hooks enabled. The host must allow Droid to run them. Organization policy can disable user and project hooks. The temporary directory provides a working directory, and operating-system isolation depends on the host.

## Usage and account quotas

At each tool call or final answer, the plugin reads the Droid session's cumulative `tokenUsage`. It reports the increase in input, output, cache-read and cache-write tokens in both JSON and SSE responses. When ACP supplies all four counts, the plugin can report the increase immediately. If any count is missing, including cache reads or writes, the plugin waits up to 150 milliseconds for the session file to update. A later file update counts only tokens still outstanding. Fields missing from both sources show zero. Retrieving an answer that the client has already received adds zero usage.

Before resuming a checkpoint, the plugin reads any additional usage Droid recorded while waiting for the client. It adds that difference to the next response even when Droid declines the resume and the client history has to be replayed. If the client never returns, there is no further response on which to report late usage.

With a Factory API key, `magpie quota factory-droid` shows the account's Standard and Droid Core quota windows, plus its extra usage balance when positive. The direct provider shows the same account quota. With only a local Droid login, use `/status` in Droid to check the quota.

Magpie matches Droid Core windows to the verified Core model IDs and Standard windows to all other models (`notModels: CORE`), so newly released Frontier models and `default` stay governed by Standard limits. Enable the **Standard usage only** (`standard_only`) plugin option in Magpie (or set `FACTORY_DROID_STANDARD_ONLY=1`) to stop routing an account whenever any Standard window is exhausted. When extra usage is enabled and has a positive balance (and `standard_only` is off), Magpie still displays the subscription windows and can route requests to the account after a window is exhausted. Invalid API keys report `signIn: "expired"` and `X-Magpie-Sign-In: expired`; pre-stream `429` responses preserve HTTP `429` and `Retry-After` even for SSE requests.

## Web search and images

Search and image requests prefer an available DeepSeek Flash model to select the native tool. If Droid rejects that model choice, the plugin can continue with the current model. Authentication failures, rate limits and service outages still reach the host.

Run `magpie search add factory-droid` to enable Droid's native WebSearch in Magpie. Results include the page title, URL and snippet returned by the tool.

If the installed Droid exposes GenerateImage, the catalog includes `factory-droid/droid-image`. It uses the image model configured in Droid for the account and supports the OpenAI-compatible `/v1/images/generations` and `/v1/images/edits` endpoints. Both return `b64_json`.

For edits, submit one to four PNG or JPEG references as multipart files or JSON data URLs, up to 5 MiB per image. A request can produce one to four images, with up to two Droid processes working at once per request. Droid passes `size` to the model as the requested dimensions, saves generated images in its local image directory and enforces the organization's image model restrictions. See [Factory's image generation documentation](https://docs.factory.com/droid-cli/image-generation).

## Development

Run `bun test packages/factory-droid scripts/opencode2.test.mjs` from the repository root. The tests use a fake CLI. After the direct Factory provider changes its model limits or billing pools, run `bun packages/factory-droid/sync-models.mjs` to regenerate the bundled model data.

For an optional check with an authenticated local CLI, run `bun packages/factory-droid/test/cli-smoke.mjs`. This opens an ACP session, reads the model catalog, checks a project startup hook and verifies which tools Droid lists with an MCP selector. It sends no model prompt. Add `--project-only` to compare the relay count without registering the server again in `session/new`. On macOS with Droid 1.40.0 both runs showed one relay after initialization and two after session creation. Each relay watches for results only while it has outstanding calls.
