# Contributing to Looptone

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Before you start

- **Small fixes** (a typo, an obvious bug): open a pull request straight away.
- **Bigger changes or new features**: open an issue first, so we can agree on the idea before you
  spend time on it.
- **Looptone stays self-hosted.** It runs on your own computer, with no accounts and no sign-in.
  Changes that turn it into a hosted service or add accounts won't be merged.

## Set up

Install what the [README](README.md#run-it) lists (Bun, yt-dlp and Deno), then:

```sh
bun install
bun dev
```

`bun dev` starts the server on port 4517 and the UI on http://localhost:5173. Both reload when you
save a file.

The server keeps its library in your normal data folder. To try things without touching your own
likes and playlists, run a second server with its own port and folder:

```sh
LOOPTONE_PORT=4518 LOOPTONE_DATA_DIR=/tmp/looptone-test bun run --cwd apps/server start
```

The repo is a Bun workspace: `packages/core` (logic shared by the UI and the server),
`apps/server`, `apps/ui` and `apps/native`. The [system design](README.md#system-design) shows
how they fit together.

## Before you open a pull request

- Run the same checks as CI:

  ```sh
  bun lint            # bun format fixes most of it
  bun typecheck
  bun run test
  bun run --cwd apps/ui build
  cargo test --manifest-path apps/native/server/Cargo.toml   # the desktop app's server
  ```

- The desktop app has a server of its own, in Rust (`apps/native/server`), with the same API and
  the same library file as `apps/server`. Change both, or say in the pull request that the other
  still needs it.

- Add or update tests when you change how something behaves.
- Use mock data in tests ("Mock Artist", "Mock Song"), never real songs.
- For a UI change, check it at desktop and phone widths, and add screenshots of both to the pull
  request.
- Keep each pull request to one change. Two unrelated fixes are easier to review as two pull
  requests.

## Commit messages

Commits follow [Conventional Commits](https://www.conventionalcommits.org/):
`type(scope): summary`, for example `fix(ui): keep the player bar title readable` or
`feat(server): fall back to yt-dlp search`.

- **type**: `feat`, `fix`, `docs`, `test`, `build`, `ci`, `refactor` or `perf`.
- **scope** (optional): the area, such as `ui`, `server`, `core` or `desktop`.
- **summary**: imperative and lowercase, 50 characters or fewer, with no full stop.
- **body**: why the change was made.

## Reporting a bug

Open an issue with:

- what you did, what you expected, and what happened instead
- your system (Windows, macOS or Linux; browser or desktop app)
- the output of `yt-dlp --version`

If songs suddenly stop playing, update yt-dlp first. YouTube changes often, and an old yt-dlp is the
most common cause.

## License

Looptone is licensed under [AGPL-3.0](LICENSE). By contributing, you agree that your contributions
are licensed under it too.
