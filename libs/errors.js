// HttpError lets functions/ throw errors that routes turn into the
// `{ error, code? }` JSON shape from docs/API.md.
export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    if (code) this.code = code;
  }
}

export const badRequest = (msg, code = 'VALIDATION') => new HttpError(400, msg, code);
export const notFound = (msg = 'Not found') => new HttpError(404, msg, 'NOT_FOUND');
