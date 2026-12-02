import { Injectable, Logger } from '@nestjs/common';
import { RagRetrievalService } from 'src/rag/rag-retrieval.service';
import { buildRetrievalQuery } from 'src/rag/rag.util';
import { EChatIntent } from '../enums/chat-intent.enum';
import { ChatContextService } from '../chat-context.service';
import { IntentAwareChatContext } from '../interfaces/chat-context.interface';
import { ChatContextProviderInput } from './chat-context-provider.interface';
import { jobIds, uniqueJobs } from './base-chat-context.provider';

@Injectable()
export class CompanyContextProvider {
  private readonly logger = new Logger(CompanyContextProvider.name);

  constructor(
    private readonly chatContextService: ChatContextService,
    private readonly ragRetrievalService: RagRetrievalService,
  ) {}

  async build(input: ChatContextProviderInput): Promise<IntentAwareChatContext> {
    const [platform, user] = await Promise.all([
      this.chatContextService.buildPlatformContext(),
      this.chatContextService.buildUserContext(input.user._id),
    ]);
    const queryAware = await this.chatContextService.buildQueryAwareContext(
      input.message,
      platform,
      input.previousUserMessage,
    );

    // A company named in the message wins; otherwise look for one by what the user describes.
    if (queryAware.detectedCompanies.length === 0) {
      queryAware.detectedCompanies = await this.ragRetrievalService
        .searchCompanies(buildRetrievalQuery(input.message, input.previousUserMessage))
        .catch(error => {
          this.logger.warn(
            `Semantic company search failed: ${error instanceof Error ? error.message : String(error)}`,
          );
          queryAware.ragFallback = true;
          return [];
        });
    }

    const contextJobs = uniqueJobs(queryAware.detectedJobs);

    return {
      intent: EChatIntent.COMPANY_INFO,
      platform,
      user,
      queryAware,
      contextJobs,
      validJobIds: jobIds(contextJobs),
    };
  }
}
