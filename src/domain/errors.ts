export type ErrorCode =
  | 'INVALID_REQUEST'
  | 'UNAUTHORIZED'
  | 'TEMPLATE_NOT_FOUND'
  | 'PALETTE_NOT_FOUND'
  | 'CONTENT_TOO_TALL'
  | 'SERVICE_OVERLOADED'
  | 'RENDER_TIMEOUT'
  | 'RENDER_FAILED'

export class ZfolioError extends Error {
  readonly code: ErrorCode
  readonly status: number

  constructor(code: ErrorCode, status: number, message: string, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined)
    this.name = 'ZfolioError'
    this.code = code
    this.status = status
  }
}

export function invalidRequest(detail: string): ZfolioError {
  return new ZfolioError('INVALID_REQUEST', 400, detail)
}

export function unauthorized(): ZfolioError {
  return new ZfolioError('UNAUTHORIZED', 401, '缺少或无效的访问令牌')
}

export function templateNotFound(name: string): ZfolioError {
  return new ZfolioError('TEMPLATE_NOT_FOUND', 404, `未找到模板 ${name}`)
}

export function paletteNotFound(name: string): ZfolioError {
  return new ZfolioError('PALETTE_NOT_FOUND', 400, `未找到配色方案 ${name}`)
}

export function contentTooTall(height: number, limit: number): ZfolioError {
  return new ZfolioError(
    'CONTENT_TOO_TALL',
    422,
    `内容高度 ${height}px 超过单图上限 ${limit}px，请改用分页模式或精简内容`,
  )
}

export function serviceOverloaded(maxQueue: number): ZfolioError {
  return new ZfolioError(
    'SERVICE_OVERLOADED',
    503,
    `渲染队列已满（上限 ${maxQueue}），请稍后重试`,
  )
}

export function renderTimeout(timeoutMs: number): ZfolioError {
  return new ZfolioError('RENDER_TIMEOUT', 504, `渲染超时（超过 ${timeoutMs}ms）`)
}

export function renderFailed(message: string, cause?: unknown): ZfolioError {
  return new ZfolioError('RENDER_FAILED', 500, message, cause)
}
