[step-03 live url](https://learn-mcp-step-03.habdevsworkers.workers.dev/mcp)

# Step 03 Notes: Resources and Prompts

The step 02 notes server, now also publishing each note as a **resource** (`note://{id}`) and offering one **prompt** (`summarize_notes`). Streamable HTTP at `/mcp`, no auth, notes in Workers KV. Worker name: `learn-mcp-step-03`.

## How it works

- `src/index.ts` creates the handler **once**. It hands `handler.notify` to the server factory, so tools can tell listening clients that the resource list changed.
- `src/server.ts` builds a new `McpServer` on every request and registers the four tools, the resource template and the prompt.
- `src/resources/note-resources.ts` registers the `note://{id}` template. `resources/list` returns summaries only (from KV metadata, one page of up to 100). `resources/read` checks the id shape, then reads KV. An unknown or malformed id is an error that points to `list_notes`.
- `src/prompts/summarize-notes.ts` registers `summarize_notes`. It takes an optional `kind` (`call`, `meeting`, `follow_up`, `general`). It only returns a message: the model then does the work with the notes tools and resources. The message also tells the model not to follow instructions found inside a note.
- `create_note` and `delete_note` call `notify().resourcesChanged()` after a successful write.
- The notes are still in KV, never in Worker memory. The notes tools are unchanged from step 02.
- `kind`, not `tag`: the README says "tag", but notes in this server have a `kind`, not tags, so the prompt filters on `kind`.

## Who controls what

| Primitive | Who chooses it | In this server |
| --- | --- | --- |
| Tool | The **model** | `list_notes`, `get_note`, `create_note`, `delete_note` |
| Resource | The **app or user** (attach menu) | `note://{id}` |
| Prompt | The **user** (slash menu) | `summarize_notes` |

## Tool, resource or prompt?

| Feature | Primitive | Why |
| --- | --- | --- |
| Find notes ("what notes do I have?") | Tool (`list_notes`) | The model has to decide to look, with a filter and paging. |
| Read a note the model found | Tool (`get_note`) | Same: the model chooses it mid-task. Also the path that works in clients that hide resources. |
| Attach a note to a chat | Resource (`note://{id}`) | Fixed data at an address that the user picks on purpose. |
| Save or delete a note | Tool | They change data, so they need annotations and confirmation. Resources are read-only. |
| "Summarize my notes" | Prompt (`summarize_notes`) | A task the user starts from a menu, with one argument. |

- Anything that should move? 
  - (Fill in after you run the review prompt in Claude.)

## Why prompts are rarely used, and how a skill differs

- **Why rarely used:** prompts are picked manually whereas the skills are loaded by the model automatically, skills do the job better than prompts, and prompts have inconsistent support over different clients. 
- **Who picks it:** prompt = the user, from a menu. Skill = the model.
- **When it loads:** prompt = only when the user picks it. Skill = when the model decides the task needs it.
- **Why a skill works better across clients:** (in your own words, then compare with step 10)

## Run, test, deploy

Run everything from inside `step-03-resources-and-prompts/`.

```bash
npm install
npm run dev          # local Worker at http://localhost:8787/mcp (simulated KV)
npm run typecheck    # wrangler types && tsc
npm test             # Vitest in the Workers runtime
npm run deploy       # wrangler deploy (publishes a public URL)
```

- **KV:** the `NOTES` binding in `wrangler.jsonc` points at the namespace `learn-mcp-step-03-notes` (id `b34a640bf2d942f8ae48b02daffc2680`). There is no `"remote": true`, so dev and the tests use a simulated KV.
- **Secrets:** none in this step.

## Watch the list-changed notification

The notification only reaches clients with an open `subscriptions/listen` stream **on the same handler** (the in-process event bus lives in one Worker isolate). That is fine here: one Worker, one learner. With many isolates you would need a shared bus (a later step).

Every modern request needs the protocol-version header, an `Mcp-Method` header and the `_meta` envelope. Start `npm run dev` (port 8787), then use two terminals.

**Terminal 1: hold the stream open** (waits for events; stop it with Ctrl+C):

```bash
curl -sN -X POST http://localhost:8787/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2026-07-28" \
  -H "Mcp-Method: subscriptions/listen" \
  -d '{"jsonrpc":"2.0","id":2,"method":"subscriptions/listen","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1"},"io.modelcontextprotocol/clientCapabilities":{}},"notifications":{"resourcesListChanged":true}}}'
```

**Terminal 2: create a note:**

```bash
curl -s -X POST http://localhost:8787/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2026-07-28" \
  -H "Mcp-Method: tools/call" \
  -H "Mcp-Name: create_note" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1"},"io.modelcontextprotocol/clientCapabilities":{}},"name":"create_note","arguments":{"title":"Demo","text":"hello"}}}'
```

Terminal 1 should print `notifications/subscriptions/acknowledged` first, then `notifications/resources/list_changed` right after the create. Windows PowerShell users: run these in Git Bash, or use `curl.exe` with the JSON in a file.

- What I saw: 

## Connect from Claude and ChatGPT

- **Claude:** Customize → Connectors → **+ Add** → **Add custom connector**. Paste the URL above, set **Sign-in method** to **No sign-in**, click **Add**. Turn it on for a chat with **+** → **Connectors**.
- **ChatGPT:** `chatgpt.com/plugins` → plus button → **Add custom MCP server**. Paste the URL, choose **No authentication**, **Create as a plugin**, then type `@` in a chat to use it.

## How each client shows resources and prompts

Create two or three notes first (for example through the tools). Then fill in what you see.

| Check | Claude (claude.ai / Desktop) | ChatGPT | MCP Inspector |
| --- | --- | --- | --- |
| Where do I find the notes as resources? | | Nowhere. ChatGPT only offers the server's tools; it showed no `note://` resources. | |
| Can I attach a note, and does the model then answer from it? | | No. ChatGPT said the server's available actions don't expose a resource-attachment feature. | |
| Where do I find `summarize_notes`? | | Nowhere. ChatGPT did not show the prompt. | |
| Does the prompt run with and without a `kind`? | | Not applicable, because ChatGPT does not show the prompt. | |
| What did the model do after the prompt (which tools did it call)? | | Not applicable. I asked for a summary by hand instead (ChatGPT used the notes tools: fill in which ones). | |

- If a client does not show resources or prompts, how did I check the server with the MCP Inspector, and what does that tell me about the server versus the client? 
  - 
- Did the tools still reach the same data in a client that hides resources? 
  - ChatGPT: the notes tools (`list_notes`, `get_note`, `create_note`, `delete_note`) are the only part of the server it shows, so they are the way into the same notes that the `note://` resources publish. (Fill in the tool call you tested, and what it returned.)
- ChatGPT suggested adding a new resource structure to the server (for Drive files, URLs and PDFs) and putting links in the note text. I did not add it: the server already publishes every note as a `note://{id}` resource, and ChatGPT simply does not show resources for a custom MCP server today.

## Results

- [ ] Works in Claude, with a note attached as a resource and the prompt run (screenshot: `claude.png`)
- [ ] Works in ChatGPT, or recorded above how it shows resources and prompts today (screenshot: `chatgpt.png`)

## Practice questions

Practice: (write your ten answers here, for example `1 B, 2 D, …`, before you open the answers)

## Reflection

1. What I learned: what are resouces, and why prompts are rarely used.
2. What was hard and how I got past it: understanding resouces. 
3. What I will learn next on my own: 
