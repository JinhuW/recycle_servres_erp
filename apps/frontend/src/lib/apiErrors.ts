// The backend's `error` strings a person actually meets, mapped to dictionary
// keys. Most refusals carry a machine code or a terse English phrase ("Not
// found", "invalid body"); shown as-is they read as a crash in English and as
// untranslated noise in Chinese. Matched on the exact string: the backend
// isn't consistent about case, so each spelling in use is listed.
const API_ERROR_KEY: Record<string, string> = {
  'Not found': 'apiErrNotFound',
  'not found': 'apiErrNotFound',
  not_found: 'apiErrNotFound',
  'User not found': 'apiErrNotFound',
  Forbidden: 'apiErrForbidden',
  forbidden: 'apiErrForbidden',
  insufficient_scope: 'apiErrForbidden',
  read_only: 'apiErrReadOnly',
  unauthorized: 'apiErrSession',
  'Session expired': 'apiErrSession',
  'Missing auth token': 'apiErrSession',
  'Invalid auth token': 'apiErrSession',
  'Invalid credentials': 'apiErrCredentials',
  'too many failed attempts; try again later': 'apiErrTooMany',
  'Too many scans, please wait.': 'apiErrTooMany',
  too_many_requests: 'apiErrTooMany',
  bad_request: 'apiErrBadRequest',
  invalid_request: 'apiErrBadRequest',
  'invalid body': 'apiErrBadRequest',
  'invalid JSON body': 'apiErrBadRequest',
  'JSON body required': 'apiErrBadRequest',
  'body required': 'apiErrBadRequest',
  'Expected a JSON object': 'apiErrBadRequest',
  conflict: 'apiErrConflict',
  payload_too_large: 'apiErrTooLarge',
  'Payload too large': 'apiErrTooLarge',
  unavailable: 'apiErrUnavailable',
  temporarily_unavailable: 'apiErrUnavailable',
  storage_unavailable: 'apiErrNoStorage',
  'attachment storage is not configured on this server': 'apiErrNoStorage',
  'upload failed': 'apiErrUpload',
  'file is required': 'apiErrFileRequired',
  'multipart/form-data required': 'apiErrFileRequired',
  'name is required': 'apiErrNameRequired',
  'name required': 'apiErrNameRequired',
  'nothing to change': 'apiErrNothingToChange',
  'Order is archived — unarchive it first': 'apiErrArchived',
  'Only managers can edit an order after submission': 'apiErrManagerOnlyEdit',
  'CSRF check failed': 'apiErrReload',
};

/** The dictionary key for a backend `error` string, if it has one. */
export function apiErrorKey(error: string): string | undefined {
  return API_ERROR_KEY[error];
}

/** Every key the map can return, so the dictionaries can be checked for them. */
export const API_ERROR_KEYS: readonly string[] = [...new Set(Object.values(API_ERROR_KEY))];
