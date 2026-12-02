import { ChatCacheService } from './chat-cache.service';
import { EChatIntent } from './enums/chat-intent.enum';

describe('ChatCacheService context keys', () => {
  const user = { _id: 'user-1' } as any;
  const context = { intent: EChatIntent.JOB_ADVISOR } as any;
  let cacheManager: { get: jest.Mock; set: jest.Mock };
  let service: ChatCacheService;

  beforeEach(() => {
    cacheManager = { get: jest.fn(), set: jest.fn() };
    service = new ChatCacheService(cacheManager as any, { get: jest.fn() } as any);
  });

  const keyFor = async (message: string, previousUserMessage?: string): Promise<string> => {
    await service.setContext(
      user,
      EChatIntent.JOB_ADVISOR,
      message,
      context,
      undefined,
      previousUserMessage,
    );
    const calls = cacheManager.set.mock.calls;
    return calls[calls.length - 1][0];
  };

  it('separates a short follow-up by the message it follows', async () => {
    const afterData = await keyFor('còn ở Hà Nội?', 'Tìm việc Data Engineer');
    const afterDevOps = await keyFor('còn ở Hà Nội?', 'Tìm việc DevOps');

    expect(afterData).not.toBe(afterDevOps);
  });

  it('ignores the previous message for a standalone question', async () => {
    const message = 'Tìm việc Data Engineer ở Hà Nội cho mình nhé';
    const first = await keyFor(message, 'Xin chào');
    const second = await keyFor(message, 'Tìm việc DevOps');
    const none = await keyFor(message);

    expect(first).toBe(second);
    expect(first).toBe(none);
  });

  it('reads with the key it writes', async () => {
    const key = await keyFor('còn ở Hà Nội?', 'Tìm việc Data Engineer');

    await service.getContext(
      user,
      EChatIntent.JOB_ADVISOR,
      'còn ở Hà Nội?',
      undefined,
      'Tìm việc Data Engineer',
    );

    expect(cacheManager.get).toHaveBeenCalledWith(key);
  });
});
