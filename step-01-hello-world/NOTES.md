https://learn-mcp-step-01.habdevsworkers.workers.dev/mcp

# Step 01 Notes: Hello World MCP server

A minimal remote MCP server on Cloudflare Workers (Streamable HTTP at `/mcp`, no auth) with two tools, `greet` and `get_time`. Worker name: `learn-mcp-step-01`.

## How it works

- `src/index.ts` creates the handler **once**, with `createMcpHandler(createServer)`. It holds no request data.
- `src/server.ts` is the factory. The handler calls it on **every request**, so each request gets a brand-new `McpServer` with the tools registered. Nothing about a request lives in module scope, so any copy of the Worker can answer any request.
- `src/tools/greet.ts` and `src/tools/get-time.ts` each define a Zod 4 input and output schema, a description written for the model, and annotations (`readOnlyHint`). `get_time` returns a recoverable error, with a hint, for an unknown time zone.
- The 2026-07-28 spec has no `initialize` handshake and no session header. Each request carries what the server needs.

## Run, test, deploy

Run everything from inside `step-01-hello-world/`.

```bash
npm install
npm run dev          # local Worker at http://localhost:8787/mcp
npm run typecheck    # wrangler types && tsc (type-check only, nothing is emitted)
npm test             # Vitest in the Workers runtime
npm run deploy       # wrangler deploy (publishes a public URL)
```

- **Inspect locally:** with `npm run dev` running, start `npx @modelcontextprotocol/inspector`, choose **Streamable HTTP**, enter `http://localhost:8787/mcp`, then **Connect**, **Tools**, **List tools**.
- **Tests** (`test/stateless.test.ts`): `tools/list` works with no handshake; 20 concurrent `greet` calls each get their own name back; an unknown time zone returns a recoverable error. I checked that the concurrency test fails (HTTP 500) when one `McpServer` is shared across requests.
- **Deploy:** run `npx wrangler login` once (sign in to dash.cloudflare.com in your browser first), then `npm run deploy`. A new account registers a `workers.dev` subdomain on the first deploy. A brand-new subdomain can give TLS errors for a minute or two.
- **Secrets:** this step has none. `.dev.vars` is git-ignored and `.dev.vars.example` holds placeholders only.

## Connect from Claude and ChatGPT

- **Claude:** Customize → Connectors → **+ Add** → **Add custom connector**. Paste the URL above, set **Sign-in method** to **No sign-in**, click **Add**. Turn it on for a chat with **+** → **Connectors**.
- **ChatGPT:** `chatgpt.com/plugins` → plus button → **Add custom MCP server**. Paste the URL, choose **No authentication**, **Create as a plugin**, then type `@` in a chat to use it.
- Test prompt: `Use the greet tool to greet Amina, then use get_time to tell me the time in Lahore.`

## Results

- [x] Works in Claude (screenshot: `claude.png`)
- [x] Works in ChatGPT (screenshot: `chatgpt.png`)

## Practice questions

Practice: (write your ten answers here, for example `1 B, 2 D, …`, before you open the answers)

## Reflection

1. What I learned: how to deploy the worker on cloudflare and how to connect them with chatgpt and claude.ai
2. What was hard and how I got past it: as a working nothing was hard in it or hurdle.
3. What I will learn next on my own: I learned about wrangler, why are we using cloudflare at all.
