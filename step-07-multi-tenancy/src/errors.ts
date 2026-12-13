// Errors the model can act on. A tool error is an ordinary result with
// isError: true, so the model reads it, and the message has to say what to try
// next. Throwing would give the model nothing but a generic failure.

// What goes in the logs when a query fails: the tool and Postgres's error code.
// The message is left out, because it can quote the values in the query.
export function logFailure(tool: string, error: unknown) {
  const code = (error as { code?: unknown }).code;
  console.error(`${tool} failed:`, typeof code === "string" ? code : error instanceof Error ? error.name : "unknown");
}

// The database failed or timed out. The real reason is logged on the server and
// never sent to the model: a driver message can name hosts, roles or tables.
export function salesDataUnavailable(tool: string) {
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text:
          `${tool} could not read the sales database just now (a connection problem or a query that took too long). ` +
          `Nothing was changed. Try the same call once more; if it fails again, tell the user the sales data is temporarily unavailable.`,
      },
    ],
  };
}

// The model asked for an option the chosen question does not have, for example
// a month for a question that covers all time. Say which questions do take it.
export function unsupportedOption(question: string, option: string, questionsThatTakeIt: string[]) {
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text:
          `The question "${question}" does not take a ${option}. Call it again without ${option}` +
          (questionsThatTakeIt.length > 0 ? `, or use one of the questions that does: ${questionsThatTakeIt.join(", ")}.` : "."),
      },
    ],
  };
}

// A 403 in tool form: the caller is signed in, but their role does not allow
// this tool. The message names the role they have and what to do, so the model
// can explain it to the person instead of retrying.
export function forbiddenForRole(tool: string, needed: "admin", actual: string) {
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text:
          `Forbidden (403): ${tool} needs the ${needed} role in your company, and your role is ${actual}. ` +
          `Nothing was returned. Ask an admin of your company to do this, or to change your role.`,
      },
    ],
  };
}

// The values passed the schema but do not make sense together.
export function invalidInput(message: string) {
  return { isError: true as const, content: [{ type: "text" as const, text: message }] };
}

// A write failed. It may or may not have committed (the connection can drop after
// COMMIT), so the advice is to retry with the same key, never a new one.
export function orderNotSaved() {
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: "create_order could not confirm the order. Call it again with the SAME request_key: that is safe and will not create it twice.",
      },
    ],
  };
}
