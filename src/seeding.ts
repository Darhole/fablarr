import type { Torrent } from "./download.ts";

export interface Rules {
  mode: "forever" | "client" | "limits";
  ratio: number;
  days: number;
  torrents: boolean;
  torrentFiles: boolean;
  usenet: boolean;
  usenetFiles: boolean;
}

export const forever: Rules = { mode: "forever", ratio: 0, days: 0, torrents: false, torrentFiles: false, usenet: false, usenetFiles: false };

export function rules(data: Rules, client = "qBittorrent"): Rules {
  const { mode, ratio, days, torrents, torrentFiles, usenet, usenetFiles } = data;
  if (!["forever", "client", "limits"].includes(mode) || !Number.isFinite(ratio) || ratio < 0 || ratio > 10000 ||
      !Number.isInteger(days) || days < 0 || days > 36500 || [torrents, torrentFiles, usenet, usenetFiles].some(v => typeof v !== "boolean"))
    throw new Error("Check your seeding and removal settings");
  if (torrents && !["qBittorrent", "Transmission"].includes(client))
    throw new Error("Turn off Remove finished torrents in Seeding and cleanup before using " + client);
  if (mode === "limits") {
    if (!ratio && !days) throw new Error("Enter a ratio or a number of days");
    if (client === "rTorrent") throw new Error("Choose the client’s own rules in Seeding and cleanup before using rTorrent");
    if (days && client !== "qBittorrent") throw new Error("Set Days seeding to zero and choose a ratio or client rules before switching clients");
  }
  return { mode, ratio, days, torrents, torrentFiles: torrents && torrentFiles, usenet, usenetFiles: usenet && usenetFiles };
}

export interface Sent {
  client: string;
  url: string;
  tag: string;
  rules: Rules;
  attempt?: import("./failures.ts").Attempt;
  upgrade?: { token: string; format: string; itemId: number };
  receipt?: { itemId: number; path: string; files: { from: string; source: string; destination: string }[] };
}

export function reached(t: Torrent, saved: Rules) {
  if (!t.done || !t.stopped || saved.mode === "forever") return false;
  if (saved.mode === "client" && t.finished) return true;
  const ratio = saved.mode === "limits" ? saved.ratio : t.ratioLimit;
  const minutes = saved.mode === "limits" ? saved.days * 1440 : t.minutesLimit;
  const goals = [];
  if (ratio && ratio > 0) goals.push(Number.isFinite(t.ratio) && t.ratio! >= ratio);
  if (minutes && minutes > 0) goals.push(Number.isFinite(t.seconds) && t.seconds! >= minutes * 60);
  if (saved.mode === "client" && t.requireAll) return !t.unknownGoal && goals.length > 0 && goals.every(Boolean);
  return goals.some(Boolean);
}
