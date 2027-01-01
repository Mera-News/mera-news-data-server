import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { AxiosService } from '../../../../apps/mera-server-async/src/modules/shared-utilities/axios/axios.service';

// A proxy address holds its account's password.
describe('a proxy address that cannot be read', () => {
  it('is skipped with a warning that leaves the address out', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const config = {
      get: (key: string, fallback?: unknown) =>
        key === 'PROXY_URLS'
          ? 'http://user:hunter2@proxy.example.test:port'
          : fallback,
    } as unknown as ConfigService;

    new AxiosService(config);

    const lines = warn.mock.calls.map((call) => String(call[0]));
    warn.mockRestore();
    expect(lines).toContain('Invalid proxy URL skipped');
    expect(lines.join('\n')).not.toContain('hunter2');
  });
});
