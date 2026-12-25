import { ConfigService } from '@nestjs/config';
import { http, HttpResponse } from 'msw';
import { JobLogger } from '../../../../libs/mera-shared/src/job-logger/job-logger';
import { OpenRouterTranslationService } from '../../../../libs/mera-shared/src/translation/openrouter-translation.service';
import { resolveRoutedTranslationConfig } from '../../../../libs/mera-shared/src/translation/routed-translation-config';
import type { TranslateInput } from '../../../../libs/mera-shared/src/translation/translation-provider.port';
import { server } from '../../../harness/msw';

const config = {
  get: (key: string, fallback?: unknown) =>
    key === 'OPENROUTER_API_KEY' ? 'test-key' : fallback,
} as unknown as ConfigService;

/** A subclass with its own request and reply shapes. */
class LinesTranslation extends OpenRouterTranslationService {
  body(items: TranslateInput[]): string {
    return JSON.stringify({ lines: items.map((i) => i.title) });
  }

  protected parse(text: string, items: TranslateInput[]) {
    const lines = text.split('\n');
    return new Map(
      items.map((item, i) => [
        item.id,
        { title_en: lines[i], description_en: '' },
      ]),
    );
  }
}

describe('OpenRouter translation subclass', () => {
  it('sends its own body and reads the reply with its own parser', async () => {
    const bodies: unknown[] = [];
    server.use(
      http.post(
        'https://openrouter.ai/api/v1/chat/completions',
        async ({ request }) => {
          bodies.push(await request.json());
          return HttpResponse.json({
            choices: [{ finish_reason: 'stop', message: { content: 'One' } }],
          });
        },
      ),
    );
    const logger = new JobLogger({ job: 'test', write: () => {} });
    const service = new LinesTranslation(
      resolveRoutedTranslationConfig(config, logger),
      config,
      logger,
    );

    const out = await service.translate([
      { id: 'a1', title: 'Uno', description: '', sourceLang: 'es' },
    ]);

    expect(bodies).toEqual([{ lines: ['Uno'] }]);
    expect([...out.byId]).toEqual([
      ['a1', { title_en: 'One', description_en: '' }],
    ]);
  });
});
