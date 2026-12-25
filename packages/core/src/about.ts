// Settings › About: what the server says about itself and about the yt-dlp it runs.

/** GET /api/about */
export type About = {
  /** The app's version, such as "0.1.0". */
  version: string;
  /** The folder that holds the library and the downloads. */
  dataDir: string;
};

/** GET /api/tools/yt-dlp */
export type YtDlpStatus = {
  /** The version yt-dlp reports, such as "2026.08.19". Null when it is missing or will not run. */
  version: string | null;
  /** The newest release on GitHub. Null when GitHub could not be reached. */
  latest: string | null;
  /** True when a newer release is out, or, with no word from GitHub, when it is 90 days old. */
  outdated: boolean;
  /** It is Looptone's own copy, which the app downloads and keeps up to date without asking. */
  managed: boolean;
};

/** POST /api/tools/yt-dlp/update */
export type UpdateResult =
  | { ok: true; status: YtDlpStatus }
  /** `message` is yt-dlp's own reason, such as which package manager installed it. */
  | { ok: false; message: string; status: YtDlpStatus };
