# Aniwatcher

**Coming back to anime and don't know what's new? Aniwatcher looks at your [AniList](https://anilist.co) and tells you.**

Log in with AniList and get one page that shows every show you can catch up on, with your progress and a big badge so you can judge at a glance:

- 🟢 **+7 new eps**: shows you're watching (or paused) that have aired more episodes than you've seen
- 🟣 **2 new seasons**: shows you finished that have sequels out (or airing) which you haven't started

**Live site:** https://elderflowa.github.io/Aniwatcher/

---

## Features

- **Login with AniList**, entirely in the browser. No backend, no database.
- **New episodes**: progress bar (watched / new / not aired yet), how many episodes are waiting, and a countdown to the next one if the show is airing.
- **New seasons**: follows the *whole* sequel chain. If you finished S1 and S2 and S3 and S4 are out, you get one card saying "2 new seasons" with each one listed.
- **Recency bias**: currently airing shows first, then newest. You can also sort by "most to catch up" or A-Z.
- **Genre toggles** at the top. Everything is shown by default, click genres to narrow it down (matches any selected genre).
- **Announced, not out yet**: sequels that are announced but haven't aired are kept in their own section at the bottom.
- Romaji / English titles, caching (15 min) so reloads are instant, and a Refresh button.

## How "new" is worked out

| You have it as | What counts |
| --- | --- |
| Watching / Paused | Episodes aired minus your progress. For airing shows, aired = next episode number − 1. |
| Completed | Any `SEQUEL` (TV, short, movie, OVA, ONA) that is airing or finished and not already on your list, followed along the chain. A sequel sitting on your *Planning* list counts too and is marked. |
| Dropped / Planning / Repeating | Ignored (unless it's a planned sequel as above). |

Specials, music videos and side stories are deliberately not counted as seasons.

---

## Set it up (GitHub Pages)

You only need to do this once, and you need your own AniList API client because AniList ties the login to a redirect URL.

1. **Create an AniList client** at <https://anilist.co/settings/developer> → *Create New Client*.
   - **Name:** anything, for example `Aniwatcher`
   - **Redirect URL:** `https://elderflowa.github.io/Aniwatcher/` (exactly, including the trailing slash)
2. **Put the Client ID in [`docs/config.js`](docs/config.js)** and commit:
   ```js
   window.APP_CONFIG = { clientId: "12345" };
   ```
3. **Turn on Pages:** repo → *Settings* → *Pages* → *Deploy from a branch* → `main` / `/docs`.

Open <https://elderflowa.github.io/Aniwatcher/> and click **Log in with AniList**.

## Or run it with Docker

```bash
git clone https://github.com/Elderflowa/Aniwatcher.git
cd Aniwatcher
cp .env.example .env        # put your AniList client id in here
docker compose up -d --build
```

Open <http://localhost:8080>. For this, set the AniList client's **Redirect URL** to `http://localhost:8080/` (or whatever address you open it on, since it has to match exactly). On Windows use Docker Desktop with the WSL 2 backend.

`ANILIST_CLIENT_ID` in `.env` overrides the id in `docs/config.js`.

---

## Is the login safe on a static site?

Yes, this is the use case the AniList *implicit grant* exists for.

- **No secret anywhere.** The implicit flow needs only the public client id (visible in every login URL anyway). There is no client secret to leak, so nothing sensitive lives in this repo.
- **The token never touches a server.** AniList redirects back with the token in the URL *fragment* (`#access_token=…`), which browsers don't send to any server, not even GitHub Pages. The app reads it, stores it in your browser's `localStorage`, and immediately removes it from the address bar.
- **Your data stays in your browser.** The page talks only to `graphql.anilist.co`. A Content Security Policy in [`docs/index.html`](docs/index.html) blocks scripts, requests and images from anywhere else, and the page loads no third-party code.
- **It only reads.** The app only runs read queries. Be aware that AniList tokens have no scopes, so a token is technically a full-access key to your AniList account. That's why it's kept out of the URL, out of logs and away from third parties. Use **Log out** (or revoke the app under AniList → *Settings* → *Apps*) to remove it. Tokens expire after a year.
- **The site itself is public**, but it contains none of your data. Anyone opening it just sees a login button.

If you share a browser profile with someone you don't trust, log out when you're done.

## Development

No build step: plain HTML, CSS and JavaScript in [`docs/`](docs/).

```bash
node tests/logic.test.js          # unit tests for the catch-up logic
python3 -m http.server -d docs    # then open http://localhost:8000 (needs a client id with that redirect URL)
```

| File | What it does |
| --- | --- |
| `docs/logic.js` | Pure logic: new episodes, sequel chains, sorting, genre filter. Fully unit tested. |
| `docs/app.js` | Login, AniList GraphQL calls (list + sequel lookups), caching, rendering. |
| `docs/config.js` | Your AniList client id. |
| `Dockerfile`, `docker-compose.yml`, `nginx.conf` | Optional Docker setup (nginx serving `docs/`). |

## Limitations

- AniList is the source of truth. If a show's status or airing data is wrong or missing there, it can be missed (shows airing without a known next episode are skipped rather than guessed).
- Very large lists make a few extra API calls on first load while sequels are looked up. AniList allows 90 requests per minute, and the app waits if it's rate limited.
- It doesn't know where to watch anything. Cards link to the AniList page.
