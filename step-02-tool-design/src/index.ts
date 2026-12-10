import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { createServer } from "./server";

// Created once, when the Worker starts. It holds no request data: it only
// remembers the factory, and calls it again for each incoming request.
// The factory does not receive env, so it reads the binding from
// cloudflare:workers at call time (once per request, never cached).
const handler = createMcpHandler(() => createServer(env.NOTES));

export default {
  // The handler answers POST /mcp (its default route) and returns 404 elsewhere.
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
