// Barretenberg off the page's thread. The same file serves as the prover and as each of its helper threads.
import { barretenberg, helper } from "./bb.js";

let call, thread;
onmessage = async ({ data }) => {
  try {
    if (data.memory) {
      thread = await helper(data.module, data.memory);
      postMessage("ready");
    } else if (data.tid) thread.wasi_thread_start(data.tid, data.arg);
    else if (data.threads) {
      call = await barretenberg(data.module, data.threads, self.location.href);
      postMessage({});
    } else postMessage({ result: call(data.name, data.input) });
  } catch (e) {
    postMessage({ error: String(e.message ?? e) });
  }
};
