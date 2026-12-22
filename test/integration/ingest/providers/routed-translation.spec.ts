import { ConfigService } from '@nestjs/config';
import { http, HttpResponse } from 'msw';
import { JobLogger } from '../../../../libs/mera-shared/src/job-logger/job-logger';
import { GeminiTranslationService } from '../../../../libs/mera-shared/src/translation/gemini-translation.service';
import { OpenRouterTranslationService } from '../../../../libs/mera-shared/src/translation/openrouter-translation.service';
import { resolveRoutedTranslationConfig } from '../../../../libs/mera-shared/src/translation/routed-translation-config';
import { RoutingTranslationProvider } from '../../../../libs/mera-shared/src/translation/routing-translation.provider';
import { server } from '../../../harness/msw';

const CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';
const GEMINI_URL =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-test-model:generateContent';
const config = {
  get: (key: string, fallback?: unknown) =>
    (
      ({
        OPENROUTER_API_KEY: 'test-key',
        GEMINI_TRANSPORT: 'developer',
        GEMINI_API_KEY: 'test-key',
        GEMINI_TRANSLATION_MODEL: 'gemini-test-model',
        GEMINI_FALLBACK_MODELS: '',
      }) as Record<string, string>
    )[key] ?? fallback,
} as unknown as ConfigService;

let lines: string[] = [];
beforeEach(() => (lines = []));

function provider() {
  const logger = new JobLogger({
    job: 'test',
    write: (line) => lines.push(line),
  });
  const cfg = resolveRoutedTranslationConfig(config, logger);
  return new RoutingTranslationProvider(
    cfg,
    logger,
    new OpenRouterTranslationService(cfg, config, logger),
    new GeminiTranslationService(config, logger),
  );
}

/** Article ids in the shape the database hands out. */
const articles = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `65f0c0ffee0000000000${String(i).padStart(4, '0')}`,
    title: `Titular ${i}`,
    description: `Texto ${i}`,
    sourceLang: 'es',
  }));

type Sent = { id: string; title: string; description: string };
const sentArticles = (prompt: string): Sent[] =>
  JSON.parse(prompt.slice(prompt.indexOf('Articles: ') + 'Articles: '.length));
const english = (a: Sent) => ({
  id: a.id,
  title_en: a.title.replace('Titular', 'Headline'),
  description_en: a.description.replace('Texto', 'Text'),
});

/** Answers every chat call with `rows(sent articles)`; returns the bodies. */
function chat(rows: (sent: Sent[]) => unknown[]) {
  const bodies: any[] = [];
  server.use(
    http.post(CHAT_URL, async ({ request }) => {
      const body = (await request.json()) as any;
      bodies.push(body);
      const sent = sentArticles(body.messages[0].content);
      return HttpResponse.json({
        choices: [
          {
            finish_reason: 'stop',
            message: { content: JSON.stringify({ articles: rows(sent) }) },
          },
        ],
      });
    }),
  );
  return bodies;
}

