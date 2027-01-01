import { createServer } from "node:net";
import { sendRequest } from "../../src/http.ts";

const SIZE = 625_000;
/** Longer than the 4 seconds after which Bun acts on a limit of 1 second. */
const SECONDS = 5;

let received = 0;
const server = createServer((socket) => {
  socket.on("data", (chunk) => {
    received += chunk.length;
    socket.pause();
    setTimeout(
      () => {
        socket.resume();
        if (received >= SIZE) socket.end("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
      },
      (chunk.length / SIZE) * SECONDS * 1000,
    );
  });
});

server.listen(0, "127.0.0.1", async () => {
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("No port");
  const url = `http://127.0.0.1:${address.port}/`;
  const { status } = await sendRequest(url, { method: "POST", body: new Uint8Array(SIZE), idleTimeoutMs: 1000 });
  process.stdout.write(`received at least ${SIZE} bytes: ${received >= SIZE}, HTTP ${status}\n`);
  server.close();
});
