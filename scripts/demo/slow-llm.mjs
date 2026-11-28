import { createServer } from "node:http";

/** Demo stand-in for the LLM API. It reads nothing: after a delay, every field is a gap. */
const DELAY_MS = 20_000;

createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => {
    body += chunk;
  });
  request.on("end", () => {
    const fields = JSON.parse(body).response_format.json_schema.schema.required;
    const answer = {
      value: null,
      evidence: null,
      reason: "Demo stand-in: it does not read the document.",
    };
    const content = JSON.stringify(Object.fromEntries(fields.map((field) => [field, answer])));
    setTimeout(() => {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(
        JSON.stringify({
          id: "demo",
          object: "chat.completion",
          created: 0,
          model: "slow-demo-stand-in",
          choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }],
        }),
      );
    }, DELAY_MS);
  });
}).listen(4000);
