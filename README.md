<p align="center">
  <img src="docs/favicon.svg" width="88" alt="Aniwatcher icon">
</p>

<h1 align="center">Aniwatcher</h1>

<p align="center">
  Coming back to anime and not sure what's new? Log in with AniList and see what you can catch up on.<br>
  <a href="https://anime.eldr.uk/"><b>anime.eldr.uk</b></a>
</p>

## What it shows

- **New episodes** for shows you're watching or have paused, with your progress and how many are waiting.
- **New seasons** for shows you've finished: sequels that are out or airing, followed along the whole chain.
- Airing and newest first, one-click genre filter, and a section for sequels that are announced but not out yet.

## Set it up

1. Create an AniList client at [anilist.co/settings/developer](https://anilist.co/settings/developer) with the redirect URL set to your site's address, for example `https://anime.eldr.uk/` (trailing slash included).
2. Put the client ID in [`docs/config.js`](docs/config.js).
3. Host the `docs/` folder. For GitHub Pages: **Settings → Pages → Deploy from a branch → `main` / `/docs`**.

Or with Docker:

```bash
cp .env.example .env     # add your AniList client ID
docker compose up -d --build
```

Then open <http://localhost:8080> (and use `http://localhost:8080/` as the redirect URL).

## Is the login safe?

There's no backend and no secret. AniList sends the token back in the URL fragment, which never reaches a server, and the app keeps it in your browser's local storage. The page only talks to `graphql.anilist.co` and only reads your list. Use **Log out** on shared computers.

## Development

Plain HTML, CSS and JS, no build step. Tests: `node tests/logic.test.js`.
