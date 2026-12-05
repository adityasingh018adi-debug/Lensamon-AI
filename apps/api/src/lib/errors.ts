export class HttpError extends Error {
  constructor(
    public statusCode: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}
export const badRequest = (msg: string, code = "bad_request", details?: unknown) => new HttpError(400, code, msg, details);
export const unauthorized = (msg = "Authentication required", code = "unauthorized") => new HttpError(401, code, msg);
export const forbidden = (msg = "You do not have permission to do this", code = "forbidden") => new HttpError(403, code, msg);
export const notFound = (msg = "Not found") => new HttpError(404, "not_found", msg);
export const conflict = (msg: string, code = "conflict") => new HttpError(409, code, msg);
