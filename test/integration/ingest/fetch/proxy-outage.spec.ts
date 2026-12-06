import { getModelToken } from '@nestjs/mongoose';
import { http, HttpResponse } from 'msw';
import type { Model } from 'mongoose';
import { QueueName } from '@mera/shared';
import { PublicationSource } from '@mera/models/models/publication-source.model';
import { AxiosService } from '../../../../apps/mera-server-async/src/modules/shared-utilities/axios/axios.service';
import { bootAsyncApp, type Harness } from '../../../harness/boot';
import { server } from '../../../harness/msw';

// A proxy account that answers 407 on every entry (unpaid, out of quota) must
// not stop ingest: feeds go direct until the pool answers again, and the
// outage keeps logging so its alert stays open.

const FEED = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
<title>Fixture</title><link>https://feeds.example.test/</link><description>Fixture feed</description>
<language>en</language>
<item>
  <title>A fixture story about the proxy outage drill</title>
  <link>https://feeds.example.test/outage-story</link>
  <description>A fixture story that is long enough to count as a real description for the feed fixture.</description>
  <pubDate>${new Date(Date.now() - 60_000).toUTCString()}</pubDate>
</item></channel></rss>`;

type Latch = {
  recordInfraFault(fault: {
    status: number;
    code: string | null;
    bodySnippet: string | null;
    instanceIndex: number;
  }): boolean;
};

function captureStdout() {
  const lines: string[] = [];
  const out = jest.spyOn(process.stdout, 'write').mockImplementation((c) => {
    lines.push(String(c));
    return true;
  });
  return {
    keyed: (key: string) =>
      lines
        .flatMap((l) => l.split('\n'))
        .filter((l) => l.includes(`"message":"${key}"`))
        .map((l) => JSON.parse(l) as Record<string, unknown>),
    restore: () => out.mockRestore(),
  };
}

describe('feed fetch: proxy account refused (407 on every entry)', () => {
  let h: Harness;
  let sources: Model<PublicationSource>;
  let latch: Latch;
  const saved: Record<string, string | undefined> = {};
  const env = {
    PROXY_URLS:
      'http://user:pass@proxy-a.example.test:3128,http://user:pass@proxy-b.example.test:3128',
    FEED_DIRECT_FALLBACK_ENABLED: 'true',
    LOG_LEVEL: 'info',
  };
  const fault = (instanceIndex: number) => ({
    status: 407,
    code: 'ERR_BAD_REQUEST',
    bodySnippet: '407 Unauthorized',
    instanceIndex,
  });

  beforeAll(async () => {
    for (const [key, value] of Object.entries(env)) {
      saved[key] = process.env[key];
      process.env[key] = value;
    }
    h = await bootAsyncApp();
    sources = h.app.get<Model<PublicationSource>>(
      getModelToken(PublicationSource.name),
      { strict: false },
    );
  });
  afterAll(async () => {
    await h?.close();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  beforeEach(async () => {
    await h.resetDb();
    // The latch lives in the singleton's memory: put it back to "pool fine".
    latch = h.app.get(AxiosService) as unknown as Latch;
    (latch as unknown as { noteEgressReachable(): void }).noteEgressReachable();
  });
  afterEach(() => jest.restoreAllMocks());

  it('loads the feed direct while the pool is latched, and records a healthy fetch', async () => {
    const hits: string[] = [];
    server.use(
      http.get('https://feeds.example.test/outage-feed', ({ request }) => {
        hits.push(request.url);
        return HttpResponse.text(FEED, {
          headers: { 'content-type': 'application/rss+xml' },
        });
      }),
    );
    const feed = await sources.create({
      publication_name: 'Fixture Courier',
      feed_url: 'https://feeds.example.test/outage-feed',
      type: 'rss-feed',
      country_code: 'GBR',
      category: 'general',
    });
    const logs = captureStdout();

    latch.recordInfraFault(fault(0));
    expect(latch.recordInfraFault(fault(1))).toBe(true);
    try {
      await h.runJob(QueueName.LOAD_RSS_FEED, {
        rssFeedId: String(feed._id),
        cycleId: 'cycle-outage',
      });
    } finally {
      logs.restore();
    }

    expect(hits).toHaveLength(1);
    const after = await sources.findById(feed._id).lean();
    expect(after).toMatchObject({
      last_fetch_status: 'ok',
      consecutive_fetch_failures: 0,
    });
    expect(after!.consecutive_shed_cycles ?? 0).toBe(0);
    expect(
      await h.connection.collection('news-article').countDocuments({
        article_url: 'https://feeds.example.test/outage-story',
      }),
    ).toBe(1);
    expect(logs.keyed('feed_fetch')).toEqual([
      expect.objectContaining({ via: 'direct', status: 200 }),
    ]);
  });

  it('keeps logging proxy_infra_error while the outage lasts, at most once per interval', async () => {
    const logs = captureStdout();
    const now = jest.spyOn(Date, 'now');
    let t = 1_000_000_000_000;
    now.mockImplementation(() => t);
    try {
      latch.recordInfraFault(fault(0));
      latch.recordInfraFault(fault(1));
      t += 60_000;
      latch.recordInfraFault(fault(0));
      latch.recordInfraFault(fault(1));
      expect(logs.keyed('proxy_infra_error')).toHaveLength(1);

      t += 5 * 60_000;
      latch.recordInfraFault(fault(0));
      latch.recordInfraFault(fault(1));
      expect(logs.keyed('proxy_infra_error')).toHaveLength(2);
    } finally {
      logs.restore();
    }
  });
});
