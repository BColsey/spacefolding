import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('docker compose security defaults', () => {
  it('binds published ports to localhost by default while keeping container web host reachable', () => {
    const compose = readFileSync('docker-compose.yml', 'utf-8');

    expect(compose).toContain('${SPACEFOLDING_BIND_HOST:-127.0.0.1}:3000:3000');
    expect(compose).toContain('${SPACEFOLDING_BIND_HOST:-127.0.0.1}:8080:8080');
    expect(compose).toContain('WEB_HOST=0.0.0.0');
    expect(compose).not.toContain('"3000:3000"');
    expect(compose).not.toContain('"8080:8080"');
  });
});
