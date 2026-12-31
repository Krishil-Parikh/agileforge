import { describe, expect, it, vi } from 'vitest';
import { Daemon } from './daemon';

const reply = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe('Daemon', () => {
  it('unwraps the answer and addresses a project by its encoded id', async () => {
    const fetcher = reply({ data: { ok: 1 } });
    expect(await new Daemon('http://g', fetcher).project('a/b').post('tasks/T-1/retry')).toEqual({ ok: 1 });
    expect(fetcher).toHaveBeenCalledWith('http://g/api/projects/a%2Fb/tasks/T-1/retry', expect.objectContaining({ method: 'POST', body: '{}' }));
  });

  it('says what the backend said when a request fails', async () => {
    await expect(new Daemon('', reply({ error: { code: 'conflict', message: 'task already done' } }, 409)).get('/x')).rejects.toMatchObject({ message: 'task already done', status: 409 });
    await expect(new Daemon('', reply({ error: 'bad budget' }, 400)).get('/x')).rejects.toThrow('bad budget');
    await expect(new Daemon('', reply('<html>', 502)).get('/x')).rejects.toThrow('The request failed (502).');
    await expect(new Daemon('', vi.fn(async () => { throw new TypeError('Failed to fetch'); })).get('/x')).rejects.toThrow('AgileForge is not reachable');
  });
});
