import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../platform/config.mjs';
import { rateLimit } from '../../platform/redis.mjs';
import { FeedbackRepository } from './feedback.repository.ts';

const submission = z.object({
  content: z.string().trim().min(1, '请填写反馈内容').max(2000, '反馈内容最多 2000 字'),
});

export class FeedbackService {
  private readonly repository: FeedbackRepository;
  constructor(repository: FeedbackRepository) { this.repository = repository; }

  async submit(ownerId: string, body: unknown) {
    const { content } = submission.parse(body);
    if (!await rateLimit('feedback:' + ownerId, 5, 600)) {
      throw new AppError('反馈提交较频繁，请稍后再试', 429);
    }
    return this.repository.insert(ownerId, content);
  }
}
Injectable()(FeedbackService);
Inject(FeedbackRepository)(FeedbackService, undefined, 0);
