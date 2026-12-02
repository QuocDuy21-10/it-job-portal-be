import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import mongoose, { HydratedDocument } from 'mongoose';
import { RAG_SOURCE_TYPES, RagSourceType } from '../rag.constants';

export type RagEmbeddingDocument = HydratedDocument<RagEmbedding>;

@Schema({ timestamps: true, collection: 'rag_embeddings' })
export class RagEmbedding {
  @Prop({ type: String, required: true, enum: RAG_SOURCE_TYPES })
  sourceType: RagSourceType;

  @Prop({ type: mongoose.Schema.Types.ObjectId, required: true })
  sourceId: mongoose.Types.ObjectId;

  @Prop({ type: [Number], required: true })
  vector: number[];

  @Prop({ required: true })
  textHash: string;

  @Prop({ required: true })
  model: string;
}

export const RagEmbeddingSchema = SchemaFactory.createForClass(RagEmbedding);
RagEmbeddingSchema.index({ sourceType: 1, sourceId: 1 }, { unique: true });