describe('routed translation', () => {
  it('asks for a strict reply and sends batch positions, never article ids', async () => {
    const bodies = chat((sent) => sent.map(english));

    await provider().translateBatch(articles(2));

    expect(bodies).toHaveLength(1);
    const row = {
      type: 'object',
      properties: {
        id: { type: 'string' },
        title_en: { type: 'string' },
        description_en: { type: 'string' },
      },
      required: ['id', 'title_en', 'description_en'],
      additionalProperties: false,
    };
    expect(bodies[0].response_format).toEqual({
      type: 'json_schema',
      json_schema: {
        name: 'translations',
        strict: true,
        schema: {
          type: 'object',
          properties: { articles: { type: 'array', items: row } },
          required: ['articles'],
          additionalProperties: false,
        },
      },
    });
    expect(
      sentArticles(bodies[0].messages[0].content).map((a) => a.id),
    ).toEqual(['1', '2']);
    expect(JSON.stringify(bodies[0])).not.toMatch(/[0-9a-f]{24}/);
  });

  it('keeps an escaped quote in a translated title', async () => {
    chat((sent) => [{ ...english(sent[0]), title_en: 'The "big" day' }]);

    const out = await provider().translateBatch(articles(1));

    expect(out[0]).toMatchObject({ title_en: 'The "big" day', skipped: false });
  });

  it('gives each of twenty articles its own title when the reply is shuffled', async () => {
    chat((sent) =>
      sent.map((_, i) => english(sent[(i * 7 + 3) % sent.length])),
    );

    const out = await provider().translateBatch(articles(20));

    expect(out.map((o) => o.title_en)).toEqual(
      Array.from({ length: 20 }, (_, i) => `Headline ${i}`),
    );
  });

  it('refuses a reply that drops an article, then hands Gemini the one still missing', async () => {
    // Drops "Titular 1" and closes the gap in the numbering.
    const bodies = chat((sent) =>
      sent
        .filter((a) => a.title !== 'Titular 1')
        .map((a, i) => ({ ...english(a), id: String(i + 1) })),
    );
    const geminiSent: Sent[][] = [];
    server.use(
      http.post(GEMINI_URL, async ({ request }) => {
        const body = (await request.json()) as any;
        const sent = sentArticles(body.contents[0].parts[0].text);
        geminiSent.push(sent);
        const text = JSON.stringify(sent.map(english));
        return HttpResponse.json({
          candidates: [{ content: { parts: [{ text }] } }],
        });
      }),
    );

    const out = await provider().translateBatch(articles(3));

    const alone = [{ id: '1', title: 'Titular 1', description: 'Texto 1' }];
    expect(bodies).toHaveLength(4);
    expect(
      bodies.slice(1).map((b) => sentArticles(b.messages[0].content)),
    ).toEqual(
      [0, 1, 2].map((i) => [
        { id: '1', title: `Titular ${i}`, description: `Texto ${i}` },
      ]),
    );
    expect(geminiSent).toEqual([alone]);
    expect(out.map((o) => o.title_en)).toEqual([
      'Headline 0',
      'Headline 1',
      'Headline 2',
    ]);
  });

  it.each([
    [
      'numbers from 0',
      3,
      (sent: Sent[]) => sent.map((a, i) => ({ ...english(a), id: String(i) })),
    ],
    [
      'repeats an id',
      2,
      (sent: Sent[]) => sent.map((a) => ({ ...english(a), id: '1' })),
    ],
  ])(
    'refuses the whole reply when it %s and retries each article alone',
    async (_, n, bad) => {
      const bodies = chat((sent) =>
        sent.length > 1 ? bad(sent) : sent.map(english),
      );

      const out = await provider().translateBatch(articles(n));

      expect(out.map((o) => o.title_en)).toEqual(
        Array.from({ length: n }, (_, i) => `Headline ${i}`),
      );
      expect(bodies).toHaveLength(n + 1);
    },
  );

  it('logs a call that failed as not ok', async () => {
    server.use(
      http.post(CHAT_URL, () => HttpResponse.json({}, { status: 400 })),
      http.post(GEMINI_URL, async ({ request }) => {
        const body = (await request.json()) as any;
        const sent = sentArticles(body.contents[0].parts[0].text);
        const text = JSON.stringify(sent.map(english));
        return HttpResponse.json({
          candidates: [{ content: { parts: [{ text }] } }],
        });
      }),
    );

    await provider().translateBatch(articles(2));

    const calls = lines.filter((l) =>
      l.includes('"translation_openrouter_call"'),
    );
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0])).toMatchObject({ items: 2, ok: false });
  });

  it('retries only the echoed row of a complete reply', async () => {
    const bodies = chat((sent) =>
      sent.map((a, i) =>
        sent.length > 1 && i === 1
          ? { ...english(a), title_en: a.title }
          : english(a),
      ),
    );

    const out = await provider().translateBatch(articles(3));

    expect(out[1].title_en).toBe('Headline 1');
    expect(bodies).toHaveLength(2);
  });

  it('logs how long each call took, with no article text', async () => {
    chat((sent) => sent.map(english));

    await provider().translateBatch(articles(2));

    const calls = lines.filter((l) =>
      l.includes('"translation_openrouter_call"'),
    );
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0])).toMatchObject({
      ms: expect.any(Number),
      items: 2,
      inFlight: 1,
      ok: true,
    });
    expect(calls[0]).not.toMatch(/Titular|Texto|Headline|65f0c0ffee/);
  });
});
