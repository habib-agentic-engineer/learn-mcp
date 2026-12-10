[step-02-tool-design live url](https://learn-mcp-step-02.habdevsworkers.workers.dev/mcp)

# Step 02 Notes: Designing Good Tools

A notes MCP server on Cloudflare Workers (Streamable HTTP at `/mcp`, no auth) with four tools, `list_notes`, `get_note`, `create_note` and `delete_note`, storing notes in Workers KV. Worker name: `learn-mcp-step-02`.

## How it works

- `src/index.ts` creates the handler **once**, with `createMcpHandler`. The factory does not receive `env`, so it reads the `NOTES` binding from `cloudflare:workers` on each request.
- `src/server.ts` builds a new `McpServer` on every request and registers the four tools.
- `src/notes-store.ts` is the only file that touches KV. A note is stored under `note:<id>` (12 hex characters), and its title, kind and date are also saved as KV metadata, so `list_notes` never has to load note text.
- `src/schemas.ts` holds the Zod output schemas. `src/errors.ts` holds the not-found error, which tells the model to call `list_notes`.
- Notes are in KV, not in memory, because Cloudflare runs many copies of the Worker and a note kept in one copy's memory is missing in another. KV is eventually consistent, so a new note can take up to about a minute to appear elsewhere.
- `src/bad-design/bad-note-tool.ts` is a deliberately bad tool. It is never registered. `COMPARISON.md` explains the difference.

| Tool | Reads or writes | Annotations |
| --- | --- | --- |
| `list_notes` | reads | `readOnlyHint: true` |
| `get_note` | reads | `readOnlyHint: true` |
| `create_note` | writes | `destructiveHint: false`, `idempotentHint: false` |
| `delete_note` | deletes | `destructiveHint: true`, `idempotentHint: true` |

## Run, test, deploy

Run everything from inside `step-02-tool-design/`.

```bash
npm install
npm run dev          # local Worker at http://localhost:8787/mcp (simulated KV)
npm run typecheck    # wrangler types && tsc
npm test             # Vitest in the Workers runtime
npm run deploy       # wrangler deploy (publishes a public URL)
```

- **KV:** the `NOTES` binding in `wrangler.jsonc` points at the namespace `learn-mcp-step-02-notes`. There is no `"remote": true`, so dev and the tests use a simulated KV.
- **Secrets:** none in this step.

## Connect from Claude and ChatGPT

- **Claude:** Customize → Connectors → **+ Add** → **Add custom connector**. Paste the URL above, set **Sign-in method** to **No sign-in**, click **Add**. Turn it on for a chat with **+** → **Connectors**.
- **ChatGPT:** `chatgpt.com/plugins` → plus button → **Add custom MCP server**. Paste the URL, choose **No authentication**, **Create as a plugin**, then type `@` in a chat to use it.

## Tool selection results

I typed each prompt without naming a tool. Fill in the tool the model called in each app, and mark whether it was right.

| # | Prompt | Right tool | Claude called | ChatGPT called |
| --- | --- | --- | --- | --- |
| 1 | What notes do I have saved? | `list_notes` |Called correctly | |
| 2 | Save a note: I called Ali at Karachi Foods and he wants a price list on Friday. | `create_note` |Called correctly | |
| 3 | What exactly did I write about Karachi Foods? | `list_notes`, then `get_note` |Have to tell it to use the mcp server, then it called the tool | |
| 4 | Delete the Karachi Foods note. | `list_notes`, then `delete_note` |Called correctly | |
| 5 | Read me the note with id abcdef012345. | `get_note` fails, then `list_notes` |Called correctly | |

- Did either app ask for confirmation before `delete_note`? Claude: Yes Claude did
- ChatGPT: 
- Did any prompt pick the wrong tool, or no tool? What did I change in the name or description, and did it help?
  - 

## Results

- [x] Works in Claude (screenshot: `claude.png`)
- [ ] Works in ChatGPT (screenshot: `chatgpt.png`)

## Practice questions

Practice: (write your ten answers here, for example `1 B, 2 D, …`, before you open the answers)

## Reflection

1. What I learned: 
2. What was hard and how I got past it: 
3. What I will learn next on my own: 
