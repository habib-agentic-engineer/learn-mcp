import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { createServer } from "./server";

// Created once, when the Worker starts. It holds no request data: it only
// remembers the factory, and calls it again for each incoming request.
// The factory does not receive env, so it reads the binding from
// cloudflare:workers at call time (once per request, never cached).
// handler.notify publishes list-changed events to open subscriptions/listen
// streams. The factory runs per request, after `handler` exists, so it can hand
// the notifier to the tools.
const handler: StatelessMcpHandler = createMcpHandler(() => createServer(env.NOTES, () => handler.notify));

export default {
  // The handler answers POST /mcp (its default route) and returns 404 elsewhere.
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
