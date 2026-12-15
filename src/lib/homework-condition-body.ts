export async function boundedBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  let bytes = 0;
  let text = "";
  const decode = new TextDecoder("utf-8", { fatal: true });
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) return JSON.parse(text + decode.decode()) as unknown;
      bytes += result.value.byteLength;
      if (bytes > 48_000) {
        await reader.cancel();
        return null;
      }
      text += decode.decode(result.value, { stream: true });
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}
