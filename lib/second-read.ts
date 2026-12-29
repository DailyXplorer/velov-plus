export function createSecondRead(refused: (error: unknown) => boolean, writesDone: () => Promise<unknown> = async () => {}) {
  const running = new Set<Promise<unknown>>();
  function track<T>(read: () => Promise<T>): Promise<T> {
    const attempt = read();
    const done = () => { running.delete(attempt); };
    running.add(attempt);
    attempt.then(done, done);
    return attempt;
  }
  return async <T>(read: () => Promise<T>): Promise<T> => {
    try { return await track(read); }
    catch (error) {
      if (!refused(error)) throw error;
      await Promise.all([Promise.allSettled(running), writesDone()]);
      return track(read);
    }
  };
}
