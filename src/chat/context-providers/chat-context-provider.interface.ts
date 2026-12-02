import { IUser } from 'src/users/user.interface';
import { IntentAwareChatContext } from '../interfaces/chat-context.interface';

export interface ChatContextProviderInput {
  user: IUser;
  message: string;
  jobId?: string;
  // The user's message from the turn before; lets a short follow-up keep its topic.
  previousUserMessage?: string;
}

export type ChatContextProviderResult = IntentAwareChatContext;
