import {
  type ArgumentsHost,
  BadRequestException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { AppError } from './app-error.js';
import { ErrorCode } from './error-code.js';
import { ProblemDetailsFilter } from './problem-details.filter.js';

function createHost(request: Record<string, unknown> = {}) {
  const response = {
    status: vi.fn().mockReturnThis(),
    type: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    setHeader: vi.fn().mockReturnThis(),
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({
        originalUrl: '/v1/things?x=1',
        id: 'req-1',
        ...request,
      }),
      getResponse: () => response,
    }),
  } as unknown as ArgumentsHost;
  return { host, response };
}

describe('ProblemDetailsFilter', () => {
  const filter = new ProblemDetailsFilter();
  let logError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logError = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders an AppError with its code, status, detail and extensions', () => {
    const { host, response } = createHost();

    filter.catch(
      new AppError(
        ErrorCode.INSUFFICIENT_CREDIT,
        'Available credit is lower than the financed amount.',
        { availableCents: 1000 },
      ),
      host,
    );

    expect(response.status).toHaveBeenCalledWith(422);
    expect(response.type).toHaveBeenCalledWith('application/problem+json');
    expect(response.json).toHaveBeenCalledWith({
      type: 'urn:bnpl:problem:insufficient-credit',
      title: 'Unprocessable Entity',
      status: 422,
      detail: 'Available credit is lower than the financed amount.',
      instance: '/v1/things?x=1',
      code: 'INSUFFICIENT_CREDIT',
      requestId: 'req-1',
      availableCents: 1000,
    });
  });

  it('maps a framework HttpException to the code for its status', () => {
    const { host, response } = createHost();

    filter.catch(new NotFoundException('Cannot GET /v1/nope'), host);

    expect(response.status).toHaveBeenCalledWith(404);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'NOT_FOUND',
        detail: 'Cannot GET /v1/nope',
      }),
    );
  });

  it('joins array messages from a framework BadRequestException', () => {
    const { host, response } = createHost();

    filter.catch(
      new BadRequestException(['a is required', 'b is invalid']),
      host,
    );

    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'VALIDATION_ERROR',
        detail: 'a is required; b is invalid',
      }),
    );
  });

  it('answers unknown errors with a generic 500 that leaks nothing', () => {
    const { host, response } = createHost();

    filter.catch(new Error('password=hunter2 connection refused'), host);

    expect(response.status).toHaveBeenCalledWith(500);
    const body = response.json.mock.calls[0][0] as Record<string, unknown>;
    expect(body.code).toBe('INTERNAL_ERROR');
    expect(body.detail).toBe('An unexpected error occurred.');
    expect(JSON.stringify(body)).not.toContain('hunter2');
    expect(logError).toHaveBeenCalledOnce();
  });

  it('does not log expected 4xx errors', () => {
    const { host } = createHost();

    filter.catch(new NotFoundException(), host);

    expect(logError).not.toHaveBeenCalled();
  });

  it('hides the message of 5xx HttpExceptions', () => {
    const { host, response } = createHost();

    filter.catch(new ServiceUnavailableException('db at 10.0.0.5 down'), host);

    expect(response.status).toHaveBeenCalledWith(503);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'INTERNAL_ERROR',
        detail: 'An unexpected error occurred.',
      }),
    );
  });

  it('adds WWW-Authenticate: Bearer to UNAUTHORIZED responses only', () => {
    const unauthorized = createHost();
    filter.catch(new UnauthorizedException(), unauthorized.host);
    expect(unauthorized.response.setHeader).toHaveBeenCalledWith(
      'WWW-Authenticate',
      'Bearer',
    );

    const badCredentials = createHost();
    filter.catch(
      new AppError(ErrorCode.INVALID_CREDENTIALS, 'Invalid email or password.'),
      badCredentials.host,
    );
    expect(badCredentials.response.status).toHaveBeenCalledWith(401);
    expect(badCredentials.response.setHeader).not.toHaveBeenCalled();
  });

  it('omits requestId when the request has none', () => {
    const { host, response } = createHost({ id: undefined });

    filter.catch(new NotFoundException(), host);

    const body = response.json.mock.calls[0][0] as Record<string, unknown>;
    expect(body).not.toHaveProperty('requestId');
  });
});
