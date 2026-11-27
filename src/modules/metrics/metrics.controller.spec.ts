import { UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import type { Env } from '../../config/env.schema.js';
import { MetricsController } from './metrics.controller.js';
import { Metrics } from './metrics.js';

describe('MetricsController', () => {
  const metrics = new Metrics();
  const controller = (token: string) =>
    new MetricsController(metrics, {
      get: () => token,
    } as unknown as ConfigService<Env, true>);
  const response = () => {
    const res = { type: vi.fn(), send: vi.fn() };
    res.type.mockReturnValue(res);
    return res;
  };

  it('is open when no token is configured', async () => {
    const res = response();
    await controller('').scrape(undefined, res as unknown as Response);
    expect(res.send).toHaveBeenCalledWith(
      expect.stringContaining('bnpl_payment_attempts_total'),
    );
  });

  it('requires the bearer token when configured', async () => {
    const guarded = controller('s3cret-metrics-token');
    for (const header of [
      undefined,
      'Bearer wrong',
      's3cret-metrics-token',
      'Bearer s3cret-metrics-token-and-more',
    ]) {
      await expect(
        guarded.scrape(header, response() as unknown as Response),
      ).rejects.toThrow(UnauthorizedException);
    }
    const res = response();
    await guarded.scrape(
      'Bearer s3cret-metrics-token',
      res as unknown as Response,
    );
    expect(res.send).toHaveBeenCalled();
  });
});
