export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public revision: string | null = null,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export const notFound = (what: string, revision: string | null = null) =>
  new ApiError(404, 'NOT_FOUND', `${what} was not found`, revision);
export const invalid = (message: string, revision: string | null = null) =>
  new ApiError(400, 'INVALID_SELECTION', message, revision);
export const stale = (message: string, revision: string | null, extra: Record<string, unknown> = {}) =>
  new ApiError(409, 'STALE_REVISION', message, revision, extra);
