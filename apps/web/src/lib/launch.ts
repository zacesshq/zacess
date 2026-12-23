type LaunchQueue = {
  setConsumer(consume: (launch: { files: FileSystemFileHandle[] }) => void): void;
};

/** Hands over a file the installed app is asked to open, as from **Open with** in the file manager. */
export function receiveFile(open: (handle: FileSystemFileHandle) => void) {
  const queue = (window as Window & { launchQueue?: LaunchQueue }).launchQueue;
  if (!queue) return;

  // each file opens in its own window. A normal launch can arrive without a file
  queue.setConsumer(({ files }) => {
    if (files.length) open(files[0]);
  });
  return () => queue.setConsumer(() => {});
}
