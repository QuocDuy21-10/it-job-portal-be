import { Injectable } from '@nestjs/common';
import { JobsService } from 'src/jobs/jobs.service';
import { EChatIntent } from '../enums/chat-intent.enum';
import { ChatContextService } from '../chat-context.service';
import { IntentAwareChatContext } from '../interfaces/chat-context.interface';
import { ChatContextProviderInput } from './chat-context-provider.interface';
import { jobIds, uniqueJobs } from './base-chat-context.provider';

@Injectable()
export class JobSearchContextProvider {
  constructor(
    private readonly chatContextService: ChatContextService,
    private readonly jobsService: JobsService,
  ) {}

  async build(input: ChatContextProviderInput): Promise<IntentAwareChatContext> {
    const [platform, user, selectedJob] = await Promise.all([
      this.chatContextService.buildPlatformContext(),
      this.chatContextService.buildUserContext(input.user._id),
      input.jobId ? this.jobsService.findPublicChatJobDetail(input.jobId) : null,
    ]);
    const queryAware = await this.chatContextService.buildQueryAwareContext(
      input.message,
      platform,
      input.previousUserMessage,
    );
    const contextJobs = uniqueJobs(
      [selectedJob, ...user.matchingJobs, ...queryAware.detectedJobs].filter(Boolean),
    );

    return {
      intent: EChatIntent.JOB_ADVISOR,
      platform,
      user,
      queryAware,
      selectedJob: selectedJob ?? undefined,
      contextJobs,
      validJobIds: jobIds(contextJobs),
    };
  }
}
