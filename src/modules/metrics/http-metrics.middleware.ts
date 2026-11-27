import type { NextFunction, Request, Response } from 'express';
import type { Metrics } from './metrics.js';

/**
 * Times every request. The route label is Express's matched template
 * (`/v1/payments/:id`), so ids never become label values; anything that
 * matched no route counts as UNMATCHED (scanners would otherwise create a
 * series per probed URL). Probes and the scrape itself are left out.
 */
export function httpMetricsMiddleware(metrics: Metrics) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.path.startsWith('/health') || req.path === '/metrics') {
      next();
      return;
    }
    const stop = metrics.httpRequestDuration.startTimer();
    res.on('finish', () => {
      const template = (req.route as { path?: string } | undefined)?.path;
      // Nest answers unknown paths from a catch-all route (`/{*splat}`).
      const matched = template !== undefined && !template.includes('*');
      stop({
        method: req.method,
        route: matched ? `${req.baseUrl}${template}` : 'UNMATCHED',
        status_code: String(res.statusCode),
      });
    });
    next();
  };
}
