/** Consume decoded chunks from fetch or XHR, including a last line without a newline. */
export function ndjsonReader<T>(onEvent: (value: T) => void) {
  let partial = "";
  function emit(line: string) {
    if (line.trim()) onEvent(JSON.parse(line) as T);
  }
  return (chunk: string, done: boolean) => {
    let start = 0;
    for (let end = chunk.indexOf("\n"); end !== -1; end = chunk.indexOf("\n", start)) {
      emit(partial + chunk.slice(start, end));
      partial = "";
      start = end + 1;
    }
    partial += chunk.slice(start);
    if (done) {
      emit(partial);
      partial = "";
    }
  };
}
