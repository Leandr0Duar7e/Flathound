# HouseHunt

Watches Facebook housing groups for new rental offers and lists them on a Notion page. From there an AI agent filters them and alerts you. It was built for the Stockholm rental market, where good listings go within hours.

## How it fits together

```mermaid
flowchart LR
  FB[Facebook groups] -->|read-only, on a schedule| EXT[Chrome extension]
  EXT -->|native messaging| HELPER[Python helper]
  HELPER <-->|dedupe + key facts| CC[Claude Code]
  HELPER -->|Notion API| NOTION[Notion page]
  NOTION --> INSTINCT[Instinct agent]
  INSTINCT -->|WhatsApp| YOU[You]
```

- **Chrome extension:** a few times a day, it reads each group's new posts at a human pace, in your normal logged-in Chrome. It never clicks, posts or sends its own requests to Facebook. At the first Facebook warning it pauses everything and notifies you.
- **Python helper:** a local script that Chrome starts at the end of each run. It saves the posts, has Claude Code process them and writes the result to Notion.
- **Claude Code** (`claude -p`, no tools):
  - merges posts cross-posted to several groups
  - pulls out key facts: offering or seeking, rent, term, size and area
  - only rental offers, plus posts too unclear to judge, go on to Notion
- **Notion:** one page, replaced on every run. It shows the new offers, how far each group was read, and any warnings. Sub-pages on it are left alone.
- **Instinct:** a separate AI agent, not part of this repo. It reads the Notion page, picks the offers worth a look and messages you on WhatsApp. It also warns you when runs have stopped or are overdue. It never touches Facebook.

## Repository layout

```
extension/            Chrome extension (Manifest V3)
  background.js       schedule, run loop, what was already read in each group
  collect.js          injected into each group page; reads the posts on screen
  popup.html, .js     toolbar popup: status, Run now, Pause/Resume
helper/
  househunt_host.py   native messaging host and publisher (Claude Code, Notion)
  househunt_host.sh   launcher Chrome starts; runs the Python set in .env
  install.sh          registers the helper with Chrome
config.json           where the local files live, and when to run
.env.example          template for .env: secrets, personal values, local paths
groups.example.txt    template for groups.txt: the groups to watch
```

Not tracked by git:
- `.env`
- `groups.txt`
- everything a run produces: `raw_posts.txt`, `latest_posts.txt` and `logs/`. These files hold other people's names, profile links and phone numbers.

## Features

- **No missed posts.**
  - Each group is read down to where the last complete read ended.
  - One run reads at most about 60 posts per group. A bigger burst is finished by the next run, which skips posts already sent.
- **Full text without clicking.** For posts cut off by "See more", the text is read from data the page has already loaded.
- **Human-like schedule.**
  - By default, runs start around 09:00, 14:00 and 20:00, each shifted randomly by up to ±30 min, and only between 08:00 and 22:30.
  - The extension waits 25–60 s between groups.
  - Runs missed while the Mac slept catch up after it wakes.
- **Nothing gets lost.** If Claude Code fails, every post is kept. If the Notion upload fails, the posts go out with the next run.

## Setup (macOS)

You need Chrome logged in to Facebook, Python 3, and Claude Code logged in.

1. Copy the templates:
   - `cp .env.example .env` and fill in `.env`
   - `cp groups.example.txt groups.txt` and list your groups
2. Set up Notion:
   1. Create an internal integration at https://www.notion.so/profile/integrations.
   2. Put its secret in `.env` as `NOTION_TOKEN`.
   3. On your page, open **••• → Connections** and add the integration.
3. Run `sh helper/install.sh` to register the helper with Chrome. Run it again if you move this folder.
4. In Chrome, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick `extension/`.
5. Click the extension's toolbar icon and press **Run now** to watch a first run. If it looks fine, press **Resume** to turn on the schedule.

## Running it

- **Chrome must be running.** Closing its windows is fine; quitting it stops the runs.
- **The Mac must be awake when a run is due.**
  - The screen can be off or locked, and a run keeps the Mac awake until it's done.
  - With the lid closed, nothing runs.
  - When you're away, leave the Mac plugged in and turn on "Prevent automatic sleeping on power adapter when the display is off".
- **Logs:** `logs/househunt.log`. The last run's data is in `logs/last_run.json`.
- **Re-reading a period:** write `YYYY-MM-DD HH:MM` to `logs/catch_up_since`. The next run then reads every group back to that time.
- **Schedule:** set in `"schedule"` in `config.json`.
  - `run_times`: one entry per run of the day, for example `["09:00", "14:00", "20:00"]`
  - `jitter_minutes`: how far each run is shifted at random, in minutes
  - `active_hours`: the window outside which no run starts
  - `min_hours_between_runs`: lower it if you add runs close together

  A change takes effect from the next run. To apply it right away, press **Pause** and then **Resume** in the popup.
- **Pacing:** the pauses and the per-group post and scroll limits are constants at the top of `extension/background.js` and `extension/collect.js`. They're kept out of `config.json` because they're what keeps reading slow and human-like. Reload the extension after changing them.

Facebook's terms don't allow automated collection. This tool reads slowly, read-only, from your own logged-in browser, which keeps the risk low but not at zero. Use it at your own risk.
