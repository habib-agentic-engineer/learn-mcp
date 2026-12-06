import { McpServer } from "@modelcontextprotocol/server";
import { registerGetTime } from "./tools/get-time";
import { registerGreet } from "./tools/greet";

// Called by createMcpHandler on EVERY request. It builds a brand-new server so
// nothing about one request can leak into another.
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "1.0.0",
  });

  registerGreet(server);
  registerGetTime(server);

  return server;
}
