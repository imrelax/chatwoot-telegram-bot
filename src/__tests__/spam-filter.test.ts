import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../bot-instance', () => ({ bot: { telegram: { sendMessage: vi.fn() } } }));
vi.mock('../config', () => ({ config: { telegramAdminId: '1' } }));
vi.mock('../logger', () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('../database', () => ({
    saveSpamReview: vi.fn(), claimSpamReview: vi.fn(),
    finishSpamReview: vi.fn(), rejectSpamReview: vi.fn(),
}));

let ingress: typeof import('../spam-filter').telegramIngress;
let fetchMock: ReturnType<typeof vi.fn>;

beforeAll(async () => {
    vi.stubEnv('TELEGRAM_INGRESS_SECRET', 'test-secret');
    vi.stubEnv('TELEGRAM_INGRESS_UPSTREAM', 'http://chatwoot');
    vi.stubEnv('SPAM_MODEL_URL', 'http://model');
    vi.stubEnv('SPAM_FILTER_MODE', 'auto');
    vi.stubEnv('SPAM_THRESHOLD', '0.75');
    ingress = (await import('../spam-filter')).telegramIngress;
});

beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
});

afterAll(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

async function request(text: string, secret = 'test-secret') {
    const sendStatus = vi.fn();
    await ingress(
        { get: () => secret, body: { update_id: 123, message: { text } } } as never,
        { sendStatus } as never,
    );
    return sendStatus.mock.calls[0][0];
}

describe('automatic Telegram filtering', () => {
    it('ignores start commands without classifying or forwarding', async () => {
        for (const text of ['/start', '/start token', '/start@xbbchat_bot token']) {
            expect(await request(text)).toBe(200);
        }
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('silently drops high-risk messages', async () => {
        fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ spam: 0.7, fraud: 0.2 }) });
        expect(await request('广告')).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('forwards normal messages', async () => {
        fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ spam: 0.1, fraud: 0.1 }) });
        fetchMock.mockResolvedValueOnce({ ok: true });
        expect(await request('请问如何使用')).toBe(200);
        expect(fetchMock.mock.calls[1][0]).toBe('http://chatwoot');
    });

    it('requests a retry when the model fails', async () => {
        fetchMock.mockRejectedValueOnce(new Error('offline'));
        expect(await request('问题')).toBe(503);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('rejects unauthenticated requests', async () => {
        expect(await request('问题', 'wrong')).toBe(403);
        expect(fetchMock).not.toHaveBeenCalled();
    });
});
