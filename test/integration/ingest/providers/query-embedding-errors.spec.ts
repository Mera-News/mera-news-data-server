import { ConfigService } from '@nestjs/config';
import { http, HttpResponse } from 'msw';
import { JinaQueryEmbeddingService } from '../../../../libs/mera-news-core/src/embedding-provider/jina-query-embedding.service';
import { OpenAiCompatibleEmbeddingService } from '../../../../libs/mera-shared/src/embedding-provider/openai-compatible-embedding.service';
import { server } from '../../../harness/msw';

// A query's text belongs to the reader, and errors are logged: a refused query
// embedding carries the status alone.
describe('query embedding errors', () => {
  const values: Record<string, unknown> = {
    JINA_API_KEY: 'test-key',
    EMBEDDING_BASE_URL: 'https://embed.example.test/v1',
    EMBEDDING_MODEL: 'fixture-model',
  };
  const config = {
    get: (key: string, fallback?: unknown) => values[key] ?? fallback,
  } as unknown as ConfigService;
  const refuse = (url: string) =>
    server.use(
      http.post(url, () =>
        HttpResponse.text('refused input: private words', { status: 400 }),
      ),
    );
  const message = (failed: Promise<unknown>) =>
    failed.then(
      () => '',
      (error: Error) => error.message,
    );

  it('keeps only the status from Jina', async () => {
    refuse('https://api.jina.ai/v1/embeddings');

    const service = new JinaQueryEmbeddingService(config);

    expect(await message(service.embed(['private words']))).toBe(
      'Jina API 400',
    );
  });

  it('keeps only the status from an OpenAI-compatible server', async () => {
    refuse('https://embed.example.test/v1/embeddings');

    const service = new OpenAiCompatibleEmbeddingService(config);

    expect(
      await message(service.embed(['private words'], 'retrieval.query')),
    ).toBe('Embedding API 400');
  });
});
