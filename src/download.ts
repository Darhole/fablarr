export interface Torrent {
  hash: string;
  hashV1: string;
  name: string;
  savePath: string;
  /** rTorrent reports the torrent directory itself for multi-file jobs. */
  ownDirectory?: boolean;
  progress: number;
  /** Finished, and its files are in their final place. */
  done: boolean;
  problem: string | null;
  submitted?: number;
  failed?: boolean;
  active?: boolean;
  history?: boolean;
  shared?: boolean;
  /** Other jobs have paths we cannot compare. Keep the originals. */
  uncertain?: boolean;
  mayAlias?: (file: string) => boolean;
  tags?: string[];
  stopped?: boolean;
  finished?: boolean;
  ratio?: number;
  ratioLimit?: number;
  requireAll?: boolean;
  unknownGoal?: boolean;
  seconds?: number;
  minutesLimit?: number;
  jobId?: string | number;
}
export interface TorrentFile {
  entry?: import("./zip.ts").Entry;
  name: string;
  size: number;
  wanted: boolean;
}

export function torrent(id: string, name: string, savePath: string, progress: number, ready: boolean, error: unknown): Torrent {
  if (!/^[a-f0-9]{40}$|^[a-f0-9]{64}$/i.test(id) || typeof name !== "string" || !Number.isFinite(progress))
    throw new Error("Unexpected download details");
  const hash = id.toLowerCase();
  return { hash, hashV1: hash, name, savePath, progress, done: ready && !error && progress === 1,
    failed: !!error, problem: error ? "The client reports a download error" : null };
}
