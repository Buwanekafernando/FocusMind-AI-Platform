export async function createExpressionWorker({ signal } = {}) {
  signal?.throwIfAborted();
  const worker = new Worker(new URL("./expressionWorker.js", import.meta.url), { type: "module" });
  let pending;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener("abort", close);
    worker.terminate();
    pending?.reject(new Error("Expression processing stopped."));
    pending = null;
  };
  const send = (message, transfers = []) => new Promise((resolve, reject) => {
    pending = { resolve, reject };
    try { worker.postMessage(message, transfers); }
    catch (error) { pending = null; reject(error); }
  });

  worker.onmessage = ({ data }) => {
    const request = pending;
    pending = null;
    if (data.error) request?.reject(new Error(data.error));
    else request?.resolve(data.result);
  };
  worker.onerror = (event) => {
    pending?.reject(new Error(event.message || "Expression worker stopped."));
    pending = null;
    close();
  };
  signal?.addEventListener("abort", close, { once: true });
  try {
    await send({ type: "initialize" });
    return {
      close,
      async detect(source, timestamp, crop) {
        if (closed || pending) throw new Error("Expression worker unavailable.");
        const frame = await createImageBitmap(source, crop.x, crop.y, crop.width, crop.height);
        if (closed) { frame.close(); throw new Error("Expression processing stopped."); }
        try { return await send({ type: "detect", frame, timestamp }, [frame]); }
        finally { frame.close(); }
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
