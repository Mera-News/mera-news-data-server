# Run your own news data server

Mera News Self-Hosted reads the RSS feeds you choose and answers questions about their articles.
There are two ways to run it:

- **The one-computer setup**, for one person and 10 to 20 feeds: one program and one file on your
  computer. No database server, no Docker, no account and no key.
- **The server setup**, for more feeds or more people: a worker and a news API with MongoDB Atlas
  and Redis (from "The server setup" below).

Both read feeds that publishers publish. Neither crawls websites, summarises articles or keeps
reader accounts.

## The one-computer setup

`mera-news-local` keeps everything in one SQLite file: the feeds, their articles, a vector for each
article and a text index. The embedding model runs inside the program. Two things still come from
the internet: the feeds themselves, and a one-time download of the model (about 260 MB).

### What this setup does not do

- It is for one person.
- It runs on macOS, Linux and Windows.
- It does not translate. The model matches across languages, and your own AI can read the rest.
- Copies of the same article are merged, but different articles about the same event are not
  grouped into one story.
- Picks for a pod cover articles published in the last 48 hours.
- Nothing expires until you prune it.

### The one command

The quickest way is the installer at https://mera.news/self-host. On macOS and Linux:

```bash
curl -fsSL https://mera.news/install.sh | sh
```

In Windows PowerShell:

```bash
irm https://mera.news/install.ps1 | iex
```

It installs Mera News with this store inside, except on an Intel Mac, where the store is not
included. The store uses the e5-small model (MIT), which it
downloads once, and you choose the feeds in Mera News's own page; nothing else needs setting up.
The store lives in `%LOCALAPPDATA%\Mera News\store` on Windows and `~/.mera-news/store` on macOS
and Linux. It answers while the model is still downloading. The rest of this section is the same
program run by hand.

### What you need

- Node.js 24 or newer, and npm.
- git.
- About 1.5 GB of free memory while articles are fetched, and about 300 MB of disk for the model.

### By hand

```bash
git clone https://github.com/Mera-News/mera-news-data-server.git ~/mera-news-data-server
cd ~/mera-news-data-server/local
npm ci
npm install --global .
```

`npm ci` installs only this folder's packages and builds the program. `npm install --global .`
puts the `mera-news-local` command on your path. Everything it stores lives in
`~/.mera-news-local`: `news.db`, the model files in `models/`, and `settings.json`. To keep it
elsewhere, add `--home <folder>` to every command or set `MERA_NEWS_LOCAL_HOME`.

### Download the model

```bash
mera-news-local model download
```

The default model is Jina's v5 nano retrieval model, the one Mera's own servers use. Its weights
are licensed CC BY-NC 4.0: free for non-commercial use only. The command says so when it finishes.
To use an MIT-licensed model instead, before your first fetch:

```bash
mera-news-local config set embedder.model e5-small
mera-news-local model download
```

The e5-small files are a converted build that carries no licence tag of its own; the licence is
that of the model it was built from, `intfloat/multilingual-e5-small` (MIT). Changing the model
later means `mera-news-local reembed --model <name>`, which rebuilds every vector.

### Choose your feeds

