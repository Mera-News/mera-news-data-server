import { ConfigService } from '@nestjs/config';
import { http, HttpResponse } from 'msw';
import { JobLogger } from '../../../../libs/mera-shared/src/job-logger/job-logger';
import { GeminiTranslationService } from '../../../../libs/mera-shared/src/translation/gemini-translation.service';
import { server } from '../../../harness/msw';

const URL_ =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-test-model:generateContent';
const config = {
  get: (key: string, fallback?: unknown) =>
    (
      ({
        GEMINI_TRANSPORT: 'developer',
        GEMINI_API_KEY: 'test-key',
        GEMINI_TRANSLATION_MODEL: 'gemini-test-model',
        GEMINI_FALLBACK_MODELS: '',
      }) as Record<string, string>
    )[key] ?? fallback,
} as unknown as ConfigService;
const service = () =>
  new GeminiTranslationService(
    config,
    new JobLogger({ job: 'test', level: 'error', write: () => undefined }),
  );
const item = {
  id: 'a1',
  title: 'Hola',
  description: 'Mundo',
  sourceLang: 'es',
};
const reply = (text: string) =>
  HttpResponse.json({ candidates: [{ content: { parts: [{ text }] } }] });

describe('Gemini translation adapter (developer transport)', () => {
  it('posts the generateContent request and parses the reply into the stored fields', async () => {
    const seen: { key: string | null; auth: string | null; body: any }[] = [];
    server.use(
      http.post(URL_, async ({ request }) => {
        seen.push({
          key: new URL(request.url).searchParams.get('key'),
          auth: request.headers.get('authorization'),
          body: await request.json(),
        });
        return reply(
          JSON.stringify([
            { id: '1', title_en: 'Hello', description_en: 'World' },
          ]),
        );
      }),
    );

    const out = await service().translateBatch([item]);

    expect(out).toEqual([
      { title_en: 'Hello', description_en: 'World', skipped: false },
    ]);
    expect(seen).toHaveLength(1);
    expect(seen[0].key).toBe('test-key');
    expect(seen[0].auth).toBeNull();
    const { contents, generationConfig, safetySettings } = seen[0].body;
    expect(contents[0].role).toBe('user');
    expect(contents[0].parts[0].text).toContain(
      JSON.stringify([{ id: '1', title: 'Hola', description: 'Mundo' }]),
    );
    expect(generationConfig.responseMimeType).toBe('application/json');
    expect(generationConfig.responseSchema.items.required).toEqual([
      'id',
      'title_en',
      'description_en',
    ]);
    expect(generationConfig.thinkingConfig).toEqual({ thinkingBudget: 0 });
    expect(safetySettings).toHaveLength(4);
  });

  it('keeps the original text and marks the article skipped when the reply is not the schema', async () => {
    server.use(http.post(URL_, () => reply('Sorry, I cannot do that.')));

    const out = await service().translateBatch([item]);

    expect(out).toEqual([
      {
        title_en: 'Hola',
        description_en: 'Mundo',
        skipped: true,
        reason: 'id_misalignment',
      },
    ]);
  });

  // Each article's own id is the other one's position.
  const pair = [
    { ...item, id: '2', title: 'Uno' },
    { ...item, id: '1', title: 'Dos' },
  ];
  const row = (id: string, title: string) => ({
    id,
    title_en: title,
    description_en: 'World',
  });

  it('puts replies that come back in reversed order on the right articles', async () => {
    server.use(
      http.post(URL_, () =>
        reply(JSON.stringify([row('2', 'Two'), row('1', 'One')])),
      ),
    );

    const out = await service().translateBatch(pair);

    expect(out.map((o) => o.title_en)).toEqual(['One', 'Two']);
  });

  /** `first` answers the batch; each article retried alone is answered right. */
  function badBatch(first: unknown[]) {
    const prompts: string[] = [];
    server.use(
      http.post(URL_, async ({ request }) => {
        const body = (await request.json()) as any;
        const prompt: string = body.contents[0].parts[0].text;
        prompts.push(prompt);
        return reply(
          JSON.stringify(
            prompts.length === 1
              ? first
              : [row('1', prompt.includes('Uno') ? 'One' : 'Two')],
          ),
        );
      }),
    );
    return prompts;
  }

  it.each([
    ['repeats an id', [row('1', 'Wrong'), row('1', 'Again'), row('3', 'No')]],
    ['numbers from 0', [row('0', 'Wrong'), row('1', 'Wrong')]],
    ['writes an id as "01"', [row('01', 'Wrong'), row('2', 'Wrong')]],
    ['writes an id as "1.0"', [row('1.0', 'Wrong'), row('2', 'Wrong')]],
  ])(
    'refuses the whole reply when it %s and retries each article alone',
    async (_, first) => {
      const prompts = badBatch(first);

      const out = await service().translateBatch(pair);

      expect(out.map((o) => o.title_en)).toEqual(['One', 'Two']);
      expect(prompts).toHaveLength(3);
      expect(prompts[2]).toContain(
        JSON.stringify([{ id: '1', title: 'Dos', description: 'Mundo' }]),
      );
    },
  );

  it('refuses a reply that drops an article and retries all three alone', async () => {
    const titles = ['Uno', 'Dos', 'Tres'];
    const three = titles.map((title, i) => ({ ...item, id: `a${i}`, title }));
    const prompts: string[] = [];
    server.use(
      http.post(URL_, async ({ request }) => {
        const body = (await request.json()) as any;
        const prompt: string = body.contents[0].parts[0].text;
        prompts.push(prompt);
        // The batch drops "Dos" and closes the gap in its numbering.
        return reply(
          JSON.stringify(
            prompts.length === 1
              ? [row('1', 'En Uno'), row('2', 'En Tres')]
              : [row('1', `En ${titles.find((t) => prompt.includes(t))}`)],
          ),
        );
      }),
    );

    const out = await service().translateBatch(three);

    expect(out.map((o) => o.title_en)).toEqual(['En Uno', 'En Dos', 'En Tres']);
    expect(prompts).toHaveLength(4);
  });
});
