/** The small HTTP helpers every new route module shares. */

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

export function methodNotAllowed(allowed: string[]): Response {
  return new Response(JSON.stringify({ error: 'method_not_allowed', allowed }), {
    status: 405,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      Allow: allowed.join(', '),
    },
  })
}

export function invalidField(field: string): Response {
  return json({ error: 'invalid_field_value', field }, 400)
}

export function notFound(code = 'not_found'): Response {
  return json({ error: code }, 404)
}

export async function readJsonObject(request: Request): Promise<Record<string, unknown> | Response> {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return json({ error: 'invalid_json' }, 400)
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return json({ error: 'invalid_body' }, 400)
  }
  return body as Record<string, unknown>
}

/** Rejects a client that tries to choose the owner itself. */
export function rejectsOwnerField(body: Record<string, unknown>): boolean {
  return 'user_id' in body || 'userId' in body || 'ownerId' in body
}
