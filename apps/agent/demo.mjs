import { mkdtemp, writeFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  editTool,
  initialText,
  editedText,
} from "../../packages/protocol/demo.mjs";

// The caller owns the socket and removes the temporary directory after the lab.
export async function attachDemoAgent(socket, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), "tcf-cloud-demo-"));
  const file = join(directory, "tarefas.txt");
  await writeFile(file, initialText, { flag: "wx", mode: 0o600 });
  socket.addEventListener("message", async ({ data }) => {
    if (data === "pong") {
      options.onEvent?.({ type: "pong" });
      return;
    }
    let message;
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    if (message?.type === "quota_reached") {
      options.onEvent?.(message);
      return;
    }
    if (
      message?.tool !== editTool.name ||
      typeof message.id !== "string" ||
      !/^[a-f0-9-]{36}$/.test(message.id)
    )
      return;
    const temp = join(directory, message.id + ".tmp");
    let ok = false;
    try {
      await writeFile(temp, editedText, { flag: "wx", mode: 0o600 });
      await rename(temp, file);
      ok = true;
    } catch {
      // Only the final rename commits the replacement; clean any orphan temp file.
      await rm(temp, { force: true }).catch(() => {});
    }
    if (!options.suppressAck && socket.readyState === 1)
      socket.send(JSON.stringify({ id: message.id, ok }));
  });
  socket.accept();
  return { directory, file };
}
