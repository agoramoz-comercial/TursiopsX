export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: Record<string, unknown>) { super(message); }
}
export const notFound = () => new HttpError(404, 'not_found', 'Recurso não encontrado.');
export const forbidden = (code = 'forbidden', msg = 'Sem permissão para esta acção.') => new HttpError(403, code, msg);
export const unauthorized = () => new HttpError(401, 'unauthorized', 'Autenticação necessária.');
export const conflict = (code: string, msg: string) => new HttpError(409, code, msg);
