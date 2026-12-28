# mera-news-data-server

The server behind the news in Mera News: it reads the RSS feeds publishers publish and answers questions about their articles.

## Where this fits

Most people want [the app](https://github.com/Mera-News/mera-app), or to [run Mera News themselves](https://github.com/Mera-News/mera-news-pod).\
This repository is for people who run their own news server, or change how feeds are read and searched.

## What it does

It reads RSS feeds that publishers publish. It detects the language, translates, creates embeddings (numbers that let text be searched by meaning) and stores articles. The server setup stores them in MongoDB and serves topic-to-article retrieval and headlines over a GraphQL API. It has no user accounts and stores nothing about readers. It shows headlines and links out to the publisher. It does not summarise articles, and it is not a crawler: it reads published RSS only.

The Mera News app runs this code inside a private service that adds accounts, subscriptions and push notifications. Those private parts are not published.

## Try it

**The one-computer setup** is for one person and 10 to 20 feeds, with no database server and no key. The one command from https://mera.news/self-host installs Mera News with this store inside (on an Intel Mac, without the store), and you choose the feeds in its page. On macOS and Linux:

```
curl -fsSL https://mera.news/install.sh | sh
```

In Windows PowerShell:

```
irm https://mera.news/install.ps1 | iex
```

To run the store by hand instead, follow the one-computer setup in [docs/self-host.md](docs/self-host.md).

**The server setup** is for more feeds or more people.

[docs/self-host.md](docs/self-host.md) takes you from nothing to your own server, on a laptop or on a cloud machine: MongoDB Atlas, Redis, your choice of embeddings and translation, your own feeds, and the queries.

What you need:

- Node.js 24 or newer, and npm
- A MongoDB Atlas cluster (the free tier is enough to try it). MongoDB Community Edition with its search process is not tested yet: see the guide, step 5.
- Redis 7
- A Jina API key, or any OpenAI-compatible embeddings server, such as Ollama on your own machine

The quickest try of the server setup: a free Atlas cluster, Redis in Docker, a local embeddings model with Ollama, no translation, and the news API open on 127.0.0.1 only. The guide walks through exactly that first.

Every setting, with its default, is in the guide; [.env.example](.env.example) holds the same settings block.

## A first change

The guide says the Ollama route has been checked only against a stand-in, not against Ollama itself (step 4 of [docs/self-host.md](docs/self-host.md)). Follow it with a real Ollama, then open an issue with what differs, or a pull request that fixes the guide.

## Group reports into stories (optional)

By itself this server does not group reports of the same event. For the server setup, [mera-news-clustering](https://github.com/Mera-News/mera-news-clustering) does it as a separate Python program that runs every hour: see step 13 of [docs/self-host.md](docs/self-host.md).

The one-command setup doesn't group stories yet. Help is welcome.

## What this code cannot show about Mera Labs' servers

Mera Labs' production servers run this repository's code inside private services: the ingest code inside Mera Labs' worker, and the retrieval code inside the app's API. Mera Labs also runs this repository's news API module at `https://api.mera.news/graphql`, inside a private application that adds a per-key check and a daily limit per key; that application's code is not published. `Dockerfile.news-api` still builds the standalone news API for you to run. The builds are not reproducible or signed, and the deployed commit is not published, so this code alone cannot show what Mera Labs' servers run. To depend on none of that, run it yourself: see [Try it](#try-it).

## Using the news API module in your own application

`NewsApiModule.forRoot({ imports, apiKeyVerifier, articleQuota })` lets a host application supply its own key verifier and quota, with the modules they depend on. With no options it is what `npm run news-api` serves. A refusal the verifier throws as a `GraphQLError` reaches the caller unchanged; every refusal is HTTP status 200, with the reason in the error's `extensions.code`.

## Tests

```
npm test
npm run test:integration
```

The integration tests run against an in-memory MongoDB. The first run downloads a MongoDB server binary. End-to-end tests run in CI.

## Data sources

Place names from GeoNames (https://www.geonames.org), licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/).

The topic categories are the content categories of the Google Cloud Natural Language API (https://docs.cloud.google.com/natural-language/docs/categories), licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/).

The feed list in `apps/mera-scripts/seed-data/active-feeds-auto-generated.json` started from https://github.com/yavuz/news-feed-list-of-countries, whose `package.json` declares the MIT licence. That upstream part stays under the MIT licence.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). Report a security problem to contact@mera.news, not in a public issue.

Follow Mera News on [LinkedIn](https://www.linkedin.com/company/mera-labs-b-v/), [Instagram](https://www.instagram.com/mera_news_nl), [X](https://x.com/meranewsnl), [YouTube](https://www.youtube.com/@MeraLabsBV) and [Reddit](https://www.reddit.com/r/MeraNews/). It is made by [Abhijeet Chakraborty](https://www.linkedin.com/in/abhijeet1403/) in Amsterdam.

## Licence and name

Copyright Mera Labs B.V.

This code is open source under the GNU Affero General Public License v3.0 (AGPL-3.0-only). See [LICENSE](LICENSE).

In short: you may run it, change it, share it and sell it. If you pass it on, changed or not, you
must offer the people who get it the source code under the same licence. If you change it and let
people use your version over a network, you must offer them its source code too. Running an unchanged
copy as a service does not require that. This summary is not the licence. The `LICENSE` file is.

[LICENSE-EXCEPTIONS.md](LICENSE-EXCEPTIONS.md) adds permissions for closed platform components and Mera News Pod plugins.

The licence does not cover the Mera News and Mera Protocol names and logos. "Mera News" is filed as an EU trademark and is not registered. See [TRADEMARK.md](TRADEMARK.md).
To use the code without sharing your own, see [COMMERCIAL.md](COMMERCIAL.md).

The AI models are not part of this repository and have their own licences. The default model for
the local news store is Jina v5 nano, CC BY-NC 4.0: free for non-commercial use only. For
commercial use, choose e5-small (MIT) before your first fetch, see [docs/self-host.md](docs/self-host.md).

Headlines and descriptions in test fixtures and evaluation data belong to their publishers and are
not covered by this licence.
