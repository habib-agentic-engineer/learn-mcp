import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created once, when the Worker starts. It holds no request data: it only
// remembers the factory, and calls it again for each incoming request.
const handler = createMcpHandler(createServer);

export default {
  // The handler answers POST /mcp (its default route) and returns 404 elsewhere.
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
