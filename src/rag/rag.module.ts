import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { CompaniesModule } from 'src/companies/companies.module';
import { GeminiModule } from 'src/gemini/gemini.module';
import { JobsModule } from 'src/jobs/jobs.module';
import { RagIndexerService } from './rag-indexer.service';
import { RagRetrievalService } from './rag-retrieval.service';
import { RagEmbedding, RagEmbeddingSchema } from './schemas/rag-embedding.schema';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: RagEmbedding.name, schema: RagEmbeddingSchema }]),
    JobsModule,
    CompaniesModule,
    GeminiModule,
  ],
  providers: [RagIndexerService, RagRetrievalService],
  exports: [RagRetrievalService],
})
export class RagModule {}
