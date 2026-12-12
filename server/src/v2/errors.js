export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export const bad = (message) => new ApiError(400, "VALIDATION", message);
export const notFound = (what = "Not found") => new ApiError(404, "NOT_FOUND", what);
export const invalidState = (message) => new ApiError(409, "INVALID_STATE", message);

/** Required trimmed string with a length cap. */
export function text(value, name, max = 2000) {
  if (typeof value !== "string" || !value.trim()) throw bad(`${name} is required`);
  if (value.length > max) throw bad(`${name} is too long (max ${max} characters)`);
  return value.trim();
}