The public feed list is at
[mera-news-rss-feeds](https://github.com/Mera-News/mera-news-rss-feeds), and a copy ships with
the program. Load 20 sources from one country or one language:

```bash
mera-news-local feeds load --only country:GBR
```

```bash
mera-news-local feeds load --only language:es
```

From the list, `feeds load` takes the first working feed of each publication, in the list's own
order, up to 20. `--limit 10` takes fewer. `--only` can repeat. `--only all` loads the whole list
and warns you first: this setup is not built for that many.

To add one feed you know, or your own list in the format the server setup uses (step 10). Give
`feeds add` a site or a feed address and it finds the feed. A feed added by its address alone
takes its name and language from the feed itself at the first fetch:

```bash
mera-news-local feeds add https://example.com/rss.xml
```

```bash
mera-news-local feeds load --file my-feeds.json --only all
```

To stop reading a feed, remove it by its address. Its articles are deleted with it:

```bash
mera-news-local feeds remove https://example.com/rss.xml
```

### Fetch the articles

```bash
mera-news-local ingest
```

It fetches each feed once, one request per site at a time and a second apart, and asks only for
what changed since the last time. The first run also downloads the model if it is missing. A run
takes a few minutes for 20 feeds, and running it again is safe.

If you are an AI agent with a shell that times out, run it in the background and poll:

```bash
mera-news-local ingest > ~/mera-news-local-ingest.log 2>&1 &
mera-news-local status
```

`status` says whether it is working and what to do next, and lists every feed that failed with
the reason and when it last worked:

```bash
mera-news-local feeds list --failed
```

### Search

```bash
mera-news-local search "electric buses"
```

It matches the words and the meaning, in any language the feeds use. Every command prints JSON
when its output goes to another program, or with `--json`, and short text in a terminal. Exit
codes: 0 done, 1 an error, 2 something to do first, 3 partly done (some feeds failed). A refusal
says what to run next.

### Serve a pod

```bash
mera-news-local serve
```

It answers the same GraphQL a pod sends to the server setup, on `http://127.0.0.1:3002/graphql`,
for programs on this computer only. It needs no key: it answers only `127.0.0.1` and `localhost`
and refuses any request from a web page. In the pod's `pod.json`, set `dataServer.url` to
`http://127.0.0.1:3002` and leave `dataApiKey` unset.

To fetch new articles while it serves, every hour for example:

```bash
mera-news-local serve --every 60
```

The hour counts from the last fetch, across restarts too: a start soon after a fetch does not ask
the publishers again.

Only one fetch writes at a time; a second `ingest` while one runs stops with a message naming the
running one.

### Keep it small

```bash
mera-news-local prune --older-than 30
```

This deletes articles published more than 30 days before the last fetch. An article once stored
never comes back after a prune.

This setup is meant for 10 to 20 feeds. For more than that, use the server setup below.

### How articles are read

Which image an article gets, and which text stands in when a feed item has no description, follow
the server setup's rules. Those rules are a copy here, pinned by tests on sample feeds but not
checked against the server's own code, which cannot be loaded outside it. Language detection is a
copy too, and that one is checked against the server's on every change.

## The server setup

This part takes you from nothing to a news server that reads the RSS feeds you choose, stores
their articles in your own MongoDB database, and answers topic queries over a GraphQL API. It
works on a laptop and on a cloud machine: the steps are the same.

Every command below is meant to be copied as it is. The guide keeps the code in
`~/mera-news-data-server`. Run each block in one terminal opened in that folder, unless the block
starts with `# in a new terminal`: those need a second terminal, and they start by going to that
folder, because the services read their settings from the folder they start in.

## Fastest path on a laptop

If you only want to try it, take these choices and follow the steps in order:

- MongoDB: a free Atlas cluster (step 5).
- Redis: one Docker container (step 6).
- Embeddings: a local model with Ollama, so no key is needed (step 4). This route is checked
  against a stand-in that speaks Ollama's API, not against Ollama itself yet.
- Translation: none, so articles stay in their own language (step 7).
- News API: open, without a key, listening on 127.0.0.1 only (step 11). To run a pod on it
  later, use a key instead: a pod needs search, which is not offered without one (step 20).

## 1. What runs

| Part | What it does | Port |
|---|---|---|
| Worker | Fetches your feeds, detects each article's language, translates it if you choose, creates embeddings, stores everything in MongoDB, and runs the hourly jobs. | 8080 |
| News API | Answers GraphQL queries: articles for a topic, headlines, related articles, search. | 3002 |
| MongoDB Atlas | Stores articles, feeds and topics, and holds the two search indexes. | |
| Redis | Holds the worker's job queues and a short-lived cache. | 6379 |

By itself the server setup does not group different articles about the same event into stories:
`relatedArticles` and `newsClusterForArticle` answer nothing, and every headline stands alone. A
second program does the grouping, and it is optional: see
[Optional: group articles into stories](#optional-group-articles-into-stories) in step 13.

## 2. What you need

- Node.js 24 or newer, and npm.
- git.
- A MongoDB Atlas account (cloud.mongodb.com). The free tier is enough to try it. MongoDB
  Community Edition with its search process is not tested yet (step 5).
- Redis 7. Docker is the quickest way to run it on a laptop.
- Either a Jina API key (jina.ai), or any server that offers the OpenAI embeddings API, such as
  Ollama on your own machine.
- Optional: a Gemini API key (Google AI Studio), if you want articles translated to English.
- Optional: Python 3.14, if you want articles grouped into stories (step 13).

## 3. Get the code

```sh
git clone https://github.com/Mera-News/mera-news-data-server.git ~/mera-news-data-server
cd ~/mera-news-data-server
npm ci
npm run build:async
npm run build:news-api
npm run build:scripts
```

## 4. Choose how articles are embedded

Every article and every topic you ask about is turned into a vector, and topics are matched to
articles by those vectors. You choose who makes the vectors. Read the trade-off first, because
changing your mind later means starting over (see [Change model or start over](#change-model-or-start-over)).

- **Jina, with your own key** (`EMBEDDING_PROVIDER=jina`). This is the model the server's scores
  are tuned on. Answers carry a relevance score, near copies of the same article from different
  publishers are grouped, and the score floor (the lowest score a match may have) needs no tuning.
- **Any OpenAI-compatible embeddings server** (`EMBEDDING_PROVIDER=openai-compatible`), including
  a local model with Ollama. Nothing leaves your machine for embeddings. Answers carry no
  relevance score, near copies are not grouped, and you pick the score floor yourself (step 12).
  Jina used through this setting is treated as untuned too.

For the local model, install Ollama from its website and pull the model:

```sh
ollama pull nomic-embed-text
```

`nomic-embed-text` makes 768-dimension vectors, which is what `EMBEDDING_DIMS=768` in step 8
says. Another model needs its own size there.

> Not proven yet: this route is checked against a stand-in that speaks the same API as Ollama,
> not against Ollama itself.

## 5. MongoDB Atlas

This guide documents and tests MongoDB Atlas only. MongoDB Community Edition with its search
process (MongoDB Server 8.3 with the search process 1.70.1 or newer, run as a replica set) can
also run the search and vector search this server needs. Mera Labs has not tested the data server
with it yet. You are free to try it, and a report or a pull request with what you find is welcome
(see [CONTRIBUTING.md](../CONTRIBUTING.md)).

1. Create a cluster in MongoDB Atlas. The free tier works for a first try.
2. Under Database Access, create a database user with the `readWrite` role on the database you
   will use, for example `mera-news`. Give it a password of letters and digits only: other
   characters break the connection string, or the shell in step 12.
3. Under Network Access, use Add current IP address. A laptop's address changes with its
   network: add it again when you move.
4. Under Connect, then Drivers, copy the connection string, and put your database name after the
   host: `mongodb+srv://USER:PASSWORD@cluster0.example.mongodb.net/mera-news`. A connection
   string without a database name does not work.

The worker creates the two search indexes it needs (a vector index and a text index on
`news-article`) the first time it starts. They take a few minutes to build. `/health/ready` and
the `newsServerStatus` query show their state.

> Not measured yet: whether a `readWrite` user may create search indexes on every Atlas tier,
> how many search indexes the free tier allows, and how long the first build takes. If the
> worker logs that it could not create an index, create both by hand
> ([Create the indexes by hand](#create-the-indexes-by-hand)) and set `SEARCH_INDEX_CREATE=false`.

If you manage your indexes yourself, set `SEARCH_INDEX_CREATE=false` and create them by hand.
The server never drops or changes an index.

## 6. Redis

Any Redis 7 works. It must not evict keys, because the job queues live there:

```sh
docker run -d --restart unless-stopped --name news-redis -p 127.0.0.1:6379:6379 redis:7.2-alpine redis-server --maxmemory-policy noeviction
```

If you run Redis another way, set `maxmemory-policy noeviction` in its configuration.

## 7. Optional: translation

- `TRANSLATION_PROVIDER=none` keeps every article in its own language. Nothing is sent anywhere
  for translation.
- `TRANSLATION_PROVIDER=gemini` translates titles and descriptions it cannot confirm are English
  to English with Gemini. A short item from an English feed counts as English when the
  language detector's best guess says so. Set `GEMINI_API_KEY`.

## 8. Your settings

Your settings live in a file named `.env` at the root of the repository. Every part of the
server reads it. Start from the example:

```sh
cp .env.example .env
openssl rand -hex 32
```

Open `.env` in an editor, put your connection string in `MONGODB_URI`, and paste the long value
`openssl` printed into `MERA_SERVER_ASYNC_API_KEY`. The file reads:

```dotenv
# MongoDB Atlas: the connection string with your database name after the host.
MONGODB_URI=mongodb+srv://USER:PASSWORD@cluster0.example.mongodb.net/mera-news

# Redis
REDIS_URL=redis://127.0.0.1:6379

# The key that /invoke requires. Make one with: openssl rand -hex 32
MERA_SERVER_ASYNC_API_KEY=

# The worker listens on this machine only.
ASYNC_HOST=127.0.0.1

# Embeddings: a local model through Ollama's OpenAI-compatible API.
EMBEDDING_PROVIDER=openai-compatible
EMBEDDING_BASE_URL=http://127.0.0.1:11434/v1
EMBEDDING_MODEL=nomic-embed-text
EMBEDDING_DIMS=768
# For Jina instead: EMBEDDING_PROVIDER=jina, JINA_API_KEY=your key, and remove
# EMBEDDING_BASE_URL and EMBEDDING_MODEL.

# Translation: none keeps articles in their own language.
TRANSLATION_PROVIDER=none
# For Gemini instead: TRANSLATION_PROVIDER=gemini and GEMINI_API_KEY=your key.

# News API: open, with no key, for your own machine only.
NEWS_API_OPEN=true
NEWS_API_HOST=127.0.0.1
# For a key instead: NEWS_API_OPEN=false and MERA_NEWS_API_KEY=a long random value.

# The worker runs the hourly jobs itself. Use this or your own cron table, never both.
LOCAL_SCHEDULES=true

# Lowest score a topic match may have. Pick yours in step 12.
VECTOR_MIN_SCORE=0.78

# Your vector index has createdAt as a filter field (the worker creates it so, and so does
# the manual route in step 5), so topic searches keep their time window inside the search.
VECTOR_SEARCH_CREATED_AT_FILTER=true

# true marks which towns and provinces each new story is news of, for headlines by place.
PLACE_TAGS_ENABLED=false

# Name your install and a way to reach you, so publishers know who fetches their feeds.
FEED_FETCH_USER_AGENT="my-news-server (contact: me@example.com)"

LOG_LEVEL=info
NODE_ENV=production
```

Do not set `PORT` in this file: both services read it, and they would then try to use the same
port. The worker listens on `ASYNC_PORT` (default 8080) and the news API on `NEWS_API_PORT`
(default 3002).

The settings this guide uses:

| Setting | Needed | Default | Read by | What it does |
|---|---|---|---|---|
| `MONGODB_URI` | yes | | all | Connection string, with the database name. |
| `REDIS_URL` | yes | | worker | Redis for the job queues and the cache. |
| `MERA_SERVER_ASYNC_API_KEY` | yes | | worker | The key `/invoke` requires; without it every `/invoke` call is refused. |
| `ASYNC_HOST` | no | all addresses | worker | The address the worker listens on. |
| `ASYNC_PORT` | no | `8080` | worker | The worker's port. |
| `EMBEDDING_PROVIDER` | no | `jina` | all | `jina` or `openai-compatible` (`fake` is for tests). |
| `JINA_API_KEY` | with `jina` | | all | Your Jina key. |
| `EMBEDDING_BASE_URL` | with `openai-compatible` | | all | The server's base URL, ending before `/embeddings`. |
| `EMBEDDING_MODEL` | with `openai-compatible` | | all | The model name the server knows. |
| `EMBEDDING_API_KEY` | no | | all | Sent as a bearer token when set. |
| `EMBEDDING_DIMS` | no | `768` | all | The vector size your model makes. |
| `VECTOR_MIN_SCORE` | no | `0.78` | worker, news API | Lowest score a topic match may have, above 0 and at most 1. With Jina, a followed story keeps matches 0.04 lower when the article holds two of the story's words (its one word when it has only one). |
| `STORY_MIN_SCORE` | no | `VECTOR_MIN_SCORE` | worker, news API | A followed story's own floor, above 0 and at most 1, so topics can take more candidates than followed stories. The word band and the search reach down from the lower floor. |
| `VECTOR_SEARCH_CREATED_AT_FILTER` | no | `true` | worker, news API | Keeps a topic search's time window inside the vector search. Set `false` only for an older vector index without `createdAt` as a filter field; the worker and [the manual route](#create-the-indexes-by-hand) create it with one. |
| `TRANSLATION_PROVIDER` | no | `gemini` | worker | `gemini` or `none`. (`routed` is an advanced mode not covered here; `fake` is for tests.) |
| `GEMINI_API_KEY` | with `gemini` | | worker | Your Gemini key. |
| `NEWS_API_OPEN` | no | `false` | news API | `true` answers without a key. |
| `NEWS_API_HOST` | no | all addresses | news API | The address the news API listens on. |
| `NEWS_API_PORT` | no | `3002` | news API | The news API's port. |
| `NEWS_API_OPEN_RATE_LIMIT` | no | `60` | news API | Requests a minute per address in open mode. |
| `MERA_NEWS_API_KEY` | unless open | | news API | The key callers send as `x-api-key`. Without it, and without open mode, the news API does not start. |
| `LINK_TOPICS_MAX_PER_RUN` | no | `15000` | worker | The most topics one hourly linking run takes. Over it, topics in use longest go first. |
| `LOCAL_SCHEDULES` | no | `false` | worker | `true` runs the hourly jobs inside the worker. |
| `PLACE_TAGS_ENABLED` | no | `false` | worker | `true` marks which towns and provinces each new story is news of, which `articlesForPlace` lists. Needs the place names loaded with `seed-places`. |
| `SEARCH_INDEX_CREATE` | no | `true` | worker | `false` never creates a search index. |
| `FEED_FETCH_ALLOW_HOSTS` | no | | worker, scripts | Private hosts the fetcher may reach (step 10). |
| `FEED_FETCH_USER_AGENT` | no | `mera-news-data-server (self-hosted)` | worker | The User-Agent of every feed fetch. |
| `PROXY_URLS` | no | | worker | Comma-separated proxies for feed fetches. |
| `LOG_LEVEL` | no | `info` | all | `debug`, `info`, `warn` or `error`. |
| `NODE_ENV` | no | | all | `production` for a real run. |
| `SEARCH_CACHE_SECRET` | no | random | news API | Keys the search cache; set it so restarts keep the cache. |

There are more settings for tuning; their names and defaults are in the code where each is read.

## 9. Check your setup

```sh
npm run selfhost:check
```

It reads your settings, connects to MongoDB and Redis, looks at the search indexes and the
embedding model your database was built with, and prints one line for each, with what to fix.
It ends with `all good` when there is nothing to fix, and exits 1 if any line starts with
`problem`. It changes nothing, and it does not call your embedding or translation provider.

## 10. Add your sources

A feed file lists publishers by country (three-letter country code), each with one or more feeds:

```json
{
  "GBR": [
    {
      "publication_name": "Example Daily",
      "publication_website_uri": "https://example-daily.example.com",
      "publication_rss_feed_uris": [
        { "uri": "https://example-daily.example.com/rss.xml", "language_code": "en" }
      ]
    }
  ],
  "FRA": [
    {
      "publication_name": "Exemple Quotidien",
      "publication_website_uri": "https://exemple-quotidien.example.com",
      "publication_rss_feed_uris": [
        { "uri": "https://exemple-quotidien.example.com/feed", "language_code": "fr" }
      ]
    }
  ]
}
```

Save yours as `my-feeds.json` in the repository folder and load it:

```sh
npm run load-rss -- --file my-feeds.json
```

Running it again is safe: feeds are matched by address. To load only part of a file, add
`--only` once or more: a feed address, `country:GBR`, `language:en` (also matches `en-GB`), or
`all`.

Loading never removes a feed. To remove the feeds that are no longer in your file, add
`--sync-delete`. It deletes every feed missing from the file, your own included, so use it only
with a file that lists every feed you want. Without it, the command only logs what it would
delete.

The repository also carries a large list of public feeds from the
[mera-news-rss-feeds](https://github.com/Mera-News/mera-news-rss-feeds) repository. Load one
feed of it, a few, or all of it: `npm run load-rss -- --only <feed address>` loads one feed,
`--only country:GBR` loads one country, and `npm run load-rss` with no `--file` and no `--only`
loads all of it.

The copy in this repository can be older than that repository's list. To load the current list,
download it to its own file, so `git pull` never conflicts with it, and load that file:

```sh
curl -fsSL -o feeds.json https://raw.githubusercontent.com/Mera-News/mera-news-rss-feeds/master/active-feeds-auto-generated.json
npm run load-rss -- --file feeds.json
```

The fetcher refuses any feed address that is private or local: loopback, your local network,
link-local and cloud metadata addresses, and names that resolve to them. If one of your own
feeds lives on your local network, list its host and port in `FEED_FETCH_ALLOW_HOSTS`, for
example `FEED_FETCH_ALLOW_HOSTS=nas.lan:8080,192.168.1.20`. Each entry is a host, or a host and
port, matched exactly; without a port it allows ports 80 and 443 only; an IPv6 address goes in
brackets, as in `[fd00::5]:8080`. A listed feed is always fetched directly, never through
`PROXY_URLS`. There is no port restriction for public addresses.

A proxy in `PROXY_URLS` that sits inside your own network is not covered by these name checks:
use proxies outside it. If your machine may only reach the internet through a proxy, set it in
`PROXY_URLS`; the fetcher ignores `HTTP_PROXY` and `HTTPS_PROXY`.

## 11. Start the services

The worker:

```sh
# in a new terminal
cd ~/mera-news-data-server
node dist/apps/mera-server-async/main.js
```

Wait until it is ready (stop with Ctrl+C if nothing answers after a few minutes, and read the
worker's output):

```sh
until curl -fsS http://127.0.0.1:8080/health/ready; do sleep 2; done
```

The news API:

```sh
# in a new terminal
cd ~/mera-news-data-server
node dist/apps/mera-server-news-api/main.js
```

```sh
until curl -fsS http://127.0.0.1:3002/health/ready; do sleep 2; done
```

With `NEWS_API_OPEN=true` the news API answers anyone who can reach it, without a key. Keep it on
127.0.0.1, or put a proxy with its own limits in front of it: anyone who reaches it can spend
your embeddings quota. With a key instead, callers send it as the `x-api-key` header.

A refused request still gets HTTP status 200, with the reason in the GraphQL error's
`extensions.code`: `UNAUTHENTICATED` for a missing or wrong key, and `TOO_MANY_REQUESTS` over the
open-mode limit, with `retryAfterSeconds` and a `Retry-After` header.

On a cloud machine the steps are the same, with three more things:

- Keep the worker's port closed to the internet. `ASYNC_HOST=127.0.0.1` keeps it on the machine;
  if you unset it, close port 8080 in the firewall. Only the news API's port is meant to be
  reachable, and only if you want it to be, with a key.
- The worker needs CPU all the time, so choose an instance that is not throttled when idle.
- Run both services under a process manager. With systemd, one unit per service. For the worker
  (check where Node is with `which node`, and put your own user name in `User=`):

```ini
[Unit]
Description=News data server worker
Wants=network-online.target
After=network-online.target

[Service]
User=news
WorkingDirectory=/home/news/mera-news-data-server
ExecStart=/usr/bin/node dist/apps/mera-server-async/main.js
Restart=always

[Install]
WantedBy=multi-user.target
```

Make a second unit the same way for `dist/apps/mera-server-news-api/main.js`, then start both
with `sudo systemctl enable --now` and the unit names.

## 12. Fetch now, and pick your score floor

Load the settings into your terminal, then ask the worker to fetch every feed that is due:

```sh
set -a && . ./.env && set +a
curl -fsS -X POST http://127.0.0.1:8080/invoke -H "x-api-key: $MERA_SERVER_ASYNC_API_KEY" -H "content-type: application/json" -d '{"queue_name": "news-sync-fanout"}'
```

Wait until articles are embedded:

```sh
until node dist/apps/mera-scripts/main.js status --check embedded; do sleep 10; done
```

It ends as soon as the first articles are embedded; the rest follow over the next minutes, so a
first answer may be short. If it has not finished after ten minutes, stop it with Ctrl+C. `npm run status` shows stored
against embedded articles, and the worker's output names the embedding error: often the embedding
server is not running, the model was not pulled, or the key is wrong.

Then give the search index half a minute to take in the new articles. A topic asked before that
answers nothing, and the news API keeps an empty answer for an hour, or until it restarts:

```sh
sleep 30
```

Ask for a topic. Use a topic your feeds cover, in place of electric buses:

```sh
curl -fsS http://127.0.0.1:3002/graphql -H "content-type: application/json" -d '{"query": "{ articleIdsForPersona(query: { topics: [{ text: \"electric buses\" }], limitPerTopic: 5 }) { topicResults { topicText articleIds } } }"}'
```

A good answer lists article ids for the topic:
`{"data":{"articleIdsForPersona":{"topicResults":[{"topicText":"electric buses","articleIds":["..."]}]}}}`.
An error coded `INDEX_NOT_READY` means the vector index is still building (see
[Index building](#index-building)): wait a few minutes and ask again.

With Jina you are done. With any other model, see how your model scores a topic that should
match and one that should not:

```sh
node dist/apps/mera-scripts/main.js topic-scores "electric buses" "qwxz plorb"
```

Set `VECTOR_MIN_SCORE` in `.env` between the two, then restart both services.

## 13. The hourly jobs

| Job | When | What it does |
|---|---|---|
| `news-sync-fanout` | every hour at :00 | Fetches every feed that is due, then translates and embeds what arrives. |
| `link-all-topics-to-clusters` | every hour at :20 | Builds the headline editions, and links topics to the articles that match them. |
| `data-retention-sweep` | every hour at :00, with `{"skipOrphans": true}` | Deletes data older than the keep times in step 16. The hourly run skips the slower clean-up of leftover links. |
| `data-retention-sweep` | every day at 03:15, in the worker machine's time zone | The full sweep. |

Choose one way to run them, never both:

- `LOCAL_SCHEDULES=true` (in the settings above): the worker runs all of them.
- Your own scheduler, for example cron, calling `/invoke` with the job's name as `queue_name`,
  and `{"skipOrphans": true}` as `data` for the hourly sweep.

To stop schedules a worker left behind after you switch to cron, start the worker once with
`LOCAL_SCHEDULES=false`: it removes them.

### Optional: group articles into stories

[mera-news-clustering](https://github.com/Mera-News/mera-news-clustering) reads the articles of
the last 48 hours from your database, compares their vectors, writes the groups back and exits.
The server and this program never call each other. It is licensed under AGPL-3.0-only. Skip this
and everything else in this guide works the same, with every article standing alone.

It needs:

- Python 3.14 and git.
- The `MONGODB_URI` your server uses. It can run on any computer that reaches the database.
- On Linux on an ARM processor, a C compiler and the Python 3.14 headers, because one of its
  packages is compiled there.
- No GPU. CPU and memory grow with the number of articles in the last 48 hours, which
  `npm run status` shows (see [the figures below](#how-large-a-computer-it-needs)).

The commands below read `MONGODB_URI` from your `.env` through the shell. If yours holds an `&`,
put the whole value in double quotes in `.env` first, or the shell cuts it there.

Run it once, after step 12 has embedded your articles:

```bash
git clone https://github.com/Mera-News/mera-news-clustering.git ~/mera-news-clustering
cd ~/mera-news-clustering
python3.14 -m venv .venv
.venv/bin/pip install -r requirements.txt
set -a && . ~/mera-news-data-server/.env && set +a
MIN_SIMILARITY=0.88 .venv/bin/python -m src.job_main_mongo
cd ~/mera-news-data-server
```

`MIN_SIMILARITY` is how close an article must be to the centre of its group to stay in it. `0.88`
is a starting point for `nomic-embed-text`; another model needs its own value (see
[How well it groups](#how-well-it-groups)). Never leave it out: without it, the program also groups
articles that have nothing to do with each other.

The job prints one line of JSON at each stage. In the line with `run_summary`,
`multiArticleClusters` is the number of groups of two or more articles.

#### Check that it worked

```bash
node dist/apps/mera-scripts/main.js status --check clustered
```

It prints `clusters:` with a number above 0. That number counts single articles too, so read
`multiArticleClusters` for the stories.

Headlines take the groups in at the next headline build, at :20. To build them now, in the
terminal where step 12 loaded your settings:

```bash
curl -fsS -X POST http://127.0.0.1:8080/invoke -H "x-api-key: $MERA_SERVER_ASYNC_API_KEY" -H "content-type: application/json" -d '{"queue_name": "link-all-topics-to-clusters"}'
```

Then list the headlines. A story has a `clusterSize` of 2 or more:

```bash
curl -fsS http://127.0.0.1:3002/graphql -H "content-type: application/json" -d '{"query": "{ topHeadlinesForCountry(countryCode: \"GLOBAL\", first: 10) { headlines { clusterSize article { _id title } } } }"}'
```

Put the `_id` of such a headline in place of the example. The answer lists the other articles of
the story, and the story's `stableClusterId`, which stays the same from run to run:

```bash
curl -fsS http://127.0.0.1:3002/graphql -H "content-type: application/json" -d '{"query": "{ relatedArticles(articleId: \"000000000000000000000000\") { publication_name title_en } newsClusterForArticle(articleId: \"000000000000000000000000\") { clusterSize stableClusterId } }"}'
```

The news API keeps some answers in memory. If one has not changed, restart the news API.

#### Run it every hour

The worker does not run this program, whatever `LOCAL_SCHEDULES` says, so schedule it yourself.
:10 falls between the fetch at :00 and the headline build at :20. On Linux, add this line with
`crontab -e`:

```text
10 * * * * cd "$HOME/mera-news-clustering" && set -a && . "$HOME/mera-news-data-server/.env" && set +a && MIN_SIMILARITY=0.88 flock -n clustering.lock .venv/bin/python -m src.job_main_mongo >> clustering.log 2>&1
```

Never let two runs overlap. `flock` keeps the scheduled runs apart, but not one you start by
hand, so start none while another is going. macOS has no `flock`: leave it out of the line there.

To update the program, run `git pull` and the `pip install` line again. To stop grouping, remove
the crontab line: the groups already written are deleted after 48 hours.

#### How large a computer it needs

Measured on a laptop with an Apple M1 Pro, on invented vectors of 768 dimensions, one run each.
The memory is this program's alone, without the database:

| Articles in the last 48 hours | Time of a run | Peak memory |
|---|---|---|
| 5,000 | 27 seconds | 250 MB |
| 20,000 | 7 minutes 36 seconds | 511 MB |

The time grows much faster than the number of articles, and real articles and another processor
give other figures. A run that takes more than ten minutes misses the headline build at :20, so
headlines show its groups an hour later. Far more articles than this need the program's GPU
way, described in its README.

#### How well it groups

It only compares vectors, so the groups are as good as your embedding model and your
`MIN_SIMILARITY`. In a check with 478 English articles from eight British publishers and
`nomic-embed-text`, judged by eye, about eight in ten groups held one event at `0.88`, and about half
did without the setting. Read some of your own groups first: raise the value while you see unrelated
articles together, and lower it if reports of one event stay apart.

A wrong group hides news: headlines show one article per group, and a pod can give the whole group
the score of one article. If your groups look wrong, stop the program (see above).

Articles in different languages group only if the model places them together, and
`nomic-embed-text` does not: in a small test it left the French and Spanish reports of an event
alone. Use a multilingual model or translate to English (step 7). One story can also end up split
into several groups.

## 14. Optional: place search and topic categories

Place search (`placeSearch`) reads place names you load yourself from GeoNames. Download
`cities15000.zip` and, for region names, `admin1CodesASCII.txt` from
https://download.geonames.org/export/dump/, put both at the root of the repository, unzip the
first, and run:

```sh
npm run seed-places -- --file cities15000.txt --admin1-file admin1CodesASCII.txt
```

To find places by their names in other languages too (भोपाल, 東京, Moskau), also download
`alternateNamesV2.zip` from the same folder, unzip it, and add
`--alternate-names-file alternateNamesV2.txt` to the command.

Place names from GeoNames (https://www.geonames.org), licensed under CC BY 4.0
(https://creativecommons.org/licenses/by/4.0/).

The topic categories behind `canonicalTopics` and the topic filter of `worldHeadlines` are seeded
by a command that must be told which database it writes to, the one named in `MONGODB_URI`:

```sh
npm run seed-canonical-topics -- --allow-db mera-news
npm run seed-canonical-topics -- --allow-db mera-news --execute
```

Without `--execute` it only reports what it would write. Articles are linked to categories only
with the Jina model the thresholds are tuned on; with another model the categories are seeded and
a topic filter answers `NO_TOPIC_LINKS`. The categories are the content categories of the Google
Cloud Natural Language API (https://docs.cloud.google.com/natural-language/docs/categories),
licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/).

## 15. Query

Articles for a topic, as ids:

```sh
curl -fsS http://127.0.0.1:3002/graphql -H "content-type: application/json" -d '{"query": "{ articleIdsForPersona(query: { topics: [{ text: \"electric buses\" }], limitPerTopic: 5 }) { topicResults { topicText articleIds } } }"}'
```

The articles for those ids (put real ids from the answer above in place of the example):

```sh
curl -fsS http://127.0.0.1:3002/graphql -H "content-type: application/json" -d '{"query": "{ articlesForTopicsByIds(articleIds: [\"000000000000000000000000\"]) { articles { _id title_en article_url publication_name pubDate } } }"}'
```

Headlines for a country, or `GLOBAL` for all:

```sh
curl -fsS http://127.0.0.1:3002/graphql -H "content-type: application/json" -d '{"query": "{ topHeadlinesForCountry(countryCode: \"GBR\", first: 5) { headlines { clusterSize article { title article_url } } } }"}'
```

Without the optional grouping step, each headline stands alone with a `clusterSize` of 0,
`relatedArticles` answers an empty list and `newsClusterForArticle` answers null. With
[Optional: group articles into stories](#optional-group-articles-into-stories), a story that several
articles report is listed once with its `clusterSize`, and those two queries answer for it.

Other queries: `searchNews` for search (only with a key: open mode does not offer search), `worldHeadlines`,
`canonicalTopics` and `newsServerStatus`. The schema is in
`apps/mera-server-news-api/src/schema.gql`, and the API answers introspection.

## 16. What is stored, and what leaves your machine

Stored in your MongoDB Atlas database, which runs on MongoDB's servers:
- Articles, for 48 hours.
- Story groups, if you run the optional grouping step (step 13), for 48 hours.
- Article fingerprints (a record of each article address already seen), for 90 days, so an
  article is not stored twice.
- Topics callers asked about, as anonymous shared rows, for 7 days after the last request.
- Your feed list, its fetch history for 14 days, headline editions, the place and category
  tables you load, and a record of the embedding model your vectors were made with.
- No reader accounts, and no request log with topics.

Leaves your machine:
- Everything listed above, to MongoDB Atlas, which hosts your database.
- Feed fetches, to the publishers you listed and to any address their feeds redirect to. Each
  one shows your server's IP address and your `FEED_FETCH_USER_AGENT`, contact included. With
  `PROXY_URLS`, they go through your proxy provider, which sees every feed address.
- Article titles and descriptions, and the text of every topic a caller asks about, to the
  embeddings provider you chose (nothing, with a local model).
- Titles and descriptions to translate, to the translation provider you chose (nothing, with
  `none`).
- The server itself sends no telemetry.

## 17. Keep it running

- The worker's `/health/ready` shows MongoDB, Redis and both search indexes; the news API's shows
  MongoDB and both search indexes. A search index that is not ready never makes `/health/ready`
  fail, so a probe on it does not wait for the index.
- `npm run status` shows how far the pipeline has got.
- To update, run these in a new terminal (one where step 12 loaded `NODE_ENV=production` would
  skip the build tools):

```
cd ~/mera-news-data-server
git pull
npm ci
npm run build:async
npm run build:news-api
npm run build:scripts
```

  Then restart both services. If the vector index then reads `outdated`, the new release needs a
  field the old index lacks: drop it and let the worker create it again
  ([Index outdated](#index-outdated)).
- To stop: stop both services; your data stays in MongoDB.

## 18. Sizing

Measured numbers are not available for a single install yet. What grows: the article collection
holds 48 hours of what your feeds publish, with two vectors per article; the bundled public feed
list is very large, so start with your own file. Watch the database's storage, and the worker's
memory while a fetch runs.

## 19. Troubleshooting

Each search index state below shows in `/health/ready` and `newsServerStatus`, with the same
words as here. Topic queries answer `INDEX_NOT_READY`, naming the state, while the vector index
cannot serve; search answers by meaning alone or by words alone, whichever index works.

### Index missing

The index does not exist. With `SEARCH_INDEX_CREATE` unset or `true`, restart the worker and it
creates it. With `SEARCH_INDEX_CREATE=false`, create it by hand.

### Text index missing

Search then answers from meaning only, and finds fewer exact names. Restart the worker to create
it, or create it by hand.

### Index building

Atlas is building it. Wait; topic queries answer once it is ready.

### Index failed

The build failed, or the index stopped taking new articles. Drop it in the Atlas UI and restart
the worker, or create it again by hand.

### Index outdated

The index lacks a field this release needs. Drop it and restart the worker, or create it again by
hand.

### Index dims mismatch

The vector index holds vectors of another size than `EMBEDDING_DIMS`. See
[Change model or start over](#change-model-or-start-over).

### Index unreadable

The server could not read the list of search indexes, often because the database user lacks the
permission. Everything runs as before; check the index in the Atlas UI.

### Change model or start over

The database remembers which embedding model and vector size its vectors were made with, and
every part refuses to start under another one: vectors from two models cannot be compared. Either
set the model and `EMBEDDING_DIMS` back, or start over with a new, empty database (a new database
name in `MONGODB_URI`), and load your feeds again.

### Refused source

A feed's address is private or local (step 10). If it is yours, add its host and port to
`FEED_FETCH_ALLOW_HOSTS` and restart the worker. The feed is tried again at its next scheduled
fetch, or within a day if it was refused three times in a row and switched off.

### Local schedules

Use either `LOCAL_SCHEDULES=true` or your own cron table, never both: both would run each job.

### Empty answers

- No articles yet: run step 12 and wait for `status --check embedded`.
- Asked too early: a topic asked before the search index took in the articles stays empty for an
  hour. Restart the news API, or ask again later.
- Score floor too high for your model: pick it with `topic-scores` (step 12).
- The vector index is not ready: see its state above.

### Create the indexes by hand

In `mongosh` connected to your database (or in the Atlas UI: Search and Vector Search, Create
index, JSON editor), at 768 dimensions (use your `EMBEDDING_DIMS`):

```javascript
db['news-article'].createSearchIndex({
  name: 'embedding_article_data_retrieval_index',
  type: 'vectorSearch',
  definition: {
    fields: [
      { type: 'vector', path: 'embedding_article_data_retrieval', numDimensions: 768, similarity: 'cosine', quantization: 'scalar' },
      { type: 'filter', path: 'createdAt' },
    ],
  },
});
db['news-article'].createSearchIndex({
  name: 'news_article_text_index',
  type: 'search',
  definition: {
    mappings: {
      dynamic: false,
      fields: {
        title_en_internal_only: { type: 'string', analyzer: 'lucene.english' },
        description_en_internal_only: { type: 'string', analyzer: 'lucene.english' },
        title: { type: 'string', analyzer: 'lucene.standard' },
        createdAt: { type: 'date' },
      },
    },
  },
});
db['news-article'].aggregate([{ $listSearchIndexes: {} }]);
```

These are the definitions the worker creates, from
`libs/mera-models/src/search-index/retrieval-index.ts`.

## 20. Next: run a pod on the same computer

A pod keeps your news profile on your own computer, reads this server on a schedule and keeps
the stories that matter to you, for your own AI tools to use. Its guide is
[Running your own pod](https://github.com/Mera-News/mera-news-pod/blob/main/docs/self-hosting.md).

A pod needs search, which the news API offers only with a key. Before you start the pod, set
these in your `.env` in place of the open-mode lines, then restart the news API (step 11):

```dotenv
NEWS_API_OPEN=false
MERA_NEWS_API_KEY=
```

Put the output of `openssl rand -hex 32` after `MERA_NEWS_API_KEY=`. Give the pod the same
value as `dataApiKey` in its `secrets.json`, and this server's address, `http://127.0.0.1:3002`,
as `dataServer.url` in its `pod.json`.
