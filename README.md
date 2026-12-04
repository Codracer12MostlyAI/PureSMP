# Pure SMP website

The Pure SMP site has a landing page, live chat with an announcements channel, an automatic playtime leaderboard, support tickets and an admin panel.
It runs on Node with Express and Socket.IO. Data lives in Postgres on Render, or in `data/state.json` when you run it locally.

## Deploy on Render

1. Upload this folder to a GitHub repo. If you drag files into GitHub's website, **skip `node_modules` and `data`**; Render installs packages itself.
2. In Render, choose **New → Blueprint** and pick the repo. `render.yaml` creates the website and a Postgres database.
3. When Render asks for `ADMIN_PASSWORD`, type the password you want for the admin panel. It stays in Render's settings and never goes into the code.
4. Deploy. Your site is at `https://pure-smp.onrender.com` (or the name you chose).

## Admin panel

Open `https://YOUR-SITE.onrender.com/#/admin` (there's also an "Admin" link in the footer) and enter the admin password.

- **Server info:** the Java IP, the Eaglercraft `wss://` address and the version text shown in "How to join". Leave the IP empty until launch. The site then shows "Launching soon" and the leaderboard waits.
- **Announcements:** post to #announcements as the Pure SMP Team, or delete old ones.
- **Staff:** add Minecraft usernames. Once they make a site account with that name, they can post in #announcements from the chat, delete messages, answer every ticket and edit the leaderboard.
- **Leaderboard:** wipe every stat, for example to clear test data before launch day.

To change the admin password, edit `ADMIN_PASSWORD` in Render (your service → Environment) and save. Everyone signed in to the admin panel is signed out.

## How the leaderboard works

Once a server IP is saved, the site pings the server every minute, the same way the Multiplayer menu does. It reads who is online and adds that time to their playtime. Nobody has to install anything on the Minecraft server.

- If the admin panel says the server **hides player names**: on Velocity, set `ping-passthrough = "all"` in `velocity.toml`; on Paper, set `hide-online-players=false` in `server.properties`.
- The ping lists at most about 12 players at once. That's fine for a small SMP, but a plugin is more exact on a busy server (see below).
- **Render's free plan sleeps after 15 minutes without visitors**, and playtime is not counted while it sleeps. To keep it awake, point a free uptime monitor such as UptimeRobot at `https://YOUR-SITE.onrender.com/healthz` every 5 minutes, or use Render's Starter plan.

### Optional: pushing stats from a plugin

Staff can also edit stats on the Leaderboard page. Blocks placed, mob kills and deaths get their own tabs once anyone has them. To send stats from the server, use:

```bash
curl -X POST https://YOUR-SITE.onrender.com/api/leaderboard/sync \
  -H "content-type: application/json" \
  -H "x-api-key: YOUR_LEADERBOARD_API_KEY" \
  -d '{"players":[{"player":"Steve","playtime":42.5,"blocks":18230,"kills":311,"deaths":12}]}'
```

`playtime` is in hours. `LEADERBOARD_API_KEY` is in Render under your service → Environment.

## Free plan limits

Render's free Postgres expires after 30 days. Move the database to a paid plan before then, or you lose chat, tickets and stats.

## Run it locally

```bash
npm install
ADMIN_PASSWORD=pick-something npm run dev
```

Open http://localhost:3000.

## All settings

| Variable | What it does |
| --- | --- |
| `ADMIN_PASSWORD` | Password for the admin panel. You set it in Render |
| `SESSION_SECRET` | Signs login cookies. Render generates it |
| `DATABASE_URL` | Postgres connection. Render fills it in from the database |
| `LEADERBOARD_API_KEY` | Lets a plugin push stats. Render generates it |
| `ADMIN_USERS` | Optional: extra staff usernames, comma separated |
